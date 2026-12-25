import {MeshoptDecoder} from './vendor/meshopt/meshopt_decoder.module.js';
self.onmessage=async ({data:{url,chunk}})=>{
 try{
  await MeshoptDecoder.ready;
  const response=await fetch(url);
  if(!response.ok)throw Error('HTTP '+response.status);
  const buf=await response.arrayBuffer(),head=new DataView(buf);
  if(buf.byteLength!==chunk[1]||head.getUint32(0,true)!==0x4b50464d||head.getUint32(4,true)!==2||
     head.getUint32(8,true)!==chunk[2].length||head.getUint32(12,true)!==buf.byteLength-16)throw Error('MFPK v2 header');
  const results=[];let offset=16;
  for(const [name,kind,size,ops,mime] of chunk[2]){
    if(!Number.isSafeInteger(size)||size<1||size>536870912)throw Error('bad entry size');
    const dst=new Uint8Array(size);let at=0;
    for(const [bytes,count,stride] of ops||[[size]]){
      const src=new Uint8Array(buf,offset,bytes);
      const length=stride?count*Math.abs(stride):bytes;
      if(at+length>size)throw Error(name);
      if(!stride)dst.set(src,at);
      else if(stride<0)MeshoptDecoder.decodeIndexSequence(dst.subarray(at,at+length),count,-stride,src);
      else MeshoptDecoder.decodeVertexBuffer(dst.subarray(at,at+length),count,stride,src);
      at+=length;offset+=bytes;
    }
    if(at!==size)throw Error('length '+name);
    results.push({name,kind,mime,size,data:dst.buffer});
  }
  if(offset!==buf.byteLength)throw Error('trailing data');
  postMessage({results},results.map(e=>e.data));
 }catch(e){postMessage({error:String(e)})}
};
