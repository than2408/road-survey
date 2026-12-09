"""Python fallback for inspecting and converting File Geodatabase (.gdb) without QGIS CLI."""
import json
import os
import re
import sys

import pyogrio
import pyogrio.raw
import pyproj
import shapely
from shapely import wkb
from shapely.geometry import mapping
from shapely.ops import transform

try:
    import numpy as np
except ImportError:
    np = None

ROAD_RE = re.compile(r"^ROAD_\d+$", re.I)
PARCEL_RE = re.compile(r"^PARCEL_\d+_\d+$", re.I)
BLOCK_RE = re.compile(r"^BLOCK_FIX_\d+$", re.I)
BRANCH_RE = re.compile(r"^(BRANCH_CODE|BRANCH_COD)$", re.I)


def ensure_utf8_stdio():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")


def find_branch_field(fields):
    for name in fields:
        if BRANCH_RE.match(str(name)):
            return str(name)
    return None


def inspect_gdb(path):
    raw_layers = pyogrio.list_layers(path)
    layers = []
    driver = None
    for index, (name, geom_type) in enumerate(raw_layers):
        name = str(name)
        geom_type = str(geom_type or "")
        matches = (ROAD_RE.match(name) or PARCEL_RE.match(name) or BLOCK_RE.match(name)) and "Polygon" in geom_type
        if index > 0 and not matches:
            continue
        info = pyogrio.read_info(path, layer=name)
        if driver is None:
            driver = info.get("driver")
        if not matches:
            continue
        fields = [str(f) for f in info.get("fields", [])]
        layers.append({
            "name": name,
            "kind": "road" if ROAD_RE.match(name) else "block_fix" if BLOCK_RE.match(name) else "parcels",
            "branchField": find_branch_field(fields),
            "count": int(info["features"]) if info.get("features") is not None else None,
            "hasCrs": bool(info.get("crs")),
            "geometryType": geom_type,
        })
    if driver not in ("OpenFileGDB", "FileGDB"):
        raise ValueError("ไฟล์ที่เลือกไม่ใช่ File Geodatabase")
    return {"path": path, "layers": layers}


def _safe_field(name):
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", str(name or "")):
        raise ValueError(f"ชื่อฟิลด์ไม่ปลอดภัย: {name}")
    return str(name)


def branch_codes(path, layer_name, field_name):
    safe_col = _safe_field(field_name)
    escaped = layer_name.replace('"', '""')
    sql = f'SELECT DISTINCT "{safe_col}" FROM "{escaped}"'
    _, _, _, field_data = pyogrio.raw.read(path, sql=sql, sql_dialect="OGRSQL", read_geometry=False)
    values = set()
    if field_data:
        for item in field_data[0]:
            if item is None:
                continue
            text = str(item).strip()
            if text and text.lower() != "nan":
                values.add(text)
    return sorted(values)


def normalize_thai_crs(src_crs):
    """Apply Thailand official Indian 1975 -> WGS84 shift (+towgs84=209,818,290) for Zone 47/48."""
    text = str(src_crs or "")
    if re.search(r"24047", text) or (re.search(r"Indian[ _]1975", text, re.I) and re.search(r"zone[ _]*47|(?:natural origin|central_meridian)\",\s*99\b", text, re.I)):
        return "+proj=utm +zone=47 +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs"
    if re.search(r"24048", text) or (re.search(r"Indian[ _]1975", text, re.I) and re.search(r"zone[ _]*48|(?:natural origin|central_meridian)\",\s*105\b", text, re.I)):
        return "+proj=utm +zone=48 +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs"
    return src_crs


