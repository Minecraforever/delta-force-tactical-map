// Package-local, indexed dfpak-slim primitives only. Anything outside this
// subset goes through the full GLTFLoader on the page.
import { Matrix4, Quaternion, Sphere, Vector3 } from './vendor/three.module.js';

const decoder = new TextDecoder();
const pos = new Vector3(), rot = new Quaternion(), scale = new Vector3(), matrix = new Matrix4();
function requireFormat(ok) {
  if (!ok) throw new Error('Unsupported slim geometry');
}

// A local-space tree for picking and height queries only. Bound the same
// transformed spheres as Three's original Mesh.raycast, including scale.
function makeRayTree(spheres) {
  const ids=Uint32Array.from({length:spheres.length/4},(_,i)=>i);
  const nodes=[];
  function build(start,end) {
    const at=nodes.length;
    nodes.push(Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity,0,0);
    for(let i=start;i<end;i++) {
      const base=ids[i]*4, r=spheres[base+3]+1e-5;
      for(let j=0;j<3;j++) {
        const v=spheres[base+j];
        nodes[at+j]=Math.min(nodes[at+j],v-r);
        nodes[at+j+3]=Math.max(nodes[at+j+3],v+r);
      }
    }
    if(end-start<=6) {
      nodes[at+6]=start;
      nodes[at+7]=end-start;
    } else {
      let axis=0;
      for(let j=1;j<3;j++) if(nodes[at+j+3]-nodes[at+j]>nodes[at+axis+3]-nodes[at+axis]) axis=j;
      ids.subarray(start,end).sort((a,b)=>spheres[4*a+axis]-spheres[4*b+axis]);
      const mid=(start+end)>>>1;
      build(start,mid);
      nodes[at+6]=nodes.length;
      build(mid,end);
    }
  }
  build(0,ids.length);
  return {nodes:new Float64Array(nodes),ids};
}

