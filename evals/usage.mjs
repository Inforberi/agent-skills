// Report provider-declared counters only. A CLI aggregate is not an API-call ledger.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const sum = ns => ns.length && ns.every(n => count(n) !== null) ? count(ns.reduce((a,b)=>a+b,0)) : null;
const fields = ['input','cached','output','uncached','cacheWrite','reasoning'];
function row(input, cached, output, cacheWrite, reasoning) {
  input=count(input); cached=count(cached);
  return {input, cached: cached !== null && input !== null && cached > input ? null : cached, output:count(output),
    uncached:cached !== null && input !== null && cached<=input ? input-cached : null,
    cacheWrite:count(cacheWrite),reasoning:count(reasoning)};
}
export function codexUsageUnits(events) {
  const pending=new Map(), units=[], seen=new Set();
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    const participant=e.subagent_id ?? e.participant ?? 'main';
    const turn=e.turn_id ?? e.turn?.id;
    const key=JSON.stringify([participant,turn ?? null]);
    if (turn!=null && seen.has(key)) continue;
    if (e.type==='turn.started') {
      if (pending.has(key) && turn==null) units.push(pending.get(key));
      pending.set(key,{participant,usage:null,result:'unfinished'});
    } else if (e.type==='item.completed') {
      if (!pending.has(key) && !(turn==null && [...pending.values()].some(p=>p.participant===participant))) {
        pending.set(key,{participant,usage:null,result:'unfinished'});
      }
    } else if (['turn.completed','turn.failed'].includes(e.type)) {
      if (turn!=null) seen.add(key);
      // Some producers attach a turn ID only to the terminal event.
      if (!pending.delete(key)) {
        if (turn!=null) pending.delete(JSON.stringify([participant,null]));
        else {
          const candidates=[...pending].filter(([,p])=>p.participant===participant);
          if(candidates.length===1) pending.delete(candidates[0][0]);
        }
      }
      units.push({participant,usage:record(e.usage)?e.usage:null,result:e.type.slice(5)});
    }
  }
  return [...units,...pending.values()];
}
export function readUsage(client, stdout, custom = false, expected = {}) {
  const raw=typeof stdout==='string'?stdout:'', doc=parse(raw);
  const events=raw.split('\n').filter(l=>l.trim()).map(parse);
  let rows=[],usage=null,scope='unknown',failed=null,unfinished=null,retries=null,compactions=null;
  let aggregationKnown=true, expectedUnits=null,observedParticipants=null, byParticipant=null;
  if (client==='codex') {
    const units=codexUsageUnits(events);
    const payloads=units.map(u=>u.usage);
    if (payloads.some(Boolean)) usage=payloads.length===1?payloads[0]:{turns:payloads};
    rows=units.map(({usage:u})=>row(u?.input_tokens,u?.cached_input_tokens,u?.output_tokens,undefined,u?.reasoning_output_tokens));
    if (units.length) {
      scope='logged-turns'; expectedUnits=units.length;
      observedParticipants=new Set(units.map(u=>u.participant)).size;
      // Parent vs child inclusion is undocumented for arbitrary custom/logged streams.
      aggregationKnown=observedParticipants<=1 && events.every(Boolean);
      const owners=[...new Set(units.map(u=>u.participant))];
      // Ordinals only; account IDs do not belong in telemetry reports.
      byParticipant=owners.map((owner,index)=>{
        const local=rows.filter((_,i)=>units[i].participant===owner);
        return {ordinal:index,observedUnits:local.length,knownSubtotal:Object.fromEntries(fields.map(f=>[f,sum(local.map(r=>r[f]).filter(n=>n!==null))]))};
      });
      failed=units.filter(u=>u.result==='failed').length; unfinished=units.filter(u=>u.result==='unfinished').length;
      retries=events.filter(e=>e?.type==='turn.retried').length;
      compactions=events.filter(e=>e?.type==='context_compacted'||e?.item?.type==='context_compaction').length;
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
  const total={},knownSubtotal={};
  for (const field of fields) {
    const ns=rows.map(r=>r[field]);
    total[field]=aggregationKnown && scopeMatches?sum(ns):null;
    knownSubtotal[field]=aggregationKnown?sum(ns.filter(n=>n!==null)):null;
  }
  const tokens=rows.length?{input:total.input,cached:total.cached,output:total.output}:null;
  return {usage,tokens,accounting:{scope,expectedUnits,loggedUnits:rows.length, unitsWithUsage:rows.filter(r=>fields.some(f=>r[f]!==null)).length,
    observedParticipants,byParticipant,expectedProviderCalls:null,expectedTurns,expectedParticipants,scopeMatches,aggregationKnown,failed,unfinished,observedRetries:retries,observedCompactions:compactions,
    knownSubtotal, complete: total, completeRunCost:null}};
}
