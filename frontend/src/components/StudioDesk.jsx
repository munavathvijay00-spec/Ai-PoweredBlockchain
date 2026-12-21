import {WalletQuestions} from './WalletIntelligence';
import {useState} from 'react';
import {compact,block,amount,when,verify,grouped} from './studioData';

export function TraceLink({edge:e,sample}){
  const href=!sample&&verify(e.tx.hash);
  return <div className="cs-trace">
    <strong title={e.from+' → '+e.to}>{compact(e.from)} → {compact(e.to)}</strong>
    <span>{amount(e)} · Block {block(e)} · {when(e)}</span>
    {href?<a href={href} target="_blank" rel="noreferrer">Verify {compact(e.tx.hash)} ↗</a>:<code>{e.tx.hash}</code>}
  </div>;
}

export function History({rows,mode,count,seek,playing,toggle,speed,setSpeed}){
  const last=rows[count-1];
  return <div className="cs-deck">
    <div className="cs-tools">
      <b>Transaction replay</b>
      <button disabled={!count} onClick={()=>seek(0)}>↤ Start</button>
      <button disabled={!count} onClick={()=>seek(count-1)}>−1</button>
      <button disabled={!rows.length} onClick={toggle}>{playing?'Pause replay':count===rows.length?'Replay':'Play'}</button>
      <button disabled={count===rows.length} onClick={()=>seek(count+1)}>+1</button>
      <select aria-label="Playback speed" value={speed} onChange={e=>setSpeed(+e.target.value)}>{[.5,1,2,5].map(n=><option key={n} value={n}>{n}×</option>)}</select>
      <input type="range" aria-label="Visible transfers" min={0} max={rows.length} value={count} onChange={e=>seek(+e.target.value)}/>
      <button onClick={()=>seek(null)}>All {rows.length}</button>
    </div>
    <p>{mode} order · {count}/{rows.length} · {mode==='Record'?'Chronology unavailable':mode==='Block'?'Some timestamps missing':'One event per step'} · {last?when(last)+' · Block '+block(last)+' · '+amount(last):'No transfers shown'}</p>
  </div>;
}

