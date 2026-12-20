// Keep provider telemetry intact: cache/read/write and reasoning buckets differ by CLI.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const sum = values => values.length && values.every(value => counter(value) !== null)
  ? counter(values.reduce((a, b) => a + b, 0)) : null;
const empty = () => ({ usage: null, tokens: null });

function providerUsage(client, stdout) {
  if (!stdout) return empty();
  if (client === 'codex') {
    const turns = stdout.split('\n').map(parse).filter(event => event?.type === 'turn.completed');
    const usages = turns.map(event => record(event.usage) ? event.usage : null);
    if (!usages.some(Boolean)) return empty();
    const [input, cached, output] = ['input_tokens', 'cached_input_tokens', 'output_tokens']
      .map(key => sum(usages.map(usage => usage?.[key])));
    return { usage: usages.length === 1 ? usages[0] : { turns: usages }, tokens: { input, cached, output } };
  }
  if (client === 'gemini') {
    const stats = parse(stdout)?.stats;
    if (!record(stats)) return empty();
    const models = record(stats.models) ? Object.values(stats.models) : [];
    // Gemini's prompt includes the cache; account for candidate and thought token counts separately.
    const input = sum(models.map(model => model?.tokens?.prompt));
    const cached = sum(models.map(model => model?.tokens?.cached));
    const output = sum(models.map(model => sum([model?.tokens?.candidates, model?.tokens?.thoughts])));
    return { usage: stats, tokens: { input, cached, output } };
  }
  if (client === 'claude') {
    const usage = parse(stdout)?.usage;
    if (!record(usage)) return empty();
    const cached = counter(usage.cache_read_input_tokens);
    const input = sum([usage.input_tokens, cached, usage.cache_creation_input_tokens]);
    return { usage, tokens: { input, cached, output: counter(usage.output_tokens) } };
  }
  return empty();
}

export function readUsage(client, stdout, customTemplate = false) {
  const parsed = providerUsage(client, stdout);
  if (parsed.usage !== null || !stdout || (client !== 'generic' && !customTemplate)) return parsed;
  // Custom templates can emit their own summary regardless of the named client.
  const doc = parse(stdout);
  const usage = doc?.usage ?? stdout.split('\n').map(parse).findLast(event => record(event?.usage))?.usage;
  return record(usage) ? { usage, tokens: null } : empty();
}
