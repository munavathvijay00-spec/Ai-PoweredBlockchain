import {createPortal} from 'react-dom';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {timeOf,verify,compact} from './studioData';
import './studio.css';

const MapView=lazy(()=>import('./ScalableBubbleInvestigationGraph'));
const sampleAddress=i=>'sample-'+String(i).padStart(5,'0');
const transfers=[[0,1],[0,2],[3,0],[0,4],[1,5],[1,6],[1,7],[1,8],[1,9],[2,10],[5,11],[11,0],[7,3],[4,12],[12,2],[2,0]].map(([a,b],i)=>({
  hash:'DEMO-'+(i+1),from_address:sampleAddress(a),to_address:sampleAddress(b),asset:'ETH',value:(1/(1+i)).toFixed(3),
  block_number:1000+i,timestamp:1700000000+i*12,risk_score:i===11?43:0
}));

const scenes=[
  ['Overview','.cs-page-intro'],
  ['Network status','.orbit-pulse'],
  ['Activity','.cs-wave'],
  ['Transactions','#transactions-heading'],
  ['Wallet lookup','.cs-search-panel'],
  ['Sources','.trace-progress'],
  ['Wallet evidence','.wi-panel'],
  ['Transfer graph','.orbit-stage'],
  ['Investigation brief','#brief-title']
];

