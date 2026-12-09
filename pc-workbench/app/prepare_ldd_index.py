"""Make a line-delimited, WGS84 index from an LDD land-use Shapefile.

This is deliberately a read-only conversion.  Each output line contains the
source feature, its bounding box and GeoJSON geometry, allowing Node/SQLite to
import a large provincial layer without loading a 500 MB FeatureCollection at
once.
"""
import json
import os
import re
import sys
from math import atan2, cos, degrees, radians, sin, sqrt, tan
from osgeo import gdal, ogr

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

if len(sys.argv) != 3:
    raise SystemExit("usage: prepare_ldd_index.py input.shp output.ndjson")

source, target = sys.argv[1:]
# The .dbf shipped by LDD is already decoded correctly by the ArcGIS GDAL
# runtime.  Do not force a code page here: forcing CP874 turns Thai UTF-8 text
# into mojibake on this workstation.
gdal.SetConfigOption("SHAPE_ENCODING", "")
dataset = ogr.Open(source, 0)
if dataset is None:
    raise RuntimeError("cannot open shapefile")
layer = dataset.GetLayer(0)
definition = layer.GetLayerDefn()
names = [definition.GetFieldDefn(i).GetName() for i in range(definition.GetFieldCount())]

src_srs = layer.GetSpatialRef()
if src_srs is None:
    raise RuntimeError("shapefile is missing .prj / spatial reference")
src_wkt = src_srs.ExportToWkt() or ""

# Prefer pyproj with Thailand official Indian 1975 -> WGS84 datum shift when available.
_pyproj_transform = None
try:
    import pyproj
    eff_crs = src_wkt
    if re.search(r"24047", src_wkt) or (re.search(r"Indian[ _]1975", src_wkt, re.I) and re.search(r"zone[ _]*47|central_meridian[^\d]*99\b", src_wkt, re.I)):
        eff_crs = "+proj=utm +zone=47 +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs"
    elif re.search(r"24048", src_wkt) or (re.search(r"Indian[ _]1975", src_wkt, re.I) and re.search(r"zone[ _]*48|central_meridian[^\d]*105\b", src_wkt, re.I)):
        eff_crs = "+proj=utm +zone=48 +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs"
    _t = pyproj.Transformer.from_crs(eff_crs, "EPSG:4326", always_xy=True)
    _pyproj_transform = _t.transform
except Exception:
    _pyproj_transform = None

_central_meridian = 99.0 if re.search(r"zone[ _]*47|32647|24047|central_meridian[^\d]*99\b", src_wkt, re.I) else 105.0

def utm_to_wgs84(x, y):
    if _pyproj_transform is not None:
        lon, lat = _pyproj_transform(x, y)
        return [lon, lat]
    a, ecc_sq, k0 = 6378137.0, 0.00669438, 0.9996
    ecc_prime_sq = ecc_sq / (1 - ecc_sq)
    e1 = (1 - sqrt(1 - ecc_sq)) / (1 + sqrt(1 - ecc_sq))
    m = y / k0
    mu = m / (a * (1 - ecc_sq / 4 - 3 * ecc_sq ** 2 / 64 - 5 * ecc_sq ** 3 / 256))
    phi1 = (mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * sin(2 * mu)
            + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * sin(4 * mu)
            + (151 * e1 ** 3 / 96) * sin(6 * mu))
    n1 = a / sqrt(1 - ecc_sq * sin(phi1) ** 2)
    t1 = tan(phi1) ** 2
    c1 = ecc_prime_sq * cos(phi1) ** 2
    r1 = a * (1 - ecc_sq) / (1 - ecc_sq * sin(phi1) ** 2) ** 1.5
    d = (x - 500000.0) / (n1 * k0)
    lat = phi1 - (n1 * tan(phi1) / r1) * (d ** 2 / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * ecc_prime_sq) * d ** 4 / 24 + (61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * ecc_prime_sq - 3 * c1 ** 2) * d ** 6 / 720)
    lon = radians(_central_meridian) + (d - (1 + 2 * t1 + c1) * d ** 3 / 6 + (5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * ecc_prime_sq + 24 * t1 ** 2) * d ** 5 / 120) / cos(phi1)
    return [degrees(lon), degrees(lat)]

def transform_coordinates(value):
    if isinstance(value, list) and value and isinstance(value[0], (int, float)):
        return utm_to_wgs84(value[0], value[1])
    return [transform_coordinates(item) for item in value]

with open(target, "w", encoding="utf-8") as output:
    for feature in layer:
        geometry = feature.GetGeometryRef()
        if geometry is None or geometry.IsEmpty():
            continue
        geometry = json.loads(geometry.ExportToJson())
        if "coordinates" not in geometry:
            continue
        geometry["coordinates"] = transform_coordinates(geometry["coordinates"])
        # GeoJSON is [longitude,latitude].  Bounding boxes are calculated from
        # the converted coordinates rather than the projected source geometry.
        def points(value):
            if isinstance(value, list) and value and isinstance(value[0], (int, float)):
                yield value
            elif isinstance(value, list):
                for item in value:
                    yield from points(item)
        all_points = list(points(geometry["coordinates"]))
        if not all_points:
            continue
        west, east = min(p[0] for p in all_points), max(p[0] for p in all_points)
        south, north = min(p[1] for p in all_points), max(p[1] for p in all_points)
        properties = {name: feature.GetField(i) for i, name in enumerate(names)}
        row = {
            "source_id": feature.GetFID(),
            "min_lng": west, "min_lat": south, "max_lng": east, "max_lat": north,
            "properties": properties,
            "geometry": geometry,
        }
        output.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")

dataset = None
print(target)
