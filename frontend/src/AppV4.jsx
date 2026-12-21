import WalletIntelligence from './components/WalletIntelligence';
import {StudioNav} from './components/StudioNav';
import { lazy, Suspense, useState, useEffect, useRef } from 'react';
const App = lazy(() => import('./App.jsx'));
const UnifiedInvestigationGraph = lazy(() => import('./components/UnifiedInvestigationGraph.jsx'));

import { api } from './api/client';
import TransactionSemanticEvidence from './components/TransactionSemanticEvidence.jsx';
import InvestigationTimeline from './components/InvestigationTimeline.jsx';

const VALID = /^0x[a-fA-F0-9]{40}$/;
const short = value => value ? `${value.slice(0, 9)}…${value.slice(-6)}` : '—';
const eth = wei => {
  try { return (Number(BigInt(String(wei || '0'))) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 6 }); }
  catch { return '—'; }
};
const amount = value => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 6 }) : String(value ?? '—');
};

function WorkflowRail({ hasEvidence = false }) {
  const sections = [
    ['Flow graph', '#unified-graph-title'], ['Overview', '#brief-title'],
    ['Findings', '#explainable-findings-title'],
    ...(hasEvidence ? [['Timeline', '#timeline-title'], ['Evidence', '#semantic-title']] : []),
  ];
  return <nav className="panel flex flex-wrap items-center gap-2 p-3" aria-label="Investigation sections">
    {sections.map(([label, target]) => <a key={label} href={target} className="rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-400/40 hover:text-cyan-200">{label}</a>)}
  </nav>;
}

function IntelligenceBrief({ wallet, flow, report, coverage, copilot }) {
  const paths = flow?.directed_paths || [];
  const highest = [...paths].sort((a, b) => Number(b.max_risk_score || 0) - Number(a.max_risk_score || 0))[0];
  const assets = flow?.token_flow?.assets || [];
  const exposures = flow?.entity_exposures || [];
  const signals = report?.behavioral_signals || [];
  const observations = [
    { label: 'Highest path risk', value: highest ? String(highest.max_risk_score ?? 0) : '—', detail: highest ? `${highest.hop_count} hop · ${eth(highest.path_min_value_wei)} ETH path floor` : 'No directed native path loaded' },
    { label: 'Observed counterparties', value: String(flow?.top_counterparties?.length || report?.unique_counterparties || 0), detail: 'Within currently loaded evidence' },
    { label: 'ERC-20 assets', value: String(assets.length), detail: `${flow?.token_flow?.records_examined || 0} indexed token records examined` },
    { label: 'Labeled path exposure', value: String(exposures.length), detail: 'Exact source-attributed matches reached by bounded paths' },
  ];
  return <section className="panel-strong p-5 sm:p-6" aria-labelledby="brief-title">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="eyebrow text-cyan-300">Intelligence brief</p><h2 id="brief-title" className="mt-2 text-xl font-semibold text-white">What matters first</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">Prioritized deterministic observations from loaded evidence. These are investigation leads, not accusations.</p></div>
      <span className="status-pill border-sky-400/20 bg-sky-400/[0.06] text-sky-200">{coverage?.coverage_grade?.replaceAll('_', ' ') || 'Coverage bounded'}</span>
    </div>
    <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">{observations.map(item => <div key={item.label} className="rounded-xl border border-slate-700 bg-slate-950/35 p-4"><p className="text-xs text-slate-400">{item.label}</p><p className="mt-2 text-2xl font-semibold text-white">{item.value}</p><p className="mt-2 text-xs leading-5 text-slate-400">{item.detail}</p></div>)}</div>
    <div className="mt-4 grid gap-3 lg:grid-cols-[1.1fr_.9fr]">
      <div className="rounded-xl border border-slate-700 bg-slate-950/35 p-4"><p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Observed behavior</p><div className="mt-3 space-y-2 text-sm text-slate-200"><p>• Native flow: {flow ? `${eth(flow.flow_summary?.observed_incoming_wei)} ETH in · ${eth(flow.flow_summary?.observed_outgoing_wei)} ETH out` : 'unavailable'}.</p><p>• Deterministic signals: {signals.length}.</p><p>• Cited claims: {copilot?.evidence_contract?.findings?.length ?? copilot?.claims?.length ?? "—"}.</p><p>• Wallet: <span className="font-mono text-slate-300">{short(wallet)}</span>.</p></div></div>
      <div className="rounded-xl border border-amber-400/15 bg-amber-400/[0.035] p-4"><p className="text-xs font-semibold uppercase tracking-[0.12em] text-amber-200">Confidence guardrail</p><p className="mt-3 text-sm leading-6 text-slate-300">{coverage?.coverage_statement || report?.coverage || 'Evidence is bounded to retained native transfers and provider-indexed wallet evidence.'}</p><p className="mt-3 text-xs leading-5 text-amber-100">No result is complete wallet history, beneficial ownership proof, taint proof, or a fraud verdict.</p></div>
    </div>
  </section>;
}

