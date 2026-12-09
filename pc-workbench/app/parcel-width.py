"""Estimate parcel-edge corridor widths for one road unit; never certify legal ROW."""
import json
import math
import sqlite3
import sys
from statistics import median

try:
    from osgeo import ogr
except ImportError:
    ogr = None

try:
    import pyogrio
    import pyogrio.raw
except ImportError:
    pyogrio = None

from pyproj import Transformer
import shapely
from shapely import wkb
from shapely.geometry import LineString, Point, shape
from shapely.ops import transform, unary_union
from shapely.strtree import STRtree

try:
    import numpy as np
except ImportError:
    np = None

METHOD_NAME = "gpkg_road_chanote_corridor_median"


def line_parts(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == "LineString":
        return [geometry]
    if hasattr(geometry, "geoms"):
        return [part for item in geometry.geoms for part in line_parts(item)]
    return []


def polygons_of(geometry):
    if geometry.geom_type == "Polygon":
        return [geometry]
    return [part for part in getattr(geometry, "geoms", []) if part.geom_type == "Polygon"]


def norm_id(value):
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return ""
    try:
        num = float(text)
        if num.is_integer():
            return str(int(num))
    except (ValueError, OverflowError):
        pass
    return text


def parse_land_no(value):
    if value is None:
        return 0
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return 0
    try:
        return int(float(text))
    except (ValueError, OverflowError):
        return 0


def sql_quote(value):
    return str(value).replace("'", "''")


def ogr_wkb_bytes(geom):
    if geom.HasCurveGeometry():
        geom = geom.GetLinearGeometry()
    return bytes(geom.ExportToWkb())


def attr_in(column, values, is_string):
    formatted = []
    for value in values:
        if is_string:
            formatted.append(f"'{sql_quote(value)}'")
        else:
            try:
                num = float(value)
                if math.isfinite(num):
                    formatted.append(str(int(num) if num.is_integer() else num))
            except (TypeError, ValueError):
                pass
    return f"{column} IN ({', '.join(formatted)})" if formatted else None


def parse_parcel_type(value):
    return parse_land_no(value)


def attr_equals(column, value, is_string):
    if is_string:
        return f"{column} = '{sql_quote(value)}'"
    try:
        num = float(value)
        if math.isfinite(num):
            return f"{column} = {int(num) if num.is_integer() else num}"
    except (TypeError, ValueError):
        pass
    return None


def intervals_from_geom(geom, origin, nx, ny):
    if geom.is_empty:
        return []
    gt = geom.geom_type
    if gt == "LineString":
        ts = [(c[0] - origin.x) * nx + (c[1] - origin.y) * ny for c in geom.coords]
        return [(min(ts), max(ts))]
    if gt == "Point":
        t = (geom.x - origin.x) * nx + (geom.y - origin.y) * ny
        return [(t, t)]
    if hasattr(geom, "geoms"):
        out = []
        for part in geom.geoms:
            out.extend(intervals_from_geom(part, origin, nx, ny))
        return out
    return []


def merge_intervals(intervals, tol=0.25):
    if not intervals:
        return []
    ordered = sorted(intervals)
    merged = [list(ordered[0])]
    for start, end in ordered[1:]:
        if start <= merged[-1][1] + tol:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [(start, end) for start, end in merged]


class ParcelWidthContext:
    """Reusable SQLite/GPKG/CRS context for single or persistent batch analysis."""

    def __init__(self, db_path, gpkg_path, preload_roads=False):
        self.db_path = db_path
        self.gpkg_path = gpkg_path
        self.preload_roads = preload_roads
        self.db = None
        self.ogr_source = None
        self.ogr_parcels = None
        self.ogr_road = None
        self.has_chanote_fields = False
        self.pyogrio_has_road = False
        self.pyogrio_parcel_where = None
        self.pyogrio_parcel_cols = []
        self.road_by_rn = None
        self.road_by_code_name = None
        self.transformers = {}

    def __enter__(self):
        self.db = sqlite3.connect(self.db_path)
        self.db.row_factory = sqlite3.Row
        if ogr is not None:
            self.ogr_source = ogr.Open(self.gpkg_path, 0)
            if self.ogr_source is None:
                raise ValueError("เปิด GPKG ไม่ได้")
            self.ogr_parcels = self.ogr_source.GetLayerByName("parcels")
            if self.ogr_parcels is None:
                raise ValueError("GPKG ไม่มีชั้น parcels")
            defn = self.ogr_parcels.GetLayerDefn()
            field_types = {
                defn.GetFieldDefn(i).GetName(): defn.GetFieldDefn(i).GetType()
                for i in range(defn.GetFieldCount())
            }
            self.has_chanote_fields = "PARCEL_TYPE" in field_types and "LAND_NO" in field_types
            if self.has_chanote_fields:
                pt_expr = attr_in("PARCEL_TYPE", ("1", "7", "13"), field_types["PARCEL_TYPE"] == ogr.OFTString)
                if pt_expr:
                    self.ogr_parcels.SetAttributeFilter(pt_expr)
            self.ogr_road = self.ogr_source.GetLayerByName("road")
            if self.preload_roads and self.ogr_road is not None:
                self._preload_ogr_roads()
        elif pyogrio is not None:
            try:
                layers = [str(row[0]) for row in pyogrio.list_layers(self.gpkg_path)]
            except Exception as error:
                raise ValueError("เปิด GPKG ไม่ได้") from error
            if "parcels" not in layers:
                raise ValueError("GPKG ไม่มีชั้น parcels")
            info = pyogrio.read_info(self.gpkg_path, layer="parcels")
            fields = [str(f) for f in info.get("fields", [])]
            ogr_types = info.get("ogr_types", [])
            type_map = {fields[i]: ogr_types[i] for i in range(min(len(fields), len(ogr_types)))}
            self.has_chanote_fields = "PARCEL_TYPE" in type_map and "LAND_NO" in type_map
            if self.has_chanote_fields:
                self.pyogrio_parcel_where = attr_in("PARCEL_TYPE", ("1", "7", "13"), type_map["PARCEL_TYPE"] == "OFTString")
                self.pyogrio_parcel_cols = ["PARCEL_TYPE", "LAND_NO"]
            self.pyogrio_has_road = "road" in layers
            if self.preload_roads and self.pyogrio_has_road:
                self._preload_pyogrio_roads()
        else:
            raise RuntimeError("ไม่พบไลบรารี osgeo หรือ pyogrio สำหรับอ่าน GPKG")
        return self

    def __exit__(self, *_):
        self.ogr_road = None
        self.ogr_parcels = None
        self.ogr_source = None
        if self.db is not None:
            self.db.close()
            self.db = None

    def _preload_ogr_roads(self):
        self.road_by_rn = {}
        self.road_by_code_name = {}
        defn = self.ogr_road.GetLayerDefn()
        names = {defn.GetFieldDefn(i).GetName() for i in range(defn.GetFieldCount())}
        has_rn = "STREET_RN" in names
        has_cn = "STREET_CODE" in names and "STREET_NAME" in names
        self.ogr_road.ResetReading()
        for feature in self.ogr_road:
            geom = feature.GetGeometryRef()
            if geom is None:
                continue
            try:
                parsed = wkb.loads(ogr_wkb_bytes(geom))
            except Exception:
                continue
            if has_rn:
                rn = norm_id(feature.GetField("STREET_RN"))
                if rn:
                    self.road_by_rn.setdefault(rn, []).append(parsed)
            if has_cn:
                code = str(feature.GetField("STREET_CODE") or "").strip()
                name = str(feature.GetField("STREET_NAME") or "").strip()
                if code:
                    self.road_by_code_name.setdefault((code, name), []).append(parsed)
        feature = None

    def _preload_pyogrio_roads(self):
        self.road_by_rn = {}
        self.road_by_code_name = {}
        info = pyogrio.read_info(self.gpkg_path, layer="road")
        avail = set(str(f) for f in info.get("fields", []))
        cols = [c for c in ("STREET_RN", "STREET_CODE", "STREET_NAME") if c in avail]
        meta, _, geoms, field_data = pyogrio.raw.read(
            self.gpkg_path, layer="road", read_geometry=True, columns=cols
        )
        out_fields = list(meta["fields"])
        rn_i = out_fields.index("STREET_RN") if "STREET_RN" in out_fields else -1
        c_i = out_fields.index("STREET_CODE") if "STREET_CODE" in out_fields else -1
        n_i = out_fields.index("STREET_NAME") if "STREET_NAME" in out_fields else -1
        for i, geom in enumerate(geoms):
            if geom is None:
                continue
            parsed = wkb.loads(bytes(geom))
            if rn_i >= 0:
                rn = norm_id(field_data[rn_i][i])
                if rn:
                    self.road_by_rn.setdefault(rn, []).append(parsed)
            if c_i >= 0 and n_i >= 0:
                code = str(field_data[c_i][i] or "").strip()
                name = str(field_data[n_i][i] or "").strip()
                if code:
                    self.road_by_code_name.setdefault((code, name), []).append(parsed)

    def _get_transforms(self, epsg):
        pair = self.transformers.get(epsg)
        if pair is None:
            fwd = Transformer.from_crs(4326, epsg, always_xy=True)
            rev = Transformer.from_crs(epsg, 4326, always_xy=True)
            pair = (fwd.transform, rev.transform)
            self.transformers[epsg] = pair
        return pair

    def _project_geoms_vectorized(self, geoms, tx_fn):
        if np is not None and hasattr(shapely, "transform"):
            return list(shapely.transform(geoms, lambda xy: np.column_stack(tx_fn(xy[:, 0], xy[:, 1]))))
        return [transform(tx_fn, g) for g in geoms]

    def read_road(self, unit):
        unit_id = norm_id(unit["id"])
        unit_code = str(unit["code"] or "").strip()
        unit_name = str(unit["name"] or "").strip()

        if self.road_by_rn is not None:
            matched = self.road_by_rn.get(unit_id) or (
                self.road_by_code_name.get((unit_code, unit_name)) if unit_code else None
            )
            if matched:
                return unary_union(matched), "gpkg_road"
            return shape(json.loads(unit["geometry"])), "sqlite_unit"

        if self.ogr_road is not None:
            defn = self.ogr_road.GetLayerDefn()
            field_types = {
                defn.GetFieldDefn(i).GetName(): defn.GetFieldDefn(i).GetType()
                for i in range(defn.GetFieldCount())
            }
            filters = []
            if "STREET_RN" in field_types and unit_id:
                expr = attr_equals("STREET_RN", unit_id, field_types["STREET_RN"] == ogr.OFTString)
                if expr:
                    filters.append(expr)
            if "STREET_CODE" in field_types and "STREET_NAME" in field_types and unit_code:
                c_expr = attr_equals("STREET_CODE", unit_code, field_types["STREET_CODE"] == ogr.OFTString)
                n_expr = attr_equals("STREET_NAME", unit_name, field_types["STREET_NAME"] == ogr.OFTString)
                if c_expr and n_expr:
                    filters.append(f"{c_expr} AND {n_expr}")
            for where in filters:
                self.ogr_road.SetAttributeFilter(where)
                self.ogr_road.ResetReading()
                geoms = []
                for feature in self.ogr_road:
                    geom = feature.GetGeometryRef()
                    if geom is not None:
                        geoms.append(wkb.loads(ogr_wkb_bytes(geom)))
                feature = None
                if geoms:
                    return unary_union(geoms), "gpkg_road"
        elif self.pyogrio_has_road:
            info = pyogrio.read_info(self.gpkg_path, layer="road")
            fields = [str(f) for f in info.get("fields", [])]
            ogr_types = info.get("ogr_types", [])
            type_map = {fields[i]: ogr_types[i] for i in range(min(len(fields), len(ogr_types)))}
            filters = []
            if "STREET_RN" in type_map and unit_id:
                expr = attr_equals("STREET_RN", unit_id, type_map["STREET_RN"] == "OFTString")
                if expr:
                    filters.append(expr)
            if "STREET_CODE" in type_map and "STREET_NAME" in type_map and unit_code:
                c_expr = attr_equals("STREET_CODE", unit_code, type_map["STREET_CODE"] == "OFTString")
                n_expr = attr_equals("STREET_NAME", unit_name, type_map["STREET_NAME"] == "OFTString")
                if c_expr and n_expr:
                    filters.append(f"{c_expr} AND {n_expr}")
            for where in filters:
                _, _, geoms, _ = pyogrio.raw.read(
                    self.gpkg_path, layer="road", read_geometry=True, columns=[], where=where
                )
                parsed = [wkb.loads(bytes(item)) for item in geoms if item is not None]
                if parsed:
                    return unary_union(parsed), "gpkg_road"

        return shape(json.loads(unit["geometry"])), "sqlite_unit"

    def read_land_parcel_wkbs(self, bbox):
        chanote_wkbs = []
        public_wkbs = []
        if self.ogr_parcels is not None:
            self.ogr_parcels.SetSpatialFilterRect(*bbox)
            self.ogr_parcels.ResetReading()
            for feature in self.ogr_parcels:
                geometry = feature.GetGeometryRef()
                if geometry is None:
                    continue
                if not self.has_chanote_fields:
                    chanote_wkbs.append(ogr_wkb_bytes(geometry))
                    continue
                pt = parse_parcel_type(feature.GetField("PARCEL_TYPE"))
                if pt == 1 and parse_land_no(feature.GetField("LAND_NO")) > 0:
                    chanote_wkbs.append(ogr_wkb_bytes(geometry))
                elif pt in (7, 13):
                    public_wkbs.append(ogr_wkb_bytes(geometry))
            feature = None
            return chanote_wkbs, public_wkbs

        meta, _, geoms, field_data = pyogrio.raw.read(
            self.gpkg_path,
            layer="parcels",
            read_geometry=True,
            columns=self.pyogrio_parcel_cols,
            bbox=bbox,
            where=self.pyogrio_parcel_where,
        )
        if not self.has_chanote_fields:
            return [bytes(item) for item in geoms if item is not None], []
        out_fields = list(meta["fields"])
        pt_idx = out_fields.index("PARCEL_TYPE")
        ln_idx = out_fields.index("LAND_NO")
        for geom, pt_val, ln_val in zip(geoms, field_data[pt_idx], field_data[ln_idx]):
            if geom is None:
                continue
            pt = parse_parcel_type(pt_val)
            if pt == 1 and parse_land_no(ln_val) > 0:
                chanote_wkbs.append(bytes(geom))
            elif pt in (7, 13):
                public_wkbs.append(bytes(geom))
        return chanote_wkbs, public_wkbs

    def _count_near_wkb(self, wkbs, region_ll):
        if not wkbs:
            return 0
        if hasattr(shapely, "from_wkb"):
            geoms_ll = shapely.from_wkb(wkbs, on_invalid="ignore")
            keep_mask = shapely.intersects(region_ll, geoms_ll)
            return int(sum(1 for g, keep in zip(geoms_ll, keep_mask) if keep and g is not None))
        return sum(1 for g in (wkb.loads(w) for w in wkbs) if region_ll.intersects(g))

    def analyse_unit(self, unit_id):
        unit = self.db.execute(
            "SELECT id,code,name,geometry,geometry_version FROM units WHERE id=?", (unit_id,)
        ).fetchone()
        if unit is None:
            raise ValueError("ไม่พบหน่วยถนน")

        road_ll, road_source = self.read_road(unit)
        lon, lat = road_ll.representative_point().coords[0]
        zone = int((lon + 180) // 6) + 1
        epsg = 32600 + zone if lat >= 0 else 32700 + zone
        to_m, to_ll = self._get_transforms(epsg)
        road = self._project_geoms_vectorized([road_ll], to_m)[0]
        if not road.is_valid or road.is_empty:
            raise ValueError("แนวเขตหน่วยถนนไม่สมบูรณ์ ต้องตรวจ GIS ก่อน")

        minx, miny, maxx, maxy = road_ll.bounds
        pad = .0008
        raw_wkbs, public_wkbs = self.read_land_parcel_wkbs((minx - pad, miny - pad, maxx + pad, maxy + pad))
        road_ll_near = road_ll.boundary.buffer(.00035)
        shapely.prepare(road_ll_near)
        public_count = self._count_near_wkb(public_wkbs, road_ll_near)
        land_parcels = []
        if raw_wkbs:
            # Pre-filter in WGS84 before projecting vertices to UTM; diagonal highways carry thousands of off-road parcels in bbox.
            if hasattr(shapely, "from_wkb"):
                geoms_ll = shapely.from_wkb(raw_wkbs, on_invalid="ignore")
                keep_mask = shapely.intersects(road_ll_near, geoms_ll)
                filtered_ll = [g for g, keep in zip(geoms_ll, keep_mask) if keep and g is not None]
            else:
                filtered_ll = [g for g in (wkb.loads(w) for w in raw_wkbs) if road_ll_near.intersects(g)]
            if filtered_ll:
                near_road = road.boundary.buffer(25)
                shapely.prepare(near_road)
                projected = self._project_geoms_vectorized(filtered_ll, to_m)
                if hasattr(shapely, "is_valid"):
                    ok_mask = (~shapely.is_empty(projected)) & shapely.is_valid(projected) & shapely.intersects(near_road, projected)
                    land_parcels = [g for g, ok in zip(projected, ok_mask) if ok]
                else:
                    land_parcels = [c for c in projected if not c.is_empty and c.is_valid and near_road.intersects(c)]

        if not land_parcels:
            return {
                "unitId": unit_id,
                "code": unit["code"],
                "name": unit["name"],
                "geometryVersion": unit["geometry_version"],
                "status": "no_parcel_edges",
                "reason": "ไม่พบรูปแปลงโฉนด (PARCEL_TYPE=1, LAND_NO>0) ใกล้แนวถนน" if self.has_chanote_fields else "ไม่พบขอบรูปแปลงใกล้หน่วยถนน",
                "roadSource": road_source,
                "chanoteFiltered": self.has_chanote_fields,
                "samples": [],
                "parcelCount": 0,
                "publicParcelCount": public_count,
            }

        shapely.prepare(road)
        tree = STRtree(land_parcels)
        samples = []
        total_boundary = road.boundary.length
        step = max(15, total_boundary / 350)
        for polygon in polygons_of(road):
            ring = polygon.exterior
            position = step / 2
            raw_cross = []
            while position < ring.length and len(raw_cross) < 350:
                p = ring.interpolate(position)
                p0 = ring.interpolate(max(0, position - 2))
                p1 = ring.interpolate(min(ring.length, position + 2))
                tx, ty = p1.x - p0.x, p1.y - p0.y
                norm = math.hypot(tx, ty)
                position += step
                if norm < .1:
                    continue
                tx, ty = tx / norm, ty / norm
                nx, ny = -ty, tx
                probe = Point(p.x + nx, p.y + ny)
                if not road.covers(probe):
                    nx, ny = -nx, -ny
                    probe = Point(p.x + nx, p.y + ny)
                    if not road.covers(probe):
                        continue
                ray = LineString([(p.x - nx * 2, p.y - ny * 2), (p.x + nx * 150, p.y + ny * 150)])
                inside = [part for part in line_parts(ray.intersection(road))
                          if part.distance(probe) < .5]
                if not inside:
                    continue
                green_width = max(part.length for part in inside)
                if not 1 <= green_width <= 100:
                    continue
                raw_cross.append((p, nx, ny, green_width))
            if not raw_cross:
                continue
            med_gw = median(item[3] for item in raw_cross)
            for p, nx, ny, green_width in raw_cross:
                if len(samples) >= 350:
                    break
                # Skip lengthwise rays near road end-caps that shoot down the street rather than across it.
                if green_width > max(med_gw * 2.2, med_gw + 10):
                    continue
                cross = LineString([(p.x - nx * 25, p.y - ny * 25),
                                    (p.x + nx * (green_width + 25), p.y + ny * (green_width + 25))])
                ivs = []
                for index in tree.query(cross):
                    ivs.extend(intervals_from_geom(land_parcels[int(index)].intersection(cross), p, nx, ny))
                merged = merge_intervals(ivs)
                gaps = []
                max_w = min(80, max(25, green_width * 3))
                for (_, a), (b, _) in zip(merged, merged[1:]):
                    width = b - a
                    if not (1 <= width <= max_w):
                        continue
                    overlap = min(b, green_width) - max(a, 0)
                    shift = max(abs(a), abs(b - green_width))
                    if overlap > 0 or shift <= 15:
                        gaps.append((a, b, width, shift, overlap))
                best = max(gaps, key=lambda g: (g[4], -g[3]), default=None)
                p_ll = [float(v) for v in to_ll(p.x, p.y)]
                if best and best[3] <= 25:
                    a, b, width, shift, _ = best
                    quality = "matched" if shift <= 15 else "review"
                    q0_ll = [float(v) for v in to_ll(p.x + nx * a, p.y + ny * a)]
                    q1_ll = [float(v) for v in to_ll(p.x + nx * b, p.y + ny * b)]
                    samples.append({
                        "point": p_ll,
                        "widthM": round(width, 2),
                        "greenWidthM": round(green_width, 2),
                        "quality": quality,
                        "line": [q0_ll, q1_ll]
                    })
                else:
                    samples.append({
                        "point": p_ll,
                        "greenWidthM": round(green_width, 2),
                        "quality": "unmatched"
                    })

        valid = [s["widthM"] for s in samples if s.get("widthM") is not None]
        strong = sorted(s["widthM"] for s in samples if s.get("quality") == "matched")
        candidate = round(median(strong), 2) if strong else None
        spread = (strong[int(.75 * (len(strong) - 1))] - strong[int(.25 * (len(strong) - 1))]) if len(strong) >= 4 else None
        coverage = len(strong) / len(samples) if samples else 0
        sufficient = (len(strong) >= 10 and coverage >= .5 and spread is not None
                      and spread <= max(4, candidate * .3))
        status = "estimate_review" if sufficient else "insufficient_evidence"
        estimate = candidate if sufficient else None
        return {
            "unitId": unit_id,
            "code": unit["code"],
            "name": unit["name"],
            "geometryVersion": unit["geometry_version"],
            "status": status,
            "estimateM": estimate,
            "candidateM": candidate,
            "minM": round(min(strong), 2) if strong else None,
            "maxM": round(max(strong), 2) if strong else None,
            "matchedCount": len(strong),
            "reviewCount": len(valid) - len(strong),
            "sampleCount": len(samples),
            "coverage": round(coverage, 3),
            "spreadM": round(spread, 2) if spread is not None else None,
            "parcelCount": len(land_parcels),
            "publicParcelCount": public_count,
            "roadSource": road_source,
            "chanoteFiltered": self.has_chanote_fields,
            "method": METHOD_NAME,
            "metricCrs": f"EPSG:{epsg}",
            "samples": samples,
        }


def analyse(db_path, gpkg_path, unit_id):
    with ParcelWidthContext(db_path, gpkg_path, preload_roads=False) as ctx:
        return ctx.analyse_unit(unit_id)


def run_batch(db_path, gpkg_path):
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    with ParcelWidthContext(db_path, gpkg_path, preload_roads=True) as ctx:
        for raw_line in sys.stdin:
            unit_id = raw_line.strip()
            if not unit_id:
                continue
            try:
                payload = ctx.analyse_unit(unit_id)
            except Exception as error:
                payload = {"unitId": unit_id, "error": str(error)}
            print(json.dumps(payload, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        if len(sys.argv) >= 4 and sys.argv[1] == "--batch":
            run_batch(sys.argv[2], sys.argv[3])
        else:
            print(json.dumps(analyse(*sys.argv[1:4]), ensure_ascii=False))
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        sys.exit(1)
