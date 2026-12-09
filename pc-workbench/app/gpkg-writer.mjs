import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const GPKG_APP_ID = 0x47504B47; // 'GPKG'
const GPKG_USER_VERSION = 10200; // GeoPackage 1.2.0 (widely compatible with ArcGIS Pro & QGIS)
const WGS84_WKT = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';

function closeRing(ring) {
  if (!ring.length) return ring;
  const [x0, y0] = ring[0];
  const [xn, yn] = ring[ring.length - 1];
  return x0 === xn && y0 === yn ? ring : [...ring, [x0, y0]];
}

function encodeWkbPolygon(rings) {
  const closed = rings.map(closeRing).filter(r => r.length >= 4);
  let byteLen = 1 + 4 + 4;
  for (const r of closed) byteLen += 4 + r.length * 16;
  const buf = Buffer.allocUnsafe(byteLen);
  let off = 0;
  buf.writeUInt8(1, off); off += 1; // little-endian
  buf.writeUInt32LE(3, off); off += 4; // Polygon
  buf.writeUInt32LE(closed.length, off); off += 4;
  for (const r of closed) {
    buf.writeUInt32LE(r.length, off); off += 4;
    for (const [x, y] of r) {
      buf.writeDoubleLE(x, off); off += 8;
      buf.writeDoubleLE(y, off); off += 8;
    }
  }
  return buf;
}

function encodeWkbMultiPolygon(polys) {
  const polyBufs = polys.map(encodeWkbPolygon);
  const totalLen = 1 + 4 + 4 + polyBufs.reduce((s, b) => s + b.length, 0);
  const buf = Buffer.allocUnsafe(totalLen);
  let off = 0;
  buf.writeUInt8(1, off); off += 1; // little-endian
  buf.writeUInt32LE(6, off); off += 4; // MultiPolygon
  buf.writeUInt32LE(polyBufs.length, off); off += 4;
  for (const pb of polyBufs) {
    pb.copy(buf, off);
    off += pb.length;
  }
  return buf;
}

function encodeWkbPoint(coord) {
  const buf = Buffer.allocUnsafe(1 + 4 + 16);
  buf.writeUInt8(1, 0); // little-endian
  buf.writeUInt32LE(1, 1); // Point
  buf.writeDoubleLE(Number(coord[0]), 5);
  buf.writeDoubleLE(Number(coord[1]), 13);
  return buf;
}

function encodeWkbLineString(coords) {
  const buf = Buffer.allocUnsafe(1 + 4 + 4 + coords.length * 16);
  let off = 0;
  buf.writeUInt8(1, off); off += 1; // little-endian
  buf.writeUInt32LE(2, off); off += 4; // LineString
  buf.writeUInt32LE(coords.length, off); off += 4;
  for (const [x, y] of coords) {
    buf.writeDoubleLE(Number(x), off); off += 8;
    buf.writeDoubleLE(Number(y), off); off += 8;
  }
  return buf;
}

function geometryBbox(geom) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const visit = ring => {
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  };
  if (geom.type === 'Point') {
    visit([geom.coordinates]);
  } else if (geom.type === 'LineString') {
    visit(geom.coordinates);
  } else if (geom.type === 'Polygon') {
    for (const r of geom.coordinates) visit(r);
  } else if (geom.type === 'MultiPolygon') {
    for (const p of geom.coordinates) for (const r of p) visit(r);
  }
  return [minX, minY, maxX, maxY];
}

function encodeGpkgGeometry(geom, srsId = 4326) {
  const [minX, minY, maxX, maxY] = geometryBbox(geom);
  const wkb = geom.type === 'Point'
    ? encodeWkbPoint(geom.coordinates)
    : geom.type === 'LineString'
      ? encodeWkbLineString(geom.coordinates)
      : geom.type === 'MultiPolygon'
        ? encodeWkbMultiPolygon(geom.coordinates)
        : encodeWkbPolygon(geom.coordinates);
  // GeoPackage Binary Header: magic 'GP' (2B), version 0 (1B), flags 0x03 (little-endian + XY envelope = 0b00000011) (1B), srs_id (4B), envelope (32B)
  const header = Buffer.allocUnsafe(8 + 32);
  header.writeUInt8(0x47, 0); // 'G'
  header.writeUInt8(0x50, 1); // 'P'
  header.writeUInt8(0, 2);    // version 0
  header.writeUInt8(0x03, 3); // little-endian (bit 0 = 1) + envelope XY (bits 1-3 = 1 -> 0x02)
  header.writeInt32LE(srsId, 4);
  header.writeDoubleLE(minX, 8);
  header.writeDoubleLE(maxX, 16);
  header.writeDoubleLE(minY, 24);
  header.writeDoubleLE(maxY, 32);
  return Buffer.concat([header, wkb]);
}

