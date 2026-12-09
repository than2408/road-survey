import { discoverPythons, checkPythonPackages } from './runtime-setup.mjs';
import { gisRuntimeLock, gisVersionDifferences } from './gis-runtime-lock.mjs';
const candidates=await discoverPythons();
const environments=[];
for(const candidate of candidates) {
 const available=await checkPythonPackages(candidate);
 environments.push({kind:candidate.kind,python:candidate.python,versions:available.versions||{},differences:gisVersionDifferences(available.versions,candidate.kind)});
}
const result={node:{actual:process.versions.node,tested:gisRuntimeLock.node,matches:process.versions.node===gisRuntimeLock.node},environments};
console.log(JSON.stringify(result,null,2));
if(!result.node.matches || !environments.some(e=>!e.differences.length))process.exitCode=1;