def convert_gdb(path, road_layer, road_field, parcel_layer, parcel_field, code, target, block_layer="", block_field=""):
    counts = {"road": 0, "parcels": 0}
    road_specs = [(l.strip(), f.strip()) for l, f in zip(road_layer.split(","), road_field.split(",")) if l.strip()]
    parcel_specs = [(l.strip(), f.strip()) for l, f in zip(parcel_layer.split(","), parcel_field.split(",")) if l.strip()]
    block_specs = [(l.strip(), f.strip()) for l, f in zip(block_layer.split(","), block_field.split(",")) if l.strip()]
    file_created = False
    for out_name, specs in (("road", road_specs), ("parcels", parcel_specs), ("block_fix", block_specs)):
        if specs:
            counts.setdefault(out_name, 0)
        layer_created = False
        for src_layer, field in specs:
            safe_col = _safe_field(field)
            info = pyogrio.read_info(path, layer=src_layer)
            field_names = list(info.get("fields", []))
            dtypes = list(info.get("dtypes", []))
            is_numeric = False
            if safe_col in field_names:
                dt = str(dtypes[field_names.index(safe_col)]).lower()
                is_numeric = any(k in dt for k in ("int", "float", "double"))
            if is_numeric and re.match(r"^\d+$", str(code)):
                where = f'"{safe_col}" = {code}'
            else:
                escaped_code = str(code).replace("'", "''")
                where = f'"{safe_col}" = \'{escaped_code}\''
            meta, _, geoms, fields = pyogrio.raw.read(path, layer=src_layer, where=where)
            if not len(geoms) and (out_name != "block_fix" or layer_created):
                continue
            src_crs = meta.get("crs")
            if not src_crs:
                raise ValueError("ชั้นข้อมูลไม่มี CRS ที่ตรวจสอบได้")
            effective_crs = normalize_thai_crs(src_crs)
            to_ll = pyproj.Transformer.from_crs(effective_crs, "EPSG:4326", always_xy=True).transform
            def _repair_poly(g):
                if g is None or g.is_empty:
                    return g
                if not g.is_valid:
                    g = shapely.make_valid(g)
                    if g.geom_type == "GeometryCollection":
                        polys = []
                        for part in g.geoms:
                            if part.geom_type == "Polygon" and not part.is_empty:
                                polys.append(part)
                            elif part.geom_type == "MultiPolygon":
                                polys.extend(p for p in part.geoms if not p.is_empty)
                        if len(polys) == 1:
                            g = polys[0]
                        elif len(polys) > 1:
                            from shapely.geometry import MultiPolygon
                            g = MultiPolygon(polys)
                return g
            if np is not None and hasattr(shapely, "from_wkb") and hasattr(shapely, "transform"):
                parsed = shapely.from_wkb([bytes(g) if g is not None else None for g in geoms])
                transformed = shapely.transform(parsed, lambda xy: np.column_stack(to_ll(xy[:, 0], xy[:, 1])))
                geoms_4326 = [shapely.to_wkb(_repair_poly(item)) if item is not None else None for item in transformed]
            else:
                geoms_4326 = [
                    wkb.dumps(_repair_poly(transform(to_ll, wkb.loads(bytes(g))))) if g is not None else None
                    for g in geoms
                ]
            counts[out_name] += len(geoms_4326)
            pyogrio.raw.write(
                target,
                geoms_4326,
                fields,
                meta["fields"],
                crs="EPSG:4326",
                geometry_type=meta.get("geometry_type") or "MultiPolygon",
                layer=out_name,
                driver="GPKG",
                append=file_created,
                layer_options={"SPATIAL_INDEX": "YES"} if not layer_created else None,
            )
            file_created = True
            layer_created = True
    if not counts.get("road") or not counts.get("parcels"):
        raise ValueError("ผลแปลงไม่มีถนนหรือรูปแปลงสำหรับ BRANCH_CODE นี้")
    return {"counts": counts, "bytes": os.path.getsize(target)}


def read_road(path, target):
    meta, _, geoms, field_data = pyogrio.raw.read(path, layer="road")
    names = [str(name) for name in meta["fields"]]
    features = []
    for index, geom in enumerate(geoms):
        properties = {name: values[index] for name, values in zip(names, field_data)}
        features.append({"type": "Feature", "properties": properties,
                         "geometry": mapping(wkb.loads(bytes(geom))) if geom is not None else None})
    with open(target, "w", encoding="utf-8") as output:
        json.dump({"type": "FeatureCollection", "features": features}, output,
                  ensure_ascii=False, default=str)
    return {"count": len(features)}


def inspect_grid_gdb(path):
    raw_layers = pyogrio.list_layers(path)
    layers = []
    driver = None
    for name, geom_type in raw_layers:
        name = str(name)
        geom_type = str(geom_type or "")
        info = pyogrio.read_info(path, layer=name)
        if driver is None:
            driver = info.get("driver")
        if "Polygon" not in geom_type:
            continue
        fields = [str(f) for f in info.get("fields", [])]
        has_utmmap3 = any(f.upper() == "UTMMAP3" for f in fields)
        recommended = bool(re.search(r"4000", name, re.I) and has_utmmap3)
        layers.append({
            "name": name,
            "count": int(info["features"]) if info.get("features") is not None else None,
            "hasCrs": bool(info.get("crs")),
            "crs": str(info.get("crs") or ""),
            "hasUtmmap3": has_utmmap3,
            "recommended": recommended,
            "geometryType": geom_type,
        })
    if driver not in ("OpenFileGDB", "FileGDB"):
        raise ValueError("ไฟล์ที่เลือกไม่ใช่ File Geodatabase")
    layers.sort(key=lambda x: (0 if x["recommended"] else (1 if x["hasUtmmap3"] else 2), x["name"]))
    return {"path": path, "layers": layers}