function Copilot({edges,root,ai,sample}){
  const [query,setQuery]=useState(''),[question,ask]=useState('Summarize this wallet');
  const peers=grouped(edges,root).filter(p=>p.id!==root);
  const incoming=edges.filter(e=>e.to===root),outgoing=edges.filter(e=>e.from===root);
  const q=question.toLowerCase();
  const claims=ai?.grounded?ai.claims?.filter(c=>c.citations?.some(ref=>ref.evidence_urls?.length))||[]:[];
  let answer=root+' has '+incoming.length+' incoming and '+outgoing.length+' outgoing transfers involving '+peers.length+' counterparties in this view.';
  let sources=edges.filter(e=>e.from===root||e.to===root);
  let showClaims=false;
  if(/both directions|round trip|return flow|two-way/.test(q)){
    const matches=peers.filter(p=>p.incoming.length&&p.outgoing.length);
    sources=matches.flatMap(p=>[p.incoming[0],p.outgoing[0]]);
    answer=matches.length?matches.length+' counterparties sent and received funds. One record per direction per peer is listed for review. This does not establish that the same funds returned.':'No two-way counterparties in this view.';
  }else if(/risk|flag|unusual|pattern|why|fraud/.test(q)){
    showClaims=true;
    const scored=sources.filter(e=>e.tx.risk_score!=null&&String(e.tx.risk_score).trim()&&Number.isFinite(Number(e.tx.risk_score)));
    sources=scored.filter(e=>Number(e.tx.risk_score)>0).sort((a,b)=>b.tx.risk_score-a.tx.risk_score);
    answer=sources.length?'Highest recorded review score here is '+sources[0].tx.risk_score+'. Scores prioritize review and cannot establish intent.':scored.length?'No positive review score available for this wallet in the displayed records.':'No review scores available in this view. Missing scores do not indicate low risk.';
  }else if(/receiv|send|sent|origin|source|incom|outgo|from|destin/.test(q)){
    const key=/origin|source|incom|from|sender|who sent|sent to (me|this)|did (i|this wallet) receive/.test(q)?'incoming':'outgoing';
    const top=peers.sort((a,b)=>b[key].length-a[key].length)[0];
    sources=top?.[key]||[];
    answer=sources.length?(key==='incoming'?'Most frequent direct sender':'Most frequent direct recipient')+' by transfer count is '+top.id+' ('+sources.length+'). Ties show the first match.':'No matching transfers in this view.';
  }else if(!/summar|overview|how many|activit|explain/.test(q)){
    answer='I can summarize this wallet, rank direct senders or recipients by count, and show reported signals. Choose a question below.';
    sources=[];
  }else showClaims=true;
  return <div className="cs-deck">
    <div className="cs-tools">{['Summarize this wallet','Where did funds come from?','Who received the most transfers?','Why was it flagged?','Who transferred in both directions?'].map(x=><button key={x} onClick={()=>ask(x)}>{x}</button>)}</div>
    <form className="cs-tools" onSubmit={e=>{e.preventDefault();if(query.trim())ask(query.trim())}}>
      <input aria-label="Ask about this wallet" placeholder="Ask about flows, activity or flags" value={query} onChange={e=>setQuery(e.target.value)}/><button>Ask</button>
    </form>
    <div aria-live="polite"><b>{question}</b><p>{answer}</p></div>
    <small>Calculated from displayed records · {sources.length} matching · up to 3 references below</small>
    {sources.slice(0,3).map(e=><TraceLink key={e.id} edge={e} sample={sample}/>)}
    {showClaims&&<><b>{sample?'Sample explanation':ai?.ai_used?'AI · full root investigation':'Rule findings · full root investigation'}</b>
      {sample?<p>Sample transfers illustrate a fan-out followed by a return. Inspect the arrows and transaction IDs to check each step.</p>:claims.length?claims.slice(0,4).map((c,i)=><article key={i}>{c.text} {c.citations.flatMap(r=>r.evidence_urls||[]).filter(url=>/^https:\/\/etherscan\.io\//i.test(url)).map((url,j)=><a key={j} href={url} target="_blank" rel="noreferrer"> Source {j+1} ↗ </a>)}</article>):<p>No cited AI response available. Only record-based results are shown.</p>}
      {ai?.uncertainty&&<p>{ai.uncertainty}</p>}</>}
  </div>;
}

export function WalletCard({id,edges,context,sample}){
  const links=edges.filter(e=>e.from===id||e.to===id);
  const label=context?.entityLabels?.[0];
  const split=Math.floor(links.length/2);
  const inCount=links.filter(e=>e.to===id).length;
  const outCount=links.filter(e=>e.from===id).length;
  const peak=links.reduce((n,e)=>Math.max(n,Number(e.tx.risk_score)||0),0);
  return <div className="cs-deck">
    {label&&<b>{typeof label==='string'?label:label.name||label.label||'Labeled address'}</b>}
    <b>Transfer counts · this view</b>
    <div className="cs-compare">
      <span>In {inCount}</span><meter max={links.length||1} value={inCount}/>
      <span>Out {outCount}</span><meter max={links.length||1} value={outCount}/>
    </div>
    {split>0&&<small>Incoming · first {split} records {links.slice(0,split).filter(e=>e.to===id).length} / last {split} records {links.slice(-split).filter(e=>e.to===id).length}</small>}
    <small>{peak?'Peak review score '+peak:'No positive score shown'} · last 24 records</small>
    <div className="cs-bars" aria-label="Incoming cyan, outgoing orange">{links.slice(-24).map(e=><i key={e.id} title={amount(e)+' · '+when(e)} style={{height:e.to===id?'100%':'55%',background:e.to===id?'#69deff':'#ffb777'}}/>)}</div>
    <small>Incoming cyan · Outgoing orange</small>
    {!sample&&<a href={'https://etherscan.io/address/'+id} target="_blank" rel="noreferrer">Open wallet ↗</a>}
  </div>;
}

export function Tools({edges,root,addresses,selected,ai,sample,path,start,end,setStart,setEnd,capture,open,setOpen}){
  const [message,notice]=useState('');
  const choices=addresses.map(id=><option key={id} value={id}>{compact(id)}</option>);
  return <>
    <div className="cs-tools">
      {['Path finder','Evidence copilot','Report studio'].map(name=><button key={name} aria-pressed={open===name} onClick={()=>setOpen(open===name?'':name)}>{name}</button>)}
    </div>
    {open==='Path finder'&&<div className="cs-deck">
      <div className="cs-tools">
        <label>From <select aria-label="Path source" value={start} onChange={e=>setStart(e.target.value)}>{choices}</select></label>
        <button onClick={()=>{if(end){setStart(end);setEnd(start)}}}>⇄ Swap</button>
        <label>To <select aria-label="Path destination" value={end} onChange={e=>setEnd(e.target.value)}><option value="">Choose wallet</option>{choices}</select></label>
        <button disabled={!selected} onClick={()=>setEnd(selected)}>Use selected</button>
        <button onClick={()=>{setStart(root);setEnd('')}}>Clear path</button>
      </div>
      <p>{!end?'Choose two wallets.':start===end?'Select different wallets.':path.length?path.length+' directed hops · connectivity only. Time order and common ownership are not implied.':'No directed connection in the displayed transfers. Try swapping direction.'}</p>
      {path.map(e=><TraceLink key={e.id} edge={e} sample={sample}/>)}
    </div>}
    {open==='Evidence copilot'&&<div className="cs-deck">{!sample&&<WalletQuestions wallet={root}/>}<details open={sample}><summary>Filtered graph · local calculations</summary><Copilot edges={edges} root={root} ai={ai} sample={sample}/></details></div>}
    {open==='Report studio'&&<div className="cs-deck"><b>Export this view · {edges.length} transfers</b>
      <p>Includes the graph image, visible records, direction counts, review limits and available cited findings. Open the downloaded HTML and print to save a PDF.</p>
      <button onClick={()=>{notice('Preparing graph…');capture(notice)}}>Download investigation report</button><span role="status">{message}</span></div>}
  </>;
}

export function saveReport(image,edges,root,ai,sample,mode,path){
  const doc=document.implementation.createHTMLDocument('ChainScope investigation');
  const add=(tag,text,parent=doc.body)=>{const el=doc.createElement(tag);el.textContent=text;parent.appendChild(el);return el};
  add('style','body{font:15px/1.6 system-ui;max-width:1050px;margin:4% auto;padding:16px;color:#112436;overflow-wrap:anywhere}img{background:#09101d;width:100%;max-height:520px;object-fit:contain}article{padding:10px;border-bottom:1px solid #ccd;break-inside:avoid}h2,a{color:#095984}meter{width:55%} @media print{img{print-color-adjust:exact}}',doc.head);
  add('h1',sample?'ChainScope / Synthetic demonstration':'ChainScope / Wallet investigation');
  add('p',root+' · Generated '+new Date().toISOString());
  add('p',edges.length+' visible records · '+mode+' order · filtered, partial history. Scores are review indicators, not fraud probabilities. Connections cannot establish custody or ownership.');
  for(const [name,field] of [['Incoming','to'],['Outgoing','from']]){
    const count=edges.filter(e=>e[field]===root).length;
    add('p',name+' · '+count);
    const bar=add('meter','');bar.max=edges.length||1;bar.value=count;
  }
  if(image){const img=add('img','');img.src=image;img.alt='Current 3D projection'}
  if(ai?.quality){
    add('h2','Wallet evidence quality');
    add('p',ai.quality.source+' · '+ai.quality.accepted+' of '+ai.quality.scanned+' records accepted · '+ai.quality.missing_time+' missing timestamps.');
    const m=ai.behavior;
    if(m)add('p','Wallet model: '+m.status+(m.status==='scored'?' · Block '+m.block+' scored above '+m.percentile+'% of '+m.calibration+' comparison blocks. Not a fraud probability.':''));
  }
  add('h2',ai?.ai_used?'AI explanation':'Rule-based notes');
  const claims=ai?.grounded?ai.claims||[]:[];
  if(!claims.length)add('p',sample?'Synthetic fan-out and return scenario.':'No grounded AI findings available.');
  for(const c of claims){
    add('p',c.text);
    for(const url of (c.citations||[]).flatMap(r=>r.evidence_urls||[]))if(/^https:\/\/etherscan\.io\//i.test(url))add('a',url).href=url;
  }
  if(ai?.uncertainty)add('p',ai.uncertainty);
  add('p','Wallet findings cover the root sample. Path highlights show directed connectivity only.');
  add('h2','Transfer evidence');
  const marked=new Set(path);
  for(const e of edges){
    const row=add('article',(marked.has(e)?'Path · ':'')+e.from+' → '+e.to+' · '+amount(e)+' · '+when(e)+' · Block '+block(e)+' · Review score '+(e.tx.risk_score??'unavailable'));
    add('br','',row);
    if(!sample&&verify(e.tx.hash))add('a',e.tx.hash,row).href=verify(e.tx.hash);
    else add('code',e.tx.hash,row);
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['<!doctype html><meta charset="utf-8">',doc.documentElement.outerHTML],{type:'text/html'}));
  a.download='ChainScope-'+(sample?'sample':root)+'.html';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
