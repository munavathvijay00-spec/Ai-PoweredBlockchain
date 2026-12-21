import {useState} from 'react';
import {api} from '../api/client';
import {verify} from './studioData';

const human=x=>String(x||'unavailable').replaceAll('_',' ');
const fmt=(label,value)=>label.includes('share')?(100*value).toFixed(1)+'%':value;
const examples=['Summarize this wallet','Top senders','Top recipients','What patterns were found?','Explain unusual activity','How complete is this data?'];

function Sources({hashes=[]}){
  return <div className="wi-links">{[...new Set(hashes)].filter(verify).map(hash=>
    <a key={hash} title={hash} href={verify(hash)} target="_blank" rel="noreferrer">{hash.slice(0,7)}…{hash.slice(-5)} ↗</a>)}</div>;
}

export function WalletQuestions({wallet}){
  const [question,setQuestion]=useState(''),[history,setHistory]=useState([]);
  const [busy,setBusy]=useState(false),[remote,setRemote]=useState(false),[error,fail]=useState('');
  async function submit(q){
    q=q.trim();
    if(q.length<2||busy)return;
    setBusy(true);fail('');
    try{
      const reply=await api.askWallet(wallet,q,history[0]?.task||'',remote);
      setHistory(old=>[{...reply,question:q},...old].slice(0,5));
      setQuestion('');
    }catch{fail('Wallet analysis unavailable. Try again or inspect the graph evidence.')}
    finally{setBusy(false)}
  }
  return <section className="wi-chat" aria-label="Wallet questions">
    <div className="wi-head"><strong>Ask about this wallet</strong><small>Latest wallet sample · independent of graph filters</small></div>
    <div className="wi-links">{examples.map(q=><button key={q} disabled={busy} onClick={()=>submit(q)}>{q}</button>)}</div>
    <form onSubmit={event=>{event.preventDefault();submit(question)}}>
      <input minLength={2} maxLength={300} required aria-label="Wallet question" value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Ask about peers, unusual activity or evidence…"/>
      <button disabled={busy}>{busy?'Checking…':'Ask ↗'}</button>
    </form>
    <label><input type="checkbox" checked={remote} onChange={e=>setRemote(e.target.checked)}/> Use AI routing · sends your question and previous topic to the configured model. Never enter secrets.</label>
    <div aria-live="polite">{error&&<p role="alert">{error}</p>}
      {history.map((item,i)=><details key={history.length+'-'+i+'-'+item.question} open={i===0}>
        <summary>{item.question} · {human(item.task)}</summary>
        <p>{item.text}</p>
        <Sources hashes={item.hashes}/>
        <small>{human(item.mode)} · {item.quality.accepted} records · {human(item.quality.source)} · {item.quality.truncated?'sample capped':'partial coverage'} · links are examples</small>
      </details>)}
    </div>
  </section>;
}

function Baseline({model}){
  const scored=model?.status==='scored';
  const n=model?.active_blocks??0,required=model?.minimum_blocks??62;
  return <article>
    <div className="wi-head"><b>02 / Behavioral baseline</b><small>{model?.model||'Isolation Forest'}</small></div>
    <div className="wi-line"><strong>{scored?model.percentile+'%':n+' / '+required}</strong>
      <span>{scored?'of comparison blocks scored lower':'active blocks available / minimum'}</span></div>
    <div className="wi-track"><i style={{width:Math.min(100,scored?model.percentile:n*100/required)+'%'}}/></div>
    {scored?<><p>Block {model.block} · {model.training} training blocks · {model.calibration} comparison blocks</p>
      {Number.isInteger(model.comparison_at_or_above)&&<p>{model.comparison_at_or_above} of {model.calibration} comparison blocks scored as high or higher, including {model.comparison_ties} ties. Each block shifts the rank by about {(100/model.calibration).toFixed(1)} percentage points.</p>}
      {model.above_training_range?.length>0&&<p>Above the training maximum for {model.above_training_range.join(', ')}. Missing history can make activity gaps look longer.</p>}
      {model.differences.map(d=><div className="wi-row" key={d.feature}><span>{d.feature}</span><b>{fmt(d.feature,d.observed)} vs {fmt(d.feature,d.typical)}</b></div>)}
      <small>Observed vs training median. Descriptive differences, not causal explanations or fraud probabilities.</small>
      <Sources hashes={model.hashes}/></>:<p>{model?.status==='incomplete_history'?'History was interrupted. Retry before interpreting gaps in activity.':model?.status==='constant_history'?'Earlier activity shows too little variation to rank.':model?.status==='insufficient_history'?'No anomaly score yet. More distinct blocks with wallet activity are needed.':'Model unavailable. No score issued.'}</p>}
  </article>;
}

