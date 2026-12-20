// Deterministic bounded layout; entirely off the browser's UI thread.
const hash = text => { let h=2166136261; for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0; };
function layout({addresses,links,root}) {
  const count=addresses.length;
  const byId=new Map(addresses.map((a,i)=>[a,i]));
  const degree=new Uint32Array(count);
  const pairs=[];
  for(const link of links){
    const a=byId.get(link[0]), b=byId.get(link[1]);
    if(a===undefined||b===undefined||a===b) continue;
    degree[a]++;degree[b]++;pairs.push([a,b]);
  }
  const positions=new Float32Array(count*3);
  const rootIndex=byId.get(root)??0;
  // Undirected distance from the root determines the ring. Direction remains
  // encoded in the rendered transfers.
  const neighbors = Array.from({ length: count }, () => new Set());
  for (const [a, b] of pairs) {
    neighbors[a].add(b);
    neighbors[b].add(a);
  }
  const hops = Array(count).fill(-1);
  if (count) hops[rootIndex] = 0;
  const queue = count ? [rootIndex] : [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const node = queue[cursor];
    for (const peer of neighbors[node]) {
      if (hops[peer] !== -1) continue;
      hops[peer] = hops[node] + 1;
      queue.push(peer);
    }
  }
  const groups = new Map();
  const disconnectedRing = count + 1;
  for (let i = 0; i < count; i++) {
    if (i === rootIndex) continue;
    const hop = hops[i] < 0 ? disconnectedRing : hops[i];
    if (!groups.has(hop)) groups.set(hop, []);
    groups.get(hop).push(i);
  }
  // Disconnected components share the outer band.
  const maxHop = queue.reduce((maximum, index) => Math.max(maximum, hops[index]), 0);
  for (const [hop, members] of groups) {
    const distance = hop === disconnectedRing ? maxHop + 1 : hop;
    members.sort((a, b) => neighbors[b].size - neighbors[a].size ||
      addresses[a].localeCompare(addresses[b]));
    const capacity = 34;
    for (let rank = 0; rank < members.length; rank++) {
      const i = members[rank];
      const band = Math.floor(rank / capacity);
      const inBand = rank % capacity;
      const total = Math.min(capacity, members.length - band * capacity);
      const angle = inBand / total * Math.PI * 2 + distance * 0.44 + band * 0.31;
      const radius = 108 + (distance - 1) * 112 + band * 112;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = Math.sin(angle) * radius * 0.82;
      positions[i * 3 + 2] = Math.min(160, distance * 32) +
        ((hash(addresses[i]) % 100) / 100 - 0.5) * 12;
    }
  }
  // Approximate local collision relaxation: 16 passes, spatial hash, O(n) average.
  const cellSize=65;
  for(let pass=0;pass<16;pass++){
    const grid=new Map();
    for(let i=0;i<count;i++){
      const x=positions[i*3],y=positions[i*3+1];
      const gx=Math.floor(x/cellSize),gy=Math.floor(y/cellSize);
      const key=gx+','+gy;
      if(!grid.has(key))grid.set(key,[]);
      grid.get(key).push(i);
    }
    for(let i=0;i<count;i++){
      if(i===rootIndex)continue;
      const idx=i*3,x=positions[idx],y=positions[idx+1],gx=Math.floor(x/cellSize),gy=Math.floor(y/cellSize);
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
        for(const j of grid.get((gx+dx)+','+(gy+dy))||[]){
          if(j<=i)continue;
          let vx=x-positions[j*3],vy=y-positions[j*3+1];
          const distance=Math.hypot(vx,vy);
          if(distance>=48)continue;
          if(distance<.01){ const theta=(hash(addresses[i]+addresses[j])%6283)/1000;vx=Math.cos(theta);vy=Math.sin(theta); }
          const scale=(48-Math.max(1,distance))*.18/Math.max(1,distance);
          positions[idx]+=vx*scale;positions[idx+1]+=vy*scale;
          if(j!==rootIndex){positions[j*3]-=vx*scale;positions[j*3+1]-=vy*scale;}
        }
      }
    }
  }
  // Camera fits the exact output bounds, not a guessed fixed radius.
  let maxX=80,maxY=80;
  for(let i=0;i<count;i++){
    const x=positions[i*3],y=positions[i*3+1];
    if(!Number.isFinite(x)||!Number.isFinite(y)){positions[i*3]=0;positions[i*3+1]=0;}
    maxX=Math.max(maxX,Math.abs(positions[i*3])+30);
    maxY=Math.max(maxY,Math.abs(positions[i*3+1])+30);
  }
  return {positions,bounds:{x:maxX,y:maxY},degree,hops};
}
self.onmessage=event=>{
  const {seq,payload}=event.data;
  try{const result=layout(payload);self.postMessage({seq,...result},[result.positions.buffer,result.degree.buffer]);}
  catch(error){self.postMessage({seq,error:String(error?.message||error)});}
};
