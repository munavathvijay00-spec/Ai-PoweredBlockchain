import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { curvePoint, nearestCurveAt } from '../utils/graphHitTest';

const norm = value => String(value || '').toLowerCase();
const short = value => value ? value.slice(0,8)+'…'+value.slice(-5) : '—';
const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
function shader(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
function program(gl,vertex,fragment){const p=gl.createProgram();gl.attachShader(p,shader(gl,gl.VERTEX_SHADER,vertex));gl.attachShader(p,shader(gl,gl.FRAGMENT_SHADER,fragment));gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));return p;}
function createRenderer(gl) {
  const sphereFragment = `
    precision mediump float;
    varying vec3 c;
    void main() {
      vec2 uv = gl_PointCoord * 2.0 - 1.0;
      float radius = length(uv);
      if (radius > 1.0) discard;
      vec3 normal = normalize(vec3(uv.x, -uv.y, sqrt(max(0.0, 1.0 - dot(uv, uv)))));
      vec3 light = normalize(vec3(-0.55, 0.8, 1.1));
      float diffuse = max(dot(normal, light), 0.0);
      float specular = pow(max(dot(reflect(-light, normal), vec3(0.0, 0.0, 1.0)), 0.0), 32.0);
      float rim = pow(1.0 - normal.z, 2.5);
      vec3 color = c * (0.23 + 0.78 * diffuse) + vec3(0.8, 0.9, 1.0) * specular * 0.72 + c * rim * 0.55;
      gl_FragColor = vec4(color, 1.0 - smoothstep(0.94, 1.0, radius));
    }`;
  const points = program(gl,
    'attribute vec2 xy; attribute float size; attribute vec3 color; varying vec3 c; void main(){gl_Position=vec4(xy,0.,1.);gl_PointSize=size;c=color;}',
    sphereFragment);
  const lines = program(gl,
    'attribute vec2 xy; attribute vec4 color; varying vec4 c; void main(){gl_Position=vec4(xy,0.,1.);c=color;}',
    'precision mediump float; varying vec4 c; void main(){gl_FragColor=c;}');
  return { points, lines, buffer: gl.createBuffer() };
}
const headerClass='rounded-xl border border-slate-700 bg-[#0b1525] px-3 py-2 text-xs text-slate-200';
export default function ScalableBubbleInvestigationGraph({transactions=[],rootAddress='',nodeContext={},expandedAddresses=[],onExpandAddress,expandingAddress=''}) {
 const canvasRef=useRef(null),camera=useRef({yaw:.1,pitch:-.12,zoom:1}),pointer=useRef(null),projected=useRef([]),lastFrame=useRef(0),labelRefs=useRef(new Map()),zoomTarget=useRef(null);
 const [motion,setMotion]=useState(()=>typeof window!=='undefined'?!window.matchMedia('(prefers-reduced-motion: reduce)').matches:false);
 const [layout,setLayout]=useState(null),[selected,setSelected]=useState(''),[selectedEdge,setSelectedEdge]=useState(null),[search,setSearch]=useState(''),[asset,setAsset]=useState('ALL'),[error,setError]=useState(''),[balance,setBalance]=useState(null),[loading,setLoading]=useState(false),[isolate,setIsolate]=useState(false);
 const [direction,setDirection]=useState('all');
 const [page,setPage]=useState(0);
 const [blockCursor,setBlockCursor]=useState(null);
 const [highlightPath,setHighlightPath]=useState(true);
 const [hopLimit,setHopLimit]=useState('all');
 const [expandedView,setExpandedView]=useState(false);
 const [showInspector,setShowInspector]=useState(true);
 useEffect(()=>{
   if(!expandedView) return undefined;
   const handleEscape=event=>{if(event.key==='Escape') setExpandedView(false);};
   window.addEventListener('keydown',handleEscape);
   return ()=>window.removeEventListener('keydown',handleEscape);
 },[expandedView]);
 const root=norm(rootAddress);
 const edges=useMemo(()=>transactions.filter(tx=>tx.from_address&&tx.to_address&&tx.hash).map((tx,i)=>({id:tx.hash+'-'+i,from:norm(tx.from_address),to:norm(tx.to_address),asset:String(tx.asset||'ETH').toUpperCase(),tx})),[transactions]);
 const addresses=useMemo(()=>[...new Set([...edges.flatMap(e=>[e.from,e.to]),...(root?[root]:[])])],[edges,root]);
 const assets=useMemo(()=>['ALL',...[...new Set(edges.map(e=>e.asset))].sort()],[edges]);
 const blocks=useMemo(()=>[...new Set(edges.map(edge=>{
   const value=edge.tx.block_number ?? edge.tx.block_number_hex;
   return value == null ? null : Number(value);
 }).filter(value=>value!==null && Number.isSafeInteger(value) && value>=0))].sort((a,b)=>a-b),[edges]);
 const cursor=blockCursor===null ? null : Math.min(blockCursor,blocks.length-1);
 const hopByAddress=useMemo(()=>new Map(addresses.map((address,index)=>[address,layout?.hops?.[index] ?? -1])),[addresses,layout]);
 const scoped=useMemo(()=>edges.filter(edge=>{
   if(hopLimit!=='all'){
     const limit=Number(hopLimit);
     const fromHop=hopByAddress.get(edge.from);
     const toHop=hopByAddress.get(edge.to);
     if(fromHop==null || toHop==null || fromHop<0 || toHop<0 || fromHop>limit || toHop>limit) return false;
   }
   if(asset!=='ALL' && edge.asset!==asset) return false;
   if(isolate && selected && edge.from!==selected && edge.to!==selected) return false;
   if(cursor!==null){
     const value=edge.tx.block_number ?? edge.tx.block_number_hex;
     if(value==null || cursor<0 || Number(value)>blocks[cursor]) return false;
   }
   return true;
 }),[edges,asset,isolate,selected,cursor,blocks,hopLimit,hopByAddress]);
 // Find a directed connection in the loaded, filtered evidence.
 const selectedPath=useMemo(()=>{
   if(!selected || selected===root || !highlightPath) return [];
   const outgoing=new Map();
   for(const edge of scoped){
     if(!outgoing.has(edge.from)) outgoing.set(edge.from,[]);
     outgoing.get(edge.from).push(edge);
   }
   const previous=new Map([[root,null]]);
   const queue=[root];
   for(let i=0;i<queue.length && !previous.has(selected);i++){
     for(const edge of outgoing.get(queue[i])||[]){
       if(previous.has(edge.to)) continue;
       previous.set(edge.to,edge);
       queue.push(edge.to);
     }
   }
   if(!previous.has(selected)) return [];
   const path=[];
   for(let node=selected;node!==root;){
     const edge=previous.get(node);
     path.unshift(edge);
     node=edge.from;
   }
   return path;
 },[selected,root,highlightPath,scoped]);
 const pathEdges=useMemo(()=>new Set(selectedPath.map(edge=>edge.id)),[selectedPath]);
 const pathNodes=useMemo(()=>new Set(selectedPath.flatMap(edge=>[edge.from,edge.to])),[selectedPath]);
 function fitVisible(){
   const canvas=canvasRef.current;
   if(!canvas || !layout || !projected.current.length) return;
   const points=projected.current.filter(point=>visibleSet.has(point.id));
   if(!points.length) return;
   const width=canvas.clientWidth || 800;
   const height=canvas.clientHeight || 650;
   const extentX=Math.max(1,...points.map(point=>Math.abs(point.x-width/2)));
   const extentY=Math.max(1,...points.map(point=>Math.abs(point.y-height/2)));
   const ratio=Math.min(width*.40/extentX,height*.40/extentY);
   zoomTarget.current=clamp(camera.current.zoom*ratio,.04,3);
 }
 const visibleSet=useMemo(()=>new Set([...scoped.flatMap(e=>[e.from,e.to]),root]),[scoped,root]);
 const importantLabels=useMemo(()=>{const counts=new Map();for(const edge of edges){counts.set(edge.from,(counts.get(edge.from)||0)+1);counts.set(edge.to,(counts.get(edge.to)||0)+1);}return [...new Set([root,selected,...[...counts].sort((a,b)=>b[1]-a[1]).slice(0,6).map(x=>x[0])])].filter(Boolean).slice(0,8);},[edges,root,selected]);
 const addressesKey=addresses.join(',');
 const edgeKey=edges.map(e=>e.from+e.to).join(',');
 useEffect(()=>{
   if(!addresses.length){setLayout(null);return;}
   const worker=new Worker(new URL('../workers/graphLayout.worker.js',import.meta.url),{type:'module'});
   let alive=true;
   worker.onmessage=event=>{if(!alive)return;if(event.data.error){setError('Graph layout unavailable: '+event.data.error);return;}setLayout(event.data);};
   worker.onerror=()=>{if(alive)setError('Graph layout worker failed.');};
   worker.postMessage({seq:1,payload:{addresses,links:edges.map(e=>[e.from,e.to]),root}});
   return()=>{alive=false;worker.terminate();};
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[addressesKey,edgeKey,root]);
 useEffect(()=>{
   if(!selected){setBalance(null);return;}
   let active=true;setLoading(true);setBalance(null);
   api.getWalletBalance(selected).then(data=>{if(active)setBalance(data);}).catch(()=>{if(active)setBalance({unavailable:true});}).finally(()=>{if(active)setLoading(false);});
   return()=>{active=false;};
 },[selected]);
 useEffect(()=>{
   const canvas=canvasRef.current;
   if(!canvas||!layout)return;
   const w=canvas.clientWidth||800,h=canvas.clientHeight||650;
   camera.current.zoom=clamp(Math.min(w*.42/layout.bounds.x,h*.42/layout.bounds.y),.12,3);
   zoomTarget.current=camera.current.zoom;
 },[layout]);
 useEffect(()=>{
   const canvas=canvasRef.current;if(!canvas||!layout)return undefined;
   const gl=canvas.getContext('webgl',{alpha:true,antialias:true});
   if(!gl){setError('WebGL unavailable in this browser');return undefined;}
   let renderer;try{renderer=createRenderer(gl);}catch(e){setError('WebGL shader failed: '+e.message);return undefined;}
   gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
   const dpr=Math.min(devicePixelRatio||1,2);
   const index=new Map(addresses.map((a,i)=>[a,i]));
   let stopped=false,raf;
   const draw=(timestamp)=>{
     if(stopped)return;
     raf=requestAnimationFrame(draw);
     // Limit redraws to roughly 30 fps on large graphs; interaction remains responsive.
     if(timestamp-lastFrame.current<32)return;
     lastFrame.current=timestamp;
     const w=canvas.clientWidth||1,h=canvas.clientHeight||1;
     const pw=Math.floor(w*dpr),ph=Math.floor(h*dpr);
     if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;}
     gl.viewport(0,0,pw,ph);gl.clearColor(.014,.031,.058,0);gl.clear(gl.COLOR_BUFFER_BIT);
     const cam=camera.current;
     if(zoomTarget.current!==null)cam.zoom+=(zoomTarget.current-cam.zoom)*.16;
     const cy=Math.cos(cam.yaw),sy=Math.sin(cam.yaw),cp=Math.cos(cam.pitch),sp=Math.sin(cam.pitch);
     const pts=addresses.map((id,i)=>{
       const x=layout.positions[i*3],y=layout.positions[i*3+1],z=layout.positions[i*3+2],rx=x*cy+z*sy,rz=-x*sy+z*cy,ry=y*cp-rz*sp,pz=y*sp+rz*cp,scale=950/Math.max(400,950-pz);
       return {id,x:w/2+rx*scale*cam.zoom,y:h/2+ry*scale*cam.zoom,scale,depth:pz};
     });projected.current=pts;
     for(const [id,element] of labelRefs.current){const point=pts[index.get(id)];const show=point&&visibleSet.has(id);element.style.display=show?'block':'none';if(show)element.style.transform=`translate3d(${point.x}px,${point.y}px,0) translate(-50%,-155%)`;}
     const lines=[];
     const particles=[];
     const tick=timestamp*0.00016;
     const segments=scoped.length>1500?1:6;
     for(const edge of scoped.slice(0,12000)){
       const a=pts[index.get(edge.from)],b=pts[index.get(edge.to)];
       if(!a||!b)continue;
       const onPath=pathEdges.has(edge.id);
       const active=selected&&(edge.from===selected||edge.to===selected);
       const opacity=onPath?1:selected?(active?.82:.075):.29;
       const col=edge.asset==='ETH'?[.32,.76,.96]:[.69,.48,.99];
       let start=a;
       for(let segment=1;segment<=segments;segment++){
         const end=curvePoint(a,b,segment/segments,segments>1);
         lines.push(start.x/w*2-1,1-start.y/h*2,...col,opacity,end.x/w*2-1,1-end.y/h*2,...col,opacity);
         start=end;
       }
       if(motion&&particles.length<350*6&&(!selected||active)){
         // Particle position travels FROM sender TO recipient. It is an animated
         // direction indicator for recorded edges, not a live transaction event.
         const seed=(index.get(edge.from)*31+index.get(edge.to)*17)%101;
         const t=(tick+seed/101)%1;
         const position=curvePoint(a,b,t,segments>1);
         particles.push(position.x/w*2-1,1-position.y/h*2,clamp(3*dpr,2,6),...col);
       }
     }
     const buf=renderer.buffer;
     if(lines.length){gl.useProgram(renderer.lines);gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(lines),gl.DYNAMIC_DRAW);const p=gl.getAttribLocation(renderer.lines,'xy'),c=gl.getAttribLocation(renderer.lines,'color');gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,2,gl.FLOAT,false,24,0);gl.enableVertexAttribArray(c);gl.vertexAttribPointer(c,4,gl.FLOAT,false,24,8);gl.drawArrays(gl.LINES,0,lines.length/6);}
     const values=particles;
     // Draw distant spheres first so nearer nodes remain clickable and visible.
     const drawOrder=pts.map((point,i)=>({point,i})).sort((a,b)=>a.point.depth-b.point.depth);
     for(const {point:p,i} of drawOrder){
       const id=p.id;
       if(!visibleSet.has(id))continue;
       if(isolate&&selected&&!visibleSet.has(id))continue;
       const color=id===selected?[1,.8,.25]:pathNodes.has(id)?[1,.76,.25]:id===root?[.2,.85,1]:nodeContext[id]?.entityLabels?.length?[.2,.86,.6]:[.31,.55,.72];
       const activity=layout.degree[i]||0;
       const liveEth=id===selected&&balance&&!balance.unavailable?Number(balance.balance_eth??balance.eth??0):0;
       const size=clamp((17+Math.log2(activity+1)*5+(id===root?16:0)+(id===selected?10:0)+(liveEth>0?Math.min(10,Math.log10(1+liveEth)*4):0))*p.scale*cam.zoom,8,72)*dpr;
       p.hitRadius=size/(2*dpr);
       values.push(p.x/w*2-1,1-p.y/h*2,size,...color);
     }
     if(values.length){gl.useProgram(renderer.points);gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(values),gl.DYNAMIC_DRAW);const p=gl.getAttribLocation(renderer.points,'xy'),s=gl.getAttribLocation(renderer.points,'size'),c=gl.getAttribLocation(renderer.points,'color');gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,2,gl.FLOAT,false,24,0);gl.enableVertexAttribArray(s);gl.vertexAttribPointer(s,1,gl.FLOAT,false,24,8);gl.enableVertexAttribArray(c);gl.vertexAttribPointer(c,3,gl.FLOAT,false,24,12);gl.drawArrays(gl.POINTS,0,values.length/6);}
   };
   raf=requestAnimationFrame(draw);
   return()=>{stopped=true;cancelAnimationFrame(raf);gl.deleteBuffer(renderer.buffer);gl.deleteProgram(renderer.points);gl.deleteProgram(renderer.lines);};
 },[layout,addresses,scoped,root,selected,asset,isolate,nodeContext,visibleSet,balance,motion,pathEdges,pathNodes]);
 const selectAt=event=>{
   if(!pointer.current)return;
   const dx=event.clientX-pointer.current.x,dy=event.clientY-pointer.current.y;
   pointer.current=null;
   if(Math.abs(dx)+Math.abs(dy)>5)return;
   const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
   const visible=projected.current.filter(node=>visibleSet.has(node.id));
   const hits=visible.filter(node=>Math.hypot(node.x-x,node.y-y)<=Math.max(9,node.hitRadius||10)).sort((a,b)=>b.depth-a.depth);
   if(hits.length){setSelected(hits[0].id);setSelectedEdge(null);return;}
   // Hit-test the actual projected segment, so a transfer can be inspected
   // directly without requiring the analyst to find it in the sidebar first.
   const nearest=nearestCurveAt(projected.current,scoped,x,y);
   if(nearest){setSelected(nearest.from);setSelectedEdge(nearest.id);}
 };
 const focus=()=>{const q=norm(search);const match=addresses.find(a=>a.includes(q));if(q&&match)setSelected(match);};
 const selectedDetails=useMemo(()=>scoped.filter(e=>e.from===selected||e.to===selected),[scoped,selected]);
 const filteredDetails=selectedDetails.filter(edge=>direction==='all'||(direction==='out'?edge.from===selected:edge.to===selected));
 const safePage=Math.min(page,Math.max(0,Math.ceil(filteredDetails.length/20)-1));
 const currentEdge=selectedDetails.find(e=>e.id===selectedEdge);
 const metrics=useMemo(()=>({incoming:edges.filter(e=>e.to===selected).length,outgoing:edges.filter(e=>e.from===selected).length,peers:new Set(edges.filter(e=>e.from===selected||e.to===selected).flatMap(e=>[e.from,e.to]).filter(a=>a!==selected)).size}),[edges,selected]);
 return <section className={`rounded-2xl border border-slate-700 bg-[#08111e] ${expandedView?'fixed inset-3 z-[100] overflow-auto shadow-2xl':'overflow-hidden'}`}>
  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 p-4"><div><p className="text-xs uppercase tracking-widest text-cyan-300">Directed evidence network</p><h2 className="mt-1 text-xl font-semibold text-white">Wallet bubble investigation</h2><p className="mt-1 text-xs text-slate-400">{addresses.length} wallets · {scoped.length} observed transfers · layout computed off-thread</p></div><div className="flex flex-wrap items-center gap-2">
 <button type="button" className="secondary-button" aria-pressed={expandedView} onClick={()=>setExpandedView(value=>!value)}>{expandedView?'Exit expanded view':'Expand graph'}</button>
 <button type="button" className="secondary-button" aria-expanded={showInspector} onClick={()=>setShowInspector(value=>!value)}>{showInspector?'Hide inspector':'Show inspector'}</button>
 <button type="button" className="secondary-button" aria-pressed={motion} onClick={()=>setMotion(value=>!value)}>{motion?'Pause flow':'Animate flow'}</button><button type="button" className="secondary-button" onClick={fitVisible}>Fit visible graph</button><button type="button" className="secondary-button" aria-pressed={highlightPath} onClick={()=>setHighlightPath(value=>!value)}>Highlight path</button><button type="button" className="secondary-button" onClick={()=>{camera.current={yaw:.1,pitch:-.12,zoom:1};zoomTarget.current=1;setSelected('');setSelectedEdge(null);setIsolate(false);setHopLimit('all');}}>Reset view</button><input aria-label="Find graph wallet" className={headerClass} placeholder="Wallet address" value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>e.key==='Enter'&&focus()}/><button type="button" onClick={focus} className="secondary-button">Focus</button><select aria-label="Neighborhood depth" className={headerClass} value={hopLimit} onChange={event=>{setHopLimit(event.target.value);setSelectedEdge(null);}}>
 <option value="all">All hops</option><option value="1">1 hop</option><option value="2">2 hops</option><option value="3">3 hops</option>
 </select><select aria-label="Graph asset" className={headerClass} value={asset} onChange={e=>{setAsset(e.target.value);setSelectedEdge(null);}}>{assets.map(a=><option key={a}>{a}</option>)}</select></div></div>
  {blocks.length>0 && <div className="border-b border-slate-700 bg-cyan-400/[0.04] p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="eyebrow text-cyan-300">Block playback</p>
        <p className="mt-1 text-sm text-slate-200">{cursor===null?'All loaded blocks':`Through block ${blocks[cursor]?.toLocaleString() ?? '—'}`}</p>
      </div>
      <button type="button" className="secondary-button" onClick={()=>setBlockCursor(cursor===null?0:null)}>{cursor===null?'Start playback':'Show all blocks'}</button>
    </div>
    {cursor!==null && <div className="mt-3 flex items-center gap-3">
      <button type="button" className="secondary-button" disabled={cursor<=0} onClick={()=>setBlockCursor(cursor-1)}>Previous block</button>
      <input type="range" aria-label="Playback block" min="0" max={Math.max(0,blocks.length-1)} value={cursor} onChange={event=>setBlockCursor(Number(event.target.value))} className="min-w-0 flex-1"/>
      <button type="button" className="secondary-button" disabled={cursor>=blocks.length-1} onClick={()=>setBlockCursor(cursor+1)}>Next block</button>
    </div>}
    {cursor!==null && <p className="mt-2 text-xs text-slate-400">Transfers without a block number are hidden during playback.</p>}
  </div>}
  {selectedPath.length>0 && <div className="border-b border-amber-400/20 bg-amber-400/[0.05] p-4">
   <p className="eyebrow text-amber-200">Selected connection</p>
   <p className="mt-1 text-sm text-slate-200">{selectedPath.length} directed transfer{selectedPath.length===1?'':'s'} from the root wallet</p>
   <p className="mt-1 text-xs text-slate-400">Highlighted connections show graph connectivity. Verify block order and source records before tracing funds.</p>
   <div className="mt-2 flex flex-wrap gap-3">{selectedPath.map(edge=><button key={edge.id} type="button" className="text-xs text-amber-200 underline" onClick={()=>{setSelected(edge.from);setSelectedEdge(edge.id);}}>Inspect {short(edge.tx.hash)}</button>)}</div>
 </div>}
 {error&&<p role="alert" className="px-4 py-2 text-amber-300">{error}</p>}
  {error && <div className="p-4">
    <h3 className="text-lg font-semibold text-white">Transfer evidence</h3>
    <p className="text-sm text-slate-400">Select a transfer to inspect its source record.</p>
    <div className="max-h-80 overflow-auto">
      {scoped.map(edge => <button key={edge.id} type="button"
        className="block w-full border-b border-slate-700 p-3 text-left text-sm text-cyan-200"
        onClick={() => { setSelected(edge.from); setSelectedEdge(edge.id); }}>
        {short(edge.from)} → {short(edge.to)} · {edge.asset}
      </button>)}
    </div>
  </div>}
  <div className={showInspector?"grid lg:grid-cols-[minmax(0,1fr)_310px]":"grid grid-cols-1"}><div className="relative overflow-hidden bg-[radial-gradient(ellipse_at_50%_42%,rgba(14,116,144,0.14),transparent_58%),linear-gradient(155deg,#09182c_0%,#050d19_100%)]"><div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-30" style={{backgroundImage:"linear-gradient(rgba(94,178,215,.07) 1px,transparent 1px),linear-gradient(90deg,rgba(94,178,215,.07) 1px,transparent 1px)",backgroundSize:"46px 46px",maskImage:"radial-gradient(ellipse at center,black,transparent 76%)"}}/><canvas ref={canvasRef} className={`relative w-full touch-none cursor-grab ${expandedView?"h-[70vh]":"h-[590px] lg:h-[720px]"}`} aria-label="Interactive GPU-rendered 3D wallet bubbles" onPointerDown={e=>{pointer.current={x:e.clientX,y:e.clientY,yaw:camera.current.yaw,pitch:camera.current.pitch};e.currentTarget.setPointerCapture?.(e.pointerId);}} onPointerMove={e=>{if(!pointer.current)return;camera.current.yaw=pointer.current.yaw+(e.clientX-pointer.current.x)*.007;camera.current.pitch=clamp(pointer.current.pitch+(e.clientY-pointer.current.y)*.006,-1.2,1.2);}} onPointerUp={selectAt} onPointerCancel={()=>{pointer.current=null;}} onWheel={e=>{e.preventDefault();zoomTarget.current=clamp((zoomTarget.current??camera.current.zoom)*(e.deltaY>0?.9:1.1),.08,5);}}/><div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">{importantLabels.map(id=><div key={id} ref={element=>{if(element)labelRefs.current.set(id,element);else labelRefs.current.delete(id);}} className={`absolute left-0 top-0 whitespace-nowrap rounded-md border px-2 py-1 font-mono text-[10px] shadow-lg backdrop-blur-md ${id===selected?'border-amber-400/50 bg-amber-950/80 text-amber-100':id===root?'border-cyan-400/40 bg-cyan-950/80 text-cyan-100':'border-slate-600/70 bg-slate-950/80 text-slate-200'}`}>{id===root?'ROOT · ':id===selected?'SELECTED · ':''}{short(id)}</div>)}</div><div className="absolute right-4 top-4 z-10 flex flex-col gap-2"><button type="button" aria-label="Zoom in" className="rounded-lg border border-cyan-300/20 bg-slate-950/90 px-3 py-2 text-lg text-white hover:border-cyan-300/60" onClick={()=>{zoomTarget.current=clamp((zoomTarget.current??camera.current.zoom)*1.25,.08,5);}}>+</button><button type="button" aria-label="Zoom out" className="rounded-lg border border-cyan-300/20 bg-slate-950/90 px-3 py-2 text-lg text-white hover:border-cyan-300/60" onClick={()=>{zoomTarget.current=clamp((zoomTarget.current??camera.current.zoom)*.8,.08,5);}}>−</button></div><div className="pointer-events-none absolute left-4 top-4 rounded-xl border border-cyan-300/15 bg-[#071525]/85 px-4 py-3 shadow-xl backdrop-blur-sm"><p className="text-[10px] font-semibold uppercase tracking-[.2em] text-cyan-300">Live evidence network</p><p className="mt-1 text-xs text-slate-300">Drag to orbit · Scroll to zoom · Tap a node · Flow particles show recorded transfer direction</p></div><div className="pointer-events-none absolute bottom-4 left-4 flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-[#071525]/85 px-3 py-2 text-[11px] text-slate-300 backdrop-blur-sm"><span><span className="text-cyan-300">●</span> Root wallet</span><span><span className="text-emerald-300">●</span> Verified label</span><span><span className="text-amber-300">●</span> Selected</span><span><span className="text-sky-400">●</span> Other wallets</span><span><span className="text-violet-300">━</span> Token transfer</span></div></div>
   {showInspector && <aside className="cs-graph-inspector space-y-4 border-t border-slate-700 p-5 lg:border-l lg:border-t-0"><h3 className="text-lg font-semibold text-white">Evidence inspector</h3>{selected?<><p className="break-all font-mono text-xs text-cyan-300">{selected}</p><div className="rounded-xl border border-cyan-400/20 p-3"><p className="text-xs text-slate-400">Current ETH balance · provider query</p>{loading?<p>Loading balance…</p>:balance?.unavailable?<p className="text-amber-300">Provider unavailable</p>:balance?<p className="text-2xl font-semibold text-white">{Number(balance.balance_eth??balance.eth??0).toLocaleString(undefined,{maximumFractionDigits:8})} ETH</p>:<p>Not requested</p>}</div><div className="grid grid-cols-2 gap-2 text-sm text-slate-300"><p>Incoming: {metrics.incoming}</p><p>Outgoing: {metrics.outgoing}</p><p>Peers: {metrics.peers}</p></div>{selectedDetails.length>0&&<div className="space-y-2 border-t border-slate-700 pt-3"><p className="text-xs font-semibold uppercase tracking-widest text-slate-400">Select directed transfer · {filteredDetails.length} matching</p><div className="flex flex-wrap gap-2">
 {['all','in','out'].map(value=><button key={value} type="button" aria-pressed={direction===value} onClick={()=>{setDirection(value);setPage(0);}} className="secondary-button">{value==='all'?'All':value==='in'?'Incoming':'Outgoing'}</button>)}
 </div>
 <div className="cs-edge-list">{filteredDetails.slice(safePage*20,(safePage+1)*20).map(e=><button type="button" key={e.id} aria-pressed={currentEdge?.id===e.id} onClick={()=>setSelectedEdge(currentEdge?.id===e.id?null:e.id)} className={`cs-edge-choice ${currentEdge?.id===e.id?'cs-edge-choice-active':''}`}><span>{e.from===selected?'OUT →':'← IN'} · {e.asset}</span><span className="font-mono">{short(e.tx.hash)}</span></button>)}</div>
 <div className="flex items-center gap-2">
 <button type="button" className="secondary-button" disabled={safePage===0} onClick={()=>setPage(safePage-1)}>Previous</button>
 <span>{safePage+1} / {Math.max(1,Math.ceil(filteredDetails.length/20))}</span>
 <button type="button" className="secondary-button" disabled={(safePage+1)*20>=filteredDetails.length} onClick={()=>setPage(safePage+1)}>Next</button>
 </div></div>}{currentEdge&&<div className="cs-edge-evidence" aria-live="polite"><p className="cs-section-kicker">SELECTED EDGE / SOURCE RECORD</p><p><strong>From</strong><span>{short(currentEdge.from)}</span></p><p><strong>To</strong><span>{short(currentEdge.to)}</span></p><p><strong>Asset</strong><span>{currentEdge.asset}</span></p><p><strong>Amount</strong><span>{currentEdge.tx.value ?? 'Not supplied'}</span></p><p><strong>Block</strong><span>{currentEdge.tx.block_number ?? currentEdge.tx.block_number_hex ?? 'Not supplied'}</span></p><a href={currentEdge.tx.evidence_url||('https://etherscan.io/tx/'+currentEdge.tx.hash)} target="_blank" rel="noopener noreferrer">Verify transaction evidence ↗</a></div>}{onExpandAddress&&selected!==root&&!expandedAddresses.map(norm).includes(selected)&&<button type="button" disabled={Boolean(expandingAddress)} onClick={()=>onExpandAddress(selected)} className="primary-button w-full">Expand observed hop</button>}<a href={'https://etherscan.io/address/'+selected} target="_blank" rel="noreferrer" className="text-cyan-300 underline">Verify on Etherscan ↗</a><button type="button" className="secondary-button w-full" onClick={()=>setIsolate(v=>!v)}>{isolate?'Show full graph':'Isolate wallet'}</button></>:<p className="text-sm text-slate-400">Select a bubble, then select a directed transfer to inspect its source record, amount and block.</p>}<p className="text-xs leading-5 text-slate-500">Arrows in this inspector indicate sender → recipient. Animated particles illustrate recorded direction, not live activity. Neither proximity nor risk implies ownership or wrongdoing.</p></aside>}
  </div></section>;
}

