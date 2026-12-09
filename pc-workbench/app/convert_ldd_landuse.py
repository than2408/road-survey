"""Convert a public LDD land-use shapefile to WGS84 GeoJSON for the local workbench.

Uses the GDAL library bundled with ArcGIS Pro.  The source Shapefile is read-only.
"""
import os
import re
import sys
from osgeo import gdal, ogr, osr

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

if len(sys.argv) != 3:
    raise SystemExit("usage: convert_ldd_landuse.py input.shp output.geojson")

source, target = sys.argv[1:]
cpg_path = os.path.splitext(source)[0] + ".cpg"
if not os.path.exists(cpg_path):
    gdal.SetConfigOption("SHAPE_ENCODING", "CP874")
else:
    gdal.SetConfigOption("SHAPE_ENCODING", "")
dataset = ogr.Open(source, 0)
if dataset is None:
    raise RuntimeError("cannot open shapefile")
input_layer = dataset.GetLayer(0)
source_srs = input_layer.GetSpatialRef()
if source_srs:
    source_srs = source_srs.Clone()
    wkt = source_srs.ExportToWkt() or ""
    if re.search(r"24047", wkt) or (re.search(r"Indian[ _]1975", wkt, re.I) and re.search(r"zone[ _]*47|central_meridian[^\d]*99\b", wkt, re.I)):
        source_srs.ImportFromProj4("+proj=utm +zone=47 +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs")
    elif re.search(r"24048", wkt) or (re.search(r"Indian[ _]1975", wkt, re.I) and re.search(r"zone[ _]*48|central_meridian[^\d]*105\b", wkt, re.I)):
        source_srs.ImportFromProj4("+proj=utm +zone=48 +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs")
    if hasattr(osr, "OAMS_TRADITIONAL_GIS_ORDER"):
        source_srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
target_srs = osr.SpatialReference()
target_srs.ImportFromEPSG(4326)
if hasattr(osr, "OAMS_TRADITIONAL_GIS_ORDER"):
    target_srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
transform = osr.CoordinateTransformation(source_srs, target_srs) if source_srs and not source_srs.IsSame(target_srs) else None
if os.path.exists(target):
    os.remove(target)
driver = ogr.GetDriverByName("GeoJSON")
output = driver.CreateDataSource(target)
output_layer = output.CreateLayer("landuse", target_srs, input_layer.GetGeomType(), options=["RFC7946=YES", "COORDINATE_PRECISION=7"])
definition = input_layer.GetLayerDefn()
for index in range(definition.GetFieldCount()):
    output_layer.CreateField(definition.GetFieldDefn(index))
out_definition = output_layer.GetLayerDefn()
for item in input_layer:
    geometry = item.GetGeometryRef()
    if geometry is None:
        continue
    geometry = geometry.Clone()
    if transform:
        geometry.Transform(transform)
    record = ogr.Feature(out_definition)
    record.SetFrom(item)
    record.SetGeometry(geometry)
    output_layer.CreateFeature(record)
    record = None
output_layer = None
output = None
dataset = None
print(target)
