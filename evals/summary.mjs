// Compare like with like. Dry-run timings never enter model-efficiency comparisons.
const fields=['input','cached','uncached','cacheWrite','output','reasoning'];
const number=n=>typeof n==='number' && Number.isFinite(n) && n>=0;
const token=n=>Number.isSafeInteger(n) && n>=0;
const sum=(ns,valid=number)=>{
  if(!ns.length||!ns.every(valid))return null;
  const total=ns.reduce((a,b)=>a+b,0);return valid(total)?total:null;
};
const subtotal=(ns,valid=number)=>sum(ns.filter(valid),valid);
const divide=(n,d)=>number(n)&&d>0?n/d:null;
const percentile=(ns,p)=>ns.length?ns[Math.ceil(ns.length*p)-1]:null;
function distribution(values) {
  const ns=values.filter(number).sort((a,b)=>a-b);
  return {n:ns.length,expected:values.length,mean:ns.length?sum(ns)/ns.length:null,p50:percentile(ns,.5),p95:percentile(ns,.95)};
}
const duration=r=>number(r.wallSeconds)?r.wallSeconds:number(r.seconds)&&number(r.setupSeconds)?r.seconds+r.setupSeconds:null;
const metadata=r=>({runId:r.runId??null,client:r.client,model:r.model??null,variant:r.variant,family:r.family,split:r.split,
  effortLabel:r.effortLabel??null,tierLabel:r.tierLabel??null,hostVersion:r.hostVersion??null,hostVersionSource:r.hostVersionSource??null,
  cacheState:r.cacheState??'unknown',environmentLabel:r.environmentLabel??null,invocationKind:r.invocationKind??null,
  observedModel:r.observedModel??null,sourceRevision:r.sourceRevision??null,forcedIntent:r.forcedIntent??null});
