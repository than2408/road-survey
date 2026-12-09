const radians = Math.PI / 180;
const metersPerDegree = 6371008.8 * radians;
export const rings = [500, 1000, 1500, 2000];

export function polygons(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  if (geometry?.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
    return geometry.geometries.flatMap(polygons);
  }
  return [];
}

export function bounds(geometry, padding = 0) {
  let south = Infinity, west = Infinity, north = -Infinity, east = -Infinity;
  const parts = polygons(geometry);
  if (!Array.isArray(parts) || !parts.length) throw Error('ต้องใช้ GeoJSON Polygon หรือ MultiPolygon');
  for (const polygon of parts) {
    if (!Array.isArray(polygon) || !polygon.length) throw Error('รูปหน่วยไม่มีวงขอบเขต');
    for (const ring of polygon) {
      if (!Array.isArray(ring) || ring.length < 4) throw Error('วงขอบเขตต้องมีอย่างน้อย 4 ตำแหน่ง');
      for (const point of ring) {
        const [lng, lat] = Array.isArray(point) ? point : [];
        if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 85) {
          throw Error('พิกัดต้องเป็น WGS84 ในลำดับลองจิจูด ละติจูด');
        }
        west = Math.min(west, lng);
        east = Math.max(east, lng);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
      }
      if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) throw Error('วงขอบเขต GeoJSON ต้องปิด');
    }
  }
  if (east - west > 180) throw Error('รูปขอบเขตตัดเส้นลองจิจูด 180°');
  const latPadding = padding / metersPerDegree;
  const lngPadding = latPadding / Math.cos(Math.min(89, Math.max(Math.abs(south), Math.abs(north)) + latPadding) * radians);
  return [south - latPadding, west - lngPadding, north + latPadding, east + lngPadding];
}

function onSegment(px, py, ax, ay, bx, by) {
  const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  if (Math.abs(cross) > 1e-11) return false;
  return px >= Math.min(ax, bx) - 1e-11 && px <= Math.max(ax, bx) + 1e-11 &&
         py >= Math.min(ay, by) - 1e-11 && py <= Math.max(ay, by) + 1e-11;
}