function Guide({workspace}){
  const [current,setCurrent]=useState(0);
  const [available,setAvailable]=useState([]);
  useEffect(()=>{
    const root=document.getElementById('cs-workspace');
    if(!root)return;
    const refresh=()=>{
      const ids=scenes.flatMap(([,selector],i)=>root.querySelector(selector)?[i]:[]);
      setAvailable(old=>old.join()===ids.join()?old:ids);
    };
    refresh();
    const watcher=new MutationObserver(refresh);
    watcher.observe(root,{childList:true,subtree:true});
    return ()=>watcher.disconnect();
  },[workspace]);
  const active=available.includes(current)?current:0;
  const index=available.indexOf(active);
  useEffect(()=>{
    const el=document.querySelector('#cs-workspace '+scenes[active][1]);
    if(!el)return;
    el.classList.add('scene-focus');
    const frame=requestAnimationFrame(()=>el.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'}));
    return ()=>{cancelAnimationFrame(frame);el.classList.remove('scene-focus')};
  },[active,workspace]);
  return <nav aria-label="Presentation guide" className="trace-guide">
    <button disabled={index<=0} onClick={()=>setCurrent(available[index-1])} aria-label="Previous scene">←</button>
    <span aria-live="polite">{index+1} / {available.length}　{scenes[active][0]}</span>
    <button disabled={index<0||index>=available.length-1} onClick={()=>setCurrent(available[index+1])} aria-label="Next scene">→</button>
  </nav>
}

export function StudioNav({workspace,setWorkspace,demo,setDemo}){
  const [compact,setCompact]=useState(false),[present,setPresent]=useState(false);
  const dialog=useRef(null);
  useEffect(()=>{
    const key=e=>{
      if(e.key==='Escape'&&!dialog.current?.open&&!document.querySelector('.cs-demo,.cs-wide'))setPresent(false);
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();
        if(!dialog.current.open)dialog.current.showModal();else dialog.current.close();
      }
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[]);
  const actions=[
    ['Network monitor',()=>{setDemo(false);setWorkspace('monitor')}],
    ['Wallet investigation',()=>{setDemo(false);setWorkspace('investigate')}],
    ['Start investigation demo',()=>setDemo(true)],
    [present?'Exit presentation':'Presentation mode',()=>setPresent(!present)],
    [compact?'Show sidebar':'Hide sidebar',()=>setCompact(!compact)]
  ];
  return <>
    <div className="cs-launch" data-present={present} data-compact={compact}>
      <button className="cs-demo-btn" onClick={()=>setDemo(true)}>▷ Start demo</button>
      <button onClick={()=>dialog.current.showModal()}>Commands <kbd>⌘ K</kbd></button>
      <button className="cs-collapse" onClick={()=>{setPresent(false);setCompact(!compact)}}>{compact?'Show sidebar':'Hide sidebar'}</button>
      <button className="cs-present" onClick={()=>setPresent(!present)}>{present?'Exit presentation':'Present'}</button>
    </div>
    {present&&!demo&&createPortal(<Guide key={workspace} workspace={workspace}/>,document.body)}
    {compact&&!present&&createPortal(<nav className="trace-dock" aria-label="Compact workspace">
      {['monitor','investigate'].map((id,i)=><button key={id} aria-current={workspace===id?'page':undefined} onClick={()=>setWorkspace(id)}>
        <span aria-hidden="true">{i?'◎':'∿'}</span>{i?'Investigate':'Monitor'}
      </button>)}
    </nav>,document.body)}
    <dialog className="cs-commands" ref={dialog} aria-label="Workspace commands">
      <div className="cs-tools"><b>Commands · Ctrl / ⌘ K</b><button onClick={()=>dialog.current.close()}>Close</button></div>
      {actions.map(([title,action])=><button key={title} onClick={()=>{dialog.current.close();action()}}>{title}</button>)}
    </dialog>
    {demo&&createPortal(<div className="cs-demo cs-studio-demo">
      <div className="cs-tools"><b>SAMPLE DATA / Guided investigation</b><button onClick={()=>setDemo(false)}>Close demo</button></div>
      <Suspense fallback={<p>Preparing demonstration…</p>}><MapView transactions={transfers} rootAddress={sampleAddress(0)} sample/></Suspense>
    </div>,document.body)}
  </>;
}

export function Count({value}){
  const ref=useRef(null),old=useRef(value);
  useEffect(()=>{
    const node=ref.current,from=old.current;
    old.current=value;
    if(from===value||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    let frame;
    const start=performance.now();
    const step=now=>{
      const f=Math.min(1,Math.max(0,(now-start)/500));
      node.textContent=Math.round(from+(value-from)*(1-(1-f)**3)).toLocaleString();
      if(f<1)frame=requestAnimationFrame(step);
    };
    frame=requestAnimationFrame(step);
    return ()=>cancelAnimationFrame(frame);
  },[value]);
  return <span ref={ref}>{value.toLocaleString()}</span>;
}

export function Activity({rows,updated}){
  const [hover,setHover]=useState(null);
  const [selection,select]=useState(null);
  const times=rows.map(timeOf).filter(Boolean);
  const last=times.length?Math.max(...times):0;
  const width=Math.max(60000,Math.ceil((last-Math.min(...times)+1)/24/60000)*60000);
  const bins=Array(24).fill(0);
  for(const time of times)bins[23-Math.floor((last-time)/width)]++;
  const max=Math.max(1,...bins);
  const total=bins.slice(12).reduce((a,b)=>a+b,0);
  const points=bins.map((v,i)=>(i*20+10)+','+(67-v/max*56)).join(' ');
  const title=i=>'Ending '+new Date(last-(23-i)*width).toISOString().slice(0,19)+' UTC · '+bins[i]+' transfers · '+(bins[i]/(width/60000)).toFixed(2)+'/min';
  if(!times.length)return <p className="cs-deck">Activity chart requires timestamped records on this page.</p>;
  const chosen=selection?.last===last && selection.width===width ? selection.index : null;
  const matches=chosen===null?[]:rows.filter(row=>{
    const at=timeOf(row);
    return at && 23-Math.floor((last-at)/width)===chosen;
  });
  return <section className="cs-wave" aria-label="Page activity">
    <div><b>Transfer activity</b><p>Current page · {times.length} dated rows · {width/60000} min bins</p>
      <p>Earlier half {times.length-total} / Later half {total}</p>
      <small>{updated?'Dashboard refresh '+updated.toLocaleTimeString():'Waiting for refresh'} · Partial sample</small>
    </div>
    <div><svg viewBox="0 0 480 74" preserveAspectRatio="none" aria-label="Transfers over time" role="img">
      <polygon points={'10,73 '+points+' 470,73'} fill="#48d6ff1c"/>
      <polyline points={points} stroke="#70e6ff" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke"/>
    </svg>
    <div className="cs-heat" role="group" aria-label="Transfer intervals, oldest to newest">{bins.map((v,i)=><button key={i} aria-pressed={(chosen??hover)===i} aria-label={title(i)} title={title(i)} onFocus={()=>{setHover(i);if(chosen!==null)select({index:i,last,width})}} onMouseEnter={()=>{if(chosen===null)setHover(i)}} onClick={()=>{setHover(i);select({index:i,last,width})}} style={{opacity:.22+.78*v/max}}/>)}</div>
    <small className="cs-interval-caption">{hover==null?'Select an interval · oldest to newest':title(hover)}</small></div>
    {chosen!==null&&<div className="cs-bin" aria-live="polite">
      <header><strong>{title(chosen)}</strong><button onClick={()=>{select(null);setHover(null)}}>Close interval</button></header>
      {!matches.length&&<p>No transfers recorded in this interval.</p>}
      {matches.map((tx,i)=>{
        const hash=tx.hash||tx.tx_hash||tx.transaction_hash, href=verify(hash);
        return <div key={i}><span>{compact(tx.from_address||tx.from)} → {compact(tx.to_address||tx.to)}</span>
          {href?<a target="_blank" rel="noreferrer" href={href}>{compact(hash)} ↗</a>:<span>Record {i+1}</span>}</div>;
      })}
    </div>}
  </section>;
}
