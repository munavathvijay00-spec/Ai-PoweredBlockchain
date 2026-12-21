export function timeOf(tx) {
  const raw=tx.timestamp ?? tx.block_timestamp ?? tx.timestamp_utc;
  if(!raw)return null;
  const n=Number(raw);
  const t=Number.isFinite(n)?(n<1e12?n*1000:n):Date.parse(raw);
  return t>0 && t<8640000000000000?t:null;
}

export function sequence(edges) {
  const dated=edges.map(e=>({...e,time:timeOf(e.tx)}));
  const allDated=dated.every(e=>e.time!=null);
  const allBlocks=dated.every(e=>Number(e.tx.block_number)>0);
  const mode=allDated?'Time':allBlocks?'Block':'Record';
  if(allDated)dated.sort((a,b)=>a.time-b.time);
  else if(allBlocks)dated.sort((a,b)=>Number(a.tx.block_number)-Number(b.tx.block_number));
  return {mode,rows:dated};
}

// Shortest directed connection in the filtered records. No inference about custody.
export function route(edges,start,end) {
  if(!start||!end||start===end)return [];
  const out=new Map(),via=new Map([[start,null]]),queue=[start];
  for(const edge of edges){
    if(!out.has(edge.from))out.set(edge.from,[]);
    out.get(edge.from).push(edge);
  }
  for(let i=0;i<queue.length;i++){
    for(const e of out.get(queue[i])||[]){
      if(via.has(e.to))continue;
      via.set(e.to,e);
      if(e.to===end){
        const result=[];
        for(let p=e;p;p=via.get(p.from))result.push(p);
        return result.reverse();
      }
      queue.push(e.to);
    }
  }
  return [];
}

export function grouped(edges,root) {
  const out=new Map();
  for(const e of edges){
    if(e.from!==root&&e.to!==root)continue;
    const id=e.from===root?e.to:e.from;
    if(!out.has(id))out.set(id,{id,incoming:[],outgoing:[]});
    const row=out.get(id);
    if(e.from===root)row.outgoing.push(e);
    if(e.to===root)row.incoming.push(e);
  }
  return [...out.values()];
}

export const compact=id=>id?id.slice(0,7)+'…'+id.slice(-5):'—';
export const block=e=>e.tx.block_number_hex||e.tx.block_number||'—';
export const amount=e=>String(e.tx.value??'—')+' '+(e.tx.unit||e.asset);
export const when=e=>e.time?new Date(e.time).toISOString().replace('T',' ').slice(0,19)+' UTC':'Time unavailable';
export const verify=hash=>/^0x[a-f0-9]{64}$/i.test(hash)?'https://etherscan.io/tx/'+hash:null;

export function matchesTransfer({tx,asset},minimum,score,maximum=''){
  if(score!==''){
    const raw=tx.risk_score;
    const known=raw!=null&&String(raw).trim()!==''&&Number.isFinite(Number(raw));
    if(score==='unknown'?known:!known||Number(raw)<Number(score))return false;
  }
  if(minimum===''&&maximum==='')return true;
  if(tx.value==null||String(tx.value).trim()==='')return false;
  if(tx.unit==='wei'&&asset!=='ETH')return false;
  const value=Number(tx.value)/(tx.unit==='wei'?1e18:1);
  return Number.isFinite(value)&&value>=Number(minimum)&&(maximum===''||value<=Number(maximum));
}