export default function WalletIntelligence({wallet,result,loading}){
  const [tab,setTab]=useState('Evidence');
  const q=result?.quality,contract=result?.evidence_contract;
  const findings=contract?.findings||[];
  const [selection,select]=useState('');
  const current=findings.find(f=>f.finding_id===selection)||findings[0];
  const claim=current&&result?.ai_used&&result.claims?.find(c=>c.finding_ids?.includes(current.finding_id));
  const review=claim?.text?.match(/(?:^|\.\s+)((?:Check|Compare)\s+.+)$/i)?.[1];
  if(!q||!contract)return <div className="wi-panel" role="status">{loading?'Checking wallet history and evidence…':'Wallet analysis unavailable. Graph evidence remains separate.'}</div>;
  return <section className="wi-panel" aria-label="Wallet intelligence">
    <header className="wi-head"><div><b>Evidence briefing</b><h2>Wallet intelligence</h2></div>
      <div className="wi-links">{['Evidence','Ask','Data quality'].map(x=><button key={x} aria-pressed={tab===x} onClick={()=>setTab(x)}>{x}</button>)}</div>
    </header>
    <div hidden={tab!=='Ask'}><WalletQuestions key={wallet} wallet={wallet}/></div>
    {tab==='Evidence'&&<div className="wi-grid">
      <article>
        <div className="wi-head"><b>01 / Sample</b><small>{human(q.source)}</small></div>
        <div className="wi-line"><strong>{q.accepted.toLocaleString()}</strong><span>usable transfers</span></div>
        <div className="wi-track" aria-label="Incoming share"><i style={{width:(100*contract.incoming_records/(q.accepted||1))+'%'}}/></div>
        <div className="wi-row"><span>In {contract.incoming_records}</span><span>Out {contract.outgoing_records}</span></div>
        <p>{contract.unique_counterparties} direct peers · {q.accepted-q.missing_time} dated transfers</p>
        <small>{q.direction_pages?.incoming!=null ? `Pages fetched · ${q.direction_pages.incoming} incoming / ${q.direction_pages.outgoing} outgoing. ` : q.pages_loaded ? `Fetched ${q.pages_loaded} page${q.pages_loaded===1?'':'s'}. ` : ''}{q.provider_failed?'Provider unavailable. Using stored records. ':q.history_interrupted?`History interrupted (${Object.keys(q.interruptions||{}).join(', ')||'partial'}). `:q.truncated?'Sample cap reached. ':''}Limited history. Graph filters do not affect these counts.</small>
      </article>
      <Baseline model={result.behavior}/>
      <article className="orbit-finding">
        <div className="wi-head"><b>03 / Explanation</b><small>{claim?'AI-assisted · '+(result.model||result.provider):'Rules only'}</small></div>
        {current?<><select aria-label="Inspect finding" value={current.finding_id} onChange={e=>select(e.target.value)}>
          {findings.map(f=><option key={f.finding_id} value={f.finding_id}>{f.finding_id} · {f.title}</option>)}</select>
          <div key={current.finding_id} className="orbit-reading" aria-live="polite">
            <h3>{current.title}</h3>
            <p>{claim&&!review?claim.text:current.explanation}</p>
            {review&&<div className="orbit-check"><strong>What to check</strong><p>{review}</p></div>}
          </div>
          <details key={'evidence-'+current.finding_id} className="orbit-proof">
          <summary>Measurements and source transactions ({new Set(current.transaction_hashes).size})</summary>
          {Object.entries(current.details||{}).filter(([,v])=>typeof v==='number').slice(0,4).map(([k,v])=><div className="wi-row" key={k}><span>{human(k)}</span><strong>{v}</strong></div>)}
          <Sources hashes={current.transaction_hashes}/>
          </details>
        </>:<p>No supported pattern in the current sample. This does not establish safety.</p>}
        <small>{claim?human(result.mode):"Calculated from observed transfers"} · Explore source records before drawing conclusions.</small>
      </article>
    </div>}
    {tab==='Data quality'&&<div className="wi-quality">
      {Object.entries(q).filter(([,v])=>typeof v==='number').map(([k,v])=><div key={k}><strong>{v}</strong> {human(k)}</div>)}
      {q.block_range&&<p>Observed blocks {q.block_range.join(' – ')}. Gaps may exist.</p>}
      <p>Latest {q.scanned} rows · {human(q.source)} · {q.truncated?'query capped':'coverage not guaranteed'}. Duplicates, invalid rows and self-transfers are excluded. Missing time, block and asset counts can overlap. Unverified assets cannot support cross-transfer pattern claims.</p>
    </div>}
  </section>;
}
