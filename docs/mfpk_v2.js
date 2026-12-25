const stats=window.__mfpk2={packages:{},errors:[]};
const params=new URLSearchParams(location.search);
let catalog;
// Browser variants share the original mesh blocks, small textures and UV data.
// Reject a stale variant as a unit, before changing any offsets.
function mergeBrowser(index,variant){
 if(!variant||variant.policy!=='half-over-1024-v1')return index;
 if(index.chunks.some((c,i)=>typeof c[2]?.[0]?.[1]==='number'&&variant.source[i]!==c[0]))throw Error('source mismatch');
 const chunks=index.chunks.slice(),textures={...index.textures};
 for(const [id,[hash,total,lengths]] of Object.entries(variant.replace)){
   const i=Number(id),entries=chunks[i][2];
   if(!/^[a-f0-9]{24}$/.test(hash)||lengths.length!==entries.length)throw Error('invalid browser chunk');
   let offset=16;
   const updated=entries.map(([key,fmt,len],j)=>{
     const n=lengths[j];
     if(typeof fmt!=='number'||!Number.isSafeInteger(n)||n<=0||textures[key]?.[0]!==i||
        (n!==len&&!variant.sizes[key]))throw Error('browser entry '+key);
     textures[key]=[i,offset,n];offset+=n;
     return [key,fmt,n];
   });
   if(offset!==total)throw Error('browser size');
   chunks[i]=[hash,total,updated,true];
 }
 stats.texturePolicy=variant.policy;
 stats.resized=Object.keys(variant.sizes).length;
 return {...index,chunks,textures,variant};
}
async function readCatalog(root){

 const read=file=>fetch(root+'v2/'+file,{cache:'no-cache'}).then(r=>r.ok?r.json():null).catch(()=>null);
 const [index,variant]=await Promise.all([read('index.json'),read('browser/index.json')]);
 if(index?.version!==2)return null;
 try{return mergeBrowser(index,variant)}
 catch(e){stats.errors.push(String(e));console.warn('分档纹理与地图包不匹配，使用原包',e);return index}
}
export async function browserGround(root){
 const index=await(catalog??=readCatalog(root));
 return index?.variant?.ground||{};
}
export async function openV2(root,url,native){
 const base=root+'v2/';
 const index=await(catalog??=readCatalog(root));
 if(index?.version!==2)return null;
 const name=url.slice(root.length),spec=index.packages[name];
 if(!spec)return null;
 const info=stats.packages[name]={chunks:spec.chunks.length,textures:spec.ids.length};
 const start=performance.now(),entries=new Map();
 const address=chunk=>window.localV2Chunks?.get(chunk[0])||base+(chunk[3]?'browser/':'')+chunk[0]+'.bin';
 let next=0;
 async function lane(){
   const w=new Worker('./mfpk_worker.js?v=2',{type:'module'});
   try{
     while(next<spec.chunks.length){
       const chunk=index.chunks[spec.chunks[next++]];
       const result=await new Promise((resolve,reject)=>{
         const timer=setTimeout(()=>reject(Error('v2 timeout')),60000);
         w.onerror=e=>{clearTimeout(timer);reject(Error(e.message))};
         w.onmessage=({data})=>{clearTimeout(timer);data.error?reject(Error(data.error)):resolve(data.results)};
         w.postMessage({url:new URL(address(chunk),document.baseURI).href,chunk});
       });
       for(const entry of result)entries.set(entry.name,entry);
     }
   }finally{w.terminate()}
 }
 const geometry=Promise.all(Array.from({length:Math.min(spec.chunks.length,4)},lane));
 const textures=native?native.start(base,index.variant?.sizes).then(()=>native.prefetch(spec.ids,index,address,info)):Promise.resolve();
 // Handle a rejected texture task even if geometry subsequently falls back to v1.
 textures.catch(()=>{});
 try{
   await geometry;
   info.geometryMs=Math.round(performance.now()-start);
   return {entries,async ready(){
     await textures;
     info.readyMs=Math.round(performance.now()-start);
   }};
 }catch(e){stats.errors.push(name+' '+e);console.warn('MFPK v2 读取失败，回退原包',e);return null}
}
