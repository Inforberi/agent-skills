import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const length = /^-?(?:\d*\.\d+|\d+)(?:px|rem|em|ch|vw|vh|dvh|%)$/i;
const styles = /\.(?:css|scss|less)$/i;
const templates = /\.(?:jsx?|tsx?|html|vue|svelte)$/i;
const ignored = /(^|\/)(?:\.[^/]+|node_modules|vendor|dist|build|coverage)(\/|$)/;
const color = /#[0-9a-f]{3,8}(?![\w-])|\b(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color|color-mix)\(/i;
const namedColor = /^(?:aqua|black|blue|fuchsia|gray|green|lime|maroon|navy|olive|orange|purple|rebeccapurple|red|silver|teal|white|yellow)$/i;
const emoji = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|[0-9#*]\uFE0F?\u20E3/u;
const filler = /\blorem(?: ipsum)?\b|\bjohn doe\b/i;
const claim = /(?<![\w\d])(?:99[.,]9\s*%|10\s*[xх×](?![\p{L}\p{N}]))/giu;
const variable = /var\(\s*--[\w-]+(?:\s*,\s*var\([^;{}]+\))?\s*\)/g;
const radiusToken = /^--radius(?:-[\w-]+)?$/;
const spacing = /^(?:margin|padding|gap|(?:row|column)-gap)(?:-|$)/;
const tailwindFontSizes = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36, '5xl': 48, '6xl': 60, '7xl': 72, '8xl': 96, '9xl': 128 };
const tailwindColors = new Set(
  'white black slate gray zinc neutral stone red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose'.split(' '),
);
const effects = new Set(['gradient', 'blur', 'large-shadow', 'radius']);

function strip(source, pattern) {
  return source.replace(pattern, match => match.replace(/[^\n]/g, ' '));
}

