"""Read-only, metric comparison of live unit shapes against canonical road.geojson."""

import json
import sqlite3
import sys
from pathlib import Path

from pyproj import Transformer
from shapely.geometry import shape
from shapely.ops import transform


HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent.parent / "shp" / "road.geojson"
DATABASE = HERE / "data" / "road-data.sqlite"
_projectors = {}


def project_for(geom):
    lon = geom.centroid.x if not geom.is_empty else 102.0
    epsg = 32600 + int((lon + 180) // 6) + 1
    if epsg not in _projectors:
        _projectors[epsg] = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg}", always_xy=True).transform
    return _projectors[epsg]

features = json.loads(SOURCE.read_text(encoding="utf-8"))["features"]
with sqlite3.connect(f"file:{DATABASE.as_posix()}?mode=ro", uri=True) as db:
    stored = {str(unit_id): shape(json.loads(geometry)) for unit_id, geometry in
              db.execute("SELECT id, geometry FROM units")}

missing = []
results = []
invalid_source = []
invalid_current = []
for index, feature in enumerate(features, 1):
    unit_id = str(feature["properties"]["STREET_RN"])
    if unit_id not in stored:
        missing.append(unit_id)
        continue
    raw_source = shape(feature["geometry"])
    project = project_for(raw_source)
    source = transform(project, raw_source)
    current = transform(project, stored[unit_id])
    if not source.is_valid:
        invalid_source.append(unit_id)
    if not current.is_valid:
        invalid_current.append(unit_id)
    distance = source.simplify(0.5, preserve_topology=False).hausdorff_distance(
        current.simplify(0.5, preserve_topology=False))
    area = max(source.area, current.area)
    difference = abs(source.area - current.area) / area if area else 0
    results.append((unit_id, distance, difference))
    if index % 100 == 0:
        print(f"compared {index}/{len(features)}", file=sys.stderr, flush=True)

distances = sorted(result[1] for result in results)
large = sorted((r for r in results if r[1] > 5 or r[2] > 0.01),
               key=lambda r: r[1], reverse=True)
print(json.dumps({
    "source_count": len(features), "compared": len(results), "missing": missing,
    "invalid_source_count": len(invalid_source), "invalid_current_count": len(invalid_current),
    "hausdorff_max_m": max(distances, default=0),
    "hausdorff_p99_m": distances[int((len(distances) - 1) * 0.99)] if distances else 0,
    "over_5m_or_1pct_area": large[:20], "flagged_count": len(large)
}, ensure_ascii=False, indent=2))
if missing or large:
    raise SystemExit(1)
