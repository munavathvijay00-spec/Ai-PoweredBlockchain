import {History,Tools,WalletCard,saveReport} from './StudioDesk';
import {sequence,route,block,amount,matchesTransfer} from './studioData';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
/** Project a directed arc into screen space. Reversing endpoints bends the arc
 * to the other side, separating reciprocal transfers. */
function curvePoint(a, b, t, curved = true) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  const bend = curved && length > 1 ? Math.min(32, length * 0.16) : 0;
  const offset = 4 * t * (1 - t) * bend;
  return {
    x: a.x + dx * t - (length ? dy / length * offset : 0),
    y: a.y + dy * t + (length ? dx / length * offset : 0),
  };
}

function curveSegments(count,width){
  return count>1500?1:width<540&&count>750?2:6;
}

function nearestCurveAt(points, edges, x, y, width, threshold = 11) {
  const coordinates = new Map(points.map(point => [point.id, point]));
  const segments = curveSegments(edges.length,width);
  let nearest = null;
  let minimum = threshold;
  for (const edge of edges.slice(0, 12000)) {
    const a = coordinates.get(edge.from);
    const b = coordinates.get(edge.to);
    if (!a || !b) continue;
    let start = a;
    for (let index = 1; index <= segments; index++) {
      const end = curvePoint(a, b, index / segments, segments > 1);
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / length)) : 0;
      const distance = Math.hypot(x - start.x - t * dx, y - start.y - t * dy);
      if (distance < minimum) {
        minimum = distance;
        nearest = edge;
      }
      start = end;
    }
  }
  return nearest;
}


const norm = value => String(value || '').toLowerCase();
const short = value => value ? value.slice(0,8)+'…'+value.slice(-5) : '—';

const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
function shader(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){const message=gl.getShaderInfoLog(s);gl.deleteShader(s);throw Error(message);}return s;}
function program(gl,vertex,fragment){
  const p=gl.createProgram();
  let vs,fs;
  try{
    vs=shader(gl,gl.VERTEX_SHADER,vertex);fs=shader(gl,gl.FRAGMENT_SHADER,fragment);
    gl.attachShader(p,vs);gl.attachShader(p,fs);gl.linkProgram(p);
    if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
    return p;
  }catch(error){gl.deleteProgram(p);throw error;}
  finally{if(vs)gl.deleteShader(vs);if(fs)gl.deleteShader(fs);}
}
// Colors encode verified registry categories when available. For unlabelled
// wallets, use only their observed transfer direction in the loaded graph.
const walletTypes={
  exchange:['Exchange',200],bridge:['Bridge',265],mixer:['Mixer',330],
  protocol:['Protocol',170],sanctions:['Sanctions label',15],scam:['Scam label',0],
  phishing:['Phishing label',35],exploit:['Exploit label',345],custodian:['Custodian',230],
  service:['Service',82],contract:['Contract',285],other:['Other verified label',55],
  mixed:['Multiple verified labels',310],sender:['Send only',152],
  receiver:['Receive only',192],bidirectional:['Send & receive',115],isolated:['No observed transfers',215]
};
function walletPalette(addresses,edges,context) {
  const directions=new Map();
  for(const edge of edges){
    directions.set(edge.from,(directions.get(edge.from)||0)|1);
    directions.set(edge.to,(directions.get(edge.to)||0)|2);
  }
  const palette=new Map();
  for(const address of addresses){
    const labels=Array.isArray(context[address]?.entityLabels)?context[address].entityLabels:[];
    const types=[...new Set(labels.map(label=>label?.entity_type).filter(type=>Object.hasOwn(walletTypes,type)))];
    const role=types.length>1?'mixed':types[0]||['isolated','sender','receiver','bidirectional'][directions.get(address)||0];
    const [name,baseHue]=walletTypes[role];
    let hash=2166136261;
    for(let i=0;i<address.length;i++)hash=Math.imul(hash^address.charCodeAt(i),16777619);
    hash>>>=0;
    const hue=(baseHue+360+(hash%17)-8)%360;
    const floor=.28+(hash%7)*.04;
    const channel=offset=>{
      const k=(offset+hue/60)%6;
      return .98-(.98-floor)*Math.max(0,Math.min(k,4-k,1));
    };
    palette.set(address,{role,name,color:[channel(5),channel(3),channel(1)],phase:hue*Math.PI/180});
  }
  return palette;
}