function initGpkgSchema(db) {
  db.exec(`
    PRAGMA application_id = ${GPKG_APP_ID};
    PRAGMA user_version = ${GPKG_USER_VERSION};

    CREATE TABLE gpkg_spatial_ref_sys (
      srs_name TEXT NOT NULL,
      srs_id INTEGER NOT NULL PRIMARY KEY,
      organization TEXT NOT NULL,
      organization_coordsys_id INTEGER NOT NULL,
      definition TEXT NOT NULL,
      description TEXT
    );

    CREATE TABLE gpkg_contents (
      table_name TEXT NOT NULL PRIMARY KEY,
      data_type TEXT NOT NULL,
      identifier TEXT UNIQUE,
      description TEXT DEFAULT '',
      last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE,
      srs_id INTEGER,
      CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
    );

    CREATE TABLE gpkg_geometry_columns (
      table_name TEXT NOT NULL,
      column_name TEXT NOT NULL,
      geometry_type_name TEXT NOT NULL,
      srs_id INTEGER NOT NULL,
      z TINYINT NOT NULL,
      m TINYINT NOT NULL,
      CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
      CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
      CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
    );

    CREATE TABLE gpkg_extensions (
      table_name TEXT,
      column_name TEXT,
      extension_name TEXT NOT NULL,
      definition TEXT NOT NULL,
      scope TEXT NOT NULL,
      CONSTRAINT ge_tce UNIQUE (table_name, column_name, extension_name)
    );

    CREATE TABLE gpkg_tile_matrix_set (
      table_name TEXT NOT NULL PRIMARY KEY,
      srs_id INTEGER NOT NULL,
      min_x DOUBLE NOT NULL, min_y DOUBLE NOT NULL, max_x DOUBLE NOT NULL, max_y DOUBLE NOT NULL,
      CONSTRAINT fk_gtms_table_name FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
      CONSTRAINT fk_gtms_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
    );

    CREATE TABLE gpkg_tile_matrix (
      table_name TEXT NOT NULL,
      zoom_level INTEGER NOT NULL,
      matrix_width INTEGER NOT NULL,
      matrix_height INTEGER NOT NULL,
      tile_width INTEGER NOT NULL,
      tile_height INTEGER NOT NULL,
      pixel_x_size DOUBLE NOT NULL,
      pixel_y_size DOUBLE NOT NULL,
      CONSTRAINT pk_ttm PRIMARY KEY (table_name, zoom_level),
      CONSTRAINT fk_tmm_table_name FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name)
    );

    CREATE TABLE gpkg_ogr_contents (
      table_name TEXT NOT NULL PRIMARY KEY,
      feature_count INTEGER DEFAULT NULL
    );
  `);

  const insSrs = db.prepare(`INSERT INTO gpkg_spatial_ref_sys(srs_name,srs_id,organization,organization_coordsys_id,definition,description) VALUES(?,?,?,?,?,?)`);
  insSrs.run('Undefined cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system');
  insSrs.run('Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system');
  insSrs.run('WGS 84 geodetic', 4326, 'EPSG', 4326, WGS84_WKT, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid');
}

export function buildGeoPackageBuffer(layers = []) {
  const dir = mkdtempSync(join(tmpdir(), 'road-gpkg-'));
  const filePath = join(dir, 'export.gpkg');
  try {
    const db = new DatabaseSync(filePath);
    try {
      initGpkgSchema(db);
      const now = new Date().toISOString();
      const insContents = db.prepare(`INSERT INTO gpkg_contents(table_name,data_type,identifier,description,last_change,min_x,min_y,max_x,max_y,srs_id)
        VALUES(?,?,?,?,?,?,?,?,?,4326)`);
      const insGeomCol = db.prepare(`INSERT INTO gpkg_geometry_columns(table_name,column_name,geometry_type_name,srs_id,z,m)
        VALUES(?,'geom',?,4326,0,0)`);
      const insExt = db.prepare(`INSERT INTO gpkg_extensions(table_name,column_name,extension_name,definition,scope)
        VALUES(?,'geom','gpkg_rtree_index','http://www.geopackage.org/spec120/#extension_rtree','write-only')`);
      const insOgr = db.prepare(`INSERT INTO gpkg_ogr_contents(table_name,feature_count) VALUES(?,?)`);

      for (const layer of layers) {
        const tableName = String(layer.name).replace(/[^a-zA-Z0-9_]/g, '_');
        const geomType = layer.geometryType || 'MULTIPOLYGON';
        const columns = layer.columns || [];
        const colDefs = columns.map(c => `"${c.name}" ${c.type}`).join(', ');
        db.exec(`CREATE TABLE "${tableName}" (fid INTEGER PRIMARY KEY AUTOINCREMENT, geom ${geomType}${colDefs ? ', ' + colDefs : ''})`);
        const rtreeName = `rtree_${tableName}_geom`;
        db.exec(`CREATE VIRTUAL TABLE "${rtreeName}" USING rtree(id, minx, maxx, miny, maxy)`);

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        let count = 0;
        const placeholders = ['?', ...columns.map(() => '?')].join(', ');
        const colNames = ['geom', ...columns.map(c => `"${c.name}"`)].join(', ');
        const insertRow = db.prepare(`INSERT INTO "${tableName}" (${colNames}) VALUES (${placeholders})`);
        const insertRtree = db.prepare(`INSERT INTO "${rtreeName}" (id, minx, maxx, miny, maxy) VALUES (?, ?, ?, ?, ?)`);

        db.exec('BEGIN');
        try {
          for (const feat of layer.features || []) {
            if (!feat?.geometry) continue;
            const [bx0, by0, bx1, by1] = geometryBbox(feat.geometry);
            if (!Number.isFinite(bx0)) continue;
            if (bx0 < minX) minX = bx0;
            if (by0 < minY) minY = by0;
            if (bx1 > maxX) maxX = bx1;
            if (by1 > maxY) maxY = by1;
            const gpkgGeom = encodeGpkgGeometry(feat.geometry, 4326);
            const vals = columns.map(c => feat.properties?.[c.name] ?? null);
            const res = insertRow.run(gpkgGeom, ...vals);
            insertRtree.run(res.lastInsertRowid, bx0, bx1, by0, by1);
            count++;
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }

        insContents.run(
          tableName, 'features', tableName, layer.description || '', now,
          Number.isFinite(minX) ? minX : null,
          Number.isFinite(minY) ? minY : null,
          Number.isFinite(maxX) ? maxX : null,
          Number.isFinite(maxY) ? maxY : null
        );
        insGeomCol.run(tableName, geomType);
        insExt.run(tableName);
        insOgr.run(tableName, count);
      }
    } finally {
      db.close();
    }
    return readFileSync(filePath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function decodeWkbGeometry(buf, offset = 0) {
  const le = buf.readUInt8(offset) === 1;
  const readU32 = o => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const readF64 = o => (le ? buf.readDoubleLE(o) : buf.readDoubleBE(o));
  const rawType = readU32(offset + 1);
  const hasZ = (rawType & 0x80000000) !== 0 || (rawType >= 1000 && rawType < 2000) || (rawType >= 3000 && rawType < 4000);
  const hasM = (rawType & 0x40000000) !== 0 || (rawType >= 2000 && rawType < 4000);
  const baseType = (rawType & 0x0fffffff) % 1000;
  const stride = 16 + (hasZ ? 8 : 0) + (hasM ? 8 : 0);
  let pos = offset + 5;

  const readRing = () => {
    const n = readU32(pos); pos += 4;
    const pts = new Array(n);
    for (let i = 0; i < n; i++) {
      pts[i] = [readF64(pos), readF64(pos + 8)];
      pos += stride;
    }
    return pts;
  };

  if (baseType === 3) { // Polygon
    const numRings = readU32(pos); pos += 4;
    const rings = [];
    for (let r = 0; r < numRings; r++) rings.push(readRing());
    return { geometry: { type: 'Polygon', coordinates: rings }, nextOffset: pos };
  }
  if (baseType === 6) { // MultiPolygon
    const numPolys = readU32(pos); pos += 4;
    const polys = [];
    for (let p = 0; p < numPolys; p++) {
      const sub = decodeWkbGeometry(buf, pos);
      if (sub.geometry?.type === 'Polygon') polys.push(sub.geometry.coordinates);
      pos = sub.nextOffset;
    }
    return { geometry: { type: 'MultiPolygon', coordinates: polys }, nextOffset: pos };
  }
  return { geometry: null, nextOffset: buf.length };
}

export function decodeGpkgBlob(blob) {
  if (!blob || blob.length < 13) return null;
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (buf[0] !== 0x47 || buf[1] !== 0x50) return null; // 'GP'
  const flags = buf[3];
  const empty = (flags & 0x10) !== 0;
  if (empty) return null;
  const envType = (flags >> 1) & 0x07;
  const envSizes = [0, 32, 48, 48, 64];
  const headerLen = 8 + (envSizes[envType] ?? 0);
  if (headerLen >= buf.length) return null;
  return decodeWkbGeometry(buf, headerLen).geometry;
}

function shiftGeom(geom, dLng, dLat) {
  if (!geom || (!dLng && !dLat)) return geom;
  const shiftRing = r => r.map(([x, y]) => [x + dLng, y + dLat]);
  if (geom.type === 'Polygon') return { type: 'Polygon', coordinates: geom.coordinates.map(shiftRing) };
  if (geom.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: geom.coordinates.map(p => p.map(shiftRing)) };
  return geom;
}

function detectDatumShift(db, { unitCode = '', streetRn = '', unitBbox = null } = {}) {
  if (!unitBbox) return [0, 0];
  const roadGc = db.prepare(`SELECT column_name FROM gpkg_geometry_columns WHERE table_name='road'`).get();
  if (!roadGc) return [0, 0];
  const rtreeRoad = `rtree_road_${roadGc.column_name}`;
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE name=?`).get(rtreeRoad)) return [0, 0];
  const roadCols = new Set(db.prepare(`PRAGMA table_info(road)`).all().map(c => c.name));
  const codeCol = roadCols.has('STREET_CODE') ? 'STREET_CODE' : roadCols.has('STREET_COD') ? 'STREET_COD' : null;
  const codeSql = codeCol ? `p."${codeCol}" AS street_code,` : `NULL AS street_code,`;
  let candidates = [];
  if (streetRn && roadCols.has('STREET_RN')) {
    candidates = db.prepare(`SELECT ${codeSql} r.minx, r.miny, r.maxx, r.maxy FROM road p JOIN "${rtreeRoad}" r ON p.rowid=r.id WHERE CAST(p.STREET_RN AS TEXT)=?`).all(String(streetRn));
  }
  if (!candidates.length && unitCode && codeCol) {
    candidates = db.prepare(`SELECT ${codeSql} r.minx, r.miny, r.maxx, r.maxy FROM road p JOIN "${rtreeRoad}" r ON p.rowid=r.id WHERE CAST(p."${codeCol}" AS TEXT)=?`).all(String(unitCode));
  }
  if (!candidates.length) return [0, 0];
  const [s, w, n, e] = unitBbox;
  if (unitCode) {
    const sameCode = candidates.filter(row => String(row.street_code ?? '') === String(unitCode));
    if (sameCode.length) candidates = sameCode;
  }
  const centerDistance = row => Math.hypot((w + e - row.minx - row.maxx) / 2, (s + n - row.miny - row.maxy) / 2);
  const match = candidates.reduce((best, row) => centerDistance(row) < centerDistance(best) ? row : best);
  const dLng = ((w + e) / 2) - ((match.minx + match.maxx) / 2);
  const dLat = ((s + n) / 2) - ((match.miny + match.maxy) / 2);
  // Apply datum shift only when within reasonable Indian1975/WGS84 offset (< 0.01 deg ~ 1 km)
  if (!Number.isFinite(dLng) || !Number.isFinite(dLat) || Math.hypot(dLng, dLat) > 0.01) return [0, 0];
  return [dLng, dLat];
}

export function readGpkgParcelsInBbox(gpkgPath, [south, west, north, east], { limit = 1500, unitCode = '', streetRn = '', unitBbox = null } = {}) {
  const db = new DatabaseSync(gpkgPath, { readOnly: true });
  try {
    const gc = db.prepare(`SELECT column_name FROM gpkg_geometry_columns WHERE table_name='parcels'`).get();
    if (!gc) return { features: [], truncated: false, datumShift: [0, 0] };
    const geomCol = gc.column_name;
    const rtreeName = `rtree_parcels_${geomCol}`;
    const hasRtree = Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE name=?`).get(rtreeName));
    if (!hasRtree) return { features: [], truncated: false, datumShift: [0, 0] };

    const [dLng, dLat] = detectDatumShift(db, { unitCode, streetRn, unitBbox });
    const cols = new Set(db.prepare(`PRAGMA table_info(parcels)`).all().map(c => c.name));
    const pick = name => (cols.has(name) ? `p."${name}" AS "${name}"` : `NULL AS "${name}"`);
    const sql = `SELECT p."${geomCol}" AS __geom, ${pick('PARCEL_TYPE')}, ${pick('LAND_NO')}, ${pick('CHANOD_NO')}
      FROM parcels p
      JOIN "${rtreeName}" r ON p.rowid = r.id
      WHERE r.maxx >= ? AND r.minx <= ? AND r.maxy >= ? AND r.miny <= ?
      LIMIT ?`;
    const rows = db.prepare(sql).all(west - dLng, east - dLng, south - dLat, north - dLat, limit + 1);
    const truncated = rows.length > limit;
    const features = [];
    for (const row of rows.slice(0, limit)) {
      const rawGeom = decodeGpkgBlob(row.__geom);
      if (!rawGeom) continue;
      const geometry = shiftGeom(rawGeom, dLng, dLat);
      features.push({
        type: 'Feature',
        properties: {
          parcelType: row.PARCEL_TYPE != null ? Number(row.PARCEL_TYPE) : null,
          landNo: row.LAND_NO ?? '',
          chanodNo: row.CHANOD_NO ?? ''
        },
        geometry
      });
    }
    return { features, truncated, datumShift: [dLng, dLat] };
  } finally {
    db.close();
  }
}

export function readGpkgRoadFeatureCollection(gpkgPath, { datumShift = [0, 0] } = {}) {
  const db = new DatabaseSync(gpkgPath, { readOnly: true });
  try {
    const gc = db.prepare(`SELECT column_name FROM gpkg_geometry_columns WHERE table_name='road'`).get();
    if (!gc) throw Error('ไม่พบชั้นข้อมูล road ในไฟล์ GeoPackage');
    const geomCol = gc.column_name;
    const rows = db.prepare(`SELECT rowid AS __rowid, * FROM road`).all();
    const [dLng, dLat] = datumShift;
    const seenIds = new Set();
    const features = [];
    for (const row of rows) {
      const rawGeom = decodeGpkgBlob(row[geomCol]);
      if (!rawGeom) continue;
      const geometry = (dLng || dLat) ? shiftGeom(rawGeom, dLng, dLat) : rawGeom;
      const props = {};
      for (const [k, v] of Object.entries(row)) {
        if (k === geomCol || k === '__rowid') continue;
        if (v instanceof Uint8Array) continue;
        props[k] = v;
      }
      const code = String(props.STREET_CODE ?? props.STREET_COD ?? '').trim();
      const name = String(props.STREET_NAME ?? props.STREET_NAM ?? code ?? 'ไม่ระบุชื่อ').trim();
      const branch = String(props.BRANCH_CODE ?? props.BRANCH_COD ?? '').trim();
      const province = String(props.CHANGWAT_CODE ?? props.CHANGWAT_C ?? (/^\d{8}$/.test(branch) ? branch.slice(0, 2) : '')).trim();
      const streetRn = props.STREET_RN != null && String(props.STREET_RN).trim() !== '' ? String(props.STREET_RN).trim() : '';
      props.STREET_COD = code;
      props.STREET_CODE = code;
      props.STREET_NAM = name;
      props.STREET_NAME = name;
      props.BRANCH_COD = branch;
      props.BRANCH_CODE = branch;
      if (province) {
        props.CHANGWAT_C = province;
        props.CHANGWAT_CODE = province;
      }
      if (props.STREET_VALUE != null && props.STREET_VAL == null) props.STREET_VAL = props.STREET_VALUE;
      if (props.STREET_WIDTH != null && props.STREET_WID == null) props.STREET_WID = props.STREET_WIDTH;
      if (props.STREET_AREA != null && props.STREET_ARE == null) props.STREET_ARE = props.STREET_AREA;
      if (props.STREET_DEPTH != null && props.STREET_DEP == null) props.STREET_DEP = props.STREET_DEPTH;
      if (props.STREET_TYPE != null && props.STREET_TYP == null) props.STREET_TYP = props.STREET_TYPE;
      const fid = streetRn || (props.OGR_FID != null ? String(props.OGR_FID) : '') || (props.OBJECTID != null ? String(props.OBJECTID) : String(row.__rowid));
      let id = fid;
      if (!id || seenIds.has(id)) {
        id = `${fid || code || 'u'}:${row.__rowid}`;
      }
      seenIds.add(id);
      features.push({ type: 'Feature', id, properties: props, geometry });
    }
    return { type: 'FeatureCollection', features };
  } finally {
    db.close();
  }
}

export function buildFieldDiscoveriesGpkg(rows = [], { includePhone = false } = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), 'discoveries-gpkg-'));
  const gpkgPath = join(tmpDir, 'field-discoveries.gpkg');
  try {
    const db = new DatabaseSync(gpkgPath);
    try {
      initGpkgSchema(db);
      const now = new Date().toISOString();
      const sales = rows.filter(r => r.kind === 'new_sale_parcel' && r.geometry?.type === 'Point');
      const roads = rows.filter(r => r.kind === 'new_road_unit' && r.geometry?.type === 'LineString');

      const registerLayer = (tableName, geomType, colsSql, items, insertRow) => {
        db.exec(`CREATE TABLE ${tableName} (fid INTEGER PRIMARY KEY AUTOINCREMENT, geom BLOB, ${colsSql})`);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const item of items) {
          const [x0, y0, x1, y1] = geometryBbox(item.geometry);
          if (x0 < minX) minX = x0; if (x1 > maxX) maxX = x1;
          if (y0 < minY) minY = y0; if (y1 > maxY) maxY = y1;
          insertRow(item, encodeGpkgGeometry(item.geometry, 4326));
        }
        if (!Number.isFinite(minX)) { minX = 97; minY = 5; maxX = 106; maxY = 21; }
        db.prepare(`INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id)
          VALUES (?, 'features', ?, ?, ?, ?, ?, ?, ?, 4326)`).run(tableName, tableName, tableName, now, minX, minY, maxX, maxY);
        db.prepare(`INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m)
          VALUES (?, 'geom', ?, 4326, 0, 0)`).run(tableName, geomType);
      };

      const phoneColSql = includePhone ? 'seller_phone TEXT, ' : '';
      registerLayer(
        'new_sale_parcels',
        'POINT',
        `discovery_id TEXT, branch_code TEXT, title TEXT, status TEXT, pc_status TEXT, location_origin TEXT, reviewer TEXT, device_id TEXT, asking_price REAL, price_unit TEXT, area_text TEXT, ${phoneColSql}land_condition TEXT, constr_status TEXT, adjust_distance_m REAL, note TEXT, photo_count INTEGER, created_at TEXT`,
        sales,
        (r, blob) => {
          const baseArgs = [
            blob, r.id, r.branch_code || '', r.title || '', r.status || '', r.pc_status || '', r.location_origin || '',
            r.reviewer || '', r.device_id || '', r.asking_price ?? null, r.price_unit || 'total', r.area_text || ''
          ];
          if (includePhone) baseArgs.push(r.seller_phone || '');
          baseArgs.push(
            r.land_condition || '', r.constr_status || '', r.adjust_distance_m ?? null,
            r.note || '', Array.isArray(r.photos) ? r.photos.length : 0, r.created_at || ''
          );
          const qs = baseArgs.map(() => '?').join(',');
          const cols = `geom, discovery_id, branch_code, title, status, pc_status, location_origin, reviewer, device_id, asking_price, price_unit, area_text, ${includePhone ? 'seller_phone, ' : ''}land_condition, constr_status, adjust_distance_m, note, photo_count, created_at`;
          db.prepare(`INSERT INTO new_sale_parcels (${cols}) VALUES (${qs})`).run(...baseArgs);
        }
      );

      registerLayer(
        'new_road_units',
        'LINESTRING',
        `discovery_id TEXT, branch_code TEXT, title TEXT, status TEXT, pc_status TEXT, location_origin TEXT, reviewer TEXT, device_id TEXT, road_surface TEXT, est_carriageway_m REAL, est_row_m REAL, length_m REAL, adjust_distance_m REAL, note TEXT, photo_count INTEGER, created_at TEXT`,
        roads,
        (r, blob) => {
          db.prepare(`INSERT INTO new_road_units (geom, discovery_id, branch_code, title, status, pc_status, location_origin, reviewer, device_id, road_surface, est_carriageway_m, est_row_m, length_m, adjust_distance_m, note, photo_count, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            blob, r.id, r.branch_code || '', r.title || '', r.status || '', r.pc_status || '', r.location_origin || '',
            r.reviewer || '', r.device_id || '', r.road_surface || '', r.est_carriageway_m ?? null, r.est_row_m ?? null,
            r.length_m ?? null, r.adjust_distance_m ?? null, r.note || '', Array.isArray(r.photos) ? r.photos.length : 0, r.created_at || ''
          );
        }
      );
    } finally {
      db.close();
    }
    return readFileSync(gpkgPath);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
