// Treat originality as a modifier of the requested deliverable, not a domain.
// In particular, "original" may describe source material and "unique" data.
const modifier = /^(?:original|unique|unusual|unconventional|non[- ]standard|distinctive|оригинальн[а-яё]*|уникальн[а-яё]*|необычн[а-яё]*|нестандартн[а-яё]*|небанальн[а-яё]*)\s+/iu;
// A creation verb plus a novelty modifier needn't name one of a fixed list of
// domains (recipes, lessons, products …). Exclude literal data operations.
const literal = /^(?:(?:[\p{L}\p{N}_-]+|\d+)\s+){0,3}(?:identifiers?|ids?|uuids?|keys?|indexes|indices|index|constraint|hash(?:es)?|tokens?|passwords?|lists?|arrays?|filenames?|slugs?|strings?|values?|elements?|items?|numbers?|codes?|combinations?|permutations?|rows?|columns?|records?|entries|entry|bytes?|copy|duplicates?|идентификатор[а-яё]*|ключ[а-яё]*|индекс[а-яё]*|ограничени[а-яё]*|х[эе]ш[а-яё]*|токен[а-яё]*|парол[а-яё]*|массив[а-яё]*|спис(?:ок|к[а-яё]*)|значени[а-яё]*|элемент[а-яё]*|числ[а-яё]*|строк[а-яё]*|комбинаци[а-яё]*|перестанов[а-яё]*|столб[а-яё]*|запис[ьи][а-яё]*|код(?:ы|а|ов)?|копи[яиюй]|исходник[а-яё]*)(?![\p{L}\p{N}_-])/iu;
const qualifier = /^(?:(?:коротк[а-яё]*|вступительн[а-яё]*|визуальн[а-яё]*|short|opening|visual)\s+){0,3}/iu;
const create = /^(?:(?:please|пожалуйста)\s+)?(?:придумай|предложи|сделай|создай|напиши|перепиши|составь|подготовь|нарисуй|сгенерируй|спроектируй|сверстай|разработай|хочу|i want|we need|нуж(?:на|но|ен|ны)|suggest|propose|invent|write|rewrite|draft|design|draw|create|generate|build|develop|make|give me|come up with)\s+(?:(?:мне|нам|одну|один|одно|для меня|действительно|по-настоящему|an?|the|me|some|one|truly|really)\s+)*/iu;
const brainstorm = /^(?:(?:please|пожалуйста)\s+)?(?:brainstorm(?:ing)?\b|(?:придумай|предложи|накидай|come up with|invent)\s+(?:(?:мне|нам|a|an|some|one|new|нов[а-яё]*|бизнес|business)[- ])*(?:иде[юяий]|ideas?)(?![\p{L}\p{N}_-]))/iu;
const direction = /^(?:(?:сделай|реши|предложи|хочу|нужно)\s+(?:это\s+)?(?:оригинально|необычно|нестандартно|уникально|не по шаблону|не как у всех)|(?:make (?:it|this)|do (?:it|this))\s+(?:unique|original|unusual|unconventional|distinctive)|не как у всех)(?![\p{L}\p{N}_-])/iu;

// Mask quoted data at the same offsets; do not strip a word from a supplied
// title, an example prompt, a backtick identifier or somebody else's sentence.
export function originalityRequest(firstStep) {
  const clean = firstStep.replace(/`[^`]*`|"[^"]*"|«[^»]*»|“[^”]*”/gu, s => ' '.repeat(s.length));
  const opening = clean.trimStart();
  if (/^(?:(?:please|пожалуйста)\s+)?(?:translate|переведи|define|what is|что значит|что такое|объясни термин)(?:\s|$)/iu.test(opening)) return null;
  const clauses = clean.split(/[,;!?.\n]+/u);
  const first = clauses[0].trimStart();
  const head = create.exec(first);
  const adj = head && modifier.exec(first.slice(head[0].length));
  const offset = clean.indexOf(first) + (head?.[0].length ?? 0);
  // Only an adjective attached to the requested artifact counts. "Write a
  // report ABOUT unique ideas" and "create a unique index" keep their routes.
  if (adj) {
    const object = first.slice(head[0].length + adj[0].length);
    const skip = qualifier.exec(object)[0].length;
    const nounPhrase = object.split(/\s+(?:about|for|on|with|для|про|об?|с|на)\s+/iu, 1)[0];
    if (/^[\p{L}\p{N}]/u.test(object) && !literal.test(nounPhrase)) {
      return firstStep.slice(0, offset) + firstStep.slice(offset + adj[0].length + skip);
    }
  }
  const style = /^(?:необычн[а-яё]*|оригинальн[а-яё]*|нестандартн[а-яё]*|unique|unusual|distinctive)\s+(?:композици[яю]|ракурс|подач[ау]|стиль|composition|perspective|style)$/iu;
  const literalTarget = /^(?:(?:add|fix|make|change|set|создай|добавь|исправь|сделай|измени)\s+)(?:an? |the )?/iu.exec(first);
  if (literalTarget && literal.test(first.slice(literalTarget[0].length))) return null;
  if (clauses.some(clause => direction.test(clause.trim()) || (head && style.test(clause.trim()))) || brainstorm.test(first)) return firstStep;
  if (head && (/(?:не как у всех|не по шаблону)[.!?\s]*$/iu.test(first)
    || /^(?:что-(?:нибудь|то)|something)\s+(?:необычн[а-яё]*|нестандартн[а-яё]*|оригинальн[а-яё]*|unusual|original|unique)(?![\p{L}\p{N}_])/iu.test(first.slice(head[0].length)))) return firstStep;
  if (/^(?:найди|find)\s+(?:an?\s+)?(?:unique|original|оригинальн[а-яё]*|уникальн[а-яё]*)\s+(?:иде[юяий]|ideas?)(?![\p{L}\p{N}_-])/iu.test(first)) return firstStep;
  return null;
}