function decode({buffer, transforms}) {
  const view = new DataView(buffer);
  const u32 = offset => view.getUint32(offset,true);
  requireFormat(u32(0)===0x46546c67 && u32(4)===2 && u32(8)===buffer.byteLength && u32(16)===0x4e4f534a);
  const jsonSize=u32(12), bin=28+jsonSize;
  const doc=JSON.parse(decoder.decode(new Uint8Array(buffer,20,jsonSize)));
  requireFormat(doc.asset.generator==='dfpak-slim' && !doc.extensionsUsed && !doc.animations &&
    doc.nodes.length===1 && doc.nodes[0].mesh===0 && Object.keys(doc.nodes[0]).length===1 &&
    doc.meshes.length===1 && doc.buffers.length===1 && !doc.buffers[0].uri &&
    u32(bin-4)===0x004e4942 && bin+u32(bin-8)===buffer.byteLength);
  const range = (id,size) => {
    const part=doc.bufferViews[id];
    const start=bin+(part.byteOffset||0);
    requireFormat(part.buffer===0 && start>=bin && size<=part.byteLength && start+size<=buffer.byteLength);
    return start;
  };
  const n=transforms.length/10, matrices=new Float32Array(n*16);
  for (let i=0;i<n;i++) {
    pos.fromArray(transforms,i*10);
    rot.fromArray(transforms,i*10+3);
    scale.fromArray(transforms,i*10+7);
    matrix.compose(pos,rot,scale).toArray(matrices,i*16);
  }
  // Keep the Float32 rounding used by InstancedMesh.getMatrixAt.
  const streams=new Map();
  const parts=doc.meshes[0].primitives.map(p=>{
    requireFormat(!p.targets && !p.extensions && (p.mode??4)===4 && Object.keys(p.attributes).length===3);
    const {POSITION, NORMAL, TEXCOORD_0}=p.attributes;
    const [a,b,c,idx]=[POSITION,NORMAL,TEXCOORD_0,p.indices].map(i=>doc.accessors[i]);
    requireFormat(a.type==='VEC3' && b.type==='VEC3' && c.type==='VEC2' &&
      [a,b,c].every((v,i)=>v.bufferView===a.bufferView && v.componentType===5126 &&
        !v.sparse && !v.normalized && v.count===a.count && (v.byteOffset||0)===[0,12,24][i]) &&
      doc.bufferViews[a.bufferView].byteStride===32 && a.min?.length===3 && a.max?.length===3 &&
      idx.type==='SCALAR' && !idx.sparse && !idx.byteOffset && !doc.bufferViews[idx.bufferView].byteStride &&
      (idx.componentType===5123 || idx.componentType===5125) && idx.count%3===0);
    const Index=idx.componentType===5123 ? Uint16Array : Uint32Array;
    const index=new Index(buffer,range(idx.bufferView,idx.count*Index.BYTES_PER_ELEMENT),idx.count);
    const material=doc.materials[p.material], pbr=material.pbrMetallicRoughness;
    const ref=pbr.baseColorTexture;
    requireFormat(!material.extensions && !material.normalTexture && !material.emissiveTexture &&
      !material.emissiveFactor && !material.occlusionTexture && !pbr.metallicRoughnessTexture &&
      !ref?.extensions && !ref?.texCoord);
    let uri=null;
    if (ref) {
      const tex=doc.textures[ref.index], sampler=doc.samplers?.[tex.sampler]||{};
      uri=doc.images[tex.source].uri;
      requireFormat(uri.startsWith('mfpk://tex/') && !tex.extensions &&
        (sampler.wrapS??10497)===10497 && (sampler.wrapT??10497)===10497 &&
        (sampler.magFilter??9729)===9729 && (sampler.minFilter??9987)===9987);
    }
    // Prepare planar streams once, even for primitives sharing vertices.
    let stream=streams.get(POSITION);
    if (!stream) {
      const length=a.count;
      const raw=new Float32Array(buffer,range(a.bufferView,length*32),length*8);
      const position=new Float32Array(length*3),normal=new Float32Array(length*3),uv=new Float32Array(length*2);
      for(let i=0,j=0;i<length;i++,j+=8) {
        position[i*3]=raw[j];position[i*3+1]=raw[j+1];position[i*3+2]=raw[j+2];
        normal[i*3]=raw[j+3];normal[i*3+1]=raw[j+4];normal[i*3+2]=raw[j+5];
        uv[i*2]=raw[j+6];uv[i*2+1]=raw[j+7];
      }
      const lo=new Vector3().fromArray(a.min),hi=new Vector3().fromArray(a.max);
      const sphere=new Sphere(lo.clone().add(hi).multiplyScalar(.5),lo.distanceTo(hi)*.5);
      const total=new Sphere(),tmp=new Sphere();
      const spheres=n>=12 ? new Float64Array(n*4) : null;
      for(let i=0;i<n;i++) {
        tmp.copy(sphere).applyMatrix4(matrix.fromArray(matrices,i*16));
        total.union(tmp);
        if(spheres) {
          tmp.center.toArray(spheres,4*i);
          spheres[4*i+3]=tmp.radius;
        }
      }
      const tree=spheres ? makeRayTree(spheres) : null;
      stream={position,normal,uv,min:a.min,max:a.max,center:total.center.toArray(),radius:total.radius,tree};
      streams.set(POSITION,stream);
    }
    // A compact copy avoids retaining the original GLB behind a small index view.
    return {stream,index:index.slice(),material,uri};
  });
  return {parts,matrices};
}

self.onmessage=({data})=>{
  const start=performance.now(), transfer=new Set();
  const models=data.map(input=>{
    let result;
    try { result=decode(input); } catch { return null; }
    transfer.add(result.matrices.buffer);
    for(const {stream,index} of result.parts) {
      for(const a of [stream.position,stream.normal,stream.uv,index]) transfer.add(a.buffer);
      if(stream.tree) {
        transfer.add(stream.tree.nodes.buffer);
        transfer.add(stream.tree.ids.buffer);
      }
    }
    return result;
  });
  self.postMessage({models,ms:performance.now()-start},[...transfer]);
};