function createRenderer(gl){
  const sphereFragment = `
    precision mediump float;
    varying vec3 c;
    varying float spriteSize;
    uniform float pixelRatio;
    void main() {
      vec2 uv = gl_PointCoord * 2.0 - 1.0;
      float radius = length(uv);
      if (radius > 1.0) discard;
      if(spriteSize < 10.5*pixelRatio){
        gl_FragColor=vec4(c,1.0-smoothstep(.28,.83,radius));
        return;
      }
      float core = 1.0 - smoothstep(0.49, 0.535, radius);
      float halo = 0.13 * (1.0 - smoothstep(0.50, 0.86, radius));
      float rim = smoothstep(0.36,0.49,radius);
      vec2 light = (uv + vec2(.17,.22))*vec2(.86,1.5);
      float shine = 1.0-smoothstep(.045,.23,length(light));
      // Dark interior, luminous thin rim, and offset reflection on glass.
      float reflection=1.0-smoothstep(.03,.23,length((uv-vec2(.21,.26))*vec2(1.1,1.7)));
      vec3 water=mix(vec3(.07,.17,.26),c,.21);
      vec3 glass = water*(.68+.36*(1.0-uv.y)) + c*(.64*rim+.16*reflection) + vec3(.40*shine+.10*reflection+.09*rim);
      float alpha=core*(.52+.40*rim+.14*shine);
      gl_FragColor = vec4(mix(c,glass,core),max(alpha,halo));
    }`;
  const points = program(gl,
    'attribute vec2 xy; attribute float size; attribute vec3 color; varying vec3 c; varying float spriteSize; void main(){gl_Position=vec4(xy,0.,1.);gl_PointSize=size;c=color;spriteSize=size;}',
    sphereFragment);

  const lines=program(gl,'attribute vec2 xy;attribute vec4 color;varying vec4 c;void main(){gl_Position=vec4(xy,0.,1.);c=color;}','precision mediump float;varying vec4 c;void main(){gl_FragColor=c;}');
  return {points,lines,buffer:gl.createBuffer(),rings:gl.createBuffer(),
    lineXY:gl.getAttribLocation(lines,'xy'),lineColor:gl.getAttribLocation(lines,'color'),
    pointXY:gl.getAttribLocation(points,'xy'),pointColor:gl.getAttribLocation(points,'color'),
    pointSize:gl.getAttribLocation(points,'size'),pixelRatio:gl.getUniformLocation(points,'pixelRatio')};
}
const EMPTY_LIST=Object.freeze([]),EMPTY_CONTEXT=Object.freeze({});
const headerClass='min-w-0 max-w-full rounded-xl border border-slate-700 bg-[#0b1525] px-3 py-2 text-xs text-slate-200';
export default function ScalableBubbleInvestigationGraph({transactions=EMPTY_LIST,rootAddress='',nodeContext=EMPTY_CONTEXT,expandedAddresses=EMPTY_LIST,onExpandAddress,expandingAddress='',ai=null,sample=false}) {
 const canvasRef=useRef(null),camera=useRef({yaw:.1,pitch:-.12,zoom:1}),pointer=useRef(null),projected=useRef([]),lastFrame=useRef(0),labelRefs=useRef(new Map()),zoomTarget=useRef(null);
 const [contextVersion,restoreContext]=useState(0);
 // Programs belong to the canvas context, not a replay step or selection.
 const gpu=useRef(null);
 useEffect(()=>()=>{
   if(!gpu.current)return;
   const {gl,renderer}=gpu.current;
   gpu.current=null;
   if(gl.isContextLost())return;
   gl.deleteBuffer(renderer.rings);gl.deleteBuffer(renderer.buffer);
   gl.deleteProgram(renderer.points);gl.deleteProgram(renderer.lines);
 },[contextVersion]);
 const animationTime=useRef(0);
 const redraw=useRef(()=>{});
 const hoverPointer=useRef(null),preview=useRef(null);
 const [motion,setMotion]=useState(()=>typeof window!=='undefined'?!window.matchMedia('(prefers-reduced-motion: reduce)').matches:false);
 const [layout,setLayout]=useState(null),[selected,setSelected]=useState(''),[selectedEdge,setSelectedEdge]=useState(null),[search,setSearch]=useState(''),[asset,setAsset]=useState('ALL'),[error,setError]=useState(''),[balance,setBalance]=useState(null),[loading,setLoading]=useState(false),[isolate,setIsolate]=useState(false);
 const root=norm(rootAddress);
 const edges=useMemo(()=>transactions.filter(tx=>tx.from_address&&tx.to_address&&tx.hash).map((tx,i)=>({id:tx.hash+'-'+i,from:norm(tx.from_address),to:norm(tx.to_address),asset:String(tx.asset||'ETH').toUpperCase(),tx})),[transactions]);
 const addresses=useMemo(()=>[...new Set([...edges.flatMap(e=>[e.from,e.to]),...(root?[root]:[])])],[edges,root]);
 const walletColors=useMemo(()=>walletPalette(addresses,edges,nodeContext),[addresses,edges,nodeContext]);
 const colorLegend=useMemo(()=>[...new Map([...walletColors.values()].map(item=>[item.role,item])).values()],[walletColors]);
 const assets=useMemo(()=>['ALL',...[...new Set(edges.map(e=>e.asset))].sort()],[edges]);
 const [categoryFilter,setCategoryFilter]=useState('ALL');
 const [wide,setWide]=useState(false),[open,setOpen]=useState(''),[cluster,setCluster]=useState(false);
 const [cursor,setCursor]=useState(sample?1:null),[speed,setSpeed]=useState(1),[playing,play]=useState(sample&&motion);
 const [source,setSource]=useState(''),[end,setEnd]=useState('');
 const start=source||root, captureRef=useRef(null),pan=useRef({x:0,y:0}),shell=useRef(null);
 const [minimum,setMinimum]=useState(''),[score,setScore]=useState('');
 const [folded,setFolded]=useState([]);
 const hiddenRoles=useMemo(()=>new Set(cluster==='category'?folded:[]),[cluster,folded]);
 const groupSizes=useMemo(()=>{
   const totals=new Map();
   for(const [id,{role}] of walletColors)if(id!==root)totals.set(role,(totals.get(role)||0)+1);
   return totals;
 },[walletColors,root]);
 const [maximum,setMaximum]=useState('');
 const [lookup,setLookup]=useState('');
 const rolesKey=cluster==='category'?JSON.stringify(addresses.map(id=>walletColors.get(id).role)):'';
 const timeline=useMemo(()=>sequence(edges.filter(e=>{
   const from=walletColors.get(e.from)?.role,to=walletColors.get(e.to)?.role;
   return (asset==='ALL'||e.asset===asset)&&matchesTransfer(e,minimum,score,maximum)
     &&(categoryFilter==='ALL'||from===categoryFilter||to===categoryFilter)
     &&(e.from===root||!hiddenRoles.has(from))&&(e.to===root||!hiddenRoles.has(to));
 })),[edges,asset,minimum,maximum,score,categoryFilter,walletColors,hiddenRoles,root]);
 const count=Math.min(cursor??timeline.rows.length,timeline.rows.length);
 const seek=value=>{play(false);if(sample)setOpen('');setCursor(value);setSelectedEdge(null);setIsolate(false);setSelected('')};
 const toggle=()=>{if(!playing&&count===timeline.rows.length)seek(0);play(!playing)};
 useEffect(()=>{
   if(!playing)return;
   const handle=setTimeout(()=>{
     if(count>=timeline.rows.length){play(false);return}
     setCursor(count+1);
     if(sample){
       if(count===1)setSelected(root);
       if(count===5){setSelected(timeline.rows[4].from);setSelectedEdge(timeline.rows[4].id)}
       if(count===10){setSelected(root);setSelectedEdge(null);setOpen('Evidence copilot')}
       if(count===13){setOpen('');setSelected(timeline.rows[11].from);setSelectedEdge(timeline.rows[11].id)}
       if(count+1===timeline.rows.length){setSelected('');setOpen('Report studio')}
     }
     if(count+1===timeline.rows.length)play(false);
   },1000/speed);
   return ()=>clearTimeout(handle);
 },[count,playing,speed,timeline,sample,root]);
 useEffect(()=>{
   if(!wide)return;
   const key=e=>{if(e.key==='Escape')setWide(false)};
   const old=document.body.style.overflow;
   document.body.style.overflow='hidden';window.addEventListener('keydown',key);
   return ()=>{document.body.style.overflow=old;window.removeEventListener('keydown',key)};
 },[wide]);
 const scoped=useMemo(()=>timeline.rows.slice(0,count).filter(e=>!isolate||!selected||e.from===selected||e.to===selected),[timeline,count,isolate,selected]);
 const path=useMemo(()=>open==='Path finder'?route(scoped,start,end):[],[open,scoped,start,end]);
 const replayEdge=playing&&scoped.length?scoped[scoped.length-1]:null;
 const highlight=useMemo(()=>new Set(path.length?path.map(e=>e.id):replayEdge?[replayEdge.id]:[]),[path,replayEdge]);
 const selectedVisible=scoped.some(e=>e.from===selected||e.to===selected)||selected===root;
 const save=notice=>{
   if(!layout){notice('Graph is loading. Try again shortly.');return}
   captureRef.current=image=>{saveReport(image,scoped,root,ai,sample,timeline.mode,path);notice(image?'Report prepared':'Prepared without image')};
   redraw.current();
 };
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
   worker.postMessage({seq:1,payload:{addresses,links:edges.map(e=>[e.from,e.to]),root,cluster,roles:rolesKey?JSON.parse(rolesKey):null}});
   return()=>{alive=false;worker.terminate();};
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[addressesKey,edgeKey,root,cluster,rolesKey]);
 useEffect(()=>{
   if(sample||!selected){setBalance(null);return;}
   let active=true;setLoading(true);setBalance(null);
   api.getWalletBalance(selected).then(data=>{if(active)setBalance(data);}).catch(()=>{if(active)setBalance({unavailable:true});}).finally(()=>{if(active)setLoading(false);});
   return()=>{active=false;};
 },[selected,sample]);
 useEffect(()=>{
   const canvas=canvasRef.current;
   if(!canvas||!layout)return;
   const w=canvas.clientWidth||800,h=canvas.clientHeight||650;
   camera.current.zoom=clamp(Math.min(w*.42/layout.bounds.x,h*.42/layout.bounds.y),.12,3);
   zoomTarget.current=camera.current.zoom;
 },[layout,wide]);
 useEffect(()=>{
   const canvas=canvasRef.current;if(!canvas||!layout)return undefined;
   const gl=canvas.getContext('webgl',{alpha:true,antialias:addresses.length<=500});
   const ctx=gl?null:canvas.getContext('2d');
   if(!gl&&!ctx){setError('Canvas rendering unavailable in this browser');return undefined;}
   let renderer;
   if(gl){
   try{
     if(!gpu.current||gpu.current.gl!==gl)gpu.current={gl,renderer:createRenderer(gl)};
     renderer=gpu.current.renderer;
   }catch(e){setError('WebGL shader failed: '+e.message);return undefined;}
   gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
   }
   const edgeBuffer=gl?.createBuffer();
   const edgeLines=[];
   let edgeKey=null,edgeVertices=0;
   const drawLines=(buffer,count)=>{
     if(!count)return;
     gl.useProgram(renderer.lines);
     gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
     const p=renderer.lineXY,c=renderer.lineColor;
     gl.disableVertexAttribArray(renderer.pointSize);
     gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,2,gl.FLOAT,false,24,0);
     gl.enableVertexAttribArray(c);gl.vertexAttribPointer(c,4,gl.FLOAT,false,24,8);
     gl.drawArrays(gl.LINES,0,count);
   };
   const palette=walletColors;
   const dimmed=new Map();
   for(const [id,item] of palette)dimmed.set(id,item.color.map(v=>.15+.34*v));
   const degree=new Map(),activityByWallet=new Map();
   const record=(id,edge,incoming)=>{
     degree.set(id,(degree.get(id)||0)+1);
     let entry=activityByWallet.get(id);
     if(!entry){entry={incoming:0,outgoing:0,history:[]};activityByWallet.set(id,entry);}
     entry[incoming?'incoming':'outgoing']++;
     if(entry.history.at(-1)!==edge){entry.history.push(edge);if(entry.history.length>16)entry.history.shift();}
   };
   for(const edge of scoped){record(edge.from,edge,false);record(edge.to,edge,true);}
   const index=new Map(addresses.map((a,i)=>[a,i]));
   // Reuse typed staging memory for dynamic uploads instead of allocating it per frame.
   let staging=new Float32Array(4096);
   const upload=data=>{
     if(data.length>staging.length)staging=new Float32Array(data.length*2);
     staging.set(data);
     gl.bufferData(gl.ARRAY_BUFFER,staging.subarray(0,data.length),gl.DYNAMIC_DRAW);
   };
   const edgesToDraw=scoped.slice(0,12000).map(edge=>({
     edge,from:index.get(edge.from),to:index.get(edge.to),
     color:highlight.has(edge.id)?[.25,1,.74]:edge.asset==='ETH'?[.14,.77,.76]:[.98,.65,.20]
   }));
   const replayStart=animationTime.current;
   let geometryKey='',pts=[],particleEdges=[],focusedWallets=new Set();
   let quality=1,slowFrames=0,fastFrames=0;
   let previousDraw=0;
   const pointSize=gl?gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]:Infinity;
   // Depth order changes on orbit, but not on pan, zoom or particle motion.
   let order,previousYaw,previousPitch;
   let stopped=false,raf=null,inView=true;
   let lost=false;
   const canDraw=()=>!lost&&!document.hidden&&(inView||captureRef.current);
   const schedule=()=>{
     if(!stopped&&raf===null&&canDraw())raf=requestAnimationFrame(draw);
   };
   const sync=()=>{
     if(canDraw())schedule();
     else if(raf!==null){cancelAnimationFrame(raf);raf=null;}
   };
   const draw=(now)=>{
     raf=null;
     if(stopped||!canDraw())return;
     if(motion)schedule();
     const elapsed=now-lastFrame.current;
     if(motion&&!captureRef.current&&elapsed<15)return;
     lastFrame.current=now;
     const dt=Math.min(elapsed,50);
     if(motion)animationTime.current+=dt;
     const timestamp=animationTime.current;
     const baseDpr=Math.min(window.devicePixelRatio||1,canvas.clientWidth<540&&addresses.length>750?1.25:addresses.length>500?1.5:2);
     // Hysteresis avoids quality oscillation on an isolated long frame or tab wake.
     const gap=previousDraw?now-previousDraw:0;previousDraw=now;
     if(motion&&gap>0&&gap<250){
       const budget=18;
       slowFrames=gap>budget*1.6?slowFrames+1:Math.max(0,slowFrames-1);
       fastFrames=gap<budget*1.25?fastFrames+1:0;
       if(slowFrames>=8){quality=Math.max(.6,quality*.85);slowFrames=0;fastFrames=0;}
       if(fastFrames>=90){quality=Math.min(1,quality+.1);fastFrames=0;slowFrames=0;}
     }else{slowFrames=0;fastFrames=0;}
     const dpr=Math.max(.75,baseDpr*quality);
     const w=canvas.clientWidth||1,h=canvas.clientHeight||1;
     const pw=Math.floor(w*dpr),ph=Math.floor(h*dpr);
     if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;}
     if(gl){gl.viewport(0,0,pw,ph);gl.clearColor(.014,.031,.058,0);gl.clear(gl.COLOR_BUFFER_BIT);}
     const cam=camera.current;
     if(zoomTarget.current!==null){
       const delta=zoomTarget.current-cam.zoom;
       cam.zoom=motion&&Math.abs(delta)>.0001?cam.zoom+delta*(1-Math.pow(.84,dt/33)):zoomTarget.current;
     }
     const shift=pan.current;
     const keyBefore=[w,h,cam.yaw,cam.pitch,cam.zoom,shift.x,shift.y].join('|');
     const targetBefore=pts[index.get(selected)];
     const panning=targetBefore&&selectedVisible?Math.abs(targetBefore.x-w/2)>.05||Math.abs(targetBefore.y-h/2)>.05:Math.abs(shift.x)>.05||Math.abs(shift.y)>.05;
     if(keyBefore!==geometryKey||panning){
     const cy=Math.cos(cam.yaw),sy=Math.sin(cam.yaw),cp=Math.cos(cam.pitch),sp=Math.sin(cam.pitch);
     pts=addresses.map((id,i)=>{
       const x=layout.positions[i*3],y=layout.positions[i*3+1],z=layout.positions[i*3+2],rx=x*cy+z*sy,rz=-x*sy+z*cy,ry=y*cp-rz*sp,pz=y*sp+rz*cp,scale=950/Math.max(400,950-pz);
       return {id,x:w/2+rx*scale*cam.zoom,y:h/2+ry*scale*cam.zoom,scale,depth:pz};
     });
     const target=pts[index.get(selected)];
     const approach=(v,to)=>motion&&Math.abs(to-v)>.05?v+(to-v)*(1-Math.pow(.87,dt/33)):to;
     shift.x=approach(shift.x,target&&selectedVisible?w/2-target.x:0);
     shift.y=approach(shift.y,target&&selectedVisible?h/2-target.y:0);
     for(const p of pts){
       p.x+=shift.x;p.y+=shift.y;
       const activity=degree.get(p.id)||0;
       const liveEth=p.id===selected&&balance&&!balance.unavailable?Number(balance.balance_eth??balance.eth??0):0;
       p.size=clamp((6+Math.log2(activity+1)*1.8+(p.id===root?5:0)+(p.id===selected?4:0)+(liveEth>0?Math.min(4,Math.log10(1+liveEth)):0))*p.scale*cam.zoom,6,38);
       p.hitRadius=p.size/2;
     }
     geometryKey=[w,h,cam.yaw,cam.pitch,cam.zoom,shift.x,shift.y].join('|');
     }
     projected.current=pts;
     const mouse=hoverPointer.current;
     let hovered=null;
     if(mouse)for(const point of projected.current){
       if(visibleSet.has(point.id)&&Math.hypot(mouse.x-point.x,mouse.y-point.y)<=Math.max(9,point.hitRadius||10)&&(!hovered||point.depth>hovered.depth))hovered=point;
     }
     const focusId=hovered?.id||(selectedVisible?selected:null);
     const card=preview.current;
     if(card){
       card.hidden=!hovered;
       if(hovered){
         const {incoming=0,outgoing=0,history=[]}=activityByWallet.get(hovered.id)||{};
         const meta=nodeContext[hovered.id];
         const label=meta?.entityLabels?.[0];
         const identity=typeof label==='string'?label:label?.name||label?.label;
          const spark=history.map(e=>e.to===hovered.id?'▇':'▃').join('');
         const summary=(identity?identity+'\n':'')+hovered.id+'\n'+palette.get(hovered.id).name+'\n\nIncoming  '+incoming+'     Outgoing  '+outgoing+'\n'+(meta?.maxRisk!=null?'Review score '+meta.maxRisk+' · ':'')+(hovered.id===selected&&balance&&!balance.unavailable?String(balance.balance_eth??balance.eth??'—')+' ETH':'Select for details')+'\n'+spark+'  IN ▇ OUT ▃';
         if(card.textContent!==summary){
           card.textContent=summary;
           card.style.borderLeft='3px solid rgb('+palette.get(hovered.id).color.map(v=>Math.round(v*255)).join(',')+')';
         }
         const left=hovered.x+270<w?hovered.x+18:hovered.x-266;
         card.style.transform='translate3d('+Math.max(6,left)+'px,'+clamp(hovered.y-12,6,h-177)+'px,0)';
       }
     }
     // Transfer geometry stays fixed while particles and selection rings animate.
     const key=[w,h,cam.yaw,cam.pitch,cam.zoom,shift.x,shift.y,focusId].join('|');
     const rebuild=key!==edgeKey;
     const lines=[];
     const particles=[];
     // Background points live outside the projected wallet list and cannot be selected.
     for(let i=1;i<=60;i++){
       const drift=motion?timestamp*.00005:0;
       particles.push(Math.sin(i*71)*.99+.018*Math.sin(drift+i),Math.cos(i*23)*.99+.024*Math.cos(drift+i),2.6*dpr,.14,.26,.42);
     }
     const tick=timestamp*0.00016;
     const dense=w<540&&scoped.length>750;
     const segments=curveSegments(scoped.length,w);
     if(rebuild){
       edgeLines.length=0;
       const eligible=[];
       focusedWallets=new Set([root,focusId]);
       for(const entry of edgesToDraw){
         const {edge,from,to,color}=entry;
         const a=pts[from],b=pts[to];
         if(!a||!b)continue;
         const active=highlight.size?highlight.has(edge.id):focusId&&(edge.from===focusId||edge.to===focusId);
         const opacity=highlight.size?(active?1:.04):focusId?(active?.8:.045):.19;
         let start=a;
         for(let segment=1;segment<=segments;segment++){
           const end=curvePoint(a,b,segment/segments,segments>1);
           edgeLines.push(start.x/w*2-1,1-start.y/h*2,...color,opacity,end.x/w*2-1,1-end.y/h*2,...color,opacity);
           start=end;
         }
         if(active){focusedWallets.add(edge.from);focusedWallets.add(edge.to);}
         if(highlight.size?active:!focusId||active)eligible.push({...entry,a,b,active,seed:(from*31+to*17)%101});
       }
       // Sample uniformly across eligible transfers, preserving every line and
       // the selected path. Only decorative particle density is bounded.
       const limit=dense?390:375;
       particleEdges=eligible.length<=limit?eligible:Array.from({length:limit},(_,i)=>eligible[Math.floor(i*eligible.length/limit)]);
     }
     if(motion&&particleEdges.length){
       const limit=Math.max(1,Math.floor(particleEdges.length*quality));
       for(let i=0;i<limit;i++){
         const {a,b,active,color:col,seed}=particleEdges[Math.floor(i*particleEdges.length/limit)];
         if(particles.length>=(dense?840:1560)*6)break;
         const t=replayEdge&&!path.length?Math.min(1,(timestamp-replayStart)*speed/1000):highlight.size?(tick*2)%1:(tick+seed/101)%1;
         for(let tail=dense&&!active?1:quality<.85?1:3;tail>=0;tail--){
           if(t<tail*.012)continue;
           const position=curvePoint(a,b,t-tail*.012,segments>1);
           const intensity=1-tail*.21;
           particles.push(position.x/w*2-1,1-position.y/h*2,(active?7:5)*dpr*intensity,col[0]*intensity,col[1]*intensity,col[2]*intensity);
         }
       }
     }
     if(rebuild){
       edgeKey=key;
       edgeVertices=edgeLines.length/6;
       if(gl){
         gl.bindBuffer(gl.ARRAY_BUFFER,edgeBuffer);
         gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(edgeLines),gl.STATIC_DRAW);
         edgeLines.length=0;
       }
     }
     const buf=renderer?.buffer;

     const values=particles;
     // Draw distant spheres first so nearer nodes remain clickable and visible.
     if(!order||previousYaw!==cam.yaw||previousPitch!==cam.pitch){
       order=pts.map((_,i)=>i).sort((a,b)=>pts[a].depth-pts[b].depth);
       previousYaw=cam.yaw;
       previousPitch=cam.pitch;
     }
     for(const i of order){
       const p=pts[i];
       const id=p.id;
       if(!visibleSet.has(id)||p.x < -72||p.y < -72||p.x>w+72||p.y>h+72)continue;
       const {color,phase}=palette.get(id);
       const pulse=motion?Math.sin(timestamp*.0021+phase):0;
       // Keep identity hues, with quieter unrelated wallets during inspection.
       const muted=(focusId||highlight.size)&&!focusedWallets.has(id);
       const tint=muted?dimmed.get(id):color;
       values.push(p.x/w*2-1,1-p.y/h*2,Math.min(pointSize,p.size*dpr*(id===hovered?.id?2.65:2.14)*(1+.065*pulse)),...tint);
       // Keep identity color inside each ring, including on selection.
       if(id===selected||id===root||id===hovered?.id||nodeContext[id]?.entityLabels?.length){
         const ring=id===selected?[1,.72,.28]:id===root?[.4,.91,1]:id===hovered?.id?[1,1,1]:[.26,1,.67];
         const radius=p.hitRadius*1.35+5+1.3*pulse;
         const steps=id===root||id===selected||id===hovered?.id?40:12;
         const angle=motion?timestamp*.001+phase:0;
         for(let j=0;j<steps;j++){
           if(j%10===0)continue;
           const start=angle+j*Math.PI*2/steps,end=start+Math.PI*2/steps;
           lines.push((p.x+radius*Math.cos(start))/w*2-1,1-(p.y+radius*Math.sin(start))/h*2,...ring,.89,
             (p.x+radius*Math.cos(end))/w*2-1,1-(p.y+radius*Math.sin(end))/h*2,...ring,.89);
         }
         if(steps===40)values.push((p.x+radius*Math.cos(angle))/w*2-1,1-(p.y+radius*Math.sin(angle))/h*2,8*dpr,...ring);
       }
     }
     if(gl){
       drawLines(edgeBuffer,edgeVertices);
       if(lines.length){
         gl.bindBuffer(gl.ARRAY_BUFFER,renderer.rings);
         upload(lines);
         drawLines(renderer.rings,lines.length/6);
       }
     }
     const placed=[];
     for(const [id,element] of labelRefs.current){
       const point=pts[index.get(id)];
       if(!point||!visibleSet.has(id)||id===hovered?.id){if(element.style.display!=='none')element.style.display='none';continue;}
       const x=clamp(point.x,84,w-84),y=point.y+point.hitRadius+5;
       if(point.x<0||point.x>w||y<52||y>h-64||placed.some(box=>Math.abs(box.x-x)<164&&Math.abs(box.y-y)<26)){if(element.style.display!=='none')element.style.display='none';continue;}
       placed.push({x,y});
       if(element.style.display!=='block')element.style.display='block';
       const transform='translate3d('+x+'px,'+y+'px,0) translateX(-50%)';
       if(element.style.transform!==transform)element.style.transform=transform;
     }
     // Reuse the same projected vertices, depth order and hit areas on software-only browsers.
     if(ctx){
       ctx.clearRect(0,0,pw,ph);
       ctx.lineWidth=Math.max(1,dpr*.65);
       const rgb=(data,i)=>'rgb('+[data[i],data[i+1],data[i+2]].map(v=>Math.round(v*255)).join(',')+')';
       for(const batch of [edgeLines,lines])for(let i=0;i<batch.length;i+=12){
         ctx.strokeStyle=rgb(batch,i+2);
         ctx.globalAlpha=batch[i+5];
         ctx.beginPath();
         ctx.moveTo((1+batch[i])*pw/2,(1-batch[i+1])*ph/2);
         ctx.lineTo((1+batch[i+6])*pw/2,(1-batch[i+7])*ph/2);
         ctx.stroke();
       }
       for(let i=0;i<values.length;i+=6){
         const x=(1+values[i])*pw/2,y=(1-values[i+1])*ph/2,r=values[i+2]/4;
         ctx.fillStyle=rgb(values,i+3);
         if(r>2*dpr){
           ctx.globalAlpha=.2;
           ctx.beginPath();
           ctx.arc(x,y,r*1.6,0,Math.PI*2);
           ctx.fill();
         }
         ctx.globalAlpha=1;
         ctx.beginPath();
         if(r>3*dpr){
           const tint=rgb(values,i+3);
           const glass=ctx.createRadialGradient(x-r*.25,y-r*.30,0,x,y,r);
           glass.addColorStop(0,'#6c819b');glass.addColorStop(.25,'#28384a');
           glass.addColorStop(.70,'#101c2e');glass.addColorStop(.92,tint);glass.addColorStop(1,tint);
           ctx.globalAlpha=.85;ctx.fillStyle=glass;
         }
         ctx.arc(x,y,r,0,Math.PI*2);
         ctx.fill();
       }
     }
     if(gl&&values.length){gl.useProgram(renderer.points);gl.uniform1f(renderer.pixelRatio,dpr);gl.bindBuffer(gl.ARRAY_BUFFER,buf);upload(values);const p=renderer.pointXY,s=renderer.pointSize,c=renderer.pointColor;gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,2,gl.FLOAT,false,24,0);gl.enableVertexAttribArray(s);gl.vertexAttribPointer(s,1,gl.FLOAT,false,24,8);gl.enableVertexAttribArray(c);gl.vertexAttribPointer(c,3,gl.FLOAT,false,24,12);gl.drawArrays(gl.POINTS,0,values.length/6);}

     if(captureRef.current){
       const done=captureRef.current;captureRef.current=null;
       let image='';
       try{image=canvas.toDataURL('image/png')}catch{image=''}
       done(image);
     }
   };
   // The paused canvas only needs a frame after interaction, resize or export.
   const onLost=event=>{event.preventDefault();lost=true;gpu.current=null;sync();};
   const onRestored=()=>restoreContext(version=>version+1);
   canvas.addEventListener('webglcontextlost',onLost);
   canvas.addEventListener('webglcontextrestored',onRestored);
   redraw.current=schedule;
   const visibility=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
     inView=entries[entries.length-1].isIntersecting;
     sync();
   }):null;
   visibility?.observe(canvas);
   const resize=typeof ResizeObserver==='function'?new ResizeObserver(schedule):null;
   resize?.observe(canvas);
   document.addEventListener('visibilitychange',sync);
   window.addEventListener('resize',schedule);
   schedule();
   return()=>{
     stopped=true;
     canvas.removeEventListener('webglcontextlost',onLost);
     canvas.removeEventListener('webglcontextrestored',onRestored);
     redraw.current=()=>{};
     visibility?.disconnect();
     resize?.disconnect();
     document.removeEventListener('visibilitychange',sync);
     window.removeEventListener('resize',schedule);
     cancelAnimationFrame(raf);if(!gl||lost)return;gl.deleteBuffer(edgeBuffer);};
 },[contextVersion,layout,addresses,scoped,root,selected,asset,isolate,nodeContext,visibleSet,balance,motion,highlight,speed,replayEdge,path,selectedVisible,walletColors]);
 const selectAt=event=>{
   if(!pointer.current)return;
   const dx=event.clientX-pointer.current.x,dy=event.clientY-pointer.current.y;
   pointer.current=null;
   if(Math.abs(dx)+Math.abs(dy)>5)return;
   const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
   const visible=projected.current.filter(node=>visibleSet.has(node.id));
   const hits=visible.filter(node=>Math.hypot(node.x-x,node.y-y)<=Math.max(9,node.hitRadius||10)).sort((a,b)=>b.depth-a.depth);
   if(hits.length){if(sample)play(false);setSelected(hits[0].id);setSelectedEdge(null);return;}
   // Hit-test the actual projected segment, so a transfer can be inspected
   // directly without requiring the analyst to find it in the sidebar first.
   const nearest=nearestCurveAt(projected.current,scoped,x,y,rect.width);
   if(nearest){setSelected(nearest.from);setSelectedEdge(nearest.id);}
 };
 const focus=()=>{
   const q=norm(search);
   const matches=q?addresses.filter(a=>visibleSet.has(a)&&a.includes(q)):[];
   setLookup(matches.length===1?'':matches.length?matches.length+' matches · enter more characters':'No matching wallet in this view');
   if(matches.length===1){play(false);setSelected(matches[0]);setSelectedEdge(null)}
 };
 const selectedDetails=useMemo(()=>scoped.filter(e=>e.from===selected||e.to===selected).slice(0,20),[scoped,selected]);
 const currentEdge=scoped.find(e=>e.id===selectedEdge);
 const metrics=useMemo(()=>({incoming:scoped.filter(e=>e.to===selected).length,outgoing:scoped.filter(e=>e.from===selected).length,peers:new Set(scoped.filter(e=>e.from===selected||e.to===selected).flatMap(e=>[e.from,e.to]).filter(a=>a!==selected)).size}),[scoped,selected]);
 return <section ref={shell} className={'cs-universe overflow-hidden rounded-2xl border border-slate-700 bg-[#08111e]'+(wide?' cs-wide':'')}>
  <div className="cs-tools orbit-tools">
    <button aria-pressed={wide} onClick={()=>{setWide(!wide);shell.current.scrollTop=0}}><span aria-hidden="true">⛶　</span>{wide?'Exit fullscreen':'Fullscreen'}</button>
    <button aria-pressed={cluster===true} onClick={()=>setCluster(cluster!==true)}>{cluster===true?'Radial layout':'Cluster by hub'}</button>
    <button aria-pressed={cluster==='category'} onClick={()=>setCluster(cluster==='category'?false:'category')}>Group by category</button>
    <Tools {...{edges:scoped,root,addresses,selected:selectedVisible?selected:null,ai,sample,path,start,end,setStart:setSource,setEnd,capture:save,open,setOpen:name=>{if(sample)play(false);setOpen(name)}}}/>
  </div>
  <History {...{rows:timeline.rows,mode:timeline.mode,count,seek,playing,toggle,speed,setSpeed}}/>
  {sample&&<div className="cs-demo-step">SYNTHETIC DEMO · {count<2?'01 / Discover the central wallet':count<5?'02 / Watch the first counterparties appear':count<8?'03 / Follow the animated transfers':count<11?'04 / One wallet sends to multiple recipients':count<14?'05 / A return path appears. This alone cannot establish intent.':count<16?'06 / Inspect a transfer in the evidence panel':'07 / Export the sample investigation in Report studio'}</div>}
  <div className="orbit-controls flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 p-4"><div><p className="text-xs uppercase tracking-widest text-cyan-300">Transaction flow · 3D</p><h2 className="mt-1 text-xl font-semibold text-white">Wallet bubble investigation</h2><p className="mt-1 text-xs text-slate-400">{visibleSet.size} wallets · {scoped.length} {sample?"sample":"observed"} transfers · size reflects activity</p></div><div className="flex flex-wrap items-center gap-2"><button type="button" className="secondary-button" aria-pressed={motion} onClick={()=>setMotion(value=>!value)}>{motion?'Pause motion':'Animate graph'}</button><button type="button" className="secondary-button" onClick={()=>{redraw.current();camera.current={yaw:.1,pitch:-.12,zoom:1};zoomTarget.current=layout?clamp(Math.min((canvasRef.current.clientWidth*.42)/layout.bounds.x,(canvasRef.current.clientHeight*.42)/layout.bounds.y),.12,3):1;setEnd('');setSource('');setSelected('');setSelectedEdge(null);setIsolate(false);}}>Reset view</button><input aria-label="Find graph wallet" className={headerClass} placeholder="Wallet address" value={search} onChange={e=>{setLookup("");setSearch(e.target.value)}} onKeyDown={e=>e.key==='Enter'&&focus()}/><button type="button" onClick={focus} className="secondary-button">Focus</button><select aria-label="Graph asset" className={headerClass} value={asset} onChange={e=>{seek(null);setMaximum("");setMinimum("");setAsset(e.target.value);setSelectedEdge(null);}}>{assets.map(a=><option key={a}>{a}</option>)}</select></div></div>
  {lookup&&<p className="px-4 text-xs text-amber-200" role="status">{lookup}</p>}
  <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 px-4 py-3 text-xs text-slate-300"><label className="flex flex-wrap items-center gap-2">Wallet category <select aria-label="Filter wallet category" className={headerClass} value={categoryFilter} onChange={e=>{seek(null);setCategoryFilter(e.target.value);setSelected('');setSelectedEdge(null);setIsolate(false);}}><option value="ALL">All categories</option>{colorLegend.map(({role,name})=><option key={role} value={role}>{name}</option>)}</select></label>
    <label>Minimum {asset==='ALL'?'amount':asset} <input aria-label="Minimum transfer amount" className={headerClass+" w-32"} type="number" min="0" step="any" placeholder={asset==='ALL'?'Select asset':'Any'} disabled={asset==='ALL'} value={minimum} onChange={e=>{seek(null);setMinimum(e.target.valueAsNumber<0?'':e.target.value)}}/></label>
    <label>Maximum {asset==='ALL'?'amount':asset} <input aria-label="Maximum transfer amount" className={headerClass+" w-32"} type="number" min="0" step="any" placeholder={asset==='ALL'?'Select asset':'Any'} disabled={asset==='ALL'} value={maximum} onChange={e=>{seek(null);setMaximum(e.target.valueAsNumber<0?'':e.target.value)}}/></label>
    <label>Review score <select aria-label="Transfer review score" className={headerClass} value={score} onChange={e=>{seek(null);setScore(e.target.value)}}>
      <option value="">All scores</option><option value="0">Scored only</option><option value="30">30+</option><option value="70">70+</option><option value="unknown">Unscored</option>
    </select></label>
    <button className="secondary-button" onClick={()=>{seek(null);setFolded([]);setLookup('');setMaximum('');setMinimum('');setScore('');setAsset('ALL');setCategoryFilter('ALL')}}>Clear graph filters</button>
    {!scoped.length&&<span role="status">No transfers in this view</span>}
  </div>
  <section className="cs-spectrum border-b border-slate-800 px-4 py-2 text-xs text-slate-300">
    <strong className="text-cyan-100">Wallet color key · {colorLegend.length} categories</strong>
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2" aria-label="Wallet color categories">{colorLegend.map(({role,name,color})=><button key={role} aria-pressed={categoryFilter===role} onClick={()=>{seek(null);setCategoryFilter(categoryFilter===role?"ALL":role)}} className="aria-pressed:underline inline-flex items-center gap-2"><span aria-hidden="true" className="h-3 w-3 rounded-full border" style={{borderColor:'rgb('+color.map(v=>Math.round(v*255)).join(',')+')',background:'rgba('+color.map(v=>Math.round(v*255)).join(',')+',.3)'}}/>{name}</button>)}</div>
    {cluster==='category'&&<div className="cs-folds" aria-label="Category visibility">
      {colorLegend.filter(c=>groupSizes.has(c.role)).map(({role,name})=>
        <button key={role} aria-expanded={!hiddenRoles.has(role)} onClick={()=>{
          seek(null);setFolded(old=>old.includes(role)?old.filter(r=>r!==role):[...old,role]);
        }}>{hiddenRoles.has(role)?'＋ Expand':'− Collapse'} {name} ({groupSizes.get(role)})</button>)}
      <small>Counts cover loaded wallets. Collapsing hides members and their transfers from replay, calculations and exports. The root stays visible.</small>
    </div>}
    <p className="mt-2 text-slate-400">Registry labels where available. Unlabelled wallets use transfer direction in the loaded graph. Colors do not establish identity or risk.</p>
  </section>
  {error&&<p role="alert" className="px-4 py-2 text-amber-300">{error}</p>}
  <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_310px]"><div className="orbit-stage relative overflow-hidden bg-[#0a0d16]"><div ref={preview} hidden aria-hidden="true" className="pointer-events-none absolute left-0 top-0 z-20 w-[248px] max-w-[95%] whitespace-pre-wrap break-all rounded-md border border-blue-400/30 bg-[#131824]/95 p-3 font-mono text-[11px] leading-4 text-slate-200 shadow-xl"/><canvas ref={canvasRef} className="relative h-[clamp(400px,65svh,590px)] sm:h-[590px] w-full touch-none cursor-grab lg:h-[720px]" aria-label="Interactive 3D wallet bubbles" onDoubleClick={event=>{
    const box=event.currentTarget.getBoundingClientRect();
    const hit=projected.current.filter(p=>visibleSet.has(p.id)&&Math.hypot(p.x-event.clientX+box.left,p.y-event.clientY+box.top)<=Math.max(10,p.hitRadius||0)).sort((a,b)=>b.depth-a.depth)[0];
    if(hit&&onExpandAddress&&!expandingAddress&&hit.id!==root&&!expandedAddresses.includes(hit.id))onExpandAddress(hit.id);
  }} onPointerLeave={()=>{redraw.current();hoverPointer.current=null;}} onPointerDown={e=>{redraw.current();hoverPointer.current=null;pointer.current={x:e.clientX,y:e.clientY,yaw:camera.current.yaw,pitch:camera.current.pitch};e.currentTarget.setPointerCapture?.(e.pointerId);}} onPointerMove={e=>{redraw.current();if(!pointer.current){if(e.pointerType!=="touch")hoverPointer.current={x:e.nativeEvent.offsetX,y:e.nativeEvent.offsetY};return;}camera.current.yaw=pointer.current.yaw+(e.clientX-pointer.current.x)*.007;camera.current.pitch=clamp(pointer.current.pitch+(e.clientY-pointer.current.y)*.006,-1.2,1.2);}} onPointerUp={selectAt} onPointerCancel={()=>{pointer.current=null;}} onWheel={e=>{e.preventDefault();redraw.current();zoomTarget.current=clamp((zoomTarget.current??camera.current.zoom)*(e.deltaY>0?.9:1.1),.08,5);}}/><div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">{importantLabels.map(id=><div key={id} ref={element=>{if(element)labelRefs.current.set(id,element);else labelRefs.current.delete(id);}} className={`absolute left-0 top-0 whitespace-nowrap rounded-md border px-2 py-1 font-mono text-[10px] shadow-lg backdrop-blur-md ${id===selected?'border-blue-400 bg-[#14213a] text-blue-100':id===root?'border-cyan-400/40 bg-cyan-950/80 text-cyan-100':'border-white/5 bg-[#141824]/85 text-slate-400'}`}>{id===root?'ROOT · ':id===selected?'SELECTED · ':''}{short(id)}</div>)}</div><div className="absolute right-4 top-4 z-10 flex flex-col gap-2"><button type="button" aria-label="Zoom in" className="min-h-11 min-w-11 rounded-lg border border-cyan-300/20 bg-slate-950/90 px-3 py-2 text-lg text-white hover:border-cyan-300/60" onClick={()=>{redraw.current();zoomTarget.current=clamp((zoomTarget.current??camera.current.zoom)*1.25,.08,5);}}>+</button><button type="button" aria-label="Zoom out" className="min-h-11 min-w-11 rounded-lg border border-cyan-300/20 bg-slate-950/90 px-3 py-2 text-lg text-white hover:border-cyan-300/60" onClick={()=>{redraw.current();zoomTarget.current=clamp((zoomTarget.current??camera.current.zoom)*.8,.08,5);}}>−</button></div><div className="pointer-events-none absolute left-4 top-4 max-w-[calc(100%-5rem)] rounded-xl border border-cyan-300/15 bg-[#071525]/85 px-4 py-3 shadow-xl backdrop-blur-sm"><p className="text-[10px] font-semibold uppercase tracking-[.2em] text-cyan-300">{sample?"Sample network":"Evidence network"}</p><p className="mt-1 text-xs text-slate-300"><span className="sm:hidden">Drag to orbit · Tap a wallet · + / − to zoom</span><span className="hidden sm:inline">Drag to orbit · Scroll to zoom · Tap to focus · {sample?"Sample flows":"Double-click to expand"} · Particles show direction</span></p></div><div className="pointer-events-none absolute bottom-4 left-4 max-w-[calc(100%-2rem)] flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-[#071525]/85 px-3 py-2 text-[11px] text-slate-300 backdrop-blur-sm"><span><span className="inline-block h-2 w-5 rounded-full" style={{background:'linear-gradient(90deg,#42caff,#bc86ff,#ff8671,#61efb8)'}}/> Wallet colors · category and shade</span><span><span className="text-cyan-200">◎</span> Root wallet</span><span><span className="text-emerald-300">◎</span> Verified label</span><span><span className="text-amber-300">◎</span> Selected</span><span><span className="text-amber-400">━</span> Token transfer</span></div></div>
   <aside className="cs-graph-inspector space-y-4 border-t border-slate-700 p-5 lg:border-l lg:border-t-0"><h3 className="text-lg font-semibold text-white">Evidence inspector</h3>{selected&&selectedVisible?<><p className="break-all font-mono text-xs text-cyan-300">{selected}</p><WalletCard id={selected} edges={scoped} context={nodeContext[selected]} sample={sample}/>{!sample&&<div className="rounded-xl border border-cyan-400/20 p-3"><p className="text-xs text-slate-400">Current ETH balance · provider query</p>{loading?<p>Loading balance…</p>:balance?.unavailable?<p className="text-amber-300">Provider unavailable</p>:balance?<p className="text-2xl font-semibold text-white">{Number(balance.balance_eth??balance.eth??0).toLocaleString(undefined,{maximumFractionDigits:8})} ETH</p>:<p>Not requested</p>}</div>}<div className="grid grid-cols-2 gap-2 text-sm text-slate-300"><p>Incoming: {metrics.incoming}</p><p>Outgoing: {metrics.outgoing}</p><p>Peers: {metrics.peers}</p></div>{selectedDetails.length>0&&<div className="space-y-2 border-t border-slate-700 pt-3"><p className="text-xs font-semibold uppercase tracking-widest text-slate-400">Select directed transfer · {selectedDetails.length} shown</p><div className="cs-edge-list">{selectedDetails.map(e=><button type="button" key={e.id} aria-pressed={currentEdge?.id===e.id} onClick={()=>setSelectedEdge(currentEdge?.id===e.id?null:e.id)} className={`cs-edge-choice ${currentEdge?.id===e.id?'cs-edge-choice-active':''}`}><span>{e.from===selected?'OUT →':'← IN'} · {e.asset}</span><span className="font-mono">{short(e.tx.hash)}</span></button>)}</div></div>}{currentEdge&&<div className="cs-edge-evidence" aria-live="polite"><p className="cs-section-kicker">SELECTED EDGE / SOURCE RECORD</p><p><strong>From</strong><span>{short(currentEdge.from)}</span></p><p><strong>To</strong><span>{short(currentEdge.to)}</span></p><p><strong>Asset</strong><span>{currentEdge.asset}</span></p><p><strong>Amount</strong><span>{amount(currentEdge)}</span></p><p><strong>Block</strong><span>{block(currentEdge)}</span></p>{!sample&&<a href={('https://etherscan.io/tx/'+currentEdge.tx.hash)} target="_blank" rel="noopener noreferrer">Verify transaction evidence ↗</a>}</div>}{onExpandAddress&&selected!==root&&!expandedAddresses.map(norm).includes(selected)&&<button type="button" disabled={Boolean(expandingAddress)} onClick={()=>onExpandAddress(selected)} className="primary-button w-full">Expand observed hop</button>}{!sample&&<a href={'https://etherscan.io/address/'+selected} target="_blank" rel="noreferrer" className="text-cyan-300 underline">Verify on Etherscan ↗</a>}<button type="button" className="secondary-button w-full" onClick={()=>setIsolate(v=>!v)}>{isolate?'Show full graph':'Isolate wallet'}</button></>:<p className="text-sm text-slate-400">Select a bubble, then select a directed transfer to inspect its source record, amount and block.</p>}<p className="text-xs leading-5 text-slate-500">Arrows in this inspector indicate sender → recipient. Animated particles illustrate recorded direction, not live activity. Neither proximity nor risk implies ownership or wrongdoing.</p></aside>
  </div></section>;
}
