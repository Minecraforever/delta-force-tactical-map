// One map per page. Only published roles can issue network requests.
// The build records the original archive offsets, lengths and digests.
const version = '202612281';
const downloads = new Map();
let catalog, layout, localHigh, directory;
async function download(path) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(path+'?v='+version+(attempt?'&retry='+attempt:''));
      if(!r.ok)throw Error('HTTP '+r.status+' · '+path);
      return await r.blob();
    }catch(e){
      if(attempt>=1)throw e;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
  }
}
async function digest(buf) {
  const hash=await crypto.subtle.digest('SHA-256',buf);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
async function member(name) {
  const row=layout.files[name];
  if(!row)throw Error('缺少分块索引 '+name);
  const [role,start,stored,length,sha]=row;
  let file;
  if(role==='high' && directory) {
    file=directory.get(name);
  }else if(role==='low' && layout.reuse) {
    file=await download(layout.root+name);
    if(stored!==length)file=new Response(file.stream().pipeThrough(new DecompressionStream('deflate')));
  }else{
    let pack=localHigh;
    if(role!=='high'){
      if(!['base','low','events'].includes(role))throw Error('未知分包');
      if(!downloads.has(role)) {
        const pending=download(layout.root+role+'.mfpk').then(blob=>{
          if(blob.size!==layout.sizes[role])throw Error('分包长度不符 '+role);
          return blob;
        }).catch(e=>{downloads.delete(role);throw e});
        downloads.set(role,pending);
      }
      pack=await downloads.get(role);
    }
    if(!pack)throw Error('请导入本图的 high.mfpk');
    file=pack.slice(start,start+stored);
    if(stored!==length)file=new Response(file.stream().pipeThrough(new DecompressionStream('deflate')));
  }
  const buf=await file.arrayBuffer();
  if(buf.byteLength!==length || await digest(buf)!==sha)throw Error('分块校验失败 '+name);
  return buf;
}
export function initMap(root) {
  return catalog??=(async()=>{
    layout=JSON.parse(await (await download(root+'archive.json')).text());
    layout.root=root;
    const index=JSON.parse(new TextDecoder().decode(await member('v2/index.json')));
    if(index.version!==2||!index.browserProfile)throw Error('无效的地图索引');
    return index;
  })();
}
export const readChunk=chunk=>member('v2/'+chunk[0]+'.bin');
export const readMetadata=name=>member('v2/'+name);
export async function importHigh(file) {
  const wrong='请选择同版本 '+layout.map+' 目录中的 high.mfpk';
  if(file.size!==layout.sizes.high)throw Error(wrong);
  const header=new DataView(await file.slice(0,56).arrayBuffer());
  if(header.getUint32(0,true)!==0x4b50464d||header.getUint32(4,true)!==3)throw Error(wrong);
  const tail=Number(header.getBigUint64(8,true));
  if(tail<56||tail>=file.size||file.size-tail>4194304||
    await digest(await file.slice(tail).arrayBuffer())!==layout.highDirectory)throw Error(wrong);
  localHigh=file;
  directory=null;
}
export function importDirectory(files) {
  const selected=new Map();
  for(const f of files){
    const parts=f.webkitRelativePath.split('/');
    if(parts.includes('v2')&&/^[a-f0-9]{24}\.bin$/.test(f.name))selected.set('v2/'+f.name,f);
  }
  for(const [path,[role,,,length]] of Object.entries(layout.files)){
    if(role==='high'&&selected.get(path)?.size!==length)throw Error('请选择匹配 '+layout.map+' 的 v2 目录');
  }
  directory=selected;
  localHigh=null;
}
