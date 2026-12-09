"""A clean 10 m corridor should be measurable; test with QGIS Python."""
import importlib.util
import json
import sqlite3
import tempfile
from pathlib import Path

from osgeo import ogr, osr
from pyproj import Transformer
from shapely.geometry import Polygon, mapping
from shapely.ops import transform

spec = importlib.util.spec_from_file_location("parcel_width", Path(__file__).with_name("parcel-width.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

to_ll = Transformer.from_crs(32648, 4326, always_xy=True).transform
base_x, base_y = 500000, 1700000


def polygon(x0, y0, x1, y1):
    return transform(to_ll, Polygon([(base_x+x0, base_y+y0), (base_x+x1, base_y+y0),
                                     (base_x+x1, base_y+y1), (base_x+x0, base_y+y1)]))


with tempfile.TemporaryDirectory(prefix="parcel-width-test-") as tmp:
    db_path = str(Path(tmp) / "units.sqlite")
    gpkg_path = str(Path(tmp) / "parcels.gpkg")
    db = sqlite3.connect(db_path)
    db.execute("CREATE TABLE units(id TEXT,code TEXT,name TEXT,geometry TEXT,geometry_version INTEGER)")
    db.execute("INSERT INTO units VALUES(?,?,?,?,1)",
               ("test-road", "S1", "ถนนทดสอบ", json.dumps(mapping(polygon(0, 0, 200, 10)))))
    db.commit()
    db.close()
    driver = ogr.GetDriverByName("GPKG")
    dataset = driver.CreateDataSource(gpkg_path)
    crs = osr.SpatialReference()
    crs.ImportFromEPSG(4326)
    layer = dataset.CreateLayer("parcels", crs, ogr.wkbPolygon)
    for parcel in (polygon(0, -30, 200, 0), polygon(0, 10, 200, 40)):
        feature = ogr.Feature(layer.GetLayerDefn())
        feature.SetGeometry(ogr.CreateGeometryFromWkb(parcel.wkb))
        layer.CreateFeature(feature)
    feature = None
    layer = None
    dataset = None
    result = module.analyse(db_path, gpkg_path, "test-road")
    assert result["status"] == "estimate_review", result
    assert abs(result["estimateM"] - 10) < .5, result
    assert result["matchedCount"] >= 10, result
    print("parcel-width clean corridor: PASS", result["estimateM"], result["matchedCount"])

with tempfile.TemporaryDirectory(prefix="parcel-width-chanote-") as tmp:
    db_path = str(Path(tmp) / "units.sqlite")
    gpkg_path = str(Path(tmp) / "parcels_with_road.gpkg")
    db = sqlite3.connect(db_path)
    db.execute("CREATE TABLE units(id TEXT,code TEXT,name TEXT,geometry TEXT,geometry_version INTEGER)")
    # Shift SQLite road by 189m like datum mismatch; GPKG road layer is aligned with parcels.
    shifted_road = transform(to_ll, Polygon([(base_x + 189, base_y + 189), (base_x + 389, base_y + 189),
                                            (base_x + 389, base_y + 199), (base_x + 189, base_y + 199)]))
    db.execute("INSERT INTO units VALUES(?,?,?,?,1)",
               ("34009999", "S999", "ถนนทดสอบโฉนด", json.dumps(mapping(shifted_road))))
    db.commit()
    db.close()
    driver = ogr.GetDriverByName("GPKG")
    dataset = driver.CreateDataSource(gpkg_path)
    crs = osr.SpatialReference()
    crs.ImportFromEPSG(4326)
    road_lyr = dataset.CreateLayer("road", crs, ogr.wkbPolygon)
    road_lyr.CreateField(ogr.FieldDefn("STREET_RN", ogr.OFTInteger))
    rf = ogr.Feature(road_lyr.GetLayerDefn())
    rf.SetField("STREET_RN", 34009999)
    rf.SetGeometry(ogr.CreateGeometryFromWkb(polygon(0, 2, 200, 10).wkb))
    road_lyr.CreateFeature(rf)
    rf = None
    road_lyr = None

    p_lyr = dataset.CreateLayer("parcels", crs, ogr.wkbPolygon)
    p_lyr.CreateField(ogr.FieldDefn("PARCEL_TYPE", ogr.OFTInteger))
    p_lyr.CreateField(ogr.FieldDefn("LAND_NO", ogr.OFTInteger))
    for ptype, lno, geom in (
        (1, 101, polygon(0, -30, 200, 0)),     # Chanote left
        (1, 102, polygon(0, 12, 200, 42)),     # Chanote right -> 12m gap
        (13, 0, polygon(0, 0, 200, 12)),       # Public road parcel (must be excluded)
        (99, 5, polygon(0, 2, 200, 10)),       # Non-Chanote block (must be excluded)
        (1, 0, polygon(0, 2, 200, 10)),        # LAND_NO=0 (must be excluded)
    ):
        pf = ogr.Feature(p_lyr.GetLayerDefn())
        pf.SetField("PARCEL_TYPE", ptype)
        pf.SetField("LAND_NO", lno)
        pf.SetGeometry(ogr.CreateGeometryFromWkb(geom.wkb))
        p_lyr.CreateFeature(pf)
        pf = None
    p_lyr = None
    dataset = None

    result = module.analyse(db_path, gpkg_path, "34009999")
    assert result["status"] == "estimate_review", result
    assert result["roadSource"] == "gpkg_road", result
    assert result["chanoteFiltered"] is True, result
    assert result["publicParcelCount"] == 1, result
    assert abs(result["estimateM"] - 12) < .5, result
    print("parcel-width gpkg road + chanote filter: PASS", result["estimateM"], result["matchedCount"])
