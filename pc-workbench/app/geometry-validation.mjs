import { bounds, polygons } from './geo.mjs';

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const sign = v => Math.abs(v) < 1e-16 ? 0 : Math.sign(v);
const on = (a, b, p) => sign(cross(a, b, p)) === 0 && p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
function intersection(a, b, c, d) {
  const s = [sign(cross(a,b,c)), sign(cross(a,b,d)), sign(cross(c,d,a)), sign(cross(c,d,b))];
  if (s.every(v => v === 0)) {
    const axis = Math.abs(a[0]-b[0]) >= Math.abs(a[1]-b[1]) ? 0 : 1;
    const length = Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis])) - Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis]));
    return length > 0 ? 'overlap' : length === 0 ? 'touch' : '';
  }
  if (s[0]*s[1] < 0 && s[2]*s[3] < 0) return 'cross';
  return on(a,b,c) || on(a,b,d) || on(c,d,a) || on(c,d,b) ? 'touch' : '';
}
function inside(point, ring) {
  let result = false;
  for (let i=0,j=ring.length-1; i<ring.length; j=i++) {
    const a=ring[j], b=ring[i];
    if (on(a,b,point)) return false;
    if ((a[1]>point[1]) !== (b[1]>point[1]) && point[0] < (b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0]) result=!result;
  }
  return result;
}

