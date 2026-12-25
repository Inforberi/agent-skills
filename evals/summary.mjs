// Compare like with like. Dry-run timings never enter model-efficiency comparisons.
export function summarizeRuns(results) {
  const groups = new Map(), sum = ns => ns.length && ns.every(Number.isFinite) ? ns.reduce((a,b)=>a+b,0) : null;
  const percentile = (ns, p) => ns.length ? ns[Math.ceil(ns.length*p)-1] : null;
  for (const row of results.filter(r=>!r.dryRun)) {
    const key=JSON.stringify([row.client,row.model ?? null,row.variant,row.family,row.split]);
    const g=groups.get(key) ?? {attempts:0,statuses:{},times:[],units:[]};
    g.attempts++;
    g.statuses[row.status]=(g.statuses[row.status]??0)+1;
    if (row.accepted===true && Number.isFinite(row.seconds) && Number.isFinite(row.setupSeconds)) g.times.push(row.seconds+row.setupSeconds);
    for(const s of row.steps ?? [row]) g.units.push(s.accounting?.complete ?? {});
    groups.set(key,g);
  }
  return [...groups].map(([key,g])=>{
    const [client,model,variant,family,split]=JSON.parse(key), ns=g.times.sort((a,b)=>a-b);
    const fields=['input','cached','uncached','cacheWrite','output','reasoning'];
    return {client,model,variant,family,split,attempts:g.attempts,statuses:g.statuses,
      acceptedWallSeconds:{n:ns.length,mean:ns.length?sum(ns)/ns.length:null,p50:percentile(ns,.5),p95:percentile(ns,.95)},
      reportedTokenTotals:Object.fromEntries(fields.map(f=>[f,sum(g.units.map(u=>u[f]))])),
      tokenScope:'sum of reported invocation/turn units; includes unsuccessful attempts, not end-to-end billing',completeRunCost:null};
  });
}