function spans(rows) {
  // Wall clock for overlapping work is the interval union, never the sum of child durations.
  // Clock domains are one run; separate runs are summed only as active benchmark work.
  const clocks=new Map();
  for(const r of rows) {
    if(!r.runId||!number(r.startedAtMs)||!number(r.finishedAtMs)||r.finishedAtMs<r.startedAtMs)return null;
    if(!clocks.has(r.runId))clocks.set(r.runId,[]);
    clocks.get(r.runId).push([r.startedAtMs,r.finishedAtMs]);
  }
  return sum([...clocks.values()].map(list=>{
    const merged=[];
    for(const [a,b] of list.sort((x,y)=>x[0]-y[0])) {
      if(merged.length&&a<=merged.at(-1)[1])merged.at(-1)[1]=Math.max(merged.at(-1)[1],b);
      else merged.push([a,b]);
    }
    return merged.reduce((n,[a,b])=>n+b-a,0)/1000;
  }));
}
function statuses(values) {
  return Object.fromEntries([true,false,null].map((v,i)=>[['pass','fail','unknown'][i],values.filter(x=>x===v).length]));
}
function acceptedState(row){return row?.accepted===true?true:row?.accepted===false?false:null;}
function logicalTask(rows) {
  rows=[...rows].sort((a,b)=>(a.attempt??1)-(b.attempt??1));
  const firstRow=rows[0];
  const consistent=['round','trialSeriesId','expectedTrials','scenario'].every(key=>new Set(rows.map(r=>r[key]??null)).size===1);
  const validRound=firstRow.expectedTrials==null||(Number.isSafeInteger(firstRow.expectedTrials)&&Number.isSafeInteger(firstRow.round)&&firstRow.round>=1&&firstRow.round<=firstRow.expectedTrials);
  const sequenceKnown=consistent&&validRound&&rows.every((r,i)=>{
    if((r.attempt??1)!==i+1)return false;
    if(r.status!=null&&((r.status==='pass')!==(r.accepted===true)||(r.status==='fail')!==(r.accepted===false)))return false;
    if(!i)return r.retryOf==null;
    const previous=rows[i-1];
    return typeof previous.attemptId==='string'&&previous.attemptId.length>0&&typeof r.attemptId==='string'&&r.attemptId!==previous.attemptId&&
      r.retryOf===previous.attemptId&&previous.status==='fail'&&previous.accepted===false;
  });
  const first=sequenceKnown?acceptedState(rows[0]):null, last=rows.at(-1);
  const acceptedRows=rows.filter(r=>r.accepted===true);
  const accepted=sequenceKnown?acceptedState(last):null;
  let wallToAccepted=null;
  if(accepted===true) {
    // Multiple retries within one logical trial are joined by their actual run-local clock.
    const ends=acceptedRows.map(r=>r.finishedAtMs), starts=rows.map(r=>r.startedAtMs);
    const clocks=new Set(rows.map(r=>r.runId));
    if(clocks.size===1&&rows[0].runId&&starts.every(number)&&ends.every(number)&&rows.every(r=>number(r.finishedAtMs)&&r.finishedAtMs>=r.startedAtMs)) {
      wallToAccepted=(Math.min(...ends)-Math.min(...starts))/1000;
      if(!number(wallToAccepted))wallToAccepted=null;
    } else if(rows.length===1)wallToAccepted=duration(rows[0]);
  }
  return {seriesId:rows[0]?.trialSeriesId??null,round:rows[0]?.round??null,expected:rows[0]?.expectedTrials??null,
    acceptedFirst:first,acceptedFinal:accepted,wallToAccepted,sequenceKnown,observedAttempts:rows.length};
}
function consistency(tasks) {
  const series=new Map();
  for(const t of tasks)if(t.seriesId!==null){if(!series.has(t.seriesId))series.set(t.seriesId,[]);series.get(t.seriesId).push(t);}
  const samples=[];
  for(const trials of series.values()){
    const planned=trials[0].expected, have=new Map(trials.map(t=>[t.round,t]));
    const compatible=Number.isSafeInteger(planned)&&planned>0&&have.size===trials.length&&trials.every(t=>t.expected===planned&&Number.isSafeInteger(t.round)&&t.round>=1&&t.round<=planned);
    const complete=compatible&&trials.length===planned;
    const first=trials.map(t=>t.acceptedFirst), final=trials.map(t=>t.acceptedFinal);
    const any=values=>!compatible?null:values.includes(true)?true:complete&&values.every(v=>v===false)?false:null;
    const all=values=>!compatible?null:values.includes(false)?false:complete&&values.every(v=>v===true)?true:null;
    // Ratios are observed series, not statistical guarantees. Use first attempts for consistency,
    // so optional retries cannot hide a flaky agent. Keep final acceptance separately.
    samples.push({firstTrial:compatible?have.get(1)?.acceptedFirst??null:null,anyFirst:any(first),allFirst:all(first),anyFinal:any(final),allFinal:all(final),three:complete&&planned===3,compatible});
  }
  const stats=(key,ss=samples)=>statuses(ss.map(s=>s[key]));
  const three=samples.filter(s=>s.three);
  return {series:samples.length,incompatibleSeries:samples.filter(s=>!s.compatible).length,firstTrial:stats('firstTrial'),anyFirstAttempt:stats('anyFirst'),allFirstAttempts:stats('allFirst'),
    anyFinal:stats('anyFinal'),allFinal:stats('allFinal'),threeTrialSeries:three.length,anyOfThree:stats('anyFirst',three),allOfThree:stats('allFirst',three)};
}
export function summarizeRuns(results) {
  const groups=new Map();
  const childrenByRoot=new Map(), identities=new Map(), conflicts=new Set(),taskConfigs=new Map(),taskConflicts=new Set();
  const taskKey=r=>JSON.stringify([r.runId??null,r.taskId]);
  for(const row of results){
    if(row.dryRun)continue;
    if(row.parentAttemptId!=null){
      if(!childrenByRoot.has(row.parentAttemptId))childrenByRoot.set(row.parentAttemptId,[]);
      childrenByRoot.get(row.parentAttemptId).push(row);
    }else if(row.taskId!=null){
      const key=taskKey(row),config=JSON.stringify(metadata(row));
      if(taskConfigs.has(key)&&taskConfigs.get(key)!==config)taskConflicts.add(key);
      else taskConfigs.set(key,config);
    }
    if(row.attemptId!=null){
      const previous=identities.get(row.attemptId);
      if(previous&&JSON.stringify(previous)!==JSON.stringify(row))conflicts.add(row.attemptId);
      else if(!previous)identities.set(row.attemptId,row);
    }
  }
  for(const [index,row] of results.entries()){
    if(row.dryRun)continue;
    const meta=metadata(row), key=JSON.stringify(meta);
    if(!groups.has(key))groups.set(key,{meta,rows:[],children:[],conflicts:0,seen:new Map(),duplicates:0});
    const g=groups.get(key);
    // A worker attached to a root attempt isn't another accepted task. No assumption
    // is made about whether its counters are already included in the root.
    if(row.parentAttemptId!=null){g.children.push(row);continue;}
    if(row.attemptId!=null&&g.seen.has(row.attemptId)){
      if(JSON.stringify(g.seen.get(row.attemptId))===JSON.stringify(row))g.duplicates++;
      else g.conflicts++;
      continue;
    }
    if(row.attemptId!=null)g.seen.set(row.attemptId,row);
    g.rows.push({row,index});
  }
  return [...groups.values()].map(g=>{
    const rows=g.rows.map(x=>x.row), outcomes={}, tasks=new Map(), units=[],skillChecks=new Map();
    for(const {row,index} of g.rows){
      outcomes[row.status]=(outcomes[row.status]??0)+1;
      // Do not infer two independently executed legacy records are retries.
      const taskKey=row.taskId==null?JSON.stringify(['legacy',index]):JSON.stringify([row.runId??null,row.taskId]);
      if(!tasks.has(taskKey))tasks.set(taskKey,[]);tasks.get(taskKey).push(row);
      for(const check of row.skillExpectations??[]){
        const key=JSON.stringify([check.skill,check.expected]);
        if(!skillChecks.has(key))skillChecks.set(key,{skill:check.skill,expected:check.expected,recommendation:[],trigger:[],loaded:[],applied:[],artifact:[]});
        const s=skillChecks.get(key);
        for(const [to,from] of [['recommendation','recommendationExpectation'],['trigger','triggerExpectation'],['loaded','loadedExpectation'],['applied','applied']]){
          s[to].push(typeof check[from]==='boolean'?check[from]:null);
        }
        s.artifact.push(acceptedState(row));
      }
      // A setup failure known to precede every invocation doesn't imply model use.
      if(row.invocationAttempted===false)continue;
      if(Array.isArray(row.steps)&&row.steps.length)for(const step of row.steps)units.push(step.accounting??{});
      else units.push(row.accounting??{});
    }
    const logical=[...tasks.values()].map(logicalTask), acceptedTasks=logical.filter(t=>t.acceptedFinal===true);
    const descendants=[],queue=[...rows],seen=new Set(rows.map(r=>r.attemptId).filter(id=>id!=null));
    let childClockKnown=true;
    for(let i=0;i<queue.length;i++){
      const parent=queue[i];
      for(const child of childrenByRoot.get(parent.attemptId)??[]){
        if(!child.runId||child.runId!==parent.runId||child.attemptId==null||conflicts.has(child.attemptId))childClockKnown=false;
        if(child.attemptId!=null&&seen.has(child.attemptId))continue;
        if(child.attemptId!=null)seen.add(child.attemptId);
        descendants.push(child);queue.push(child);
      }
    }
    const attached=descendants.length;
    const conflicting=rows.filter(r=>conflicts.has(r.attemptId)).length;
    const configConflict=rows.some(r=>r.taskId!=null&&taskConflicts.has(taskKey(r)));
    const series=consistency(logical);
    const invalidChain=conflicting>0||configConflict||logical.some(t=>!t.sequenceKnown);
    const invalid=invalidChain||series.incompatibleSeries>0;
    const ambiguous=conflicting>0||attached>0||g.children.length>0||configConflict;
    const subtotalKnown=!ambiguous&&series.incompatibleSeries===0&&logical.every(t=>t.sequenceKnown||t.observedAttempts===1);
    const totals={},known={},covered={};
    for(const f of fields){
      const all=units.map(u=>u.aggregationKnown===false?null:u.complete?.[f]);
      const partial=units.map(u=>u.aggregationKnown===false?null:u.knownSubtotal?.[f]??u.complete?.[f]);
      totals[f]=ambiguous||invalid?null:sum(all,token);known[f]=subtotalKnown?subtotal(partial,token):null;
      covered[f]={complete:all.filter(token).length,known:partial.filter(token).length};
    }
    const workSeconds=invalid?null:sum(rows.map(duration));
    const rootWall=invalid?null:spans(rows);
    const wall=invalid||!childClockKnown?null:spans([...rows,...descendants]);
    const n=invalid?0:acceptedTasks.length;
    const successTime=invalid?null:distribution(acceptedTasks.map(t=>t.wallToAccepted));
    // `acceptedWallSeconds` retains the historical, success-only attempt distribution.
    const acceptedWallSeconds=distribution(rows.filter(r=>r.accepted===true).map(duration));
    delete acceptedWallSeconds.expected;
    return {...g.meta,attempts:rows.length,statuses:outcomes,acceptedWallSeconds,
      logicalTasks:logical.length,acceptedFirst:invalid?null:statuses(logical.map(t=>t.acceptedFirst)),acceptedFinal:invalid?null:statuses(logical.map(t=>t.acceptedFinal)),
      consistency:invalidChain?null:series,duplicateAttempts:g.duplicates,conflictingAttempts:Math.max(conflicting,g.conflicts),attachedParticipantRows:Math.max(attached,g.children.length),
      skillExpectations:invalid?null:[...skillChecks.values()].map(({skill,expected,...checks})=>({skill,expected,...Object.fromEntries(Object.entries(checks).map(([k,v])=>[k,statuses(v)]))})),
      reportedTokenTotals:totals,knownTokenSubtotal:known,tokenCoverage:{invocations:units.length,fields:covered,aggregationKnown:!ambiguous&&!invalid&&units.every(u=>u.aggregationKnown!==false)},
      spentPerAcceptedTask:{acceptedTasks:invalid?null:n,reportedTokens:Object.fromEntries(fields.map(f=>[f,divide(totals[f],n)])),
        allAttemptSeconds:divide(workSeconds,n),activeWallSeconds:divide(wall,n),completeRunCost:null},
      allAttemptSeconds:workSeconds,rootWallSeconds:rootWall,activeWallSeconds:wall,timeToAcceptedWallSeconds:successTime,
      tokenScope:'sum of reported invocation/turn units; includes unsuccessful attempts, not end-to-end billing',completeRunCost:null};
  });
}
