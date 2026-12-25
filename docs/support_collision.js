// 支援弹体连续扫球。输入为世界坐标二次曲线，三轴单调下降或上升。
// 不采样固定间距的点，也不将包围盒当碰撞面。半径来自炮弹 SceneRoot 的 50 cm。
export function sweepSupport(THREE, roots, curves, clipHeight, radius = 0.5) {
  const {Vector3, Matrix4, Box3, Triangle} = THREE;
  const tri = new Triangle(), pos = new Vector3(), closest = new Vector3();
  const matrix = new Matrix4(), bounds = new Box3();
  const paths = curves.map(curve => ({
    curve, stop: 1, hit: null,
    maxSpeed: 2 * Math.max(curve.v0.distanceTo(curve.v1), curve.v1.distanceTo(curve.v2)),
  }));
  // 用高度反解时间区间，再对该段两个水平轴做精确范围排除。
  function timeAt(c, y) {
    if (y >= c.v0.y) return 0;
    if (y <= c.v2.y) return 1;
    const d = c.v0.y - y, b = c.v0.y - c.v1.y;
    return d / (b + Math.sqrt(Math.max(0, b*b - (c.v0.y-2*c.v1.y+c.v2.y)*d)));
  }
  function axis(a,b,c,t) { return a + t*(2*(b-a) + t*(a-2*b+c)); }
  function overlaps(path, box) {
    const c = path.curve, lo = box.min, hi = box.max;
    if (hi.y + radius < c.v2.y || lo.y - radius > c.v0.y) return false;
    const t0 = timeAt(c,hi.y+radius), t1 = Math.min(path.stop,timeAt(c,lo.y-radius));
    if (!(t0 <= t1)) return false;
    const {v0:a,v1:b,v2:d} = c;
    const x0=axis(a.x,b.x,d.x,t0), x1=axis(a.x,b.x,d.x,t1);
    if (Math.max(x0,x1)<lo.x-radius || Math.min(x0,x1)>hi.x+radius) return false;
    const z0=axis(a.z,b.z,d.z,t0), z1=axis(a.z,b.z,d.z,t1);
    if (Math.max(z0,z1)<lo.z-radius || Math.min(z0,z1)>hi.z+radius) return false;
    path.lo=t0; path.hi=t1;
    return true;
  }
  // 到三角形的距离最多改变球心移动距离。中点到两端的速度上界可安全剔除
  // 整个区间；先查较早半段，细分到亚毫米。双面、边缘、顶点均参与。
  function first(path,l,h) {
    const mid=(l+h)*0.5, reach=(h-l)*0.5*path.maxSpeed;
    path.curve.getPoint(mid,pos);
    tri.closestPointToPoint(pos,closest);
    if (!(pos.distanceToSquared(closest) <= (radius+reach)**2)) return null;
    if (reach <= 0.0005) return mid;
    return first(path,l,mid) ?? first(path,mid,h);
  }
  const tb=new Box3();
  function testFace(a,b,c,candidates) {
    tri.set(a,b,c);
    tb.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
    for (const path of candidates) {
      if (!overlaps(path,tb)) continue;
      const t = first(path,path.lo,path.hi);
      if (t !== null && t < path.stop) {
        path.stop=t;
        path.hit=path.curve.getPoint(t);
      }
    }
  }
  const a=new Vector3(),b=new Vector3(),c=new Vector3();
  function face(candidates, limit) {
    if (Math.min(a.y,b.y,c.y)>limit) return;
    if (Math.max(a.y,b.y,c.y)<=limit) return testFace(a,b,c,candidates);
    const polygon=[];
    let prev=c;
    for (const next of [a,b,c]) {
      if ((prev.y<=limit)!==(next.y<=limit))
        polygon.push(prev.clone().lerp(next,(limit-prev.y)/(next.y-prev.y)));
      if (next.y<=limit) polygon.push(next);
      prev=next;
    }
    for(let j=2;j<polygon.length;j++) testFace(polygon[0],polygon[j-1],polygon[j],candidates);
  }
  const seen=new Set();
  function mesh(o,terrainLimit) {
    if (!o.isMesh || seen.has(o) || o.material?.visible===false) return;
    seen.add(o);
    const g=o.geometry, attr=g?.attributes.position;
    if (!attr) return;
    if (!g.boundingBox) g.computeBoundingBox();
    const index=g.index, start=g.drawRange.start;
    const end=Math.min(index?.count ?? attr.count, start+g.drawRange.count);
    const limit=terrainLimit ?? clipHeight(o);
    function vertex(v,i) {
      v.fromBufferAttribute(attr,index ? index.getX(i) : i).applyMatrix4(matrix);
    }
    for (let id=0;id<(o.isInstancedMesh ? o.count : 1);id++) {
      if (o.isInstancedMesh) {o.getMatrixAt(id,matrix);matrix.premultiply(o.matrixWorld);}
      else matrix.copy(o.matrixWorld);
      bounds.copy(g.boundingBox).applyMatrix4(matrix);
      if (bounds.min.y>limit) continue;
      const candidates=paths.filter(p=>overlaps(p,bounds));
      if (!candidates.length) continue;
      for(let i=start;i+2<end;i+=3) {
        vertex(a,i);vertex(b,i+1);vertex(c,i+2);
        face(candidates,limit);
      }
    }
  }
  for(const root of roots) {
    root.updateWorldMatrix(true,true);
    if (root.visible && root.collisionTiles) {
      const limit = clipHeight(root);
      root.collisionTiles(box => box.min.y <= limit && paths.some(p => overlaps(p,box)), o => mesh(o,limit));
    } else root.traverseVisible(mesh);
  }
  // 预定落点已抬高 0.25 m。落点处正常接地的半径内接触保留原时刻与落点。
  return paths.map(p=>p.hit && p.hit.distanceTo(p.curve.v2)>radius+0.001 ? p.stop : 1);
}
