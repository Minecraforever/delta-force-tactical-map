export async function createTerrain(THREE, mat, url, carved, code, grid) {
  const response = await fetch(url);
  if (!response.ok) throw Error('CDLOD ' + response.status);
  const data=await response.arrayBuffer();
  const bytes = new Uint8Array(data)[0]===31 ? await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : data;
  // DFT1: dimensions, origin, per-map height range, visibility exceptions and map ID.
  const view=new DataView(bytes), W=view.getUint32(4,true), N=W+1, count=N*N;
  const X=view.getInt32(8,true), Z=view.getInt32(12,true);
  const low=view.getFloat64(16,true), unit=view.getFloat64(24,true), entries=view.getUint32(32,true);
  const tag=new TextDecoder().decode(new Uint8Array(bytes,36,20)).replace(/\0+$/, '');
  if(view.getUint32(0)!==0x44465431 || tag!==code || ![1024,2048,4096].includes(W)
      || X!==grid.originX || Z!==grid.originY || W!==(grid.nx-1)*grid.stepX || W!==(grid.ny-1)*grid.stepY
      || !Number.isFinite(low) || !(unit>0 && unit<1) || bytes.byteLength!==56+count*2+entries*4)
    throw Error('CDLOD 数据与地图清单不匹配');
  const h=new Uint16Array(bytes,56,count);
  for(let i=0;i<count;i+=N)for(let k=i+1;k<i+N;k++)h[k]+=h[k-1];
  const height=(i,j)=>h[i*N+j]*unit+low;
  // Two bits per cell, including maps with millions of masked cells.
  const holes=new Uint8Array(W*W/4);
  for(let k=56+count*2;k<bytes.byteLength;k+=4){
    const entry=view.getUint32(k,true);
    holes[entry>>>4]|=(entry&3)<<((entry>>>2&3)*2);
  }
  const root=new THREE.Group();
  root.name=code+'CDLOD';
  root.heightField={h,N,low,unit};
  root.heightRange=[low,low+65535*unit];
  const pool=new Map();
  function sample(x,z) {
    const a=Math.min(W,Math.max(0,x-X)), b=Math.min(W,Math.max(0,z-Z));
    const i=Math.min(W-1,Math.floor(a)), j=Math.min(W-1,Math.floor(b)), u=a-i,v=b-j;
    return height(i,j)*Math.max(0,1-u-v)+height(i+1,j)*Math.min(u,1-v)
        +height(i,j+1)*Math.min(v,1-u)+height(i+1,j+1)*Math.max(0,u+v-1);
  }
  function collisionTile(x,z) {
    const masked=carved();
    const key=[x,z,masked].join('/');
    if (pool.has(key)) {
      const hit=pool.get(key);
      pool.delete(key); pool.set(key,hit);
      return hit;
    }
    const g=new THREE.BufferGeometry();
    const pos=new Float32Array(1089*3), idx=[];
    for(let j=0;j<=32;j++) for(let i=0;i<=32;i++){
      const a=x+i,b=z+j,k=i+33*j,y=height(a,b);
      pos[k*3]=a+X; pos[k*3+1]=y; pos[k*3+2]=b+Z;
      if(i===32 || j===32) continue;
      const cell=b*W+a;
      const hide=masked ? (holes[cell>>>2]>>>((cell&3)*2))&3 : 0;
      if(!(hide&1)) idx.push(k,k+33,k+1);
      if(!(hide&2)) idx.push(k+1,k+33,k+34);
    }
    g.setIndex(idx);
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    const mesh=new THREE.Mesh(g,mat);
    mesh.matrixAutoUpdate=false;
    pool.set(key,mesh);
    if(pool.size>192)pool.delete(pool.keys().next().value);
    return mesh;
  }
  // Stable query surface: descend only intersected boxes, independent of camera LOD.
  const bounds=new Float32Array(2*(4*(W/32)**2-1)/3);
  function measure(x,z,s,id) {
    let lo=Infinity,hi=-Infinity;
    if(s===32) {
      for(let i=x;i<=x+32;i++) for(let j=z;j<=z+32;j++){
        const v=h[i*N+j];lo=Math.min(lo,v);hi=Math.max(hi,v);
      }
    } else for(let q=0;q<4;q++){
      const child=id*4+1+q;
      measure(x+(q&1)*s/2,z+(q>>1)*s/2,s/2,child);
      lo=Math.min(lo,bounds[child*2]);hi=Math.max(hi,bounds[child*2+1]);
    }
    bounds[2*id]=lo;bounds[2*id+1]=hi;
  }
  measure(0,0,W,0);
  root.collisionTiles=(test,visit)=>{
    const box=new THREE.Box3();
    function scan(x,z,s,id) {
      box.min.set(x+X,bounds[2*id]*unit+low-0.01,z+Z);
      box.max.set(x+s+X,bounds[2*id+1]*unit+low+0.01,z+s+Z);
      if(!test(box))return;
      if(s===32){visit(collisionTile(x,z));return;}
      for(let q=0;q<4;q++)scan(x+(q&1)*s/2,z+(q>>1)*s/2,s/2,id*4+1+q);
    }
    scan(0,0,W,0);
  };
  root.raycast=(caster,hits)=>{
    if(!root.visible)return;
    const from=hits.length;
    root.collisionTiles(box=>caster.ray.intersectsBox(box),m=>m.raycast(caster,hits));
    for(let i=from;i<hits.length;i++)hits[i].object=root;
  };
  root.sample=sample;
  // Every patch has 128 x 128 cells and shares the same 16-bit index buffer.
  const span=128;
  const side=129, indices=new Uint16Array(128*128*6);
  let cursor=0;
  for(let j=0;j<128;j++) for(let i=0;i<128;i++) {
    const k=j*side+i;
    indices[cursor++]=k; indices[cursor++]=k+side; indices[cursor++]=k+1;
    indices[cursor++]=k+1; indices[cursor++]=k+side; indices[cursor++]=k+side+1;
  }
  const index=new THREE.BufferAttribute(indices,1);
  let lastYield=performance.now();
  for(let x=0;x<W;x+=span) for(let z=0;z<W;z+=span) {
    const g=new THREE.BufferGeometry();
    const pos=new Float32Array(side*side*3), normals=new Int16Array(pos.length);
    let k=0;
    for(let j=0;j<side;j++) for(let i=0;i<side;i++) {
      const a=x+i,b=z+j;
      // Central differences cross patch boundaries for matching edge normals.
      const nx=height(Math.max(0,a-1),b)-height(Math.min(W,a+1),b);
      const nz=height(a,Math.max(0,b-1))-height(a,Math.min(W,b+1));
      const scale=32767/Math.sqrt(nx*nx+4+nz*nz);
      normals[k]=Math.round(nx*scale); pos[k++]=a+X;
      normals[k]=Math.round(2*scale); pos[k++]=height(a,b);
      normals[k]=Math.round(nz*scale); pos[k++]=b+Z;
    }
    g.setIndex(index);
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('normal',new THREE.BufferAttribute(normals,3,true));
    g.computeBoundingSphere();
    const mesh=new THREE.Mesh(g,mat);
    mesh.raycast=()=>{}; // The parent queries the shared 1 m collision tree.
    mesh.matrixAutoUpdate=false;
    root.add(mesh);
    if(performance.now()-lastYield>24) {
      await new Promise(resolve=>setTimeout(resolve,0));
      lastYield=performance.now();
    }
  }
  root.userData.fixedStep=1;
  return root;
}
