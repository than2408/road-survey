import { bounds, polygonDistanceM, polygons } from './geo.mjs';
import { buildGeoPackageBuffer } from './gpkg-writer.mjs';

const esc = value => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const DISJOINT_EXCLUDED_RE = /^(?:ซอย\s*ทาง|ห้วย|ลำ)/u;
const SPUR_EXCLUDED_RE = /^(?:ซอย\s*ทาง|ห้วย|ลำ|แม่น้ำ|คลอง|หนอง|บึง|หมู่บ้าน)/u;
const FAT_EXCLUDED_RE = /^(?:ซอย\s*ทาง|ห้วย|ลำ|แม่น้ำ|คลอง|หนอง|บึง|หมู่บ้าน|ทางหลวงแผ่นดิน)/u;

export function isDisjointExcludedName(name = '') {
  return DISJOINT_EXCLUDED_RE.test(String(name ?? '').trim());
}

export function isSpurExcludedName(name = '') {
  return SPUR_EXCLUDED_RE.test(String(name ?? '').trim());
}

function buildMiniSvg(parts, clusterIds, highlightCells = null) {
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const poly of parts) {
    const outer = poly[0] || [];
    for (const [lng, lat] of outer) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  if (!Number.isFinite(minLng)) return '';
  const cos = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  const w = Math.max(1e-6, (maxLng - minLng) * cos);
  const h = Math.max(1e-6, maxLat - minLat);
  const W = 96, H = 48, pad = 5;
  const scale = Math.min((W - pad * 2) / w, (H - pad * 2) / h);
  const ox = (W - w * scale) / 2;
  const oy = (H - h * scale) / 2;
  const palette = ['#0f766e', '#dc2626', '#d97706', '#2563eb', '#7c3aed', '#0891b2'];

  const paths = parts.map((poly, idx) => {
    const outer = poly[0] || [];
    if (!outer.length) return '';
    const step = Math.max(1, Math.floor(outer.length / 45));
    const pts = [];
    for (let i = 0; i < outer.length; i += step) {
      const [lng, lat] = outer[i];
      const x = ox + (lng - minLng) * cos * scale;
      const y = oy + (maxLat - lat) * scale;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const color = highlightCells ? '#0f766e' : palette[(clusterIds?.[idx] ?? idx) % palette.length];
    return `<polygon points="${pts.join(' ')}" fill="${color}" fill-opacity="0.32" stroke="${color}" stroke-width="1.5" />`;
  }).join('');

  let spurDots = '';
  if (Array.isArray(highlightCells) && highlightCells.length) {
    spurDots = highlightCells.map(([lng, lat]) => {
      const x = ox + (lng - minLng) * cos * scale;
      const y = oy + (maxLat - lat) * scale;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" fill="#dc2626" fill-opacity="0.88" />`;
    }).join('');
  }
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="mini-svg" aria-hidden="true">${paths}${spurDots}</svg>`;
}

function clusterParts(partGeoms, thresholdM = 20) {
  const n = partGeoms.length;
  const adj = Array.from({ length: n }, () => []);
  const distMatrix = Array.from({ length: n }, () => new Float64Array(n));

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = polygonDistanceM(partGeoms[i], partGeoms[j]);
      distMatrix[i][j] = d;
      distMatrix[j][i] = d;
      if (d < thresholdM) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  const clusterIds = new Array(n).fill(-1);
  let clusterCount = 0;
  for (let i = 0; i < n; i++) {
    if (clusterIds[i] !== -1) continue;
    const queue = [i];
    clusterIds[i] = clusterCount;
    while (queue.length) {
      const cur = queue.shift();
      for (const nxt of adj[cur]) {
        if (clusterIds[nxt] === -1) {
          clusterIds[nxt] = clusterCount;
          queue.push(nxt);
        }
      }
    }
    clusterCount++;
  }

  let maxNearestM = 0;
  let maxPairM = 0;
  let minPairM = Infinity;
  for (let i = 0; i < n; i++) {
    let nearest = Infinity;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = distMatrix[i][j];
      if (d < nearest) nearest = d;
      if (d > maxPairM) maxPairM = d;
      if (d < minPairM) minPairM = d;
    }
    if (nearest > maxNearestM) maxNearestM = nearest;
  }

  return {
    clusterIds,
    clusterCount,
    distMatrix,
    maxNearestM: Number(maxNearestM.toFixed(1)),
    maxPairM: Number(maxPairM.toFixed(1)),
    minPairM: Number((Number.isFinite(minPairM) ? minPairM : 0).toFixed(1))
  };
}

function clipRingToBox(ring, x0, y0, x1, y1) {
  const clipEdge = (pts, inside, intersect) => {
    if (!pts.length) return [];
    const out = [];
    let prev = pts[pts.length - 1];
    let prevIn = inside(prev);
    for (const cur of pts) {
      const curIn = inside(cur);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur));
      }
      prev = cur;
      prevIn = curIn;
    }
    return out;
  };
  let pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring.slice(0, -1) : ring.slice();
  pts = clipEdge(pts, p => p[0] >= x0, (a, b) => [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])]);
  pts = clipEdge(pts, p => p[0] <= x1, (a, b) => [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])]);
  pts = clipEdge(pts, p => p[1] >= y0, (a, b) => [a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0]);
  pts = clipEdge(pts, p => p[1] <= y1, (a, b) => [a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1]);
  if (pts.length < 3) return null;
  return [...pts, pts[0]];
}

export function detectPolygonSpurs(geom, cellM = 15, { includeMedium = false } = {}) {
  const parts = polygons(geom);
  if (!parts.length) return { spurM: 0, ratio: 0, branchCount: 0, strictBranchCount: 0, tier: 'none', spurPoints: [], branchGeoms: [] };
  const [south, west, north] = bounds(geom);
  const refLat = (south + north) / 2;
  const xScale = 111320 * Math.cos(refLat * Math.PI / 180);
  const yScale = 111320;
  let bestSpurM = 0;
  let bestRatio = 0;
  let branchCount = 0;
  let strictBranchCount = 0;
  const spurPoints = [];
  const branchGeoms = [];

  // Rasterize all parts onto one shared grid so near-touching parts (< cellM apart, e.g. a 5m road seam)
  // connect into a single road ribbon instead of hiding stubs at the seam.
  const cells = new Map();
  const cellPartIdx = new Map();
  const validOuters = [];
  for (const poly of parts) {
    const outer = poly[0];
    if (!outer || outer.length < 4) continue;
    const pIdx = validOuters.length;
    validOuters.push(outer);
    const mark = (x, y) => {
      const gx = Math.floor(x / cellM);
      const gy = Math.floor(y / cellM);
      const k = `${gx},${gy}`;
      if (!cells.has(k)) {
        cells.set(k, [gx, gy]);
        cellPartIdx.set(k, pIdx);
      }
    };
    const metricOuter = outer.map(([lng, lat]) => [(lng - west) * xScale, (lat - south) * yScale]);
    let minGy = Infinity, maxGy = -Infinity;
    for (let i = 1; i < metricOuter.length; i++) {
      const [x0, y0] = metricOuter[i - 1];
      const [x1, y1] = metricOuter[i];
      const len = Math.hypot(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.ceil(len / (cellM * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = x0 + (x1 - x0) * t;
        const py = y0 + (y1 - y0) * t;
        const gy = Math.floor(py / cellM);
        if (gy < minGy) minGy = gy;
        if (gy > maxGy) maxGy = gy;
        mark(px, py);
      }
    }
    // Scanline-fill interior cells so wide highways (> 20 m) stay solid ribbons instead of hollow rings
    if (Number.isFinite(minGy) && maxGy - minGy <= 1500) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const y = (gy + 0.5) * cellM;
        const xs = [];
        for (let i = 1; i < metricOuter.length; i++) {
          const [x0, y0] = metricOuter[i - 1];
          const [x1, y1] = metricOuter[i];
          if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
            xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
          }
        }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const gx0 = Math.floor(xs[k] / cellM);
          const gx1 = Math.floor(xs[k + 1] / cellM);
          if (gx1 - gx0 > 500) continue;
          for (let gx = gx0; gx <= gx1; gx++) {
            const key = `${gx},${gy}`;
            if (!cells.has(key)) {
              cells.set(key, [gx, gy]);
              cellPartIdx.set(key, pIdx);
            }
          }
        }
      }
    }
  }
  if (cells.size < 8) {
    return { spurM: 0, ratio: 0, branchCount: 0, strictBranchCount: 0, tier: 'none', spurPoints: [], branchGeoms: [] };
  }

  const neighbors = (gx, gy) => {
    const out = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const k = `${gx + dx},${gy + dy}`;
        if (cells.has(k)) out.push(k);
      }
    }
    return out;
  };

  const bfs = starts => {
    const dist = new Map();
    const parent = new Map();
    const q = [];
    for (const s of starts) { dist.set(s, 0); q.push(s); }
    let farthest = q[0];
    let maxD = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const cur = q[qi];
      const d = dist.get(cur);
      if (d > maxD) { maxD = d; farthest = cur; }
      const [gx, gy] = cells.get(cur);
      for (const nb of neighbors(gx, gy)) {
        if (!dist.has(nb)) {
          dist.set(nb, d + 1);
          parent.set(nb, cur);
          q.push(nb);
        }
      }
    }
    return { dist, parent, farthest, maxD };
  };

  const visitedAll = new Set();
  for (const startKey of cells.keys()) {
    if (visitedAll.has(startKey)) continue;
    const b1 = bfs([startKey]);
    for (const k of b1.dist.keys()) visitedAll.add(k);
    if (b1.dist.size < 8) continue;
    const b2 = bfs([b1.farthest]);
    if (b2.maxD < 5) continue;

    const trunk = [];
    for (let cur = b2.farthest; cur !== undefined; cur = b2.parent.get(cur)) trunk.push(cur);
    const trunkCoords = trunk.map(k => cells.get(k));

    const euclidToTrunkM = ([gx, gy]) => {
      let minSq = Infinity;
      for (const [tx, ty] of trunkCoords) {
        const sq = (gx - tx) * (gx - tx) + (gy - ty) * (gy - ty);
        if (sq < minSq) minSq = sq;
      }
      return Math.sqrt(minSq) * cellM;
    };

    const compOffsets = [...b1.dist.keys()].map(k => euclidToTrunkM(cells.get(k))).sort((a, b) => a - b);
    const p75Offset = compOffsets[Math.floor(compOffsets.length * 0.75)] || cellM;
    const baseWidth = Math.max(cellM, p75Offset);

    const b3 = bfs(trunk);
    const spurSet = new Set(
      [...b3.dist.entries()]
        .filter(([k, d]) => d >= 2 && euclidToTrunkM(cells.get(k)) >= Math.max(30, baseWidth * 2.0))
        .map(([k]) => k)
    );
    const seen = new Set();
    for (const sk of spurSet) {
      if (seen.has(sk)) continue;
      let compMaxEuclid = 0;
      let compMaxD = 0;
      const compKeys = [];
      const sq = [sk];
      seen.add(sk);
      for (let qi = 0; qi < sq.length; qi++) {
        const ck = sq[qi];
        compKeys.push(ck);
        const em = euclidToTrunkM(cells.get(ck));
        const dm = b3.dist.get(ck);
        if (em > compMaxEuclid) compMaxEuclid = em;
        if (dm > compMaxD) compMaxD = dm;
        const [gx, gy] = cells.get(ck);
        for (const nb of neighbors(gx, gy)) {
          if (spurSet.has(nb) && !seen.has(nb)) {
            seen.add(nb);
            sq.push(nb);
          }
        }
      }
      const ratio = compMaxEuclid / baseWidth;
      const isStrict = compMaxD >= 4 && compMaxEuclid >= 60 && ratio >= 3.5;
      // Medium tier catches genuine 45-60m side stubs/connectors across all roads while still rejecting 90-degree L-bends
      const isMedium = compMaxD >= 3 && compMaxEuclid >= 45 && ratio >= 2.5 && compKeys.length >= 2;
      if (isStrict || (includeMedium && isMedium)) {
        branchCount++;
        if (isStrict) strictBranchCount++;
        if (compMaxEuclid > bestSpurM) {
          bestSpurM = compMaxEuclid;
          bestRatio = ratio;
        }
        const clippedPolys = [];
        for (const ck of compKeys) {
          const [gx, gy] = cells.get(ck);
          const bx0 = west + (gx * cellM) / xScale;
          const bx1 = west + ((gx + 1) * cellM) / xScale;
          const by0 = south + (gy * cellM) / yScale;
          const by1 = south + ((gy + 1) * cellM) / yScale;
          const outer = validOuters[cellPartIdx.get(ck) ?? 0];
          const clipped = clipRingToBox(outer, bx0, by0, bx1, by1);
          if (clipped) clippedPolys.push([clipped]);
        }
        if (clippedPolys.length) {
          branchGeoms.push({
            branchNo: branchCount,
            spurM: Math.round(compMaxEuclid),
            ratio: Number(ratio.toFixed(1)),
            tier: isStrict ? 'strict' : 'medium',
            geometry: { type: 'MultiPolygon', coordinates: clippedPolys }
          });
        }
        const step = Math.max(1, Math.floor(compKeys.length / 18));
        for (let i = 0; i < compKeys.length; i += step) {
          const [gx, gy] = cells.get(compKeys[i]);
          spurPoints.push([west + ((gx + 0.5) * cellM) / xScale, south + ((gy + 0.5) * cellM) / yScale]);
        }
      }
    }
  }

  return {
    spurM: Math.round(bestSpurM),
    ratio: Number(bestRatio.toFixed(1)),
    branchCount,
    strictBranchCount,
    tier: strictBranchCount > 0 ? 'strict' : branchCount > 0 ? 'medium' : 'none',
    spurPoints,
    branchGeoms
  };
}

function measureUnitShape(parts, bbox) {
  const [s, w, n] = bbox;
  const xScale = 111320 * Math.cos(((s + n) / 2) * Math.PI / 180);
  const yScale = 111320;
  let totalAreaM2 = 0;
  let totalPerimM = 0;
  let minPartM2 = Infinity;
  let sliverCount = 0;
  const sliverIndices = [];

  const ringMetrics = ring => {
    let a = 0;
    let p = 0;
    for (let i = 1; i < ring.length; i++) {
      const x0 = (ring[i - 1][0] - w) * xScale;
      const y0 = (ring[i - 1][1] - s) * yScale;
      const x1 = (ring[i][0] - w) * xScale;
      const y1 = (ring[i][1] - s) * yScale;
      a += x0 * y1 - x1 * y0;
      p += Math.hypot(x1 - x0, y1 - y0);
    }
    return { area: Math.abs(a) / 2, perim: p };
  };

  parts.forEach((poly, idx) => {
    const outer = poly[0] || [];
    const om = ringMetrics(outer);
    let areaM2 = om.area;
    let p = om.perim;
    // Subtract interior rings (roundabouts / median islands) and add their perimeter
    for (let h = 1; h < poly.length; h++) {
      const hm = ringMetrics(poly[h] || []);
      areaM2 = Math.max(0, areaM2 - hm.area);
      p += hm.perim;
    }
    totalAreaM2 += areaM2;
    totalPerimM += p;
    if (areaM2 > 0 && areaM2 < minPartM2) minPartM2 = areaM2;
    if (areaM2 > 0 && areaM2 < 20) {
      sliverCount++;
      sliverIndices.push(idx);
    }
  });

  const avgWidthM = totalPerimM > 0 ? (2 * totalAreaM2) / totalPerimM : 0;
  return {
    totalAreaM2: Math.round(totalAreaM2),
    avgWidthM: Number(avgWidthM.toFixed(1)),
    minPartM2: Number((Number.isFinite(minPartM2) ? minPartM2 : 0).toFixed(1)),
    sliverCount,
    sliverIndices
  };
}

function readStreetRn(u) {
  return u?.street_rn != null && String(u.street_rn).trim() !== '' ? String(u.street_rn).trim() : '';
}

function readStreetValue(u) {
  const raw = u?.street_value;
  return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
}

function ringAreaDeg2(ring = []) {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    sum += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  }
  return Math.abs(sum) / 2;
}

export function analyzeDisjointUnits(units = [], { manualExclusions = false, includeExcluded = false } = {}) {
  let totalUnits = 0;
  let multiPartTotal = 0;
  let excludedCount = 0;
  let spurExcludedCount = 0;
  let officerExcludedCount = 0;
  const excludedSamples = [];
  const items = [];
  const spurItems = [];
  const shapeItems = [];
  const dupItems = [];

  // Pre-scan duplicate STREET_RN, STREET_CODE, STREET_NAME strictly within the same branch & road layer
  const byBranchRn = new Map();
  const byBranchCode = new Map();
  const byBranchName = new Map();
  for (const u of units) {
    const branch = String(u.branch_code || '').trim();
    const rn = readStreetRn(u);
    if (rn) {
      const rk = `${branch}|${rn}`;
      if (!byBranchRn.has(rk)) byBranchRn.set(rk, []);
      byBranchRn.get(rk).push(u);
    }
    const code = String(u.code || '').trim();
    if (code) {
      const ck = `${branch}|${code}`;
      if (!byBranchCode.has(ck)) byBranchCode.set(ck, []);
      byBranchCode.get(ck).push(u);
    }
    const nm = String(u.name || '').trim();
    if (nm) {
      const nk = `${branch}|${nm}`;
      if (!byBranchName.has(nk)) byBranchName.set(nk, []);
      byBranchName.get(nk).push(u);
    }
  }

  for (const u of units) {
    totalUnits++;
    let geom, parts, bbox;
    try {
      geom = typeof u.geometry === 'string' ? JSON.parse(u.geometry) : u.geometry;
      parts = polygons(geom);
      if (!parts.length) continue;
      bbox = bounds(geom);
    } catch {
      continue;
    }
    const name = String(u.name || '').trim();
    const streetRn = readStreetRn(u);
    const streetValue = readStreetValue(u);
    const [south, west, north, east] = bbox;
    const centerLat = Number(((south + north) / 2).toFixed(6));
    const centerLng = Number(((west + east) / 2).toFixed(6));

    const isOfficerExcluded = Number(u.excluded_from_auto) === 1;
    if (isOfficerExcluded) officerExcludedCount++;
    const skipDisjoint = manualExclusions ? (!includeExcluded && isOfficerExcluded) : isDisjointExcludedName(name);
    const skipSpur = manualExclusions ? (!includeExcluded && isOfficerExcluded) : isSpurExcludedName(name);
    const skipFat = manualExclusions ? (!includeExcluded && isOfficerExcluded) : FAT_EXCLUDED_RE.test(name);

    // Case 1: Disjoint Multi-Part
    if (parts.length > 1) {
      multiPartTotal++;
      if (skipDisjoint) {
        excludedCount++;
        if (excludedSamples.length < 10) excludedSamples.push({ code: u.code || u.id, name });
      } else {
        const partGeoms = parts.map(p => ({ type: 'Polygon', coordinates: p }));
        const stats = clusterParts(partGeoms, 20);
        const severity = stats.maxNearestM >= 50 ? 'high' : stats.maxNearestM >= 20 ? 'medium' : stats.maxNearestM >= 5 ? 'low' : 'touch';
        items.push({
          id: u.id,
          streetRn,
          streetValue,
          code: u.code || u.id,
          name,
          branch: u.branch_code || '',
          province: u.province_code || '',
          partCount: parts.length,
          clusterCount: stats.clusterCount,
          maxNearestM: stats.maxNearestM,
          maxPairM: stats.maxPairM,
          minPairM: stats.minPairM,
          severity,
          centerLat,
          centerLng,
          miniSvg: buildMiniSvg(parts, stats.clusterIds)
        });
      }
    }

    // Case 2: Side Spur / Protruding Branch (collect both strict + medium tiers)
    if (skipSpur) {
      spurExcludedCount++;
    } else if (parts.length >= 1) {
      const spur = detectPolygonSpurs(geom, 15, { includeMedium: true });
      if (spur.branchCount > 0) {
        spurItems.push({
          id: u.id,
          streetRn,
          streetValue,
          code: u.code || u.id,
          name,
          branch: u.branch_code || '',
          province: u.province_code || '',
          partCount: parts.length,
          branchCount: spur.branchCount,
          strictBranchCount: spur.strictBranchCount,
          tier: spur.tier,
          spurM: spur.spurM,
          ratio: spur.ratio,
          severity: spur.tier === 'strict' && spur.spurM >= 100 ? 'high' : spur.tier === 'strict' ? 'medium' : 'low',
          centerLat,
          centerLng,
          miniSvg: buildMiniSvg(parts, null, spur.spurPoints)
        });
      }
    }

    // Case 3: Shape anomalies (Slivers < 20 m² or Fat road polygon avgWidth > 30 m)
    if (parts.length >= 1) {
      const shape = measureUnitShape(parts, bbox);
      const isSliver = shape.sliverCount > 0;
      const isFat = !skipFat && shape.avgWidthM > 30;
      if (isSliver || isFat) {
        shapeItems.push({
          id: u.id,
          streetRn,
          streetValue,
          code: u.code || u.id,
          name,
          branch: u.branch_code || '',
          province: u.province_code || '',
          partCount: parts.length,
          issueType: isSliver && isFat ? 'both' : isSliver ? 'sliver' : 'fat',
          sliverCount: shape.sliverCount,
          minPartM2: shape.minPartM2,
          avgWidthM: shape.avgWidthM,
          totalAreaM2: shape.totalAreaM2,
          centerLat,
          centerLng,
          miniSvg: buildMiniSvg(parts, parts.map((_, idx) => (shape.sliverIndices.includes(idx) ? 1 : 0)))
        });
      }
    }

    // Case 4: Duplicate STREET_RN / STREET_CODE / STREET_NAME strictly within same branch & road layer
    const branch = String(u.branch_code || '').trim();
    const code = String(u.code || '').trim();
    const rnDupList = streetRn ? (byBranchRn.get(`${branch}|${streetRn}`) || []) : [];
    const codeDupList = code ? (byBranchCode.get(`${branch}|${code}`) || []) : [];
    const nameDupList = name ? (byBranchName.get(`${branch}|${name}`) || []) : [];
    const isRnDup = rnDupList.length > 1;
    const isCodeDup = codeDupList.length > 1;
    const isNameDup = nameDupList.length > 1;
    if (isRnDup || isCodeDup || isNameDup) {
      const flags = [];
      if (isRnDup) flags.push('STREET_RN');
      if (isCodeDup) flags.push('STREET_CODE');
      if (isNameDup) flags.push('STREET_NAME');
      dupItems.push({
        id: u.id,
        streetRn,
        streetValue,
        code: code || '',
        name,
        branch,
        province: u.province_code || '',
        isRnDup,
        isCodeDup,
        isNameDup,
        dupFlags: flags.join(' + '),
        rnDupCount: isRnDup ? rnDupList.length : 1,
        codeDupCount: isCodeDup ? codeDupList.length : 1,
        nameDupCount: isNameDup ? nameDupList.length : 1,
        centerLat,
        centerLng
      });
    }
  }

  items.sort((a, b) =>
    (b.maxNearestM - a.maxNearestM) ||
    (b.maxPairM - a.maxPairM) ||
    (b.partCount - a.partCount) ||
    String(a.code).localeCompare(String(b.code), 'th', { numeric: true })
  );

  spurItems.sort((a, b) =>
    (Number(b.tier === 'strict') - Number(a.tier === 'strict')) ||
    (b.spurM - a.spurM) ||
    (b.branchCount - a.branchCount) ||
    String(a.code).localeCompare(String(b.code), 'th', { numeric: true })
  );

  shapeItems.sort((a, b) =>
    (b.avgWidthM - a.avgWidthM) ||
    (b.sliverCount - a.sliverCount) ||
    String(a.code).localeCompare(String(b.code), 'th', { numeric: true })
  );

  dupItems.sort((a, b) =>
    (Number(b.isRnDup) - Number(a.isRnDup)) ||
    (Number(b.isCodeDup) - Number(a.isCodeDup)) ||
    (Number(b.isNameDup) - Number(a.isNameDup)) ||
    String(a.code).localeCompare(String(b.code), 'th', { numeric: true }) ||
    String(a.name).localeCompare(String(b.name), 'th', { numeric: true })
  );

  return {
    totalUnits,
    multiPartTotal,
    excludedCount,
    officerExcludedCount,
    manualExclusions,
    includeExcluded,
    excludedSamples,
    highCount: items.filter(i => i.maxNearestM >= 50).length,
    mediumPlusCount: items.filter(i => i.maxNearestM >= 20).length,
    gap5PlusCount: items.filter(i => i.maxNearestM >= 5).length,
    items,
    spurExcludedCount,
    spurStrictCount: spurItems.filter(i => i.tier === 'strict').length,
    spurHighCount: spurItems.filter(i => i.spurM >= 80).length,
    spurMultiCount: spurItems.filter(i => i.branchCount >= 2).length,
    spurItems,
    sliverCount: shapeItems.filter(i => i.issueType === 'sliver' || i.issueType === 'both').length,
    fatCount: shapeItems.filter(i => i.issueType === 'fat' || i.issueType === 'both').length,
    shapeItems,
    dupRnCount: dupItems.filter(i => i.isRnDup).length,
    dupCodeCount: dupItems.filter(i => i.isCodeDup).length,
    dupNameCount: dupItems.filter(i => i.isNameDup).length,
    dupItems
  };
}

export function buildAnomaliesGeoPackage(units = [], { minGapM = 20, includeMediumSpurs = false, manualExclusions = false, includeExcluded = false } = {}) {
  const disjointFeatures = [];
  const spurFeatures = [];
  const shapeFeatures = [];
  const dupFeatures = [];

  const byBranchRn = new Map();
  const byBranchCode = new Map();
  const byBranchName = new Map();
  for (const u of units) {
    const branch = String(u.branch_code || '').trim();
    const rn = readStreetRn(u);
    if (rn) {
      const rk = `${branch}|${rn}`;
      if (!byBranchRn.has(rk)) byBranchRn.set(rk, []);
      byBranchRn.get(rk).push(u);
    }
    const code = String(u.code || '').trim();
    if (code) {
      const ck = `${branch}|${code}`;
      if (!byBranchCode.has(ck)) byBranchCode.set(ck, []);
      byBranchCode.get(ck).push(u);
    }
    const nm = String(u.name || '').trim();
    if (nm) {
      const nk = `${branch}|${nm}`;
      if (!byBranchName.has(nk)) byBranchName.set(nk, []);
      byBranchName.get(nk).push(u);
    }
  }

  for (const u of units) {
    let geom, parts, bbox;
    try {
      geom = typeof u.geometry === 'string' ? JSON.parse(u.geometry) : u.geometry;
      parts = polygons(geom);
      if (!parts.length) continue;
      bbox = bounds(geom);
    } catch {
      continue;
    }
    const name = String(u.name || '').trim();
    const streetRn = readStreetRn(u);
    const streetValue = readStreetValue(u);
    const baseProps = {
      STREET_RN: streetRn,
      STREET_CODE: String(u.code || ''),
      STREET_NAME: name,
      STREET_VALUE: streetValue,
      BRANCH_COD: String(u.branch_code || '')
    };

    const isOfficerExcluded = Number(u.excluded_from_auto) === 1;
    const skipDisjoint = manualExclusions ? (!includeExcluded && isOfficerExcluded) : isDisjointExcludedName(name);
    const skipSpur = manualExclusions ? (!includeExcluded && isOfficerExcluded) : isSpurExcludedName(name);
    const skipFat = manualExclusions ? (!includeExcluded && isOfficerExcluded) : FAT_EXCLUDED_RE.test(name);

    // Layer 1: road_disjoint_parts
    if (parts.length > 1 && !skipDisjoint) {
      const partGeoms = parts.map(p => ({ type: 'Polygon', coordinates: p }));
      const stats = clusterParts(partGeoms, 20);
      if (stats.maxNearestM >= minGapM) {
        const clusterArea = new Map();
        parts.forEach((p, idx) => {
          const cid = stats.clusterIds[idx];
          clusterArea.set(cid, (clusterArea.get(cid) || 0) + ringAreaDeg2(p[0]));
        });
        let mainCluster = 0;
        let bestArea = -1;
        for (const [cid, area] of clusterArea.entries()) {
          if (area > bestArea) { bestArea = area; mainCluster = cid; }
        }
        const severity = stats.maxNearestM >= 50 ? 'high' : stats.maxNearestM >= 20 ? 'medium' : 'low';
        for (let i = 0; i < parts.length; i++) {
          let partGap = Infinity;
          for (let j = 0; j < parts.length; j++) {
            if (i === j) continue;
            const d = stats.distMatrix[i][j];
            if (d < partGap) partGap = d;
          }
          disjointFeatures.push({
            geometry: partGeoms[i],
            properties: {
              ...baseProps,
              part_no: i + 1,
              part_cnt: parts.length,
              cluster_id: stats.clusterIds[i] + 1,
              cluster_cnt: stats.clusterCount,
              is_main: stats.clusterIds[i] === mainCluster ? 1 : 0,
              gap_m: Number((Number.isFinite(partGap) ? partGap : 0).toFixed(1)),
              max_pair_m: stats.maxPairM,
              severity
            }
          });
        }
      }
    }

    // Layer 2: road_spur_areas
    if (parts.length >= 1 && !skipSpur) {
      const spur = detectPolygonSpurs(geom, 15, { includeMedium: includeMediumSpurs });
      for (const br of spur.branchGeoms) {
        spurFeatures.push({
          geometry: br.geometry,
          properties: {
            ...baseProps,
            branch_no: br.branchNo,
            branch_cnt: spur.branchGeoms.length,
            spur_m: br.spurM,
            ratio: br.ratio,
            tier: br.tier,
            severity: br.tier === 'strict' && br.spurM >= 100 ? 'high' : br.tier === 'strict' ? 'medium' : 'low'
          }
        });
      }
    }

    // Layer 3: road_shape_anomalies (sliver parts + fat polygons)
    if (parts.length >= 1) {
      const shape = measureUnitShape(parts, bbox);
      const isSliver = shape.sliverCount > 0;
      const isFat = !skipFat && shape.avgWidthM > 30;
      if (isSliver || isFat) {
        const multiGeom = { type: 'MultiPolygon', coordinates: parts };
        shapeFeatures.push({
          geometry: multiGeom,
          properties: {
            ...baseProps,
            issue_type: isSliver && isFat ? 'both' : isSliver ? 'sliver' : 'fat',
            sliver_cnt: shape.sliverCount,
            min_part_m2: shape.minPartM2,
            avg_width_m: shape.avgWidthM,
            area_m2: shape.totalAreaM2
          }
        });
      }
    }

    // Layer 4: road_duplicate_codes
    const branch = String(u.branch_code || '').trim();
    const code = String(u.code || '').trim();
    const rnDupList = streetRn ? (byBranchRn.get(`${branch}|${streetRn}`) || []) : [];
    const codeDupList = code ? (byBranchCode.get(`${branch}|${code}`) || []) : [];
    const nameDupList = name ? (byBranchName.get(`${branch}|${name}`) || []) : [];
    const isRnDup = rnDupList.length > 1;
    const isCodeDup = codeDupList.length > 1;
    const isNameDup = nameDupList.length > 1;
    if ((isRnDup || isCodeDup || isNameDup) && parts.length >= 1) {
      const flags = [];
      if (isRnDup) flags.push('STREET_RN');
      if (isCodeDup) flags.push('STREET_CODE');
      if (isNameDup) flags.push('STREET_NAME');
      dupFeatures.push({
        geometry: { type: 'MultiPolygon', coordinates: parts },
        properties: {
          ...baseProps,
          dup_flags: flags.join('+'),
          rn_dup_cnt: isRnDup ? rnDupList.length : 1,
          code_dup_cnt: isCodeDup ? codeDupList.length : 1,
          name_dup_cnt: isNameDup ? nameDupList.length : 1
        }
      });
    }
  }

  return buildGeoPackageBuffer([
    {
      name: 'road_disjoint_parts',
      description: `Disjoint multi-part road polygons (gap >= ${minGapM} m, excluding ซอยทาง/ห้วย/ลำ)`,
      geometryType: 'POLYGON',
      columns: [
        { name: 'STREET_RN', type: 'TEXT' },
        { name: 'STREET_CODE', type: 'TEXT' },
        { name: 'STREET_NAME', type: 'TEXT' },
        { name: 'STREET_VALUE', type: 'REAL' },
        { name: 'BRANCH_COD', type: 'TEXT' },
        { name: 'part_no', type: 'INTEGER' },
        { name: 'part_cnt', type: 'INTEGER' },
        { name: 'cluster_id', type: 'INTEGER' },
        { name: 'cluster_cnt', type: 'INTEGER' },
        { name: 'is_main', type: 'INTEGER' },
        { name: 'gap_m', type: 'REAL' },
        { name: 'max_pair_m', type: 'REAL' },
        { name: 'severity', type: 'TEXT' }
      ],
      features: disjointFeatures
    },
    {
      name: 'road_spur_areas',
      description: 'Clipped protruding side-spur polygons (excluding ซอยทาง/ห้วย/ลำ/หมู่บ้าน/แหล่งน้ำ)',
      geometryType: 'MULTIPOLYGON',
      columns: [
        { name: 'STREET_RN', type: 'TEXT' },
        { name: 'STREET_CODE', type: 'TEXT' },
        { name: 'STREET_NAME', type: 'TEXT' },
        { name: 'STREET_VALUE', type: 'REAL' },
        { name: 'BRANCH_COD', type: 'TEXT' },
        { name: 'branch_no', type: 'INTEGER' },
        { name: 'branch_cnt', type: 'INTEGER' },
        { name: 'spur_m', type: 'REAL' },
        { name: 'ratio', type: 'REAL' },
        { name: 'tier', type: 'TEXT' },
        { name: 'severity', type: 'TEXT' }
      ],
      features: spurFeatures
    },
    {
      name: 'road_shape_anomalies',
      description: 'Sliver parts (< 20 m2) and abnormally wide/fat road polygons (avg width > 30 m)',
      geometryType: 'MULTIPOLYGON',
      columns: [
        { name: 'STREET_RN', type: 'TEXT' },
        { name: 'STREET_CODE', type: 'TEXT' },
        { name: 'STREET_NAME', type: 'TEXT' },
        { name: 'STREET_VALUE', type: 'REAL' },
        { name: 'BRANCH_COD', type: 'TEXT' },
        { name: 'issue_type', type: 'TEXT' },
        { name: 'sliver_cnt', type: 'INTEGER' },
        { name: 'min_part_m2', type: 'REAL' },
        { name: 'avg_width_m', type: 'REAL' },
        { name: 'area_m2', type: 'REAL' }
      ],
      features: shapeFeatures
    },
    {
      name: 'road_duplicate_codes',
      description: 'Duplicate STREET_RN, STREET_CODE, or STREET_NAME within the same branch and road layer',
      geometryType: 'MULTIPOLYGON',
      columns: [
        { name: 'STREET_RN', type: 'TEXT' },
        { name: 'STREET_CODE', type: 'TEXT' },
        { name: 'STREET_NAME', type: 'TEXT' },
        { name: 'STREET_VALUE', type: 'REAL' },
        { name: 'BRANCH_COD', type: 'TEXT' },
        { name: 'dup_flags', type: 'TEXT' },
        { name: 'rn_dup_cnt', type: 'INTEGER' },
        { name: 'code_dup_cnt', type: 'INTEGER' },
        { name: 'name_dup_cnt', type: 'INTEGER' }
      ],
      features: dupFeatures
    }
  ]);
}

export function buildDisjointReportHtml({ analysis, filters = {}, generatedAt = new Date().toISOString() } = {}) {
  const scopeParts = [
    filters.province ? `จังหวัดรหัส ${filters.province}` : 'ทุกจังหวัด',
    filters.branch ? `สำนักงานที่ดิน ${filters.branch}` : 'ทุกสำนักงาน',
    filters.search ? `คำค้น "${filters.search}"` : ''
  ].filter(Boolean).join(' · ');

  const safeJson = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const jsonDisjoint = safeJson(analysis.items || []);
  const jsonSpurs = safeJson(analysis.spurItems || []);
  const jsonShape = safeJson(analysis.shapeItems || []);
  const jsonDup = safeJson(analysis.dupItems || []);
  const generatedLabel = new Date(generatedAt).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });

  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ตรวจแนวเขตผิดปกติ 4 เคส (${esc(scopeParts)})</title>
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --surface-soft: #f8fafc;
      --ink: #0f172a;
      --ink-2: #334155;
      --muted: #64748b;
      --border: #e2e8f0;
      --border-soft: #f1f5f9;
      --accent: #0f766e;
      --danger: #dc2626;
      --danger-soft: #fef2f2;
      --warn: #d97706;
      --warn-soft: #fffbeb;
      --purple: #7c3aed;
      --purple-soft: #f5f3ff;
      --blue: #2563eb;
      --blue-soft: #eff6ff;
      --radius: 14px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 28px 20px 48px; background: var(--bg); color: var(--ink);
      font-family: "Sarabun", "Noto Sans Thai", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 14px; line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 1400px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 20px 24px;
    }
    .header {
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 16px;
      padding: 22px 26px;
    }
    .kicker {
      display: inline-flex; align-items: center; gap: 6px;
      color: var(--accent); font-weight: 700; font-size: 12px;
    }
    .kicker::before { content: ""; width: 8px; height: 8px; border-radius: 999px; background: var(--accent); }
    h1 { margin: 4px 0 4px; font-size: 21px; line-height: 1.3; font-weight: 800; color: var(--ink); letter-spacing: -.01em; }
    .muted { color: var(--muted); font-size: 13px; margin: 0; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .btn {
      padding: 8px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface);
      color: var(--ink-2); font-weight: 600; font-size: 13px; cursor: pointer; font-family: inherit; text-decoration: none;
      transition: background .15s, border-color .15s, color .15s;
    }
    .btn:hover { background: var(--surface-soft); border-color: #cbd5e1; color: var(--ink); }
    .btn.primary { background: var(--ink); color: #fff; border-color: var(--ink); }
    .btn.primary:hover { background: #1e293b; border-color: #1e293b; color: #fff; }

    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
    .kpi {
      border-radius: var(--radius); padding: 18px 20px; border: 1px solid var(--border); background: var(--surface);
      text-align: left; font-family: inherit; cursor: pointer;
      transition: border-color .15s, box-shadow .15s, transform .12s;
    }
    .kpi:hover { border-color: #cbd5e1; box-shadow: 0 4px 14px rgba(15,23,42,.05); transform: translateY(-1px); }
    .kpi-label { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: var(--muted); }
    .kpi-label::before { content: ""; width: 8px; height: 8px; border-radius: 999px; background: var(--accent); flex: 0 0 auto; }
    .kpi.danger .kpi-label::before { background: var(--danger); }
    .kpi.purple .kpi-label::before { background: var(--purple); }
    .kpi.warn .kpi-label::before { background: var(--warn); }
    .kpi.blue .kpi-label::before { background: var(--blue); }
    .kpi-val { font-size: 28px; font-weight: 800; margin: 6px 0 2px; font-variant-numeric: tabular-nums; letter-spacing: -.02em; }
    .kpi.danger .kpi-val { color: var(--danger); }
    .kpi.purple .kpi-val { color: var(--purple); }
    .kpi.warn .kpi-val { color: var(--warn); }
    .kpi.blue .kpi-val { color: var(--blue); }
    .kpi-sub { font-size: 12px; color: var(--muted); }

    .case-tabs { display: flex; flex-wrap: wrap; gap: 8px; border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 16px; }
    .case-tab {
      padding: 8px 15px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface);
      font-family: inherit; font-size: 13px; font-weight: 600; cursor: pointer; color: var(--ink-2);
      display: inline-flex; align-items: center; gap: 8px; transition: all .14s;
    }
    .case-tab:hover { background: var(--surface-soft); color: var(--ink); }
    .case-tab.active-disjoint { background: var(--danger); color: #fff; border-color: var(--danger); }
    .case-tab.active-spur { background: var(--purple); color: #fff; border-color: var(--purple); }
    .case-tab.active-shape { background: var(--warn); color: #fff; border-color: var(--warn); }
    .case-tab.active-dup { background: var(--blue); color: #fff; border-color: var(--blue); }
    .tab-count { padding: 1px 8px; border-radius: 999px; font-size: 11.5px; background: rgba(255,255,255,.22); }
    .case-tab:not([class*="active-"]) .tab-count { background: #f1f5f9; color: var(--muted); }

    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 12px; }
    .pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .pill {
      padding: 6px 13px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface);
      font-size: 12.5px; font-weight: 600; cursor: pointer; font-family: inherit; color: var(--ink-2);
      transition: all .12s;
    }
    .pill:hover { background: var(--surface-soft); color: var(--ink); }
    .pill.active { background: var(--ink); color: #fff; border-color: var(--ink); }
    .pill.danger-pill.active { background: var(--danger); color: #fff; border-color: var(--danger); }
    .pill.purple-pill.active { background: var(--purple); color: #fff; border-color: var(--purple); }
    .pill.warn-pill.active { background: var(--warn); color: #fff; border-color: var(--warn); }
    .pill.blue-pill.active { background: var(--blue); color: #fff; border-color: var(--blue); }
    .input { padding: 8px 12px; border-radius: 10px; border: 1px solid var(--border); font-family: inherit; font-size: 13px; min-width: 240px; }
    .input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(15,118,110,.12); }

    .table-scroll { overflow-x: auto; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
    table.cmp { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
    table.cmp thead th {
      position: sticky; top: 0; z-index: 2; background: var(--surface-soft);
      border-bottom: 1px solid var(--border);
      padding: 12px 12px; text-align: left; font-weight: 700; color: var(--ink-2); font-size: 12.5px; white-space: nowrap;
    }
    table.cmp tbody td {
      padding: 12px 12px; border-bottom: 1px solid var(--border-soft);
      vertical-align: middle;
    }
    table.cmp tbody tr:last-child td { border-bottom: none; }
    table.cmp tbody tr.sev-high { background: #fffafa; }
    table.cmp tbody tr.sev-med { background: #fffdf8; }
    table.cmp tbody tr:hover { background: #f8fafc; }

    .unit-code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: var(--accent); font-weight: 700; }
    .unit-title { font-weight: 700; font-size: 13.5px; }
    .unit-link { color: inherit; text-decoration: none; }
    .unit-link:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .unit-link-hint { font-size: 11px; color: var(--accent); font-weight: 600; margin-left: 5px; }
    .badge { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; }
    .b-danger { background: var(--danger-soft); color: var(--danger); }
    .b-warn { background: var(--warn-soft); color: var(--warn); }
    .b-purple { background: var(--purple-soft); color: var(--purple); }
    .b-blue { background: var(--blue-soft); color: var(--blue); }
    .b-muted { background: #f1f5f9; color: var(--muted); }
    .num { font-variant-numeric: tabular-nums; font-weight: 700; text-align: right; white-space: nowrap; }
    .mini-svg { display: block; background: var(--surface-soft); border: 1px solid var(--border-soft); border-radius: 8px; }
    .case-note { padding: 10px 14px; border-radius: 10px; background: var(--surface-soft); border: 1px solid var(--border-soft); font-size: 12.5px; color: var(--muted); margin-bottom: 14px; }

    :focus-visible { outline: 3px solid #1d4ed8; outline-offset: 3px; }
    @media (max-width: 768px) {
      body { padding: 14px 10px 32px; }
      .header, .card { padding: 14px; }
      .input { min-width: 0; width: 100%; }
      .pill, .btn, .case-tab { min-height: 38px; }
    }

    @media print {
      @page { size: landscape; margin: 10mm; }
      body { padding: 0; background: #fff; font-size: 11px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .no-print { display: none !important; }
      .header, .card, .kpi { box-shadow: none; border-color: #cbd5e1; break-inside: avoid; }
      .table-scroll { overflow: visible; border: none; }
      table.cmp tbody tr { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="header">
      <div>
        <span class="kicker">ตรวจคุณภาพแนวเขต GIS · 4 เคสความผิดปกติ</span>
        <h1>ตรวจแนวเขตหน่วยที่ดินผิดปกติ</h1>
        <p class="muted">${esc(scopeParts)} · สร้างเมื่อ ${esc(generatedLabel)} · ${analysis.officerExcludedCount > 0 ? (analysis.includeExcluded ? `แสดงครบทุกหน่วย (รวม ${analysis.officerExcludedCount.toLocaleString('th-TH')} หน่วยที่ยกเว้น)` : `ซ่อนหน่วยที่ยกเว้น ${analysis.officerExcludedCount.toLocaleString('th-TH')} หน่วย`) : 'ตรวจครบทุกหน่วย'} · คลิกชื่อถนนเพื่อดูบนแผนที่</p>
      </div>
      <div class="actions no-print">
        ${analysis.officerExcludedCount > 0 ? `<a class="btn" href="?${esc(new URLSearchParams({ ...(filters.search ? { q: filters.search } : {}), ...(filters.province ? { province: filters.province } : {}), ...(filters.branch ? { branch: filters.branch } : {}), format: 'html', ...(analysis.includeExcluded ? {} : { includeExcluded: '1' }) }).toString())}">${analysis.includeExcluded ? 'ซ่อนหน่วยที่ยกเว้น' : `รวมหน่วยที่ยกเว้น (+${analysis.officerExcludedCount.toLocaleString('th-TH')})`}</a>` : ''}
        <a class="btn" id="btn-export-gpkg" href="#">ดาวน์โหลด .gpkg (4 ชั้น)</a>
        <button type="button" class="btn" id="btn-export-csv">ส่งออก CSV (แท็บปัจจุบัน)</button>
        <button type="button" class="btn primary" onclick="window.print()">พิมพ์ / PDF</button>
      </div>
    </header>

    <section class="kpis">
      <button type="button" class="kpi danger" onclick="document.getElementById('tab-disjoint').click()">
        <div class="kpi-label">เคสที่ 1 · แยกคนละที่ (≥ 20 ม.)</div>
        <div class="kpi-val">${analysis.mediumPlusCount.toLocaleString('th-TH')}</div>
        <div class="kpi-sub">หลุดไกล ≥ 50 ม. จำนวน ${analysis.highCount.toLocaleString('th-TH')} หน่วย</div>
      </button>
      <button type="button" class="kpi purple" onclick="document.getElementById('tab-spur').click()">
        <div class="kpi-label">เคสที่ 2 · ถนนมีแง่งยื่น</div>
        <div class="kpi-val">${(analysis.spurStrictCount || 0).toLocaleString('th-TH')} <span style="font-size:14px;font-weight:600;color:var(--muted);">(รวมกลาง ${(analysis.spurItems?.length || 0).toLocaleString('th-TH')})</span></div>
        <div class="kpi-sub">ตัดมุมโค้ง 90° ออกแล้ว · แสดงจุดแดงตรงแง่ง</div>
      </button>
      <button type="button" class="kpi warn" onclick="document.getElementById('tab-shape').click()">
        <div class="kpi-label">เคสที่ 3 · เศษชิ้นจิ๋ว &amp; รูปแปลงบวม</div>
        <div class="kpi-val">${(analysis.shapeItems?.length || 0).toLocaleString('th-TH')}</div>
        <div class="kpi-sub">ชิ้นจิ๋ว &lt; 20 ตร.ม. (${analysis.sliverCount || 0}) · บวม &gt; 30 ม. (${analysis.fatCount || 0})</div>
      </button>
      <button type="button" class="kpi blue" onclick="document.getElementById('tab-dup').click()">
        <div class="kpi-label">เคสที่ 4 · รหัส / ชื่อซ้ำ</div>
        <div class="kpi-val">${(analysis.dupItems?.length || 0).toLocaleString('th-TH')}</div>
        <div class="kpi-sub">RN (${analysis.dupRnCount || 0}) · CODE (${analysis.dupCodeCount || 0}) · NAME (${analysis.dupNameCount || 0})</div>
      </button>
    </section>

    <section class="card">
      <div class="case-tabs no-print" role="tablist">
        <button type="button" class="case-tab active-disjoint" id="tab-disjoint" role="tab" aria-controls="panel-disjoint" aria-selected="true" tabindex="0">
          เคส 1 · แยกคนละที่
          <span class="tab-count">${analysis.mediumPlusCount.toLocaleString('th-TH')}</span>
        </button>
        <button type="button" class="case-tab" id="tab-spur" role="tab" aria-controls="panel-spur" aria-selected="false" tabindex="-1">
          เคส 2 · แง่งยื่นออกมา
          <span class="tab-count">${(analysis.spurStrictCount || 0).toLocaleString('th-TH')}/${(analysis.spurItems?.length || 0).toLocaleString('th-TH')}</span>
        </button>
        <button type="button" class="case-tab" id="tab-shape" role="tab" aria-controls="panel-shape" aria-selected="false" tabindex="-1">
          เคส 3 · ชิ้นจิ๋ว / บวม
          <span class="tab-count">${(analysis.shapeItems?.length || 0).toLocaleString('th-TH')}</span>
        </button>
        <button type="button" class="case-tab" id="tab-dup" role="tab" aria-controls="panel-dup" aria-selected="false" tabindex="-1">
          เคส 4 · รหัสซ้ำ
          <span class="tab-count">${(analysis.dupItems?.length || 0).toLocaleString('th-TH')}</span>
        </button>
      </div>

      <div id="panel-disjoint" role="tabpanel" aria-labelledby="tab-disjoint">
        <div class="case-note">
          <strong>เคสที่ 1 (<code>road_disjoint_parts</code>):</strong> หน่วยที่ดิน 1 รหัสที่มีรูปแปลงแยกหลายชิ้นห่างกัน (เช่น <code>S013 ถนนอุบลกิจ</code>) — ระบบไม่ตัดหน่วยเอง จะซ่อนเฉพาะหน่วยที่เจ้าหน้าที่เลือกยกเว้นไว้เท่านั้น
        </div>
        <div class="toolbar no-print">
          <div class="pills" id="disjoint-pills">
            <button type="button" class="pill danger-pill active" data-mode="20">ห่างชัดเจน ≥ 20 ม. (${analysis.mediumPlusCount.toLocaleString('th-TH')})</button>
            <button type="button" class="pill danger-pill" data-mode="50">หลุดไกลมาก ≥ 50 ม. (${analysis.highCount.toLocaleString('th-TH')})</button>
            <button type="button" class="pill" data-mode="5">แยกชิ้นทั้งหมด ≥ 5 ม. (${analysis.gap5PlusCount.toLocaleString('th-TH')})</button>
            <button type="button" class="pill" data-mode="all">หลายชิ้นทั้งหมด (${analysis.items.length.toLocaleString('th-TH')})</button>
          </div>
          <input id="q-disjoint" type="search" aria-label="ค้นหารหัสหรือชื่อหน่วยในเคส แยกคนละที่" class="input" placeholder="ค้นหา STREET_RN / รหัสหน่วย / ชื่อถนน..." />
        </div>
        <p class="muted" id="label-disjoint" role="status" aria-live="polite" style="margin-bottom:10px;"></p>
        <div class="table-scroll">
          <table class="cmp">
            <thead>
              <tr>
                <th style="width:48px;">#</th>
                <th style="min-width:110px;">ภาพย่อชิ้นส่วน</th>
                <th style="min-width:110px;">STREET_RN</th>
                <th style="min-width:240px;">รหัส &amp; ชื่อหน่วยที่ดิน (คลิกไปแผนที่)</th>
                <th style="min-width:120px;">ระดับความเสี่ยง</th>
                <th style="text-align:right;">จำนวนชิ้น / กลุ่มแยก</th>
                <th style="text-align:right;">ระยะห่างชิ้นที่หลุดออก</th>
                <th style="text-align:right;">ระยะห่างสุดระหว่างชิ้น</th>
                <th class="no-print" style="width:105px;">แผนที่</th>
              </tr>
            </thead>
            <tbody id="body-disjoint"></tbody>
          </table>
        </div>
      </div>

      <div id="panel-spur" role="tabpanel" aria-labelledby="tab-spur" hidden>
        <div class="case-note">
          <strong>เคสที่ 2 (<code>road_spur_areas</code>):</strong> ถนนที่มีแขน/แง่งยื่นออกด้านข้างจากแนวหลัก (จุดสีแดงคือตำแหน่งแง่ง) — เลือกดูได้ทั้ง <strong>แง่งชัดเจน</strong> และ <strong>รวมแง่งขนาดกลาง</strong> (ตัดมุมโค้ง 90° ออกแล้ว)
        </div>
        <div class="toolbar no-print">
          <div class="pills" id="spur-pills">
            <button type="button" class="pill purple-pill active" data-mode="strict">แง่งชัดเจน (${(analysis.spurStrictCount || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill purple-pill" data-mode="all">รวมแง่งขนาดกลาง (${(analysis.spurItems?.length || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill danger-pill" data-mode="80">แง่งยื่นไกล ≥ 80 ม. (${(analysis.spurHighCount || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill purple-pill" data-mode="multi">มีหลายแง่ง ≥ 2 จุด (${(analysis.spurMultiCount || 0).toLocaleString('th-TH')})</button>
          </div>
          <input id="q-spur" type="search" aria-label="ค้นหารหัสหรือชื่อหน่วยในเคส แง่งยื่น" class="input" placeholder="ค้นหา STREET_RN / รหัสหน่วย / ชื่อถนน..." />
        </div>
        <p class="muted" id="label-spur" role="status" aria-live="polite" style="margin-bottom:10px;"></p>
        <div class="table-scroll">
          <table class="cmp">
            <thead>
              <tr>
                <th style="width:48px;">#</th>
                <th style="min-width:110px;">ภาพย่อ (จุดแดง=แง่ง)</th>
                <th style="min-width:110px;">STREET_RN</th>
                <th style="min-width:250px;">รหัส &amp; ชื่อหน่วยที่ดิน (คลิกไปแผนที่)</th>
                <th style="min-width:125px;">ระดับความเสี่ยง</th>
                <th style="text-align:right;">จำนวนแง่ง</th>
                <th style="text-align:right;">ระยะยื่นจากแนวหลัก</th>
                <th style="text-align:right;">สัดส่วนเทียบแนวหลัก</th>
                <th class="no-print" style="width:105px;">แผนที่</th>
              </tr>
            </thead>
            <tbody id="body-spur"></tbody>
          </table>
        </div>
      </div>

      <div id="panel-shape" role="tabpanel" aria-labelledby="tab-shape" hidden>
        <div class="case-note">
          <strong>เคสที่ 3 (<code>road_shape_anomalies</code>):</strong> ตรวจ <strong>เศษชิ้นจิ๋ว (Sliver &lt; 20 ตร.ม.)</strong> ที่หลุดติดมากับรูปแปลง และ <strong>รูปแปลงถนนบวมผิดปกติ</strong> (ความกว้างเฉลี่ย &gt; 30 ม. ไม่รวมทางหลวงแผ่นดิน/หมู่บ้าน/แหล่งน้ำ)
        </div>
        <div class="toolbar no-print">
          <div class="pills" id="shape-pills">
            <button type="button" class="pill warn-pill active" data-mode="all">ทั้งหมด (${(analysis.shapeItems?.length || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill danger-pill" data-mode="sliver">เศษชิ้นจิ๋ว &lt; 20 ตร.ม. (${(analysis.sliverCount || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill warn-pill" data-mode="fat">รูปแปลงบวม &gt; 30 ม. (${(analysis.fatCount || 0).toLocaleString('th-TH')})</button>
          </div>
          <input id="q-shape" type="search" aria-label="ค้นหารหัสหรือชื่อหน่วยในเคส ชิ้นจิ๋วหรือรูปบวม" class="input" placeholder="ค้นหา STREET_RN / รหัสหน่วย / ชื่อถนน..." />
        </div>
        <p class="muted" id="label-shape" role="status" aria-live="polite" style="margin-bottom:10px;"></p>
        <div class="table-scroll">
          <table class="cmp">
            <thead>
              <tr>
                <th style="width:48px;">#</th>
                <th style="min-width:110px;">ภาพย่อ</th>
                <th style="min-width:110px;">STREET_RN</th>
                <th style="min-width:250px;">รหัส &amp; ชื่อหน่วยที่ดิน (คลิกไปแผนที่)</th>
                <th style="min-width:130px;">ประเภทความผิดปกติ</th>
                <th style="text-align:right;">ชิ้นเล็กสุด (ตร.ม.)</th>
                <th style="text-align:right;">ความกว้างเฉลี่ย</th>
                <th style="text-align:right;">พื้นที่รวม (ตร.ม.)</th>
                <th class="no-print" style="width:105px;">แผนที่</th>
              </tr>
            </thead>
            <tbody id="body-shape"></tbody>
          </table>
        </div>
      </div>

      <div id="panel-dup" role="tabpanel" aria-labelledby="tab-dup" hidden>
        <div class="case-note">
          <strong>เคสที่ 4 (<code>road_duplicate_codes</code>):</strong> ตรวจ <strong><code>STREET_RN</code> ซ้ำ</strong>, <strong><code>STREET_CODE</code> ซ้ำ</strong>, และ <strong><code>STREET_NAME</code> ซ้ำ</strong> เฉพาะภายในสาขาเดียวกันและชั้นข้อมูล <code>road</code> เดียวกัน (อ่านจากฟิลด์จริง ไม่ใช้ <code>OGR_FID</code>)
        </div>
        <div class="toolbar no-print">
          <div class="pills" id="dup-pills">
            <button type="button" class="pill blue-pill active" data-mode="all">ทั้งหมด (${(analysis.dupItems?.length || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill danger-pill" data-mode="rn">STREET_RN ซ้ำ (${(analysis.dupRnCount || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill danger-pill" data-mode="code">STREET_CODE ซ้ำ (${(analysis.dupCodeCount || 0).toLocaleString('th-TH')})</button>
            <button type="button" class="pill blue-pill" data-mode="name">STREET_NAME ซ้ำ (${(analysis.dupNameCount || 0).toLocaleString('th-TH')})</button>
          </div>
          <input id="q-dup" type="search" aria-label="ค้นหารหัสหรือชื่อหน่วยในเคส รหัสหรือชื่อซ้ำ" class="input" placeholder="ค้นหา STREET_RN / STREET_CODE / ชื่อถนน..." />
        </div>
        <p class="muted" id="label-dup" role="status" aria-live="polite" style="margin-bottom:10px;"></p>
        <div class="table-scroll">
          <table class="cmp">
            <thead>
              <tr>
                <th style="width:48px;">#</th>
                <th style="min-width:110px;">STREET_RN</th>
                <th style="min-width:115px;">STREET_CODE</th>
                <th style="min-width:250px;">STREET_NAME (คลิกไปแผนที่)</th>
                <th style="text-align:right;min-width:110px;">STREET_VALUE</th>
                <th style="min-width:155px;">ฟิลด์ที่ซ้ำ</th>
                <th style="text-align:right;">จำนวนแถวที่ซ้ำ</th>
                <th class="no-print" style="width:105px;">แผนที่</th>
              </tr>
            </thead>
            <tbody id="body-dup"></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>

  <script>
    const DISJOINT_DATA = ${jsonDisjoint};
    const SPUR_DATA = ${jsonSpurs};
    const SHAPE_DATA = ${jsonShape};
    const DUP_DATA = ${jsonDup};
    let activeTab = "disjoint";
    let disjointMode = DISJOINT_DATA.some(r => r.maxNearestM >= 20) ? "20" : "all";
    let spurMode = "strict";
    let shapeMode = "all";
    let dupMode = "all";

    function escJs(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
    }

    function syncGpkgLink() {
      const p = new URLSearchParams(window.location.search);
      p.set("format", "gpkg");
      p.set("minGap", disjointMode === "all" ? "0" : disjointMode);
      p.set("spurTier", spurMode === "strict" ? "strict" : "medium");
      const a = document.getElementById("btn-export-gpkg");
      if (a) a.href = "/api/disjoint-units?" + p.toString();
    }

    function matchQ(r, q) {
      if (!q) return true;
      return String(r.streetRn || "").toLowerCase().includes(q)
        || String(r.code || "").toLowerCase().includes(q)
        || String(r.name || "").toLowerCase().includes(q)
        || String(r.streetValue ?? "").toLowerCase().includes(q);
    }

    function fmtVal(v) {
      return v != null ? Number(v).toLocaleString("th-TH") + " บ./ตร.ว." : "—";
    }

    function filteredDisjoint() {
      const q = document.getElementById("q-disjoint").value.trim().toLowerCase();
      return DISJOINT_DATA.filter(r => {
        if (disjointMode === "50" && r.maxNearestM < 50) return false;
        if (disjointMode === "20" && r.maxNearestM < 20) return false;
        if (disjointMode === "5" && r.maxNearestM < 5) return false;
        return matchQ(r, q);
      });
    }

    function filteredSpurs() {
      const q = document.getElementById("q-spur").value.trim().toLowerCase();
      return SPUR_DATA.filter(r => {
        if (spurMode === "strict" && r.tier !== "strict") return false;
        if (spurMode === "80" && r.spurM < 80) return false;
        if (spurMode === "multi" && r.branchCount < 2) return false;
        return matchQ(r, q);
      });
    }

    function filteredShape() {
      const q = document.getElementById("q-shape").value.trim().toLowerCase();
      return SHAPE_DATA.filter(r => {
        if (shapeMode === "sliver" && r.issueType !== "sliver" && r.issueType !== "both") return false;
        if (shapeMode === "fat" && r.issueType !== "fat" && r.issueType !== "both") return false;
        return matchQ(r, q);
      });
    }

    function filteredDup() {
      const q = document.getElementById("q-dup").value.trim().toLowerCase();
      return DUP_DATA.filter(r => {
        if (dupMode === "rn" && !r.isRnDup) return false;
        if (dupMode === "code" && !r.isCodeDup) return false;
        if (dupMode === "name" && !r.isNameDup) return false;
        return matchQ(r, q);
      });
    }

    function renderDisjoint() {
      syncGpkgLink();
    document.querySelectorAll("#disjoint-pills .pill").forEach(btn => btn.classList.toggle("active", btn.dataset.mode === disjointMode));
      const list = filteredDisjoint();
      document.getElementById("label-disjoint").textContent = "แสดง " + list.length.toLocaleString("th-TH") + " หน่วย (เรียงจากระยะห่างชิ้นที่หลุดออกมากที่สุด)";
      const tbody = document.getElementById("body-disjoint");
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#64748b;">ไม่พบหน่วยที่ดินที่เข้าเงื่อนไขในตัวกรองนี้</td></tr>';
        return;
      }
      tbody.innerHTML = list.map((r, idx) => {
        const href = '/?unit=' + encodeURIComponent(r.id) + '&expand=1';
        const sevBadge = r.maxNearestM >= 50
          ? '<span class="badge b-danger">หลุดไกลมาก ≥ 50 ม.</span>'
          : r.maxNearestM >= 20
            ? '<span class="badge b-warn">แยกคนละที่ 20–49 ม.</span>'
            : '<span class="badge b-muted">แยกชิ้น ' + r.maxNearestM + ' ม.</span>';
        const rowCls = r.maxNearestM >= 50 ? 'sev-high' : r.maxNearestM >= 20 ? 'sev-med' : '';
        return '<tr class="' + rowCls + '">'
          + '<td class="num" style="text-align:left;color:#64748b;">' + (idx + 1) + '</td>'
          + '<td>' + r.miniSvg + '</td>'
          + '<td class="unit-code">' + escJs(r.streetRn || "—") + '</td>'
          + '<td><div class="unit-code"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.code) + '</a> <span style="color:#64748b;font-weight:400;">(' + escJs(r.branch) + ')</span></div>'
          + '<div class="unit-title"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.name) + '<span class="unit-link-hint no-print">↗ แผนที่</span></a></div>'
          + (r.streetValue != null ? '<div style="font-size:11.5px;color:#475569;">STREET_VALUE: <strong>' + fmtVal(r.streetValue) + '</strong></div>' : '') + '</td>'
          + '<td>' + sevBadge + '</td>'
          + '<td class="num">' + r.partCount + ' ชิ้น / ' + r.clusterCount + ' กลุ่ม</td>'
          + '<td class="num" style="color:' + (r.maxNearestM >= 50 ? '#b91c1c' : r.maxNearestM >= 20 ? '#b45309' : '#334155') + ';">' + r.maxNearestM.toLocaleString("th-TH") + ' ม.</td>'
          + '<td class="num">' + r.maxPairM.toLocaleString("th-TH") + ' ม.</td>'
          + '<td class="no-print"><a class="btn" style="padding:4px 9px;font-size:12px;" href="' + href + '" target="road-data-workbench">ดูบนแผนที่ ↗</a></td>'
          + '</tr>';
      }).join("");
    }

    function renderSpurs() {
      syncGpkgLink();
      document.querySelectorAll("#spur-pills .pill").forEach(btn => btn.classList.toggle("active", btn.dataset.mode === spurMode));
      const list = filteredSpurs();
      document.getElementById("label-spur").textContent = "แสดง " + list.length.toLocaleString("th-TH") + " หน่วย (เรียงจากระดับความชัดและระยะแง่งยื่น)";
      const tbody = document.getElementById("body-spur");
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#64748b;">ไม่พบหน่วยที่ดินที่มีแง่งยื่นในตัวกรองนี้</td></tr>';
        return;
      }
      tbody.innerHTML = list.map((r, idx) => {
        const href = '/?unit=' + encodeURIComponent(r.id) + '&expand=1';
        const sevBadge = r.tier === 'strict' && r.spurM >= 100
          ? '<span class="badge b-danger">แง่งชัดเจน ≥ 100 ม.</span>'
          : r.tier === 'strict'
            ? '<span class="badge b-purple">แง่งชัดเจน 60–99 ม.</span>'
            : '<span class="badge b-warn">แง่งขนาดกลาง</span>';
        const rowCls = r.tier === 'strict' && r.spurM >= 100 ? 'sev-high' : r.tier === 'strict' ? 'sev-med' : '';
        return '<tr class="' + rowCls + '">'
          + '<td class="num" style="text-align:left;color:#64748b;">' + (idx + 1) + '</td>'
          + '<td>' + r.miniSvg + '</td>'
          + '<td class="unit-code">' + escJs(r.streetRn || "—") + '</td>'
          + '<td><div class="unit-code"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.code) + '</a> <span style="color:#64748b;font-weight:400;">(' + escJs(r.branch) + ')</span></div>'
          + '<div class="unit-title"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.name) + '<span class="unit-link-hint no-print">↗ แผนที่</span></a></div>'
          + (r.streetValue != null ? '<div style="font-size:11.5px;color:#475569;">STREET_VALUE: <strong>' + fmtVal(r.streetValue) + '</strong></div>' : '') + '</td>'
          + '<td>' + sevBadge + '</td>'
          + '<td class="num">' + r.branchCount + ' แง่ง</td>'
          + '<td class="num" style="color:' + (r.spurM >= 100 ? '#b91c1c' : '#6d28d9') + ';">' + r.spurM.toLocaleString("th-TH") + ' ม.</td>'
          + '<td class="num">' + r.ratio + '×</td>'
          + '<td class="no-print"><a class="btn" style="padding:4px 9px;font-size:12px;" href="' + href + '" target="road-data-workbench">ดูบนแผนที่ ↗</a></td>'
          + '</tr>';
      }).join("");
    }

    function renderShape() {
      document.querySelectorAll("#shape-pills .pill").forEach(btn => btn.classList.toggle("active", btn.dataset.mode === shapeMode));
      const list = filteredShape();
      document.getElementById("label-shape").textContent = "แสดง " + list.length.toLocaleString("th-TH") + " หน่วย";
      const tbody = document.getElementById("body-shape");
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#64748b;">ไม่พบหน่วยที่ดินที่เข้าเงื่อนไขในตัวกรองนี้</td></tr>';
        return;
      }
      tbody.innerHTML = list.map((r, idx) => {
        const href = '/?unit=' + encodeURIComponent(r.id) + '&expand=1';
        const typeBadge = r.issueType === 'both'
          ? '<span class="badge b-danger">ชิ้นจิ๋ว + บวม</span>'
          : r.issueType === 'sliver'
            ? '<span class="badge b-danger">เศษชิ้นจิ๋ว (' + r.sliverCount + ')</span>'
            : '<span class="badge b-warn">รูปแปลงบวม</span>';
        return '<tr class="' + (r.issueType !== 'fat' ? 'sev-high' : 'sev-med') + '">'
          + '<td class="num" style="text-align:left;color:#64748b;">' + (idx + 1) + '</td>'
          + '<td>' + r.miniSvg + '</td>'
          + '<td class="unit-code">' + escJs(r.streetRn || "—") + '</td>'
          + '<td><div class="unit-code"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.code) + '</a> <span style="color:#64748b;font-weight:400;">(' + escJs(r.branch) + ')</span></div>'
          + '<div class="unit-title"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.name) + '<span class="unit-link-hint no-print">↗ แผนที่</span></a></div>'
          + (r.streetValue != null ? '<div style="font-size:11.5px;color:#475569;">STREET_VALUE: <strong>' + fmtVal(r.streetValue) + '</strong></div>' : '') + '</td>'
          + '<td>' + typeBadge + '</td>'
          + '<td class="num">' + r.minPartM2.toLocaleString("th-TH") + ' ตร.ม.</td>'
          + '<td class="num" style="color:' + (r.avgWidthM > 30 ? '#b45309' : '#334155') + ';">' + r.avgWidthM.toLocaleString("th-TH") + ' ม.</td>'
          + '<td class="num">' + r.totalAreaM2.toLocaleString("th-TH") + '</td>'
          + '<td class="no-print"><a class="btn" style="padding:4px 9px;font-size:12px;" href="' + href + '" target="road-data-workbench">ดูบนแผนที่ ↗</a></td>'
          + '</tr>';
      }).join("");
    }

    function renderDup() {
      document.querySelectorAll("#dup-pills .pill").forEach(btn => btn.classList.toggle("active", btn.dataset.mode === dupMode));
      const list = filteredDup();
      document.getElementById("label-dup").textContent = "แสดง " + list.length.toLocaleString("th-TH") + " แถว";
      const tbody = document.getElementById("body-dup");
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:#64748b;">ไม่พบข้อมูลซ้ำในตัวกรองนี้</td></tr>';
        return;
      }
      tbody.innerHTML = list.map((r, idx) => {
        const href = '/?unit=' + encodeURIComponent(r.id) + '&expand=1';
        const badges = [
          r.isRnDup ? '<span class="badge b-danger">STREET_RN (' + r.rnDupCount + ')</span>' : '',
          r.isCodeDup ? '<span class="badge b-danger">STREET_CODE (' + r.codeDupCount + ')</span>' : '',
          r.isNameDup ? '<span class="badge b-blue">STREET_NAME (' + r.nameDupCount + ')</span>' : ''
        ].filter(Boolean).join(" ");
        const maxDup = Math.max(r.rnDupCount, r.codeDupCount, r.nameDupCount);
        return '<tr class="' + (r.isRnDup || r.isCodeDup ? 'sev-high' : '') + '">'
          + '<td class="num" style="text-align:left;color:#64748b;">' + (idx + 1) + '</td>'
          + '<td class="unit-code">' + escJs(r.streetRn || "—") + '</td>'
          + '<td class="unit-code"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.code || "—") + '</a></td>'
          + '<td><div class="unit-title"><a class="unit-link" href="' + href + '" target="road-data-workbench">' + escJs(r.name) + '<span class="unit-link-hint no-print">↗ แผนที่</span></a></div></td>'
          + '<td class="num">' + fmtVal(r.streetValue) + '</td>'
          + '<td>' + badges + '</td>'
          + '<td class="num">' + maxDup + ' แถว</td>'
          + '<td class="no-print"><a class="btn" style="padding:4px 9px;font-size:12px;" href="' + href + '" target="road-data-workbench">ดูบนแผนที่ ↗</a></td>'
          + '</tr>';
      }).join("");
    }

    function setTab(tab) {
      activeTab = tab;
      for (const t of ["disjoint", "spur", "shape", "dup"]) {
        document.getElementById("panel-" + t).hidden = t !== tab;
        document.getElementById("tab-" + t).setAttribute("aria-selected", String(t === tab));
        document.getElementById("tab-" + t).tabIndex = t === tab ? 0 : -1;
        document.getElementById("tab-" + t).className = "case-tab" + (t === tab ? " active-" + t : "");
      }
    }

    for (const t of ["disjoint", "spur", "shape", "dup"]) {
      document.getElementById("tab-" + t).addEventListener("click", () => setTab(t));
    }
    document.querySelectorAll("#disjoint-pills .pill").forEach(btn => btn.addEventListener("click", () => { disjointMode = btn.dataset.mode; renderDisjoint(); }));
    document.querySelectorAll("#spur-pills .pill").forEach(btn => btn.addEventListener("click", () => { spurMode = btn.dataset.mode; renderSpurs(); }));
    document.querySelectorAll("#shape-pills .pill").forEach(btn => btn.addEventListener("click", () => { shapeMode = btn.dataset.mode; renderShape(); }));
    document.querySelectorAll("#dup-pills .pill").forEach(btn => btn.addEventListener("click", () => { dupMode = btn.dataset.mode; renderDup(); }));
    document.getElementById("q-disjoint").addEventListener("input", renderDisjoint);
    document.getElementById("q-spur").addEventListener("input", renderSpurs);
    document.getElementById("q-shape").addEventListener("input", renderShape);
    document.getElementById("q-dup").addEventListener("input", renderDup);

      document.querySelector('[role="tablist"]').addEventListener('keydown', event => {
      const tabs = ['disjoint', 'spur', 'shape', 'dup'];
      if (!event.target || event.target.getAttribute('role') !== 'tab') return;
      const index = tabs.indexOf(activeTab);
      const next = event.key === 'ArrowRight' ? (index+1)%tabs.length : event.key === 'ArrowLeft' ? (index+tabs.length-1)%tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 : -1;
      if (next < 0) return;
      event.preventDefault(); setTab(tabs[next]); document.getElementById('tab-'+tabs[next]).focus();
    });
    document.getElementById("btn-export-csv").addEventListener("click", () => {
      const csvCell = v => '"' + (/^[=+@-]/u.test(String(v ?? "").trimStart()) ? "'" : "") + String(v ?? "").replace(/"/g, '""') + '"';
      let headers, list, filename;
      if (activeTab === "disjoint") {
        list = filteredDisjoint();
        headers = ["STREET_RN", "STREET_CODE", "STREET_NAME", "STREET_VALUE", "branch", "partCount", "clusterCount", "maxNearestM", "maxPairM", "centerLat", "centerLng"];
        filename = "disjoint-road-units.csv";
      } else if (activeTab === "spur") {
        list = filteredSpurs();
        headers = ["STREET_RN", "STREET_CODE", "STREET_NAME", "STREET_VALUE", "branch", "tier", "branchCount", "spurM", "ratio", "centerLat", "centerLng"];
        filename = "spur-road-units.csv";
      } else if (activeTab === "shape") {
        list = filteredShape();
        headers = ["STREET_RN", "STREET_CODE", "STREET_NAME", "STREET_VALUE", "branch", "issueType", "sliverCount", "minPartM2", "avgWidthM", "totalAreaM2", "centerLat", "centerLng"];
        filename = "shape-anomaly-road-units.csv";
      } else {
        list = filteredDup();
        headers = ["STREET_RN", "STREET_CODE", "STREET_NAME", "STREET_VALUE", "branch", "dupFlags", "rnDupCount", "codeDupCount", "nameDupCount", "centerLat", "centerLng"];
        filename = "duplicate-code-road-units.csv";
      }
      const valFor = (r, h) => h === "STREET_RN" ? r.streetRn : h === "STREET_CODE" ? r.code : h === "STREET_NAME" ? r.name : h === "STREET_VALUE" ? (r.streetValue ?? "") : r[h];
      const lines = [headers.join(","), ...list.map(r => headers.map(h => csvCell(valFor(r, h))).join(","))];
      const blob = new Blob(["\\uFEFF" + lines.join("\\r\\n")], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      const csvUrl = URL.createObjectURL(blob);
      a.href = csvUrl;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(csvUrl), 2000);
    });

    renderDisjoint();
    renderSpurs();
    renderShape();
    renderDup();
  </script>
</body>
</html>`;
}