function contract(file) {
  const contents = readFileSync(file, 'utf8');
  const json = contents.match(/^```json[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/m);
  if (!json) throw new Error(`${file}: expected a fenced JSON design contract`);
  const value = JSON.parse(json[1]);
  const validList = (list, test) => Array.isArray(list) && list.length > 0 && list.every(item => typeof item === 'string' && test(item));
  if (!value || !validList(value.fonts, font => font.trim() && !font.includes(','))
      || !validList(value.fontSizes, size => length.test(size) && Number.parseFloat(size) > 0)
      || !validList(value.spacing, size => size === '0' || (length.test(size) && Number.parseFloat(size) >= 0))
      || typeof value.radius !== 'string' || (value.radius !== '0' && !(length.test(value.radius) && Number.parseFloat(value.radius) > 0))) {
    throw new Error(`${file}: define fonts, spacing, fontSizes and one radius`);
  }
  const claims = value.claims ?? {};
  if (typeof claims !== 'object' || Array.isArray(claims) ||
      Object.values(claims).some(url => typeof url !== 'string' || !/^https:\/\/[^/\s]+(?:\/|$)/i.test(url))) {
    throw new Error(`${file}: claims must map visible wording to HTTPS sources`);
  }
  const allowedEffects = value.allowedEffects ?? [];
  if (!Array.isArray(allowedEffects) || allowedEffects.some(entry => !entry
      || typeof entry.file !== 'string' || !/^[\w./ -]+$/.test(entry.file)
      || entry.file.startsWith('/') || entry.file.split('/').includes('..')
      || !effects.has(entry.effect) || typeof entry.reason !== 'string' || !entry.reason.trim())) {
    throw new Error(`${file}: allowedEffects requires a project file, a supported effect and a reason`);
  }
  return { ...value, fonts: value.fonts.map(font => font.trim().toLowerCase()), claims, allowedEffects };
}

function projectFiles(root) {
  try {
    return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
    }).split('\0').filter(Boolean);
  } catch (error) {
    if (error.code !== 'ENOENT' && !/not a git repository/i.test(error.stderr ?? '')) throw error;
    return walk(root);
  }
}

function walk(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !ignored.test(entry.name))
    .flatMap(entry => {
      const path = prefix + entry.name;
      if (entry.isDirectory()) return walk(resolve(directory, entry.name), path + '/');
      return entry.isFile() ? [path] : [];
    });
}

function classTemplates(source) {
  const calls = /(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*|\b(cn|clsx|cva|twMerge)\s*\(/g;
  const tokens = /(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*|&&|\|\||[()?]/g;
  const literals = [];
  for (const call of source.matchAll(calls)) {
    if (!call[2]) continue;
    let depth = 1;
    let conditional = false;
    const args = [];
    tokens.lastIndex = call.index + call[0].length;
    for (let token; depth > 0 && (token = tokens.exec(source));) {
      if (token[1]) args.push({ value: token[0].slice(1, -1), at: token.index + 1 });
      if (token[0] === '(') depth++;
      if (token[0] === ')') depth--;
      if (['?', '&&', '||'].includes(token[0])) conditional = true;
    }
    if (depth !== 0) continue;
    literals.push(...args);
    if (!conditional && call[2] !== 'cva' && args.length > 1) {
      literals.push({ pair: true, value: args.map(arg => arg.value).join(' '), at: call.index });
    }
  }
  return literals;
}

function staticClassParts(text) {
  return text.replace(/\$\{([^{}]*)\}/g, (_, expr) => {
    const literals = [...expr.matchAll(/(["'])(.*?)\1/g)].map(match => match[2]);
    return ' ' + literals.join(' ') + ' ';
  });
}

function check(file, source, design, report) {
  const tokens = /(^|\/)tokens\.css$/i.test(file);
  const allow = new Set(design.allowedEffects.filter(entry => entry.file === file).map(entry => entry.effect));
  function declarations(css, offset = 0) {
    css = strip(css, /\/\*[\s\S]*?\*\//g);
    for (const match of css.matchAll(/([\w-]+)\s*:\s*([^;{}]+)(?=[;}]|$)/g)) {
      const [, rawProp, raw] = match;
      const property = rawProp.replace(/[A-Z]/g, char => '-' + char.toLowerCase());
      const value = raw.replace(/\s*!important\s*$/i, '').trim();
      const at = offset + match.index;
      const direct = value.replace(variable, '').trim();
      const parts = direct.split(/[\s/]+/).filter(Boolean);
      if (!tokens && (color.test(value.replace(/url\([^)]*\)/gi, '')) || (/color$|^(?:fill|stroke|background)$/.test(property) && parts.some(part => namedColor.test(part))))) {
        report(at, 'use a color token');
      }
      if ((!allow.has('gradient') && /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(value))
          || (!allow.has('blur') && /^(?:-webkit-)?backdrop-filter$/.test(property))) {
        report(at, 'gradient or backdrop filter');
      }
      if (property === 'font-family' || (tokens && /^--font-(?!(?:size|weight|stretch|style)(?:-|$))/.test(property))) {
        const families = direct.split(',').map(font => font.trim().replace(/^["']|["']$/g, '').toLowerCase()).filter(Boolean);
        if (families.some(font => !design.fonts.includes(font))) report(at, 'font family is outside design.md');
      }
      if (spacing.test(property) || (tokens && /^--(?:space|spacing)-/.test(property))) {
        if (parts.some(part => !['0', 'auto', 'normal', ...design.spacing].includes(property.startsWith('margin') ? part.replace(/^-/, '') : part))) {
          report(at, 'spacing is outside design.md');
        }
      }
      if (property === 'font-size' || (tokens && /^--font-size(?:-|$)/.test(property))) {
        if (parts.some(part => !design.fontSizes.includes(part))) report(at, 'font size is outside design.md');
      }
      if (!allow.has('radius') && (/^border(?:-[\w-]+)?-radius$/.test(property) || radiusToken.test(property))) {
        const refs = [...value.matchAll(/var\(\s*(--[\w-]+)/g)];
        if (parts.some(part => part !== '0' && part !== design.radius) || refs.some(ref => !radiusToken.test(ref[1]))) {
          report(at, 'radius is outside design.md');
        }
      }
    }
    for (const match of css.matchAll(/@apply\s+([^;{}]+)/g)) classes(match[1], offset + match.index);
  }

  function classes(value, at, pairOnly) {
    const names = staticClassParts(value).split(/\s+/).filter(Boolean)
      .map(name => name.replace(/^(?:(?:[\w-]+|[\w-]*\[[^\]]+\]):)+/, '').replace(/^!|!$/g, ''));
    if (!allow.has('gradient') && !value.includes('${') && names.includes('text-transparent') && names.includes('bg-clip-text')) {
      report(at, 'transparent clipped text');
    }
    if (pairOnly) return;
    for (const name of names) {
      if ((!allow.has('gradient') && /^bg-(?:gradient|linear|radial|conic)(?:-|$)/.test(name))
          || (!allow.has('blur') && /^backdrop-/.test(name))
          || (!allow.has('large-shadow') && name === 'shadow-2xl')
          || (!allow.has('radius') && name === 'rounded-3xl')) {
        report(at, 'decorative utility ' + name);
        continue;
      }
      if (!allow.has('radius') && /^rounded(?:-|$)/.test(name) && !/^rounded-(?:(?:[trblse]{1,2})-)?(?:none|\[var\(--radius(?:-[\w-]+)?\)\]|\(--radius(?:-[\w-]+)?\))$/.test(name)) {
        report(at, 'use the radius token');
      }
      const arbitrary = name.match(/\[([^\]]+)\]/)?.[1];
      if (arbitrary && !/^var\(--[\w-]+\)$/.test(arbitrary)) report(at, 'arbitrary utility value ' + name);
      const palette = name.match(/^(?:bg|text|border|ring|fill|stroke|outline|decoration)-(white|black|[a-z]+(?=-\d{2,3}))(?:-\d{2,3})?(?:\/\d+)?$/);
      if (palette && tailwindColors.has(palette[1])) {
        report(at, 'use a color token');
      }
      const scale = name.match(/^-?(?:m[trblxyse]?|p[trblxyse]?|space-[xy]|gap(?:-[xy])?)-(\d+(?:\.\d+)?)$/);
      if (scale && Number(scale[1]) && !design.spacing.includes(Number(scale[1]) / 4 + 'rem') && !design.spacing.includes(Number(scale[1]) * 4 + 'px')) {
        report(at, 'spacing utility is outside design.md');
      }
      const size = tailwindFontSizes[name.match(/^text-(\w+)(?:\/\w+)?$/)?.[1]];
      if (typeof size === 'number' && !design.fontSizes.includes(size + 'px') && !design.fontSizes.includes(size / 16 + 'rem')) {
        report(at, 'font size utility is outside design.md');
      }
    }
  }

  function copy(value, at) {
    if (emoji.test(value)) report(at, 'emoji in interface text');
    if (filler.test(value)) report(at, 'placeholder copy');
    for (const match of value.matchAll(claim)) {
      if (!Object.hasOwn(design.claims, match[0])) report(at, 'record the source for ' + match[0]);
    }
  }

  if (styles.test(file)) {
    declarations(source);
    return;
  }

  const markup = strip(source, /<!--[\s\S]*?-->|\{\s*\/\*[\s\S]*?\*\/\s*\}/g);
  for (const match of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) declarations(match[1], match.index + match[0].indexOf('>') + 1);
  for (const { value, at, pair } of classTemplates(markup)) classes(value, at, pair);
  const html = strip(markup, /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi);
  for (const match of html.matchAll(/\bclass(?:Name)?\s*=\s*(?:\{\s*)?(["'`])([\s\S]*?)\1/g)) classes(match[2], match.index);
  for (const match of html.matchAll(/\bstyle\s*=\s*(["'])(.*?)\1|\bstyle\s*=\s*\{\s*\{([^{}]*)\}\s*\}/gs)) {
    if (match[2] !== undefined) declarations(match[2], match.index);
    else {
      for (const field of match[3].matchAll(/(?:^|,)\s*["']?([\w-]+)["']?\s*:\s*(?:(["'])(.*?)\2|(-?\d+(?:\.\d+)?))(?=\s*(?:,|$))/gs)) {
        const value = field[3] ?? (Number(field[4]) ? field[4] + 'px' : '0');
        declarations(`${field[1]}: ${value};`, match.index + field.index);
      }
    }
  }
  for (const match of html.matchAll(/\b(?:fill|stroke)\s*=\s*(?:\{\s*)?(["'])(.*?)\1/g)) {
    if (color.test(match[2]) || namedColor.test(match[2])) report(match.index, 'use a color token');
  }
  for (const match of html.matchAll(/>([^<]+)<|\b(?:alt|title|placeholder|aria-label)\s*=\s*(?:\{\s*)?(["'])(.*?)\2/gs)) {
    if (match[1]) {
      const text = match[1].replace(/\{([^{}]*)\}/g, (_, expr) => /^\s*(["'`])[\s\S]*\1\s*$/.test(expr) ? expr : '');
      copy(text, match.index);
    } else copy(match[3], match.index);
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { design: { type: 'string', default: 'design.md' } },
  });
  const root = process.cwd();
  const design = contract(values.design);
  const errors = new Set();
  for (const input of new Set(positionals.length ? positionals : projectFiles(root))) {
    const file = relative(root, resolve(input)).split(sep).join('/');
    if (file === '..' || file.startsWith('../') || /^[A-Za-z]:/.test(file)) throw new Error('UI files must be inside the project');
    if (ignored.test(file) || (!styles.test(file) && !templates.test(file))) continue;
    let source;
    try {
      if (!lstatSync(file).isFile()) continue;
      source = readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT' && !positionals.length) continue;
      throw error;
    }
    let newlines;
    check(file, source, design, (at, message) => {
      newlines ??= Array.from(source.matchAll(/\n/g), match => match.index);
      let first = 0;
      let last = newlines.length;
      while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (newlines[middle] < at) first = middle + 1;
        else last = middle;
      }
      errors.add(`${file}:${first + 1}: ${message}`);
    });
  }
  if (errors.size) {
    console.error([...errors].join('\n'));
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(`check-ui: ${error.message}`);
  process.exitCode = 1;
}
