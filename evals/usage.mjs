// Report provider-declared counters only. A CLI aggregate is not an API-call ledger.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const sum = ns => ns.length && ns.every(n => count(n) !== null) ? count(ns.reduce((a,b)=>a+b,0)) : null;
const fields = ['input','cached','output','uncached','cacheWrite','reasoning'];
function row(input, cached, output, cacheWrite, reasoning) {
  input=count(input); cached=count(cached); output=count(output); reasoning=count(reasoning);
  return {input, cached: cached !== null && input !== null && cached > input ? null : cached, output:count(output),
    uncached:cached !== null && input !== null && cached<=input ? input-cached : null,
    cacheWrite:count(cacheWrite),reasoning:reasoning!==null&&output!==null&&reasoning>output?null:reasoning};
}
export function codexUsageUnits(events) {
  const pending=new Map(), units=[], seen=new Map(), lastTerminal=new Map();
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    const participant=e.subagent_id ?? e.participant ?? 'main';
    const parent=e.parent_subagent_id ?? e.parent_participant ?? null;
    const child=e.subagent_id!=null||parent!=null;
    const turn=e.turn_id ?? e.turn?.id;
    const attempt=e.attempt_id??e.attempt?.id??null;
    const key=JSON.stringify([participant,turn??null,attempt]);
    const anonymous=turn==null&&attempt==null;
    const terminal=['turn.completed','turn.failed'].includes(e.type);
    if (!anonymous && seen.has(key)) {
      const previous=seen.get(key);
      previous.child ||= child;
      if(previous.parent==null)previous.parent=parent;
      // Replayed identical terminals are one unit. A conflicting terminal may be an
      // undocumented retry or revised aggregate: never silently discard or double-charge it.
      if (e.type==='turn.started'||terminal && (previous.result!==e.type.slice(5) || JSON.stringify(previous.usage)!==JSON.stringify(record(e.usage)?e.usage:null))) {
        previous.usage=null;previous.result='ambiguous';
      }
      continue;
    }
    if (e.type==='turn.started') {
      lastTerminal.delete(participant);
      if (pending.has(key)) {
        const previous=pending.get(key);
        // A second keyed start before the terminal may be an unlogged retry.
        // Preserve the unknown unit instead of silently replacing it.
        units.push(anonymous?previous:{...previous,result:'ambiguous'});
      }
      pending.set(key,{participant,parent,child,usage:null,result:'unfinished',explicitStart:true});
    } else if (e.type==='item.completed') {
      if (!pending.has(key) && !(anonymous && [...pending.values()].some(p=>p.participant===participant))) {
        pending.set(key,{participant,parent,child,usage:null,result:'unfinished',explicitStart:false});
      }
    } else if (terminal) {
      // Some producers attach a turn ID only to the terminal event.
      const candidates=[...pending].filter(([,p])=>p.participant===participant);
      let prior,identity=anonymous?null:key;
      if(anonymous) {
        // The anonymous terminal inherits a unique pending turn identity, if
        // there is one. Do not lose that key when the identified replay arrives.
        if(candidates.length>1){
          units.push({participant,parent,child,usage:null,result:'ambiguous'});
          continue;
        }
        if(candidates.length===1){
          const [pendingKey,unit]=candidates[0];
          prior=unit;pending.delete(pendingKey);
          if(pendingKey!==key)identity=pendingKey;
        }
      }else {
        prior=pending.get(key);
        if(prior)pending.delete(key);
        else if(candidates.length===1 && candidates[0][0]===JSON.stringify([participant,null,null])){
          prior=candidates[0][1];pending.delete(candidates[0][0]);
        }
      }
      const unit={participant,parent:parent??prior?.parent??null,child:child||prior?.child===true,usage:record(e.usage)?e.usage:null,result:e.type.slice(5)};
      const previous=lastTerminal.get(participant);
      const distinctIdentities=identity!==null&&previous?.identity!=null&&identity!==previous.identity;
      // When at least one terminal lacks a proven identity, adjacency alone
      // cannot distinguish another turn from a replay/revision. This applies in
      // either keyed/anonymous order, even to identical counter payloads.
      if(previous&&!prior?.explicitStart&&!distinctIdentities){
        if(previous.unit.result!==unit.result||JSON.stringify(previous.unit.usage)!==JSON.stringify(unit.usage)){
          previous.unit.usage=null;previous.unit.result='ambiguous';
        }
        const unknown={...unit,usage:null,result:'ambiguous'};
        units.push(unknown);
        if(identity!==null)seen.set(identity,unknown);
        continue;
      }
      if(identity!==null)seen.set(identity,unit);
      lastTerminal.set(participant,{identity,unit});
      units.push(unit);
    }
  }
  return [...units,...pending.values()];
}
export function readUsage(client, stdout, custom = false, expected = {}) {
  const raw=typeof stdout==='string'?stdout:'', doc=parse(raw);
  const events=raw.split('\n').filter(l=>l.trim()).map(parse);
  let rows=[],usage=null,scope='unknown',failed=null,unfinished=null,retries=null,compactions=null;
  let aggregationKnown=true, expectedUnits=null,observedParticipants=null, byParticipant=null,identityConflict=false;
  if (client==='codex') {
    const units=codexUsageUnits(events);
    if(events.some(record)){
      retries=events.filter(e=>e?.type==='turn.retried').length;
      compactions=events.filter(e=>e?.type==='context_compacted'||e?.item?.type==='context_compaction').length;
    }
    const payloads=units.map(u=>u.usage);
    if (payloads.some(Boolean)) usage=payloads.length===1?payloads[0]:{turns:payloads};
    rows=units.map(({usage:u})=>row(u?.input_tokens,u?.cached_input_tokens,u?.output_tokens,undefined,u?.reasoning_output_tokens));
    if (units.length) {
      scope='logged-turns'; expectedUnits=units.length;
      observedParticipants=new Set(units.map(u=>u.participant)).size;
      // Parent vs child inclusion is undocumented for arbitrary custom/logged streams.
      aggregationKnown=observedParticipants<=1 && events.every(record) && !units.some(u=>u.child);
      identityConflict=units.some(u=>u.result==='ambiguous');
      const owners=[...new Set(units.map(u=>u.participant))];
      // Ordinals only; account IDs do not belong in telemetry reports.
      byParticipant=owners.map((owner,index)=>{
        const local=rows.filter((_,i)=>units[i].participant===owner);
        const parents=[...new Set(units.filter(u=>u.participant===owner&&u.parent!=null).map(u=>u.parent))];
        const parentOrdinal=parents.length===1?owners.indexOf(parents[0]):-1;
        return {ordinal:index,parentOrdinal:parentOrdinal>=0?parentOrdinal:null,observedUnits:local.length,knownSubtotal:Object.fromEntries(fields.map(f=>[f,sum(local.map(r=>r[f]).filter(n=>n!==null))]))};
      });
      failed=units.filter(u=>u.result==='failed').length; unfinished=units.filter(u=>u.result==='unfinished').length;
    }
  } else if (client==='gemini' && record(doc?.stats)) {
    usage=doc.stats;scope='provider-model-aggregates';
    for (const m of Object.values(usage.models ?? {})) {
      const t=m?.tokens;
      rows.push(row(t?.prompt,t?.cached,sum([t?.candidates,t?.thoughts]),undefined,t?.thoughts));
    }
  } else if (client==='claude' && record(doc?.usage)) {
    usage=doc.usage;scope='provider-response-aggregate';
    rows.push(row(sum([usage.input_tokens,usage.cache_read_input_tokens,usage.cache_creation_input_tokens]),usage.cache_read_input_tokens,usage.output_tokens,usage.cache_creation_input_tokens));
  }
  if (usage===null && (custom||client==='generic')) {
    const u=doc?.usage ?? events.findLast(e=>record(e?.usage))?.usage;
    if (record(u)) usage=u;
  }
  const expectedTurns=count(expected.turns), expectedParticipants=count(expected.participants);
  const scopeMatches=(expectedTurns===null || (scope==='logged-turns' && rows.length===expectedTurns)) &&
    (expectedParticipants===null || (scope==='logged-turns' && observedParticipants===expectedParticipants));
  // A retry event is not a disjoint usage record. A killed or truncated stream
  // cannot establish complete totals even if the remaining JSONL parses.
  const streamComplete=expected.incomplete!==true;
  const retryCoverageKnown=retries===null?null:retries===0;
  const total={},knownSubtotal={},unitsWithField={};
  for (const field of fields) {
    const ns=rows.map(r=>r[field]);
    total[field]=aggregationKnown && scopeMatches && streamComplete && !identityConflict && retryCoverageKnown!==false?sum(ns):null;
    knownSubtotal[field]=aggregationKnown?sum(ns.filter(n=>n!==null)):null;
    unitsWithField[field]=ns.filter(n=>n!==null).length;
  }
  const tokens=rows.length?{input:total.input,cached:total.cached,output:total.output}:null;
  return {usage,tokens,accounting:{scope,expectedUnits,loggedUnits:rows.length, unitsWithUsage:rows.filter(r=>fields.some(f=>r[f]!==null)).length,
    observedParticipants,byParticipant,expectedProviderCalls:null,expectedTurns,expectedParticipants,scopeMatches,aggregationKnown,identityConflict,streamComplete,retryCoverageKnown,failed,unfinished,observedRetries:retries,observedCompactions:compactions,
    unitsWithField,knownSubtotal, complete: total, completeRunCost:null}};
}
