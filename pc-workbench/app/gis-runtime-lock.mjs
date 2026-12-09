// Baselines measured and exercised with synthetic fixtures on 2026-12-08.
// Never install into or upgrade QGIS's managed Python environment.
export const gisRuntimeLock = Object.freeze({
  node: '26.14.0',
  profiles: {
    qgis: { python:'3.12.15', shapely:'2.1.2', pyproj:'3.8.0', pyogrio:'0.13.0', numpy:'2.4.6', gdal:'3.13.3', proj:'9.8.1', geos:'3.14.1' },
    standalone: { python:'3.14.3', shapely:'2.2.0', pyproj:'3.8.0', pyogrio:'0.13.0', numpy:'2.5.5', gdal:'3.12.4', proj:'9.8.1', geos:'3.14.1' }
  }
});
export function pinnedGisPackages(packages) {
  const pins=gisRuntimeLock.profiles.standalone;
  return [...new Set([...packages,'numpy'])].map(name=>{
    if(!pins[name]) throw Error('ไม่มีรุ่น GIS ที่ทดสอบสำหรับแพ็กเกจ '+name);
    return name+'=='+pins[name];
  });
}
export function gisVersionDifferences(versions, kind) {
  const expected=gisRuntimeLock.profiles[kind==='qgis'?'qgis':'standalone'];
  return Object.entries(expected).filter(([name,value])=>versions?.[name]!==value).map(([name,value])=>({name,expected:value,actual:versions?.[name]||'not installed'}));
}
