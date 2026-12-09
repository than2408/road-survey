"""Read an official provincial LDD Shapefile ZIP into WGS84 feature lines."""
import json
import math
import os
import sys
import tempfile
import zipfile
from pathlib import Path

import pyogrio
from pyproj import CRS, Transformer
from shapely.geometry import mapping
from shapely.ops import transform


def main(source, target):
    with zipfile.ZipFile(source) as archive, tempfile.TemporaryDirectory(prefix="road-ldd-shp-") as folder:
        members = [item for item in archive.infolist() if not item.is_dir()]
        shapes = [item for item in members if item.filename.lower().endswith(".shp")]
        if not shapes:
            raise ValueError("ไฟล์ LDD ไม่มี Shapefile (.shp)")
        shape = max(shapes, key=lambda item: item.file_size)
        stem = Path(shape.filename).stem.lower()
        for item in members:
            path = Path(item.filename)
            if path.stem.lower() != stem or path.suffix.lower() not in {".shp", ".shx", ".dbf", ".prj", ".cpg"}:
                continue
            destination = Path(folder) / path.name
            with archive.open(item) as inp, destination.open("wb") as out:
                while chunk := inp.read(1024 * 1024):
                    out.write(chunk)
        shp = str(Path(folder) / Path(shape.filename).name)
        info = pyogrio.read_info(shp)
        crs_text = info.get("crs")
        if not crs_text:
            raise ValueError("Shapefile LDD ไม่มีข้อมูลระบบพิกัด (.prj) จึงไม่สามารถแปลงเป็น WGS84 อย่างปลอดภัย")
        crs = CRS.from_user_input(crs_text)
        crs_upper = str(crs_text).upper()
        epsg = crs.to_epsg()
        if epsg == 24047 or ("INDIAN" in crs_upper and ("47" in crs_upper or "24047" in crs_upper)):
            crs = CRS.from_proj4("+proj=utm +zone=47 +a=6377276.345 +rf=300.8017 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs")
        elif epsg == 24048 or ("INDIAN" in crs_upper and ("48" in crs_upper or "24048" in crs_upper)):
            crs = CRS.from_proj4("+proj=utm +zone=48 +a=6377276.345 +rf=300.8017 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs")
        transformer = Transformer.from_crs(crs, CRS.from_epsg(4326), always_xy=True)
        count = int(info.get("features") or 0)
        if count <= 0:
            raise ValueError("ชั้น LDD ไม่มีรูปพื้นที่")
        written = 0
        with open(target, "w", encoding="utf-8") as output:
            for offset in range(0, count, 500):
                frame = pyogrio.read_dataframe(shp, skip_features=offset, max_features=500)
                for local_index, (_, row) in enumerate(frame.iterrows()):
                    geom = row.geometry
                    if geom is None or geom.is_empty:
                        continue
                    geom = transform(transformer.transform, geom)
                    west, south, east, north = geom.bounds
                    if not (90 <= west <= 110 and 90 <= east <= 110 and 0 <= south <= 25 and 0 <= north <= 25):
                        raise ValueError("พิกัด LDD หลังแปลงอยู่นอกประเทศไทย กรุณาตรวจระบบพิกัดต้นทาง")
                    props = {}
                    for key, value in row.items():
                        if key == "geometry":
                            continue
                        if hasattr(value, "item"):
                            value = value.item()
                        if value is None or (isinstance(value, float) and not math.isfinite(value)):
                            value = None
                        props[key] = value
                    item = {"source_id": str(offset + local_index), "min_lng": west, "min_lat": south,
                            "max_lng": east, "max_lat": north, "properties": props, "geometry": mapping(geom)}
                    output.write(json.dumps(item, ensure_ascii=False, separators=(",", ":"), default=str) + "\n")
                    written += 1
        if written == 0:
            raise ValueError("ไม่พบพื้นที่ LDD ที่แปลงได้")
        print(json.dumps({"features": written, "crs": str(crs)}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main(sys.argv[1], sys.argv[2])
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