function insideRing(lng, lat, ring) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    if (onSegment(lng, lat, ax, ay, bx, by)) return true;
    if ((ay > lat) !== (by > lat) && lng < (bx - ax) * (lat - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

export function pointInUnit(lng, lat, geometry) {
  const parts = polygons(geometry);
  for (const [outer, ...holes] of parts) {
    if (insideRing(lng, lat, outer) && !holes.some(ring => insideRing(lng, lat, ring))) return true;
  }
  return false;
}

// Build a latitude-band index for a polygon so repeated point-in-polygon tests do not scan
// every vertex.  LDD parcels can carry a quarter of a million vertices, which made one
// boolean test cost ~6 ms and a neighbouring-land-use scan take nine seconds.
// An edge can only change the ray-crossing parity when it spans the point's latitude, so
// grouping edges by latitude band keeps the result identical to insideRing().
function bandIndex(ring) {
  let south = Infinity, north = -Infinity;
  for (const [, lat] of ring) {
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  const bands = Math.max(32, Math.min(1024, Math.ceil(ring.length / 256)));
  const height = (north - south) || 1e-12;
  const lists = Array.from({ length: bands }, () => []);
  for (let i = 1; i < ring.length; i++) {
    const ay = ring[i - 1][1], by = ring[i][1];
    const low = Math.min(ay, by), high = Math.max(ay, by);
    const first = Math.max(0, Math.min(bands - 1, Math.floor((low - south) / height * bands)));
    const last = Math.max(0, Math.min(bands - 1, Math.floor((high - south) / height * bands)));
    for (let band = first; band <= last; band++) lists[band].push(i);
  }
  return { ring, south, north, height, bands, lists };
}

function insideIndexed(lng, lat, index) {
  if (lat < index.south || lat > index.north) return false;
  const band = Math.max(0, Math.min(index.bands - 1, Math.floor((lat - index.south) / index.height * index.bands)));
  const ring = index.ring;
  let inside = false;
  for (const i of index.lists[band]) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    if (onSegment(lng, lat, ax, ay, bx, by)) return true;
    if ((ay > lat) !== (by > lat) && lng < (bx - ax) * (lat - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

// Returns a reusable tester for one geometry.  Same answer as pointInUnit, but each query
// only inspects the edges that can cross the queried latitude.
export function createPointInUnitTester(geometry) {
  const parts = polygons(geometry).map(([outer, ...holes]) => ({
    outer: bandIndex(outer),
    holes: holes.map(bandIndex)
  }));
  return (lng, lat) => {
    for (const part of parts) {
      if (!insideIndexed(lng, lat, part.outer)) continue;
      if (part.holes.some(index => insideIndexed(lng, lat, index))) continue;
      return true;
    }
    return false;
  };
}

export function distanceToUnit(lng, lat, geometry, { signed = false } = {}) {
  const parts = polygons(geometry);
  const xScale = metersPerDegree * Math.cos(lat * radians);
  let minimum = Infinity;
  let inside = false;
  for (const [outer, ...holes] of parts) {
    if (insideRing(lng, lat, outer) && !holes.some(ring => insideRing(lng, lat, ring))) {
      if (!signed) return 0;
      inside = true;
    }
    for (const ring of [outer, ...holes]) {
      for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
        const x = (ax - lng) * xScale, y = (ay - lat) * metersPerDegree;
        const dx = (bx - ax) * xScale, dy = (by - ay) * metersPerDegree;
        const lengthSquared = dx * dx + dy * dy;
        const fraction = lengthSquared ? Math.max(0, Math.min(1, -(x * dx + y * dy) / lengthSquared)) : 0;
        minimum = Math.min(minimum, Math.hypot(x + fraction * dx, y + fraction * dy));
      }
    }
  }
  return inside ? -minimum : minimum;
}

export function ringOf(distance) {
  const index = rings.findIndex(limit => distance <= limit);
  return index < 0 ? null : index + 1;
}

export function nearBoundaryMargin(distance, threshold = 50) {
  if (!Number.isFinite(distance) || distance < 0) return null;
  let nearestEdge = null;
  let minGap = Infinity;
  for (const edge of rings) {
    const gap = Math.abs(distance - edge);
    if (gap <= threshold && gap < minGap) {
      minGap = gap;
      nearestEdge = edge;
    }
  }
  return nearestEdge ? { boundaryM: nearestEdge, deltaM: Number((distance - nearestEdge).toFixed(2)) } : null;
}

function segmentsIntersect2D(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) => (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = ccw(cx, cy, dx, dy, ax, ay);
  const d2 = ccw(cx, cy, dx, dy, bx, by);
  const d3 = ccw(ax, ay, bx, by, cx, cy);
  const d4 = ccw(ax, ay, bx, by, dx, dy);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (Math.abs(d1) <= 1e-11 && onSegment(ax, ay, cx, cy, dx, dy)) return true;
  if (Math.abs(d2) <= 1e-11 && onSegment(bx, by, cx, cy, dx, dy)) return true;
  if (Math.abs(d3) <= 1e-11 && onSegment(cx, cy, ax, ay, bx, by)) return true;
  if (Math.abs(d4) <= 1e-11 && onSegment(dx, dy, ax, ay, bx, by)) return true;
  return false;
}

function ptSegDist2D(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segSegDist2D(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentsIntersect2D(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    ptSegDist2D(ax, ay, cx, cy, dx, dy),
    ptSegDist2D(bx, by, cx, cy, dx, dy),
    ptSegDist2D(cx, cy, ax, ay, bx, by),
    ptSegDist2D(dx, dy, ax, ay, bx, by)
  );
}

// Length of the part of segment a→b that lies inside the unit polygon, in metres.
// The polygon boundary can only be crossed where the segment meets an edge, so we
// collect those parameter values, sort them, and test the midpoint of each piece:
// the inside/outside state is constant within a piece, which makes the result exact
// for straight edges instead of dependent on a fixed sample count.
function segmentInsideLength(a, b, geometry) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return 0;
  const crossings = new Set();
  for (const poly of polygons(geometry)) {
    for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        const c = ring[i - 1], d = ring[i];
        const ex = d[0] - c[0], ey = d[1] - c[1];
        const denominator = dx * ey - dy * ex;
        if (denominator === 0) continue; // parallel or collinear: handled by the midpoint tests
        const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / denominator;
        if (t <= 0 || t >= 1) continue;
        const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / denominator;
        if (u < 0 || u > 1) continue;
        crossings.add(t);
      }
    }
  }
  const cuts = [0, ...crossings, 1].sort((left, right) => left - right);
  // Compare in projected metres so the reported length matches distanceToUnit.
  const midLat = (a[1] + b[1]) / 2;
  const scale = metersPerDegree * Math.cos(midLat * radians);
  let inside = 0;
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1], to = cuts[i];
    if (to <= from) continue;
    const t = (from + to) / 2;
    if (!pointInUnit(a[0] + t * dx, a[1] + t * dy, geometry)) continue;
    // A piece shorter than floating point noise cannot be a real crossing.
    const pieceMeters = Math.hypot((to - from) * dx * scale, (to - from) * dy * metersPerDegree);
    if (pieceMeters > 1e-9) inside += pieceMeters;
  }
  return inside;
}

export function polygonDistanceM(geomA, geomB) {
  const partsA = polygons(geomA);
  const partsB = polygons(geomB);
  if (!partsA.length || !partsB.length) return Infinity;
  const [sa, wa, na, ea] = bounds(geomA, 0);
  const [sb, wb, nb, eb] = bounds(geomB, 0);
  const refLat = (Math.min(sa, sb) + Math.max(na, nb)) / 2;
  const refLng = (Math.min(wa, wb) + Math.max(ea, eb)) / 2;
  const xScale = metersPerDegree * Math.cos(refLat * radians);
  const toXY = ([lng, lat]) => [(lng - refLng) * xScale, (lat - refLat) * metersPerDegree];

  // Check if either polygon already contains a point of the other.
  for (const part of partsA) {
    const pt = part[0]?.[0];
    if (pt && pointInUnit(pt[0], pt[1], geomB)) return 0;
  }
  for (const part of partsB) {
    const pt = part[0]?.[0];
    if (pt && pointInUnit(pt[0], pt[1], geomA)) return 0;
  }

  const edgesOf = parts => {
    const list = [];
    for (const poly of parts) {
      for (const ring of poly) {
        for (let i = 1; i < ring.length; i++) list.push([toXY(ring[i - 1]), toXY(ring[i])]);
      }
    }
    return list;
  };
  const edgesA = edgesOf(partsA);
  const edgesB = edgesOf(partsB);
  let minDist = Infinity;
  for (const [a, b] of edgesA) {
    for (const [c, d] of edgesB) {
      const dist = segSegDist2D(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
      if (dist === 0) return 0;
      if (dist < minDist) minDist = dist;
    }
  }
  return Number(minDist.toFixed(2));
}

export function lineDistanceToUnit(lineCoords, geometry) {
  if (!Array.isArray(lineCoords) || !lineCoords.length) {
    return { lineDistance: Infinity, vertexDistance: Infinity, intersects: false, insideMeters: 0, totalMeters: 0 };
  }
  const [south, west, north, east] = bounds(geometry, 0);
  const refLat = (south + north) / 2;
  const refLng = (west + east) / 2;
  const xScale = metersPerDegree * Math.cos(refLat * radians);
  const toXY = ([lng, lat]) => [(lng - refLng) * xScale, (lat - refLat) * metersPerDegree];

  let vertexDistance = Infinity;
  for (const [lng, lat] of lineCoords) {
    const d = distanceToUnit(lng, lat, geometry);
    if (d < vertexDistance) vertexDistance = d;
  }
  if (lineCoords.length === 1) {
    return {
      lineDistance: vertexDistance,
      vertexDistance,
      intersects: vertexDistance === 0,
      insideMeters: 0,
      totalMeters: 0
    };
  }

  const parts = polygons(geometry);
  const polyEdges = [];
  for (const poly of parts) {
    for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        polyEdges.push([toXY(ring[i - 1]), toXY(ring[i])]);
      }
    }
  }

  let lineDistance = vertexDistance;
  let intersects = vertexDistance === 0;
  let totalMeters = 0;
  let insideMeters = 0;

  for (let i = 1; i < lineCoords.length; i++) {
    const p1 = lineCoords[i - 1];
    const p2 = lineCoords[i];
    const [ax, ay] = toXY(p1);
    const [bx, by] = toXY(p2);
    const segLen = Math.hypot(bx - ax, by - ay);
    totalMeters += segLen;

    for (const [[cx, cy], [dx, dy]] of polyEdges) {
      const dist = segSegDist2D(ax, ay, bx, by, cx, cy, dx, dy);
      if (dist < lineDistance) lineDistance = dist;
      if (dist === 0) intersects = true;
    }

    // Exact length of this segment that lies inside the unit polygon.  The previous
    // fixed-count sampling missed whole crossings whenever a segment was long (a road
    // running along a unit recorded 0 m of overlap instead of ~625 m), so split the
    // segment at every point where it meets a polygon edge and test the midpoint of
    // each resulting piece: inside/outside is constant within a piece.
    const inside = segmentInsideLength(p1, p2, geometry);
    if (inside > 0) {
      intersects = true;
      lineDistance = 0;
    }
    insideMeters += inside;
  }

  return {
    lineDistance: Number(lineDistance.toFixed(2)),
    vertexDistance: Number(vertexDistance.toFixed(2)),
    intersects,
    insideMeters: Number(insideMeters.toFixed(2)),
    totalMeters: Number(totalMeters.toFixed(2))
  };
}
