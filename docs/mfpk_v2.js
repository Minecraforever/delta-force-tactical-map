import {initMap,readChunk} from './mfpk_static.js?v=202612281';
const stats=window.__mfpk2={packages:{},errors:[]};
async function readCatalog(root){
 const index=await initMap(root);
 stats.texturePolicy=index.browserProfile.policy;
 stats.resized=index.browserProfile.resized;
 stats.packedBrowser=true;
 return index;
}
export async function browserGround(root){
 await readCatalog(root);
 return {};
}
export async function openV2(root,url,native){
 const base=root+'v2/';
 const index=await readCatalog(root);
 if(index?.version!==2)return null;
 const name=url.slice(root.length),spec=index.packages[name];
 if(!spec)return null;
 const info=stats.packages[name]={chunks:spec.chunks.length,textures:spec.ids.length};
 const start=performance.now(),entries=new Map();
 let next=0;
 async function lane(){
   const w=new Worker('./mfpk_worker.js?v=202612281',{type:'module'});
   try{
     while(next<spec.chunks.length){
       const chunk=index.chunks[spec.chunks[next++]];
       const buf=await readChunk(chunk);
       const result=await new Promise((resolve,reject)=>{
         const timer=setTimeout(()=>reject(Error('v2 timeout')),60000);
         w.onerror=e=>{clearTimeout(timer);reject(Error(e.message))};
         w.onmessage=({data})=>{clearTimeout(timer);data.error?reject(Error(data.error)):resolve(data.results)};
         w.postMessage({buf,chunk},[buf]);
       });
       for(const entry of result)entries.set(entry.name,entry);
     }
   }finally{w.terminate()}
 }
 const geometry=Promise.all(Array.from({length:Math.min(spec.chunks.length,4)},lane));
 const textures=native?native.start(base,index.variant?.sizes).then(()=>native.prefetch(spec.ids,index,readChunk,info)):Promise.resolve();
 // Handle a rejected texture task even if geometry subsequently falls back to v1.
 textures.catch(()=>{});
 try{
   await geometry;
   info.geometryMs=Math.round(performance.now()-start);
   return {entries,async ready(){
     await textures;
     info.readyMs=Math.round(performance.now()-start);
   }};
 }catch(e){stats.errors.push(name+' '+e);throw e}
}
