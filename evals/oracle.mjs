// A process that could not start or finish did not judge an artifact.
export function processPassed(result) {
  if (result.error) throw result.error;
  if (result.signal || result.status === null) throw Error('oracle interrupted: ' + (result.signal ?? 'no status'));
  return result.status === 0;
}
export function tapPassed(result, expected) {
  if (!processPassed(result)) return false;
  const passes = result.stdout.match(/^# pass (\d+)$/m);
  return Boolean(passes && Number(passes[1]) === expected && expected > 0);
}
export function outcome(status, reason = null) {
  return { status, accepted: status === 'pass' ? true : status === 'fail' ? false : null, reason };
}
