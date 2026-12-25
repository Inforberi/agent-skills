import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readAgentJson } from './worktree.mjs';

const clientsPath = new URL('../assets/clients.json', import.meta.url);
const validTiers = ['orchestrator', 'executor', 'scout', 'reviewer'];

function loadRegistry() {
  const data = JSON.parse(readFileSync(clientsPath, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.clients)) {
    throw new Error('Invalid clients.json format');
  }
  return new Map(data.clients.map(client => [client.id, client]));
}

function projectRoot(startDir) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: startDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).replace(/\r?\n$/, '');
  } catch {
    return resolve(startDir);
  }
}

function atomicWriteJson(directory, filename, data) {
  try {
    mkdirSync(directory, { recursive: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (!lstatSync(directory).isDirectory()) throw new Error('.agent must be a regular directory');
  const draft = mkdtempSync(join(directory, '.client-'));
  const tempFile = join(draft, filename);
  try {
    writeFileSync(tempFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tempFile, join(directory, filename));
  } finally {
    try { unlinkSync(tempFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(draft);
  }
}

function parseModelsOption(raw, option) {
  const overrides = {};
  if (!raw) return overrides;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0 || eq === trimmed.length - 1) {
      throw new Error(`Invalid --${option} entry "${trimmed}"; expected tier=model`);
    }
    const tier = trimmed.slice(0, eq).trim();
    const model = trimmed.slice(eq + 1).trim();
    if (!validTiers.includes(tier)) {
      throw new Error(`Unknown tier "${tier}"; expected one of ${validTiers.join(', ')}`);
    }
    if (!model || model.length > 128 || /[\x00-\x1f\x7f]/.test(model)) throw new Error(`Invalid ${option} value for tier "${tier}"`);
    overrides[tier] = model;
  }
  return overrides;
}

function detectClient(registry, root, explicitId) {
  const requested = explicitId || process.env.AGENT_SKILLS_CLIENT;
  const projectClients = [];
  for (const client of registry.values()) {
    if (client.projectMarkers?.some(marker => existsSync(join(root, marker)))) {
      projectClients.push(client.id);
    }
  }

  if (requested) {
    if (!registry.has(requested)) {
      throw new Error(`Unknown client "${requested}". Known: ${[...registry.keys()].join(', ')}`);
    }
    return {
      selected: registry.get(requested),
      confidence: 'explicit',
      reason: explicitId ? '--client flag' : 'AGENT_SKILLS_CLIENT env',
      envMatches: [requested],
      projectClients,
    };
  }

  const envMatches = [];
  for (const client of registry.values()) {
    if (client.envSignals?.some(name => Boolean(process.env[name]))) {
      envMatches.push(client.id);
    }
  }
  if (envMatches.length === 1) {
    return {
      selected: registry.get(envMatches[0]),
      confidence: 'high',
      reason: 'environment signal',
      envMatches,
      projectClients,
    };
  }
  if (envMatches.length > 1) {
    return {
      selected: registry.get('generic'),
      confidence: 'low',
      reason: `ambiguous environment (${envMatches.join(', ')}); pass --client to confirm`,
      envMatches,
      projectClients,
    };
  }

  if (projectClients.length === 1) {
    return {
      selected: registry.get(projectClients[0]),
      confidence: 'medium',
      reason: 'project marker',
      envMatches,
      projectClients,
    };
  }

  const fallbackId = 'generic';
  return {
    selected: registry.get(fallbackId),
    confidence: 'low',
    reason: projectClients.length > 1
      ? `multiple project markers (${projectClients.join(', ')}); pass --client to confirm`
      : 'no client signal found; using generic profile',
    envMatches,
    projectClients,
  };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      client: { type: 'string' },
      models: { type: 'string' },
      efforts: { type: 'string' },
      write: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });

  const registry = loadRegistry();
  const root = projectRoot(positionals[0] ? resolve(positionals[0]) : process.cwd());
  const { selected, confidence, reason, envMatches, projectClients } = detectClient(registry, root, values.client);
  const modelOverrides = parseModelsOption(values.models,'models');
  const effortOverrides = parseModelsOption(values.efforts,'efforts');
  if ((!selected.subagents?.supported || !selected.subagents?.modelSelection) && (values.models || values.efforts))
    throw new Error('Unsupported: this client has no selectable native worker profile; no substitution');

  const clientInfo = {
    version: 1,
    client: selected.id,
    name: selected.name,
    confidence,
    reason,
    instructionsFile: selected.instructionsFile,
    sharedInstructionsFile: selected.sharedInstructionsFile ?? 'AGENTS.md',
    importMode: selected.importMode,
    skillsDir: selected.skillsDir,
    sharedSkillsDir: selected.sharedSkillsDir ?? '.agents/skills',
    skillsCliAgent: selected.skillsCliAgent ?? null,
    subagents: selected.subagents,
    hooks: selected.hooks,
    envMatches,
    projectClients,
  };

  const defaultModel = selected.subagents?.modelSelection ? 'inherit' : 'current';
  const modelsPath = join(root, '.agent', 'models.json');
  const saved = readAgentJson(root,'models.json',64 * 1024);
  if (values.write && lstatSync(modelsPath,{throwIfNoEntry:false}) && ![1,2].includes(saved?.version))
    throw new Error('Existing models.json is unreadable or has unknown schema; refusing overwrite');
  const profiles = saved?.version === 2 ? {...saved.profiles} :
    (saved?.version === 1 && registry.has(saved.client) ? {[saved.client]:{tiers:saved.tiers}} : {});
  // Legacy generic/fixed snapshots could contain tiers copied from a different client.
  const prior = selected.subagents?.supported && selected.subagents?.modelSelection ? profiles[selected.id] : null;
  const makeRoles = (old,overrides,fallback) => Object.fromEntries(validTiers.map(role =>
    [role, overrides[role] ?? (typeof old?.[role] === 'string' && old[role].length <= 128 ? old[role] : fallback)]));
  const tiers = makeRoles(prior?.tiers,modelOverrides,defaultModel);
  const efforts = makeRoles(prior?.efforts,effortOverrides,null);
  profiles[selected.id] = {tiers,efforts};
  const modelsInfo = {version:2,client:selected.id,tiers,efforts,profiles};
  if (values.write) {
    const agentDir = join(root, '.agent');
    atomicWriteJson(agentDir, 'client.json', clientInfo);
    atomicWriteJson(agentDir, 'models.json', modelsInfo);
  }
  const modelsWarning = selected.subagents?.modelSelection && [tiers.executor,tiers.scout].includes('inherit')
    ? 'inherit is a preference, not evidence of availability, launch or cost' : null;
  const delegation = { availability:selected.subagents?.supported ? 'unverified' : 'unsupported',
    requested:{ models:tiers, efforts }, launch:'not_attempted', observedModel:null, observedEffort:null };
  const output = { ...clientInfo, models:tiers, efforts, modelsWarning, delegation };
  if (values.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    const caps = [
      selected.subagents?.supported ? 'subagents' : 'single-agent',
      selected.subagents?.modelSelection ? 'model-tiers' : 'fixed-model',
      selected.hooks?.supported ? 'hooks' : 'no-hooks',
    ].join(', ');
    console.log(
      `Клиент: ${selected.id} (${confidence}, ${reason})\n` +
      `Инструкции: ${selected.instructionsFile} | Скиллы: ${selected.skillsDir}\n` +
      `Возможности: ${caps}\n` +
      `Запрошенные модели (не подтверждены): orchestrator=${tiers.orchestrator}, executor=${tiers.executor}, scout=${tiers.scout}` +
      (modelsWarning ? `\nПредупреждение: ${modelsWarning}` : '')
    );
  }
}

try {
  main();
} catch (error) {
  console.error(`detect-client: ${error.message}`);
  process.exitCode = 1;
}