def extract_grid_gdb(path, layer_name, out_json, gpkg_target=""):
    available = {str(n) for n, _ in pyogrio.list_layers(path)}
    if layer_name == "__ALL_4000__":
        inspected = inspect_grid_gdb(path)
        target_layers = [l["name"] for l in inspected["layers"] if l["recommended"]]
        if not target_layers:
            raise ValueError("ไม่พบชั้นระวาง 1:4000 ใน GDB")
    else:
        target_layers = [s.strip() for s in str(layer_name).split(",") if s.strip()]
        for ln in target_layers:
            if ln not in available:
                raise ValueError(f"ไม่พบชั้นข้อมูล {ln} ใน GDB")

    target_geoms = []
    filtered_by_gpkg = False
    if gpkg_target and os.path.exists(gpkg_target):
        avail_gpkg_layers = {str(n) for n, _ in pyogrio.list_layers(gpkg_target)}
        for ref_layer in ("road", "parcels"):
            if ref_layer not in avail_gpkg_layers:
                continue
            _, _, ref_wkbs, _ = pyogrio.raw.read(gpkg_target, layer=ref_layer, columns=[])
            if np is not None and hasattr(shapely, "from_wkb"):
                arr = shapely.from_wkb([bytes(g) if g is not None else None for g in ref_wkbs])
                target_geoms.extend([g for g in arr if g is not None and not g.is_empty])
            else:
                target_geoms.extend([wkb.loads(bytes(g)) for g in ref_wkbs if g is not None])
        if target_geoms:
            filtered_by_gpkg = True

    def round_coords(obj):
        if isinstance(obj, (list, tuple)):
            if len(obj) >= 2 and isinstance(obj[0], (int, float)) and isinstance(obj[1], (int, float)):
                return [round(float(obj[0]), 6), round(float(obj[1]), 6)]
            return [round_coords(c) for c in obj]
        return obj

    total_in_gdb = 0
    records = []
    all_geoms_4326 = []
    src_crs_list = []
    for ln in target_layers:
        meta, _, geoms, field_data = pyogrio.raw.read(path, layer=ln)
        src_crs = meta.get("crs")
        if not src_crs:
            raise ValueError(f"ชั้นข้อมูลระวาง {ln} ไม่มี CRS ที่ตรวจสอบได้")
        src_crs_str = str(src_crs)
        if src_crs_str not in src_crs_list:
            src_crs_list.append(src_crs_str)
        effective_crs = normalize_thai_crs(src_crs)
        to_ll = pyproj.Transformer.from_crs(effective_crs, "EPSG:4326", always_xy=True).transform
        if np is not None and hasattr(shapely, "from_wkb") and hasattr(shapely, "transform"):
            parsed = shapely.from_wkb([bytes(g) if g is not None else None for g in geoms])
            transformed = shapely.transform(parsed, lambda xy: np.column_stack(to_ll(xy[:, 0], xy[:, 1])))
            geoms_4326 = [shapely.to_wkb(item) if item is not None else None for item in transformed]
            shapes = list(transformed)
        else:
            shapes = [transform(to_ll, wkb.loads(bytes(g))) if g is not None else None for g in geoms]
            geoms_4326 = [wkb.dumps(s) if s is not None else None for s in shapes]

        total_in_gdb += len(shapes)
        keep_indices = None
        if target_geoms and shapes:
            from shapely import STRtree
            valid_idx = [idx for idx, s in enumerate(shapes) if s is not None and not s.is_empty]
            valid_shapes = [shapes[idx] for idx in valid_idx]
            if valid_shapes:
                tree = STRtree(valid_shapes)
                hit_pairs = tree.query(target_geoms, predicate="intersects")
                if hasattr(hit_pairs, "ndim") and hit_pairs.ndim == 2:
                    hit_tree_indices = set(int(x) for x in hit_pairs[1])
                else:
                    hit_tree_indices = set(int(x) for x in hit_pairs)
                keep_indices = sorted(valid_idx[ti] for ti in hit_tree_indices)
            else:
                keep_indices = []

        if keep_indices is not None:
            shapes = [shapes[i] for i in keep_indices]
            geoms_4326 = [geoms_4326[i] for i in keep_indices]
            field_data = [col[keep_indices] if hasattr(col, "dtype") else [col[i] for i in keep_indices] for col in field_data]

        names = [str(n) for n in meta["fields"]]
        upper_map = {n.upper(): idx for idx, n in enumerate(names)}

        def get_val(idx, *keys):
            for k in keys:
                fi = upper_map.get(k)
                if fi is not None:
                    v = field_data[fi][idx]
                    if v is not None:
                        s = str(v).strip()
                        if s and s.lower() != "nan":
                            return s
            return ""

        for i, shp in enumerate(shapes):
            if shp is None or shp.is_empty:
                continue
            minx, miny, maxx, maxy = shp.bounds
            geom_obj = mapping(shp)
            geom_clean = {"type": geom_obj["type"], "coordinates": round_coords(geom_obj["coordinates"])}
            records.append({
                "utmmap3": get_val(i, "UTMMAP3", "SHEET_NO", "MAPSHEET"),
                "utmmap1": get_val(i, "UTMMAP1"),
                "utmmap2": get_val(i, "UTMMAP2", "UTMMAPII"),
                "utmmap": get_val(i, "UTMMAP"),
                "utmscale": get_val(i, "UTMSCALE") or "4000",
                "minLat": round(float(miny), 6),
                "minLng": round(float(minx), 6),
                "maxLat": round(float(maxy), 6),
                "maxLng": round(float(maxx), 6),
                "centerLat": round(float((miny + maxy) / 2.0), 6),
                "centerLng": round(float((minx + maxx) / 2.0), 6),
                "geometry": geom_clean,
                "srcLayer": ln,
                "srcCrs": src_crs_str,
            })
            all_geoms_4326.append(geoms_4326[i])

    if gpkg_target and os.path.exists(gpkg_target):
        import sqlite3
        conn = sqlite3.connect(gpkg_target)
        try:
            existing_tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if "utm_grid_4000" in existing_tables:
                for trig in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='utm_grid_4000'").fetchall():
                    conn.execute(f'DROP TRIGGER IF EXISTS "{trig[0]}"')
                conn.execute('DROP TABLE IF EXISTS "rtree_utm_grid_4000_geom"')
                conn.execute('DROP TABLE IF EXISTS "rtree_utm_grid_4000_geom_node"')
                conn.execute('DROP TABLE IF EXISTS "rtree_utm_grid_4000_geom_parent"')
                conn.execute('DROP TABLE IF EXISTS "rtree_utm_grid_4000_geom_rowid"')
                conn.execute('DROP TABLE IF EXISTS "utm_grid_4000"')
                for meta_tbl in ("gpkg_geometry_columns", "gpkg_contents", "gpkg_extensions", "gpkg_ogr_contents"):
                    if meta_tbl in existing_tables:
                        conn.execute(f'DELETE FROM "{meta_tbl}" WHERE table_name=?', ("utm_grid_4000",))
                conn.commit()
        finally:
            conn.close()
        if all_geoms_4326:
            canon_fields = ["UTMMAP1", "UTMMAP2", "UTMMAP3", "UTMMAP", "UTMSCALE", "SRC_LAYER", "SRC_CRS"]
            canon_data = [
                np.array([r["utmmap1"] for r in records], dtype=object),
                np.array([r["utmmap2"] for r in records], dtype=object),
                np.array([r["utmmap3"] for r in records], dtype=object),
                np.array([r["utmmap"] for r in records], dtype=object),
                np.array([r["utmscale"] for r in records], dtype=object),
                np.array([r["srcLayer"] for r in records], dtype=object),
                np.array([r["srcCrs"] for r in records], dtype=object),
            ]
            pyogrio.raw.write(
                gpkg_target,
                all_geoms_4326,
                canon_data,
                canon_fields,
                crs="EPSG:4326",
                geometry_type="MultiPolygon",
                layer="utm_grid_4000",
                driver="GPKG",
                append=True,
                layer_options={"SPATIAL_INDEX": "YES"},
            )

    layer_label = "+".join(target_layers)
    crs_label = "+".join(src_crs_list)
    with open(out_json, "w", encoding="utf-8") as output:
        json.dump({"layer": layer_label, "srcCrs": crs_label,
                   "totalInGdb": total_in_gdb, "filteredByGpkg": filtered_by_gpkg,
                   "count": len(records), "addedToGpkg": bool(gpkg_target and os.path.exists(gpkg_target) and all_geoms_4326),
                   "records": records}, output, ensure_ascii=False)
    return {"layer": layer_label, "srcCrs": crs_label, "totalInGdb": total_in_gdb,
            "filteredByGpkg": filtered_by_gpkg, "count": len(records),
            "addedToGpkg": bool(gpkg_target and os.path.exists(gpkg_target) and all_geoms_4326)}


if __name__ == "__main__":
    ensure_utf8_stdio()
    try:
        action = sys.argv[1]
        if action == "inspect":
            result = inspect_gdb(sys.argv[2])
        elif action == "inspect-grid":
            result = inspect_grid_gdb(sys.argv[2])
        elif action == "extract-grid":
            result = extract_grid_gdb(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] if len(sys.argv) > 5 else "")
        elif action == "branches":
            result = {"codes": branch_codes(sys.argv[2], sys.argv[3], sys.argv[4])}
        elif action == "convert":
            result = convert_gdb(*sys.argv[2:])
        elif action == "read-road":
            result = read_road(sys.argv[2], sys.argv[3])
        else:
            raise ValueError(f"Unknown action: {action}")
        print(json.dumps(result, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        sys.exit(1)