// Input gate only: no repair, snapping or mutation of source coordinates.
// Sweep edge bboxes so ordinary long road rings do not require all edge pairs.
export function validatePolygonTopology(geometry) {
  bounds(geometry);
  const validated=[];
  let comparisons=0;
  for (const polygon of polygons(geometry)) {
    const rings = polygon.map(r => {
      const points = r.slice(0,-1).filter((p,i) => !i || !same(p,r[i-1]));
      if (points.length > 1 && same(points[0],points.at(-1))) points.pop();
      if (points.length < 3) throw Error('แนวเขตมีจุดไม่ซ้ำไม่พอสำหรับรูปหลายเหลี่ยม');
      const origin=points[0];
      let twiceArea=0;
      for(let i=0;i<points.length;i++) twiceArea+=cross(origin,points[i],points[(i+1)%points.length]);
      if (Math.abs(twiceArea)<1e-16) throw Error('แนวเขตมีพื้นที่เป็นศูนย์หรือวงขอบไขว้ตัวเอง');
      return points;
    });
    const edges=rings.flatMap((ring,r)=>ring.map((a,i)=>{
      const b=ring[(i+1)%ring.length];
      return {a,b,r,i,n:ring.length,minX:Math.min(a[0],b[0]),maxX:Math.max(a[0],b[0]),minY:Math.min(a[1],b[1]),maxY:Math.max(a[1],b[1])};
    })).sort((a,b)=>a.minX-b.minX);
    let active=[];
    const ringTouches = new Map();
    const touchPoint = (a, b, c, d) => on(a,b,c) ? c : on(a,b,d) ? d : on(c,d,a) ? a : b;
    for(const edge of edges) {
      active=active.filter(e=>e.maxX>=edge.minX);
      for(const other of active) {
        if(++comparisons>5000000) throw Error('รูปแนวเขตซับซ้อนเกินขีดจำกัดการตรวจ กรุณาตรวจ topology ด้วย GIS ก่อนนำเข้า');
        if(other.maxY<edge.minY || edge.maxY<other.minY) continue;
        const hit=intersection(edge.a,edge.b,other.a,other.b);
        if(!hit) continue;
        const adjacent=edge.r===other.r && (Math.abs(edge.i-other.i)===1 || Math.abs(edge.i-other.i)===edge.n-1);
        if(adjacent && hit!=='overlap') continue;
        // OGC/GEOS: a hole may touch the outer ring or another hole at at most ONE isolated point
        if(edge.r!==other.r && hit==='touch') {
          const pairKey = Math.min(edge.r,other.r) + ':' + Math.max(edge.r,other.r);
          const pt = touchPoint(edge.a, edge.b, other.a, other.b);
          const ptKey = pt[0].toFixed(12) + ',' + pt[1].toFixed(12);
          let set = ringTouches.get(pairKey);
          if (!set) { set = new Set(); ringTouches.set(pairKey, set); }
          set.add(ptKey);
          if (set.size <= 1) continue;
        }
        throw Error(edge.r===other.r ? 'วงขอบแนวเขตไขว้ แตะ หรือซ้อนตัวเอง กรุณาตรวจ GIS ต้นทาง' : 'วงรูของแนวเขตแตะ ตัด หรือซ้อนขอบวงอื่น กรุณาตรวจ GIS ต้นทาง');
      }
      active.push(edge);
    }
    const onRingBoundary = (pt, ring) => {
      for (let i = 0; i < ring.length; i++) if (on(ring[i], ring[(i + 1) % ring.length], pt)) return true;
      return false;
    };
    const interiorSample = (ring, otherRing) => {
      for (let i = 0; i < ring.length; i++) {
        if (!onRingBoundary(ring[i], otherRing)) return ring[i];
        const next = ring[(i + 1) % ring.length];
        const mid = [(ring[i][0] + next[0]) / 2, (ring[i][1] + next[1]) / 2];
        if (!onRingBoundary(mid, otherRing)) return mid;
      }
      return ring[0];
    };
    for(let h=1;h<rings.length;h++) {
      const sampleOut = interiorSample(rings[h], rings[0]);
      if(!inside(sampleOut,rings[0])) throw Error('วงรูของแนวเขตอยู่นอกวงขอบหลัก');
      for(let j=1;j<h;j++) {
        if(inside(interiorSample(rings[h], rings[j]), rings[j]) || inside(interiorSample(rings[j], rings[h]), rings[h])) {
          throw Error('วงรูของแนวเขตซ้อนกัน');
        }
      }
    }
    const box=bounds({type:'Polygon',coordinates:polygon});
    validated.push({rings,edges,box});
  }
  const inPolygon=(point,part)=>inside(point,part.rings[0]) && !part.rings.slice(1).some(ring=>inside(point,ring));
  // MultiPolygon interiors must be disjoint. Isolated boundary point contact is
  // allowed; shared line segments, proper crossings and containment are not.
  validated.sort((a,b)=>a.box[1]-b.box[1]);
  for(let i=0;i<validated.length;i++) {
    const a=validated[i];
    for(let j=i+1;j<validated.length;j++) {
      const b=validated[j];
      if(b.box[1]>a.box[3]) break;
      if(b.box[0]>a.box[2] || b.box[2]<a.box[0]) continue;
      const edges=[...a.edges.map(e=>({...e,part:0})),...b.edges.map(e=>({...e,part:1}))].sort((x,y)=>x.minX-y.minX);
      let active=[];
      for(const edge of edges) {
        active=active.filter(e=>e.maxX>=edge.minX);
        for(const other of active) {
          if(edge.part===other.part || other.maxY<edge.minY || edge.maxY<other.minY) continue;
          if(++comparisons>5000000) throw Error('MultiPolygon ซับซ้อนเกินขีดจำกัดการตรวจ กรุณาตรวจ GIS ก่อนนำเข้า');
          const hit=intersection(edge.a,edge.b,other.a,other.b);
          if(hit==='cross' || hit==='overlap') throw Error('ส่วนของ MultiPolygon ซ้อนทับหรือตัดกันเป็นแนวเส้น');
        }
        active.push(edge);
      }
      const interiorOverlap=(part,other)=>part.rings[0].some((point,k,ring)=>inPolygon(point,other) || inPolygon([(point[0]+ring[(k+1)%ring.length][0])/2,(point[1]+ring[(k+1)%ring.length][1])/2],other));
      if(interiorOverlap(a,b)||interiorOverlap(b,a)) throw Error('ส่วนของ MultiPolygon มีพื้นที่ซ้อนกันหรืออยู่ภายในกัน');
    }
  }
}
