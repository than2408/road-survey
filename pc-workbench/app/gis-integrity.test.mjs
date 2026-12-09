import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { discoverPythons } from './runtime-setup.mjs';
import { validatePolygonTopology } from './geometry-validation.mjs';
import { createAreaComparison } from './zoning.mjs';
import { distanceToUnit, bounds } from './geo.mjs';
import { gisRuntimeLock, pinnedGisPackages, gisVersionDifferences } from './gis-runtime-lock.mjs';

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const poly=(...coordinates)=>({type:'Polygon',coordinates});
const multi=(...parts)=>({type:'MultiPolygon',coordinates:parts.map(p=>p.coordinates)});
async function python(code,input) {
 const candidates=await discoverPythons();
 const p=candidates.find(p=>p.kind==='override')||candidates.find(p=>p.kind==='managed')||candidates.find(p=>p.kind==='qgis')||candidates.find(p=>p.kind==='standalone');
 assert.ok(p,'GIS Python is required for cross-engine verification');
 return new Promise((resolve,reject)=>{
  const child=execFile(p.python,['-B','-c',code],{env:p.env,windowsHide:true,timeout:30000,maxBuffer:4*1024*1024},(e,out)=>e?reject(e):resolve(JSON.parse(out)));
  child.stdin.end(JSON.stringify(input));
 });
}
test('MultiPolygon topology agrees with GEOS for overlaps, holes, containment and point contacts',async()=>{
 const outer=poly(rect(104,15,.04,.04)),donut=poly(rect(104,15,.04,.04),rect(104.01,15.01,.02,.02));
 const cases=[outer,donut,multi(outer,poly(rect(105,15,.01,.01))),multi(outer,poly(rect(104.04,15.04,.01,.01))),
  multi(outer,outer),multi(outer,poly(rect(104.02,15.02,.04,.04))),multi(outer,poly(rect(104.01,15.01,.01,.01))),
  multi(outer,poly(rect(104.04,15,.01,.01))),multi(donut,poly(rect(104.015,15.015,.005,.005))),
  poly([[104,15],[104.02,15.02],[104,15.02],[104.01,15],[104,15]]),poly(rect(104,15,.02,.02),rect(105,15,.01,.01))];
 for(let i=0;i<80;i++) cases.push(multi(poly(rect(104,15,.01,.01)),poly(rect(104+(i%10)*.002,15+Math.floor(i/10)*.002,.006,.006))));
 const reference=await python('import sys,json\nfrom shapely.geometry import shape\nprint(json.dumps([shape(g).is_valid for g in json.load(sys.stdin)]))',cases);
 cases.forEach((shape,i)=>{
  const before=JSON.stringify(shape);let valid=true;try{validatePolygonTopology(shape);}catch{valid=false;}
  assert.equal(valid,reference[i],'topology fixture '+i);assert.equal(JSON.stringify(shape),before,'source geometry must not be changed');
 });
});
test('distance and area approximations remain within a measured 1 percent envelope against projected GIS fixtures',async t=>{
 const fixtures=await python(`import json,sys
from pyproj import Transformer
from shapely.geometry import Polygon,mapping
from shapely.ops import transform
r=[]
for epsg in [32647,32648]:
 f=Transformer.from_crs(epsg,4326,always_xy=True).transform
 p=Polygon([(500000,1700000),(500200,1700000),(500200,1700010),(500000,1700010)])
 g=mapping(transform(f,p))
 points=[{'position':f(500100,1700010+d),'distance':d} for d in [100,490,510,990,1010,1490,1510,1990,2010]]
 r.append({'geometry':g,'area':p.area,'points':points})
print(json.dumps(r))`,null);
 let maxDistanceError=0,maxAreaError=0;
 for(const fixture of fixtures){
  const result=createAreaComparison(fixture.geometry);const area=result.area??result.unitArea;
  assert.ok(Number.isFinite(area),'comparison exposes unit area');
  maxAreaError=Math.max(maxAreaError,Math.abs(area/fixture.area-1));
  assert.ok(Math.abs(area/fixture.area-1)<.01);
  for(const p of fixture.points){const d=distanceToUnit(...p.position,fixture.geometry);maxDistanceError=Math.max(maxDistanceError,Math.abs(d-p.distance));assert.ok(Math.abs(d/p.distance-1)<.01);}
  assert.equal(bounds(fixture.geometry).length,4);
 }
 t.diagnostic(JSON.stringify({maxDistanceErrorM:maxDistanceError,maxAreaRelativeError:maxAreaError,scope:'synthetic local UTM fixtures; not a positional accuracy certification'}));
});
test('GIS installation pins exact wheel versions and reports any runtime differences',()=>{
 assert.deepEqual(pinnedGisPackages(['shapely','pyproj','pyogrio']),['shapely==2.2.0','pyproj==3.8.0','pyogrio==0.13.0','numpy==2.5.5']);
 assert.deepEqual(gisVersionDifferences(gisRuntimeLock.profiles.qgis,'qgis'),[]);
 assert.ok(gisVersionDifferences({...gisRuntimeLock.profiles.standalone,pyproj:'different'},'standalone').some(x=>x.name==='pyproj'));
});
