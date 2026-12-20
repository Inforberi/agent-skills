// Optional routing metadata. Never open profile bodies, contact providers or infer permission here.
import { readFileSync } from 'node:fs';

const source = new URL('../assets/domain-profiles.json', import.meta.url);
const pattern = s => new RegExp('(?<![\\p{L}\\p{N}_])(?:' + s + ')', 'iu');
let profiles;
export function domainProfiles() {
  if (profiles) return profiles;
  const data = JSON.parse(readFileSync(source, 'utf8'));
  if (data.version !== 1) throw new Error('Unsupported domain-profiles version');
  profiles = data.groups.flatMap(({ intent, owner, profiles: rows }) => rows.map(({ id, label, action, topic }) =>
    ({ id, label, intent, owner, path: 'skills/' + owner + '/references/' + id + '.md',
      action: pattern(action), topic: pattern(topic) })));
  return profiles;
}

export function domainProfile(clause, intent) {
  // Neutral translation/definition and quoted instructions are content, not tasks.
  // Choose only one matching guide for this step; changing the task calls for rerouting.
  const text = clause.replace(/«[^»]*»|“[^”]*”|"[^"]*"|\x60[^\x60]*\x60/gu, ' ');
  if (/^(?:(?:please|пожалуйста)\s+)?(?:translate|переведи|перевод слова|что значит|что означает|что такое|define|explain the term|объясни термин)(?:\s|$)/iu.test(text)) return null;
  let best = null, at = Infinity;
  for (const row of domainProfiles()) {
    if (intent && row.intent !== intent) continue;
    const topic = row.topic.exec(text);
    if (topic && topic.index < at && row.action.test(text)) { best = row; at = topic.index; }
  }
  return best;
}

const repoURL = /https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+/iu;
const toolkitURL = /https?:\/\/(?:www\.)?github\.com\/inforberi\/agent-skills(?:[/?#)\]\s]|$)/iu;
const toolkitName = /(?:agent[- ]skills|этот набор (?:правил|навыков)|this toolkit)/iu;
const url = /https?:\/\/[^\s)<>\]]+/giu;
const vague = /^(?:(?:please|пожалуйста|просто|вот)\s+)*(?:(?:изучи(?:ть)?|ознакомься|посмотри|глянь|look(?:\s+(?:at|through))?|take a look(?: at)?|study|explore|read|check out)(?:\s+(?:с|at|the|этой|этим|этот|эту|вот))?\s*)?(?:(?:эт[оу]|this|it|ссылк[ауой]+|репозиторий|репозиторием|проект|репо|repository|repo|link|toolkit|agent-skills)\s*)*$/iu;
const repoReview = /^(?:(?:please|пожалуйста)\s+)?(?:код[- ]ревью|(?:сделай|проведи) (?:ревью|аудит)|(?:ревью|аудит)(?:\s|$)|(?:проанализируй|проверь|оцени) (?:этот |качество )?(?:репозитор|код|архитектур)|(?:code|pr|repository) review|(?:review|audit|analy[sz]e) (?:this|the)?\s*(?:repository|repo\b|codebase|code\b|architecture)|(?:review|audit|проанализируй)(?:\s+(?:it|this|это))?(?:$|[.,:]|\s+(?:и найди проблемы|and (?:find|identify) issues))|(?:изучи|разбери|examine|explore)\b.{0,60}(?:как устроен|архитектур|how (?:it|the .{0,30}) works)|(?:изучи|разбери) .{0,75}(?:как устроен|о качестве кода|архитектур))/iu;
const toolkitObject = /^(?:(?:please|пожалуйста|как|how (?:to|do i))\s+)?(?:install|set up|установи(?:ть)?|настро(?:й|ить)|подключи(?:ть)?)(?:\s+(?:this|it|this toolkit|the toolkit|the skills|these skills|этот набор|его|этот репозиторий|навыки|скиллы|agent[- ]skills))?(?=\s+(?:in|for|to|в|для|на|под)\s|\s+(?:к проекту|по инструкции)(?:\s|$)|\s*$)/iu;
export function routeEntry(raw) {
  const hasURL = /https?:\/\//iu.test(raw);
  // A URL or its slug is a pointer, not evidence that the user wants code, travel or a purchase.
  const markdownLink = /\[([^\[\]\n]*)\]\(https?:\/\/[^\s)]+\)/giu;
  const clean = t => t.replace(url, ' ').replace(/^[\s:;,()[\]<>.!?—–-]+|[\s:;,()[\]<>.!?—–-]+$/gu, '').trim();
  const outsideLinks = clean(raw.replace(markdownLink, ' '));
  // Leading link labels identify supplied material. Preserve an inline object like
  // "review [the contract](...)" but not the word "code" in an unrelated link title.
  const text = clean(raw.replace(/^\s*\[[^\[\]\n]*\]\(https?:\/\/[^\s)]+\)/iu, ' ').replace(markdownLink, '$1'));
  const remoteRepo = repoURL.test(raw);
  const repo = remoteRepo || /(?:репозитори[йя]|repository|codebase)/iu.test(text);
  const toolkit = toolkitURL.test(raw) || toolkitName.test(text);
  const needsClarification = hasURL ? !outsideLinks || vague.test(outsideLinks) : Boolean(text && vague.test(text));
  const ru = /[а-яё]/iu.test(raw);
  const question = repo || toolkit
    ? (ru ? 'Что нужно: разобрать репозиторий, применить его к задаче или установить?' : 'Should I review the repository, use it for a task, or install it?')
    : (ru ? 'Какой результат нужен от изучения материала?' : 'What result do you want from this material?');
  const firstStep = text.split(/(?<![\p{L}\p{N}_])(?:затем|потом|после этого|and then|then)\s+/iu, 1)[0].trim();
  const review = repo && repoReview.test(firstStep);
  return { text, firstStep, remoteReview: review && remoteRepo, needsClarification: Boolean(needsClarification), question, review,
    setup: toolkit && toolkitObject.test(firstStep) };
}
