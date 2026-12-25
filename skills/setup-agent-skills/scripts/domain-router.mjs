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

// A priced subject is not a request for market research, nor is editing an
// agreement a legal opinion. Test an action plus its evidence/output together.
export function explicitOperation(first, positive, full) {
  // Compare authoritative sources and cite discrepancies vs transform a data file.
  const verify = /^(?:сверь|сравни|проверь|сопоставь|verify|compare|check|cross[- ]check)(?:\s|$)/iu;
  const primarySource = /(?:официальн|первоисточник|инструкци[а-яё]* (?:изготовител|производител)|official|primary sources?|manufacturer.s (?:manual|specification))/iu;
  const citations = /(?:(?:приведи|дай|укажи|приложи).{0,25}ссылк|cite |citations?\b|(?:give|provide|include) .{0,20}(?:links?|sources?))/iu;
  if (verify.test(first) && primarySource.test(first) && citations.test(positive))
    return { intent: 'research', operation: 'verify', output: 'sourced_answer', reason: 'cited_source_check' };

  const nominalDraft = /^(?:(?:мне|нам) )?нужен (?:короткий |первый )?(?:черновик|проект|текст) (письма|сообщения|отч[её]та|статьи|коммерческого предложения)(?![а-яё])/iu.exec(first);
  if (nominalDraft) {
    const id = /отч[её]та/iu.test(nominalDraft[1]) ? 'report' : /статьи/iu.test(nominalDraft[1]) ? 'article' : 'business';
    return { intent: 'writing', id, operation: 'draft', output: 'text', reason: 'requested_draft' };
  }

  const compare = /^(?:сравни|рассчитай|посчитай|что (?:выгоднее|дешевле)|compare|calculate|which is cheaper)(?:\s|[?:])/iu;
  const price = /(?:цен[а-яё]*|стоимост|дешевле|выгоднее|предложени|prices?\b|costs?\b|cheaper|offers?\b)/iu;
  const quote = /(?:[₽€$£]\s*)?\d+(?:[.,]\d+)?\s*(?:руб[.а-яё]*|[₽€$£]|USD|EUR)?\s*(?:за|по|for|per|\/)\s*(?:\d+|кг|шт|kg\b|lb\b|unit\b)/giu;
  const market = /(?:актуальн|сегодня|сейчас|поищи|в наличии|у продавц|в магазин|проверь цену|интернет|\b(?:current|today|retailers?|in stock|online|look up|verify prices?)\b)/iu;
  if (compare.test(first) && price.test(first) && !market.test(positive) && [...positive.matchAll(quote)].length >= 2)
    return { intent: 'direct', operation: 'calculate', output: 'price_comparison', reason: 'supplied_unit_values' };

  const wording = /^(?:вычитай|переформулируй|proofread|rephrase)(?:\s|$)|^(?:поправь|исправь|проверь|проведи|найди|fix|correct|check|find|review) .{0,55}(?:опечатк|грамматик|орфографи|стилистик|punctuation|grammar|typos?|wording)/
    .test(first.toLowerCase());
  const findErrors = /^(?:найди|проверь|find|check) .{0,35}(?:ошибк|ошибочн|errors?|mistakes?)/iu.test(first);
  const rewrite = /(?:переформулируй|перепиши|rephrase|rewrite)/iu.test(positive);
  const prose = /(?:текст|абзац|письм|договор|предложени|wording|paragraph|contract|agreement|letter|text)/iu.test(positive);
  const noOpinion = /(?:не (?:оценивай|проверяй|анализируй)|(?:do not|don't) (?:assess|check|review)) .{0,15}(?:юридич|правов|legal)/iu.test(full);
  if (prose && (wording || (findErrors && rewrite && (noOpinion || /текст|wording|text/iu.test(first))))) {
    if (/\.(?:docx?|odt|pdf)(?![\p{L}\p{N}])/iu.test(positive))
      return { intent: 'document', operation: 'edit', output: 'revised_document', reason: 'document_edit' };
    return { intent: 'writing', id: 'editing', operation: 'edit', output: 'revised_text', reason: 'editorial_operation' };
  }
  return null;
}

const repoURL = /https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+/iu;
const toolkitURL = /https?:\/\/(?:www\.)?github\.com\/inforberi\/agent-skills(?:[/?#)\]\s]|$)/iu;
const toolkitName = /(?:agent[- ]skills|этот набор (?:правил|навыков)|this toolkit)/iu;
const url = /https?:\/\/[^\s)<>\]]+/giu;
const vague = /^(?:(?:please|пожалуйста|просто|вот)\s+)*(?:(?:изучи(?:ть)?|ознакомься|посмотри|глянь|look(?:\s+(?:at|through))?|take a look(?: at)?|study|explore|read|check out)(?:\s+(?:с|at|the|этой|этим|этот|эту|вот))?\s*)?(?:(?:эт[оу]|this|it|ссылк[ауой]+|репозиторий|репозиторием|проект|репо|repository|repo|link|toolkit|agent-skills)\s*)*$/iu;
// A review is an action on code or changes, not the word "review" in a subject.
const reviewVerb = /^(?:(?:сделай|проведи|выполни) (?:код[- ]?)?(?:ревью|аудит)|(?:проанализируй|проверь|оцени|прожарь|посмотри|разбери|аудит|ревью|код[- ]ревью)|(?:do (?:a |an? )?)?(?:code review|repository review|pr review|review|audit|inspect|look over|check|verify|analy[sz]e|roast))(?=$|[\s:.,])/iu;
const changeObject = /^(?:(?:the|a|an|this|my|our|these|only|pending|open|current|proposed|staged|latest|последн[а-яё]*|эт[а-яё]*|мо[а-яё]*|текущ[а-яё]*)\s+)*(?:changes?\b|patch\b|diff\b|pull request\b|pr\b|изменени[а-яё]*|правк[а-яё]*|патч[а-яё]*|дифф[а-яё]*|пул[- ]?реквест[а-яё]*)/iu;
const repoObject = /^(?:(?:the|this|our|entire|whole|качество|весь|этот|этого|всего|текущий|наш)\s+)*(?:monorepo|repository|repo\b|codebase|project\b|architecture|source code|репозитор|репо(?:\s|$)|проект|архитектур)/iu;
const sourceObject = /^(?:the |this |этот )?(?:код(?:а|е)?(?![а-я])|code\b)/iu;
function reviewScope(text, remote) {
  // A scoped preamble identifies the source. Still require an actual review
  // instruction after it ("we're checking a repo" alone is not consent).
  const preamble = /^(?:проверяем|область проверки|контекст|scope|context) .{0,35}(?:репозитори[а-яё]*|monorepo|repository|codebase)[^;:]{0,70}[:;]\s*/iu.exec(text);
  if (preamble) text = text.slice(preamble[0].length);
  const match = reviewVerb.exec(text);
  if (!match) return remote && /^(?:изучи|разбери|examine|explore).{0,100}(?:как устроен|архитектур|о качестве кода|how .{1,40}works)/iu.test(text) ? 'repository' : null;
  const object = text.slice(match[0].length).trimStart();
  // A diagnostic question can put the tested behaviour before the patch/PR.
  // Never treat negated requests ("do not review") or arbitrary changed nouns as code.
  if (/^(?:проверь|оцени|check|verify)(?=[\s,])/iu.test(text)) {
    if (/^,?\s*(?:(?:не )?(?:меняет|ломает|нарушает|затрагивает) ли (?:этот |этот новый |предложенный )?(?:patch|diff|патч|pr(?:\b|$)|коммит)|(?:if|whether) (?:this |the |our )?(?:patch|diff|commit|pr|pull request)\b)/iu.test(object)) return 'changes';
  }
  const changed = changeObject.exec(object);
  const objectKind = changed && object.slice(changed[0].length).trimStart();
  if (changed && /^(?:(?:to|in|of|the|our|a|an|в|к|этом|новом) )*(?:contracts?|agreements?|laws?|regulations?|policy|prices?|налог|тариф|договор|закон|цен[аеыу])/iu.test(objectKind)) return null;
  if (changed || /^(?:pr review|код[- ]ревью|code review)/iu.test(text)) return 'changes';
  if (repoObject.test(object) || (remote && /^(?:$|[.,:]|(?:it|this|это)(?:$|[.,:])|и найди проблемы|and (?:find|identify) issues)/iu.test(object))) return 'repository';
  return sourceObject.test(object) ? 'changes' : null;
}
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
  const requestScope = reviewScope(firstStep, remoteRepo);
  const scope = requestScope && /https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|compare\/[^\s)]+)/iu.test(raw) ? 'changes' : requestScope;
  const review = Boolean(scope);
  return { text, firstStep, scope, remoteRepo, remoteReview: review && remoteRepo, needsClarification: Boolean(needsClarification), question, review,
    setup: toolkit && toolkitObject.test(firstStep) };
}
