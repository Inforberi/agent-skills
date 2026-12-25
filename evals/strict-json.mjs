// JSON.parse normally discards duplicate names. A contradictory hidden field must not pass.
export function artifactJSON(text) {
  if (text.length > 65536) throw SyntaxError('answer exceeds fixture bound');
  const doc = JSON.parse(text), stack = [];
  for (const token of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"\s*:?|[{}]/g)) {
    const t=token[0];
    if (t==='{') stack.push(new Set());
    else if (t==='}') stack.pop();
    else if (t.endsWith(':')) {
      const key=JSON.parse(t.slice(0,-1)),keys=stack.at(-1);
      if (keys.has(key)) throw SyntaxError('duplicate key');
      keys.add(key);
    }
  }
  return doc;
}
