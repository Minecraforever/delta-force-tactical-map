import {readMetadata} from './mfpk_static.js?v=202612281';
// Game colour layers with optional browser mip selection. One cache per page, shared by base and event models.
export function nativeMaps(THREE,renderer,root,anisotropy,trackRecipes=false) {
  const recipes=new WeakMap();
  const stats=window.__nativeMaps={bound:0,ready:0,pending:0,loaded:0,blocks:0,failed:0};
  const cache=new Map(), queue=[], tags=new Set(), sources=new WeakMap();
  let manifest, coords, init, busy=0;
  const get=async path=>{
    const response=await fetch(root+'native/'+path,{cache:'no-cache'});
    if(!response.ok)throw Error(path+' HTTP '+response.status);
    return response;
  };
  const hud=document.getElementById('hud');
  let statusTimer;
  function progress(){
    if(!hud||statusTimer)return;
    statusTimer=setTimeout(()=>{
      statusTimer=null;
      const text=[];
      if(stats.pending)text.push('材质加载中 · 剩余 '+stats.pending+' 项');
      if(stats.failed)text.push('原图读取失败 '+stats.failed+' 项');
      if(text.length)hud.dataset.native=text.join(' · ');
      else delete hud.dataset.native;
    },150);
  }
  function start(base,sizes){
    return init??=(async()=>{
      const pair=async dir=>Promise.all(['materials.json','uv.bin'].map(async (f,i)=>{
        const res=await new Response(await readMetadata(f));
        if(!res.ok)throw Error('metadata '+f);
        return i?res.arrayBuffer():res.json();
      }));
      const legacy=()=>Promise.all([get('index.json').then(r=>r.json()),get('uv.bin').then(r=>r.arrayBuffer())]);
      const [index,uv]=await (base?pair(base).catch(legacy):legacy());
      if(sizes){
        for(const [id,[w,h]] of Object.entries(sizes)){
          const rec=index.textures[id];
          if(!rec||Math.max(rec[0],rec[1])<=1024||w!==Math.max(1,rec[0]>>1)||h!==Math.max(1,rec[1]>>1))
            throw Error('分档纹理尺寸不匹配 '+id);
          rec[0]=w;rec[1]=h;
        }
        stats.resized=Object.keys(sizes).length;
      }
      coords=uv;
      for(const key of Object.keys(index.materials))tags.add(key.split('|').pop());
      manifest=index;
    })().catch(error=>console.warn('纹理清单不可用',error));
  }
  function placeholder(uri){
    const tag=uri.split('/').pop();
    if(!tags.has(tag))return null;
    const t=new THREE.Texture();
    sources.set(t.source,tag);
    return t;
  }
  // Keep GPU storage and the on-disk originals. Re-fetch blocks on context recovery.
  const uploaded=new Set();
  renderer.domElement.addEventListener('webglcontextrestored',()=>{
    for(const t of uploaded){
      const [id,mask]=t._nativeInfo;
      t.version=0;
      decode(id,mask,t).catch(e=>{stats.failed++;console.error(e)});
    }
  });
  async function decode(id,mask,restore=null,packed=null){
    const [w,h,kind]=manifest.textures[id];
    const ext=renderer.extensions;
    let tex;
    if(kind && (kind===7?ext.has('EXT_texture_compression_bptc'):
      ext.has('WEBGL_compressed_texture_s3tc')&&(mask||ext.has('WEBGL_compressed_texture_s3tc_srgb')))){
      const data=packed||await (await get(id+'.bc')).arrayBuffer();
      const header=new Uint32Array(data,0,3);
      // Context restoration and missing blocks fetch the full loose mip chain.
      let width=w,height=h,at=12;
      if(!packed && Math.max(header[0],header[1])>1024 &&
         Math.max(1,header[0]>>1)===w && Math.max(1,header[1]>>1)===h && header[2]===kind){
        at+=Math.ceil(header[0]/4)*Math.ceil(header[1]/4)*(kind===1?8:16);
      }else if(header[0]!==w||header[1]!==h||header[2]!==kind)throw Error('BC header '+id);
      const levels=[];
      for(;;){
        const bytes=Math.ceil(width/4)*Math.ceil(height/4)*(kind===1?8:16);
        levels.push({width,height,data:new Uint8Array(data,at,bytes)});
        at+=bytes;
        if(width===1&&height===1)break;
        width=Math.max(1,width>>1);height=Math.max(1,height>>1);
      }
      if(at!==data.byteLength)throw Error('BC size '+id);
      const format=kind===1?THREE.RGB_S3TC_DXT1_Format:kind===5?THREE.RGBA_S3TC_DXT5_Format:THREE.RGBA_BPTC_Format;
      tex=restore||new THREE.CompressedTexture(levels,w,h,format);
      tex.mipmaps=levels;
      tex._nativeInfo=[id,mask];
      tex.onUpdate=()=>{
        uploaded.add(tex);
        for(const level of tex.mipmaps)level.data=null;
      };
      stats.blocks++;
    }else{
      const blob=packed?new Blob([packed],{type:'image/png'}):await (await get(id+'.png')).blob();
      const img=await createImageBitmap(blob,{colorSpaceConversion:'none',premultiplyAlpha:'none',...(!packed&&stats.resized?{resizeWidth:w,resizeHeight:h,resizeQuality:'high'}:{})});
      if(img.width!==w||img.height!==h)throw Error('PNG size '+id);
      tex=new THREE.Texture(img);
    }
    tex.name=id;
    tex.flipY=false;
    tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
    tex.minFilter=THREE.LinearMipmapLinearFilter;
    tex.colorSpace=mask?THREE.NoColorSpace:THREE.SRGBColorSpace;
    tex.anisotropy=anisotropy;
    tex.needsUpdate=true;
    if(restore)renderer.initTexture(tex);
    stats.loaded++;
    return tex;
  }
  function pump(){
    while(busy<12&&queue.length){
      const job=queue.shift();busy++;
      decode(job.id,job.mask).then(job.resolve,job.reject).finally(()=>{busy--;pump()});
    }
  }
  function load(id,mask){
    if(!id)return null;
    const key=id+mask;
    if(!cache.has(key))cache.set(key,new Promise((resolve,reject)=>{
      queue.push({id,mask,resolve,reject});pump();
    }));
    return cache.get(key);
  }
  // At most three compressed chunks resident per package. Never fetch lower mips.
  async function prefetch(ids,index,address,info){
    if(!manifest)throw Error('MFPK v2 材质清单缺失');
    const start=performance.now(),groups=new Map(),tasks=[];
    let done=0;
    const status=()=>{if(hud)hud.dataset.native=(stats.resized?'分档纹理准备中 · ':'原尺寸纹理准备中 · ')+done+' / '+ids.length};
    for(const token of ids){
      const id=token.slice(0,-1),mask=token.endsWith('m'),key=id+mask;
      if(cache.has(key)){tasks.push(cache.get(key));done++;continue}
      const [chunk,offset,size]=index.textures[id];
      if(!groups.has(chunk))groups.set(chunk,[]);
      const task=new Promise((resolve,reject)=>groups.get(chunk).push({id,mask,offset,size,resolve,reject}));
      task.catch(()=>cache.delete(key));
      cache.set(key,task);tasks.push(task);
    }
    const todo=[...groups];
    info.textureChunks=todo.length;
    let next=0;
    async function lane(){
      while(next<todo.length){
        const [number,jobs]=todo[next++],chunk=index.chunks[number];
        let data;
        try{
          const r=new Response(await address(chunk));
          if(!r.ok)throw Error('HTTP '+r.status);
          data=await r.arrayBuffer();
          const h=new DataView(data);
          if(data.byteLength!==chunk[1]||h.getUint32(0,true)!==0x4b50464d||h.getUint32(4,true)!==2||
             h.getUint32(8,true)!==chunk[2].length||h.getUint32(12,true)!==data.byteLength-16)throw Error('texture chunk');
        }catch(e){data=null;console.warn('分块不可用，读取原尺寸散图',e)}
        for(const job of jobs){
          const {id,mask,offset,size}=job;
          try{
            const packed=data?.slice(offset,offset+size);
            let t;
            try{t=await decode(id,mask,null,packed)}
            catch(e){if(!packed)throw e;t=await decode(id,mask)}
            renderer.initTexture(t);
            job.resolve(t);
          }catch(e){stats.failed++;job.reject(e)}
          done++;
        }
        status();
        await new Promise(r=>setTimeout(r,0));
      }
    }
    status();
    try{
      await Promise.all([Promise.all(tasks),...Array.from({length:Math.min(3,todo.length)},lane)]);
      info.textureMs=Math.round(performance.now()-start);
    }finally{progress()}
  }
  async function prepare(group){
    const tasks=[];
    group.traverse(o=>{
      const m=o.material;
      if(!m?._native||m._nativeStarted)return;
      tasks.push(m.onBeforeRender());
    });
    await Promise.all(tasks);
  }
  function apply(m,recipe,textures,overlayR){
    const [ids,factors,uv,alpha]=recipe;
    const [base,green,blue,mask]=textures;
    if('dfMap' in m.userData)m.userData.dfMap=base;
    if(m.map)m.map=base;
    const layered=!!(mask&&(green||blue));
    m.customProgramCacheKey=()=> 'native-v1-'+Number(!!uv)+Number(layered)+Number(alpha)+(overlayR?'-overlayR':'');
    m.onBeforeCompile=shader=>{
      
      let body='vec4 dfC=texture2D(map,vMapUv);';
      if(layered){
        const uniforms=shader.uniforms;
        uniforms.dfG={value:green||base};uniforms.dfB={value:blue||base};uniforms.dfMask={value:mask};
        uniforms.dfFactors={value:factors.map(x=>new THREE.Vector4(...x))};
        uniforms.dfUse={value:new THREE.Vector2(+!!green,+!!blue)};
        let header='uniform sampler2D dfG,dfB,dfMask; uniform vec4 dfFactors[3]; uniform vec2 dfUse;\n';
        if(uv){
          shader.vertexShader='attribute vec4 dfCoords; varying vec4 dfTex;\n'+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\ndfTex=dfCoords;');
          header+='varying vec4 dfTex;\n';
        }
        shader.fragmentShader=header+shader.fragmentShader;
        body=(uv?'vec2 dfU=dfTex.xy,dfV=dfTex.zw;':'vec2 dfU=vMapUv,dfV=vMapUv;')+
          'vec2 dfW=texture2D(dfMask,dfV).rg*dfUse;'+
          'vec4 dfC=texture2D(map,dfU*dfFactors[0].w);dfC.rgb*=dfFactors[0].rgb;'+
          'vec3 dfR=texture2D(dfG,dfU*dfFactors[1].w).rgb*dfFactors[1].rgb;'+
          // AdvancedRockPro can use R as grayscale detail over the base albedo.
          // Approximate its Color Overlay switch in linear RGB, before mask blending.
          (overlayR?'dfR=mix(2.0*dfC.rgb*dfR,1.0-2.0*(1.0-dfC.rgb)*(1.0-dfR),step(vec3(0.5),dfC.rgb));':'')+
          'dfC.rgb=mix(dfC.rgb,dfR,dfW.x);'+
          'dfC.rgb=mix(dfC.rgb,texture2D(dfB,dfU*dfFactors[2].w).rgb*dfFactors[2].rgb,dfW.y);';
      }
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>','#ifdef USE_MAP\n'+body+(alpha?'diffuseColor*=dfC;':'diffuseColor.rgb*=dfC.rgb;')+'\n#endif');
    };
    // Program keys describe shader variants only. Sharing also needs the
    // actual samplers and all blend factors. dfCoords lives on the geometry.
    if(trackRecipes && !m.transparent && base && m.map===base) {
      recipes.set(m,JSON.stringify([m.customProgramCacheKey(),textures.map(t=>t?.id),layered?factors:null]));
    }
    m.needsUpdate=true;
    stats.ready++;
  }
  function bind(node,entry){
    const m=node.material;
    if(!manifest||!m?.map)return;
    const tag=sources.get(m.map.source)??m.map.name.split('/').pop();
    const prefix=entry.file+'|'+m.name+'|';
    const key=manifest.materials[prefix+tag]?prefix+tag:prefix;
    const rec=manifest.materials[key];
    const overlayR=manifest.layerRColorOverlay?.[key]===true;
    if(!rec){
      if(sources.has(m.map.source)){stats.failed++;progress();console.warn('原图未匹配',prefix,tag)}
      return;
    }
    if(rec[2]){
      const [offset,n]=rec[2];
      if(n!==node.geometry.attributes.position.count)throw Error('UV count '+entry.file);
      node.geometry.setAttribute('dfCoords',new THREE.BufferAttribute(new Float32Array(coords,offset*4,n*4),4));
    }
    if(m._native)return;
    m._native=true;stats.bound++;
    m.customProgramCacheKey=()=> 'native-wait';
    let pending;
    m.onBeforeRender=function(){
      if(!this.map||this._nativeStarted)return;
      this._nativeStarted=true;
      stats.pending++;progress();
      pending??=Promise.all(rec[0].map((id,i)=>load(id,i===3)));
      return pending.then(textures=>apply(this,rec,textures,overlayR)).catch(error=>{
        stats.failed++;console.error('纹理读取失败',prefix,error);
      }).finally(()=>{stats.pending--;progress()});
    };
  }
  return {start,placeholder,bind,prefetch,prepare,recipeKey:m=>recipes.get(m)};
}
