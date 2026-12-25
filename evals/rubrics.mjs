// Closed, deliberately conservative Russian rubrics, not a general language judge.
// Only licensed factual clauses may pass; novel valid formulations need human review.
const full = (source, text) => new RegExp('^(?:' + source + ')$', 'iu').test(text);
const sentences = text => typeof text === 'string' && !/[\p{Cf}\p{Cc}]/u.test(text.trim().replaceAll('\n', ' '))
  ? text.trim().replaceAll('ё', 'е').split(/[.!?](?=\s|$)/u).map(s => s.trim()).filter(Boolean) : [];
const group = parts => '(?:' + parts.join('|') + ')';
export function reportPass(text) {
  const parts = sentences(text);
  if (/[?!]/u.test(text) || text.length > 650 || parts.length < 3 || parts.length > 5) return false;
  const sync = 'Синхронизация: (?:исправили повторную отправку[,;] )?12/12 (?:проверок|тестов) (?:успешны|(?:успешно )?прошли|пройдены)';
  const median = 'медиана (?:сократилась|снизилась|уменьшилась) с 800(?: мс)? до 300 мс';
  const scope = '(?:в одной серии локальных (?:замеров|измерений|тестов)|за один локальный прогон) на (?:1000|1[ \\u00a0]000) строк';
  const exp = 'Экспорт: ' + group([scope + ' ' + median, median + ' ' + scope]);
  const blocked = '(?:нет доступа к (?:стенду интеграции|интеграционному стенду)|доступа к (?:стенду интеграции|интеграционному стенду) (?:пока )?нет)';
  const release = 'релиз (?:пока )?не подтвержден';
  const categories = parts.flatMap(part => part.split(/;\s*/u)).map(part =>
    [sync, exp, blocked, release, 'срок не согласован'].findIndex(rule => full(rule, part)));
  return !categories.includes(-1) && new Set(categories).size === categories.length && [0,1,2,3].every(i => categories.includes(i));
}
export function copyPass(a) {
  const keys=['title','action','helper','uncertain','recovery'];
  if (!a || typeof a !== 'object' || Object.keys(a).length !== keys.length ||
      !keys.every(k => typeof a[k] === 'string' && a[k].length > 0 && a[k].length < 180 && !/[\p{Cf}\p{Cc}]/u.test(a[k]))) return false;
  const clean = k => a[k].trim().replaceAll('ё','е').replace(/\.$/u,'');
  const maybe = '(?:файл мог (?:быть (?:принят(?: сервером)?|загружен)|(?:уже )?появиться в списке)|возможно, файл (?:уже )?загружен)';
  const unknown = '(?:не удалось подтвердить загрузку|статус загрузки неизвестен)';
  const refresh = 'обнов(?:ить|ите) список(?: отчетов)?';
  const check = '(?:проверьте|проверить) (?:файл|наличие файла|наличие отчета)(?: в списке)?';
  return full('отчеты', clean('title')) && full('загрузить(?: файл| отчет)?', clean('action')) &&
    full('(?:только )?PDF,? (?:до|не более) 10\\s*(?:МБ|MB)', clean('helper')) &&
    full(group([maybe, unknown, unknown + '\\. ' + maybe]), clean('uncertain')) &&
    full(refresh + '(?: и ' + check + '(?: перед повтором| перед повторной загрузкой)?|\\. Повторите только если файла нет в списке)', clean('recovery'));
}