function AssetIntelligence({ tokenFlow }) {
  if (!tokenFlow?.available) return null;
  const assets = tokenFlow.assets || [];
  return <section className="panel p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="eyebrow">Asset intelligence</p><h2 className="mt-2 text-lg font-semibold text-white">ERC-20 / stablecoin movement</h2><p className="mt-2 text-sm leading-6 text-slate-400">Token evidence stays separate from native ETH so cross-asset values are never falsely treated as conserved flow.</p></div><span className="text-sm text-slate-300">{tokenFlow.records_examined || 0} records</span></div>
    {assets.length ? <div className="mt-4 overflow-x-auto rounded-xl border border-slate-800" role="region" tabIndex={0} aria-label="Token movement"><table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-slate-950/70 text-xs text-slate-500"><tr><th className="px-4 py-3">Asset</th><th className="px-4 py-3">Incoming</th><th className="px-4 py-3">Outgoing</th><th className="px-4 py-3">Net observed</th><th className="px-4 py-3">Transfers</th><th className="px-4 py-3">Peers</th></tr></thead><tbody>{assets.slice(0, 15).map((asset, index) => <tr key={`${asset.contract_address || asset.asset}-${index}`} className="border-t border-slate-800/80"><td className="px-4 py-3"><p className="font-semibold text-white">{asset.asset}</p>{asset.contract_address && <a href={`https://etherscan.io/token/${asset.contract_address}`} target="_blank" rel="noreferrer" className="mt-1 block font-mono text-xs text-cyan-300">{short(asset.contract_address)} ↗</a>}</td><td className="px-4 py-3 text-emerald-300">{amount(asset.incoming_amount)}</td><td className="px-4 py-3 text-amber-200">{amount(asset.outgoing_amount)}</td><td className="px-4 py-3 text-slate-200">{amount(asset.net_amount)}</td><td className="px-4 py-3 text-slate-300">{Number(asset.incoming_transfer_count || 0) + Number(asset.outgoing_transfer_count || 0)}</td><td className="px-4 py-3 text-slate-300">{asset.unique_counterparties || 0}</td></tr>)}</tbody></table></div> : <p className="mt-4 text-sm text-slate-400">No cached ERC-20 transfers were observed.</p>}
  </section>;
}

function Findings({ report, copilot }) {
  const signals = report?.behavioral_signals || [];
  const claims = copilot?.claims || [];
  if (!signals.length && !copilot) return null;
  return <section id="report-title" className="space-y-5" aria-label="Evidence and AI findings">
    {signals.length > 0 && <div className="panel p-5"><p className="eyebrow">Deterministic findings</p><h2 className="mt-2 text-lg font-semibold text-white">Behavior requiring review</h2><div className="mt-4 grid gap-3 lg:grid-cols-2">{signals.map((signal, index) => <article key={`${signal.code}-${index}`} className="rounded-xl border border-slate-800 bg-slate-950/35 p-4"><p className="font-medium text-white">{signal.title || signal.code}</p><p className="mt-2 text-sm leading-6 text-slate-400">{signal.explanation}</p><div className="mt-3 flex flex-wrap gap-2">{(signal.evidence || []).slice(0, 5).map(item => <a key={item.tx_hash} href={item.url || `https://etherscan.io/tx/${item.tx_hash}`} target="_blank" rel="noreferrer" className="text-xs text-cyan-300 underline">Verify {short(item.tx_hash)} ↗</a>)}</div></article>)}</div></div>}
    {copilot && <div className="panel-strong p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="eyebrow">{copilot.ai_used?'AI explanation':'Rule-based analysis'}</p><h2 className="mt-2 text-lg font-semibold text-white">Claims tied to evidence</h2></div><span className={`status-pill ${copilot.grounded ? 'border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-200' : 'border-amber-400/20 bg-amber-400/[0.06] text-amber-200'}`}>{copilot.ai_used?'validated model output':'deterministic'}</span></div><div className="mt-5 grid gap-4 lg:grid-cols-2">{claims.map((claim, index) => <article key={index} className="rounded-xl border border-slate-700 bg-slate-950/35 p-4"><p className="text-sm leading-6 text-slate-100">{claim.text}</p><div className="mt-3 flex flex-wrap gap-2">{(claim.finding_ids || []).map(id => <span key={id} className="rounded border border-violet-400/20 bg-violet-400/[0.05] px-2 py-1 font-mono text-xs text-violet-200">{id}</span>)}</div>{(claim.citations || []).flatMap(citation => citation.evidence_urls || []).map(url => <a key={url} href={url} target="_blank" rel="noreferrer" className="mt-2 mr-3 inline-block text-xs text-sky-300 underline">Verify transaction ↗</a>)}</article>)}</div>{copilot.uncertainty && <p className="mt-5 rounded-lg border border-amber-400/15 bg-amber-400/[0.04] px-4 py-3 text-sm leading-6 text-amber-100">Uncertainty: {copilot.uncertainty}</p>}</div>}
  </section>;
}

const sources=['Fund flow','Transfer report','Coverage','Wallet analysis'];
function SourceProgress({states}){
  const pending=states.filter(x=>x==='Loading').length;
  const failed=states.filter(x=>x==='Unavailable').length;
  return <section className="trace-progress" aria-label="Investigation requests">
    <header role="status">{pending?'Retrieving wallet evidence':failed?'Some sources unavailable':'Responses received'}
      <span>{states.length-pending} / {states.length} requests finished</span></header>
    <ol>{sources.map((source,i)=><li key={source} data-state={states[i]}>
      <i aria-hidden="true">{states[i]==='Received'?'✓':states[i]==='Unavailable'?'!':''}</i>
      <div>{source}<small>{states[i]}</small></div>
    </li>)}</ol>
  </section>
}

function ConnectionNotice(){
  const [offline,setOffline]=useState(()=>navigator.onLine===false);
  useEffect(()=>{
    const sync=()=>setOffline(navigator.onLine===false);
    window.addEventListener('offline',sync);
    window.addEventListener('online',sync);
    return ()=>{window.removeEventListener('offline',sync);window.removeEventListener('online',sync)};
  },[]);
  return offline?<div role="status" className="trace-offline">Offline · Displayed records may be stale. Reconnect before retrying.</div>:null;
}

function Investigation({ initialAddress, remember }) {
  const [attempt,setAttempt]=useState(0);
  const [states,setStates]=useState([]);
  function track(index,request,accept){
    const mark=status=>setStates(old=>old.map((s,i)=>i===index?status:s));
    return request.then(value=>{accept(value);mark('Received')},error=>{mark('Unavailable');throw error});
  }
  const [address, setAddress] = useState(initialAddress);
  const started = useRef(false);
  useEffect(() => {
    if (initialAddress && !started.current) {
      started.current = true;
      investigate();
    }
  }, []);
  const [wallet, setWallet] = useState('');
  const [flow, setFlow] = useState(null);
  const [report, setReport] = useState(null);
  const [coverage, setCoverage] = useState(null);
  const [copilot, setCopilot] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function investigate(event) {
    event?.preventDefault();
    if(loading)return;
    const target = address.trim();
    if (!VALID.test(target)) { setError(/^0x[a-fA-F0-9]{64}$/.test(target)?'This looks like a transaction hash. Copy the 42-character From or To address instead.':'Enter a valid Ethereum address.'); return; }
    remember(target.toLowerCase());
    setAttempt(n=>n+1);
    setStates(sources.map(()=>'Loading'));
    setLoading(true); setError(''); setWallet(target.toLowerCase()); setFlow(null); setReport(null); setCoverage(null); setCopilot(null);
    const [flowResult, reportResult, coverageResult, aiResult] = await Promise.allSettled([
      track(0,api.getFundFlow(target),setFlow),
      track(1,api.getWalletReport(target),setReport),
      track(2,api.getWalletCoverageSummary(target),setCoverage),
      track(3,api.getCopilot(target),setCopilot),
    ]);
    const limited=[flowResult,reportResult,coverageResult,aiResult].filter(r=>r.reason?.status===429);
    const seconds=Math.ceil(Math.max(0,...limited.map(r=>Number(r.reason.retryAfter)||0)));
    if(limited.length)setError(seconds?`Request limit reached. Retry in about ${seconds} seconds.`:'Request limit reached. Please retry shortly.');
    else if (![flowResult, reportResult, coverageResult].some(result => result.status === 'fulfilled')) setError(aiResult.status==='fulfilled'?'Wallet analysis loaded. Other evidence services are temporarily unavailable.':'Investigation services are temporarily unavailable.');
    else if (flowResult.status === 'rejected') setError('Indexed evidence loaded, but native fund-flow is temporarily unavailable.');
    else if (aiResult.status === 'rejected' && aiResult.reason?.status !== 401) setError('Core evidence loaded. Grounded AI is temporarily unavailable.');
    else if(reportResult.status==='rejected'||coverageResult.status==='rejected')setError('Some evidence sources are unavailable. Review the request status below.');
    setLoading(false);
  }

  return <div className="min-h-screen bg-[#0d1628] text-slate-100"><main className="platform-shell cs-investigate-main space-y-5 py-6">
    <section className="panel-strong cs-search-panel p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="eyebrow">Address lookup</p><h2 className="mt-2 text-xl font-semibold text-white">Start an investigation</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">Enter any Ethereum address to inspect observed activity, fund-flow connections and supporting evidence.</p></div><span className="cs-search-tag">MAINNET / ETH</span></div><form onSubmit={investigate} className="mt-5 flex flex-col gap-3 sm:flex-row"><input readOnly={loading} spellCheck={false} autoCapitalize="none" value={address} onChange={event => {setAddress(event.target.value);setError('')}} className="soft-input min-w-0 flex-1 font-mono" placeholder="0x… Ethereum wallet address" aria-label="Ethereum wallet address" autoComplete="off" /><button className="primary-button sm:min-w-44" disabled={loading}>{loading ? 'Building intelligence…' : states.includes('Unavailable')&&wallet===address.trim().toLowerCase()?'Retry investigation':'Investigate wallet'}</button></form>{error && <p role="alert" className="mt-3 text-sm text-amber-200">{error}</p>}</section>
    {states.length>0&&<SourceProgress states={states}/>}
    {!wallet && <section className="cs-intro-steps" aria-label="Investigation process"><div className="cs-step"><span>01</span><strong>Find a wallet</strong><p>Search a valid Ethereum address to establish the investigation scope.</p></div><div className="cs-step"><span>02</span><strong>Inspect the network</strong><p>Review observed transfer paths, amounts, assets and connected addresses.</p></div><div className="cs-step"><span>03</span><strong>Verify evidence</strong><p>Open individual transaction references and check coverage limitations.</p></div></section>}
    {wallet && <WorkflowRail hasEvidence={Boolean(flow)} />}
    {wallet && <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label="Investigation summary"><div className="panel p-4"><p className="eyebrow">Wallet</p><a href={`https://etherscan.io/address/${wallet}`} target="_blank" rel="noreferrer" className="mt-3 block font-mono text-sm text-cyan-300">{short(wallet)} ↗</a></div><div className="panel p-4"><p className="eyebrow">Native in</p><p className="mt-3 text-xl font-semibold text-emerald-300">{flow ? eth(flow.flow_summary?.observed_incoming_wei) : '—'} ETH</p></div><div className="panel p-4"><p className="eyebrow">Native out</p><p className="mt-3 text-xl font-semibold text-amber-200">{flow ? eth(flow.flow_summary?.observed_outgoing_wei) : '—'} ETH</p></div><div className="panel p-4"><p className="eyebrow">Token assets</p><p className="mt-3 text-xl font-semibold text-violet-200">{flow?.token_flow?.assets?.length ?? '—'}</p></div><div className="panel p-4"><p className="eyebrow">Evidence findings</p><p className="mt-3 text-xl font-semibold text-slate-100">{copilot?.claims?.length ?? '—'}</p></div></section>}
    {wallet && <WalletIntelligence key={attempt} wallet={wallet} result={copilot} loading={loading}/>}
    {wallet && <section className="cs-featured-graph" aria-label="Investigation graph workspace"><div className="cs-featured-graph-heading"><div><span className="cs-graph-eyebrow">NETWORK ANALYSIS</span><h2>Observed fund-flow network</h2></div><p>Connections represent recorded transfers, not common ownership.</p></div><Suspense fallback={<div className="panel p-6" role="status">Loading investigation graph…</div>}><UnifiedInvestigationGraph key={attempt} ai={copilot} wallet={wallet} fundFlow={flow} /></Suspense></section>}
    {wallet && <IntelligenceBrief wallet={wallet} flow={flow} report={report} coverage={coverage} copilot={copilot} />}
    {flow && <InvestigationTimeline tokenFlow={flow.token_flow} />}
    {flow && <TransactionSemanticEvidence findings={flow.transaction_semantics || []} />}

    <Findings report={report} copilot={copilot} />
  </main></div>;
}

function NetworkScene({ investigation }) {
  const [paused, setPaused] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true);
  function tilt(event){
    if(paused||event.pointerType!=='mouse')return;
    const scene=event.currentTarget,box=scene.getBoundingClientRect();
    scene.style.setProperty('--spin',((event.clientX-box.left)/box.width-.5)*32+'deg');
    scene.style.setProperty('--rise',(.5-(event.clientY-box.top)/box.height)*24+'deg');
  }
  return <figure onPointerMove={tilt} onPointerLeave={({currentTarget:scene})=>{scene.style.removeProperty('--spin');scene.style.removeProperty('--rise')}} className={'cs-scene'+(paused?' is-paused':'')+(investigation?' is-case':'')}>
    <svg viewBox="0 0 540 300" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="cs-corona">
          <stop stopColor="#51ceff" stopOpacity=".58"/><stop offset=".41" stopColor="#137ac2" stopOpacity=".24"/><stop offset="1" stopColor="#094a9d" stopOpacity="0"/>
        </radialGradient>
        <linearGradient id="cs-crystal" x2=".9" y2="1">
          <stop stopColor="#fff"/><stop offset=".55" stopColor="#93f5ff"/><stop offset="1" stopColor="#4089ed"/>
        </linearGradient>
        <linearGradient id="cs-trail"><stop stopColor="#558eff" stopOpacity="0"/><stop offset=".6" stopColor="#50dcff"/><stop offset="1" stopColor="#caffff"/></linearGradient>
        <pattern id="cs-field" width="17" height="17" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".8" fill="#92cbff" opacity=".26"/></pattern>
      </defs>
      <defs>
        <linearGradient id="cs-aurora"><stop stopColor="#2fffe6"/><stop offset=".46" stopColor="#4baeff"/><stop offset=".8" stopColor="#b786ff"/><stop offset="1" stopColor="#ff97cf"/></linearGradient>
      </defs>
      <g fill="none" stroke="url(#cs-aurora)">
        {Array.from({length:36},(_,i)=><path key={i} opacity={.14+.22*i/36} strokeWidth={i%9===0?1.6:.65}
          d={`M-120 ${144+i*3} C110 ${320-i*6} 135 ${10+i*5} 284 ${146+i} S475 ${208-i*6} 675 ${16+i*4}`}/>)}
      </g>
      {Array.from({length:84},(_,i)=><circle key={i} cx={(i*149)%540} cy={(i*i*43+21*i)%299} r={i%8===0?1.5:.7} fill="#d9f8ff" opacity={.22+i%6*.09}/>)} 
      <g transform="translate(279 145)"><g className="cs-parallax">
        <circle r="208" fill="url(#cs-corona)"/>
        {[85,107,112,141,178,215].map((r,i)=><circle key={r} r={r} fill="none" stroke="#86deff" strokeWidth={i===2?3:.7} strokeDasharray={i%2?'2 6':'1 0'} opacity={i<3?.32:.13}/>)}
        <g className="cs-rotate">
          {Array.from({length:72},(_,i)=><path key={i} transform={'rotate('+i*5+')'} d={i%6?'M0 -118v4':'M0 -123v10'} stroke="#8de4ff" opacity={i%6?.32:.85}/>)}
          <path d="M-107 0A107 107 0 0 1 0 -107" fill="none" stroke="url(#cs-trail)" strokeWidth="2"/>
          <circle cy="-107" r="3" fill="white"/>
        </g>
        {[-19,22,-41].map((angle,i)=><g key={angle} transform={'rotate('+angle+')'}>
          <ellipse rx={221-i*21} ry={43+i*12} pathLength="100" stroke={i===1?'#b090ff':'#55dafa'} strokeOpacity=".44" fill="none" strokeWidth=".8"/>
          <ellipse className="cs-orbit" rx={221-i*21} ry={43+i*12} pathLength="100" stroke={i===1?'#ecacff':'#abfbff'} fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray="0.4 9.6 4 36" style={{animationDuration:(12+i*6)+'s'}}/>
          <circle cx={i===1?-200:221-i*21} r="3.6" fill={i===1?'#ffaf72':'#a2faff'}/>
        </g>)}
        <g className="cs-eth" stroke="#a3eaff" strokeWidth=".65" strokeLinejoin="round">
          <path d="M0 -76L-44 0 0 -20Z" fill="url(#cs-crystal)"/>
          <path d="M0 -76L44 0 0 -20Z" fill="#8e75ff"/>
          <path d="M0 -20L-44 0 0 25Z" fill="#4cbce7"/>
          <path d="M0 -20L44 0 0 25Z" fill="#49379a"/>
          <path d="M0 35L-44 10 0 77Z" fill="url(#cs-crystal)"/>
          <path d="M0 35L44 10 0 77Z" fill="#775fee"/>
        </g>
      </g>
      </g>
    </svg>
    <button type="button" className="cs-motion" onClick={()=>setPaused(value=>!value)} aria-label={paused?'Play decorative simulation':'Pause decorative simulation'}>
      <span aria-hidden="true">{paused?'▶':'Ⅱ'}</span> {paused?'Play':'Pause'} simulation
    </button>
  </figure>;
}

export default function AppV4() {
  const [demo,setDemo]=useState(false);
  const [workspace, changeWorkspace] = useState('monitor');
  const [query,setQuery] = useState('');
  const [initial,setInitial] = useState('');
  const [recent,setRecent] = useState([]);
  const [invalid,setInvalid] = useState(false);
  const [unavailable,setUnavailable] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    async function check(){
      try {
        const r = await fetch('/workspace-status',{signal:controller.signal, cache:'no-store'});
        if(r.status===204 || r.status===503) setUnavailable(r.status===503);
      } catch { /* ConnectionNotice handles browser offline events. */ }
    }
    check();
    const timer=setInterval(check,30000);
    return ()=>{clearInterval(timer);controller.abort()};
  },[]);
  function setWorkspace(area){ if(area==='monitor')setInitial(''); changeWorkspace(area); }
  function openWallet(value){
    if(!VALID.test(value.trim())){setInvalid(true);return}
    setInitial(value.trim()); changeWorkspace('investigate');
  }
  const areas = [
    { id: 'monitor', index: '01', title: 'Network monitor', description: 'Live transaction review' },
    { id: 'investigate', index: '02', title: 'Wallet investigation', description: 'Trace observed fund flows' },
  ];
  return (
    <div className="cs-studio">
      <a className="cs-skip" href="#cs-workspace">Skip to workspace</a>
      <aside className="cs-sidebar" aria-label="ChainScope workspace">
        <div className="cs-brand">
          <span className="cs-brand-mark" aria-hidden="true"><span /><span /><span /></span>
          <span className="cs-brand-copy"><strong>ChainScope</strong><small>Ethereum intelligence</small></span>
        </div>
        <div className="cs-sidebar-body">
          <p className="cs-nav-label">Workspace</p>
          <nav className="cs-workspace-nav" aria-label="Primary navigation">
            {areas.map(area => (
              <button
                type="button"
                key={area.id}
                onClick={() => setWorkspace(area.id)}
                aria-current={workspace === area.id ? 'page' : undefined}
                className={`cs-nav-item ${workspace === area.id ? 'cs-nav-item-active' : ''}`}
              >
                <span className="cs-nav-index" aria-hidden="true">{area.index}</span>
                <span><strong>{area.title}</strong><small>{area.description}</small></span>
                <span className="cs-nav-caret" aria-hidden="true">›</span>
              </button>
            ))}
          </nav>
          <div className="cs-sidebar-context">
            <p className="cs-nav-label">Analysis scope</p>
            <div className="cs-network"><span className="cs-network-glyph" aria-hidden="true" /> Ethereum mainnet <span className="cs-chain-id">01</span></div>
            <p>Observed transfers are evidence of activity—not proof of wallet ownership or fraudulent intent.</p>
          </div>
        </div>
        <div className="cs-sidebar-foot">
          <span className="cs-foot-rule" />
          <span>CHAIN / 01</span>
          <span>Evidence-first analysis</span>
        </div>
      </aside>

      <div className="cs-content">
        <header className="cs-topbar">
          <div className="cs-breadcrumb">
            <span className="cs-breadcrumb-root">Workspace</span>
            <span aria-hidden="true">/</span>
            <strong>{workspace === 'monitor' ? 'Network monitor' : 'Wallet investigation'}</strong>
          </div>
          <div className="cs-topbar-meta"><span className="cs-topbar-dot" aria-hidden="true" /> Ethereum mainnet <span className="cs-topbar-divider" /> Research prototype</div>
        <StudioNav demo={demo} setDemo={setDemo} workspace={workspace} setWorkspace={setWorkspace}/></header>
        <div className="cs-mobile-navigation" aria-label="Workspace navigation">
          {areas.map(area => <button key={area.id} type="button" className={workspace === area.id ? 'cs-mobile-active' : ''} aria-current={workspace === area.id ? 'page' : undefined} onClick={() => setWorkspace(area.id)}>{area.title}</button>)}
        </div>
        <div id="cs-workspace" className="cs-workspace" tabIndex={-1}>
          <ConnectionNotice/>
          <div className="cs-page-intro cs-stage">
            <div>
              <p className="cs-overline">ETHEREUM  <span aria-hidden="true">/</span> {workspace === 'monitor' ? unavailable?'OFFLINE':'MAINNET' : 'CASE WORKSPACE'}</p>
              <h1>{workspace === 'monitor' ? 'Trace a wallet' : 'Wallet investigation'}</h1>
              <p>{workspace === 'monitor'
                ? 'Follow Ethereum transfers from the first connection to the source record.'
                : 'Trace transfers between wallets and verify them against source records.'}</p>
              {workspace==='monitor'&&!unavailable&&<>
                <form className="cs-quick" onSubmit={e=>{e.preventDefault();openWallet(query)}}>
                  <input aria-label="Search Ethereum wallets" placeholder="Paste a wallet address  ·  0x…" value={query} spellCheck={false} autoComplete="off" onChange={e=>{setQuery(e.target.value);setInvalid(false)}} aria-invalid={invalid}/>
                  <button>Trace wallet ↗</button>
                </form>
                {invalid&&<p role="alert">Use a wallet address beginning with 0x followed by 40 hexadecimal characters.</p>}
                {recent.length>0&&<div className="cs-recent">Recent {recent.map(id=><button key={id} title={id} onClick={()=>openWallet(id)}>{short(id)}</button>)}</div>}
              </>}
              {workspace==='monitor'&&<div className="cs-launch">
                <button onClick={()=>setDemo(true)}>▷ Trace a sample transfer</button>
                {!unavailable&&<button onClick={()=>setWorkspace('investigate')}>Explore a wallet ↗</button>}
              </div>}
            </div>
            <NetworkScene investigation={workspace === 'investigate'} />
            <span className="cs-intro-tag">{workspace === 'monitor' ? 'Ethereum  /  Mainnet' : 'Observed transfers only'}</span>
          </div>
          {unavailable&&<section className="cs-outage" role="status"><strong>Live data unavailable</strong><p>Wallet lookups and network monitoring are paused. This page checks for recovery automatically.</p><button onClick={()=>setDemo(true)}>Open synthetic demo ↗</button></section>}
          {!unavailable&&workspace === 'investigate' && <Investigation initialAddress={initial} remember={id=>setRecent(old=>[id,...old.filter(x=>x!==id)].slice(0,3))} />}
          {!unavailable&&workspace === 'monitor' && <div className="cs-monitor"><h2 className="cs-monitor-title">Network monitor</h2><Suspense fallback={<div className="platform-shell" role="status">Loading network monitor…</div>}><App embedded /></Suspense></div>}
        </div>
        <footer className="cs-main-foot"><span>ChainScope / Research prototype</span><span>Review signals are not fraud verdicts.</span></footer>
      </div>
    </div>
  );
}
