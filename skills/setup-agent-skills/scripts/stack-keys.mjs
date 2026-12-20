const categories = {
  framework: ['nextjs', 'sveltekit', 'svelte', 'react', 'react-native', 'nuxt', 'flutter', 'vue', 'fastapi', 'django', 'flask', 'angular', 'nestjs', 'express', 'strapi'],
  db: ['postgresql', 'mysql', 'sqlite', 'mongodb', 'redis'],
  orm: ['prisma', 'drizzle', 'typeorm', 'gorm', 'sqlalchemy'],
  ui: ['tailwind', 'shadcn', 'radix', 'tokens'],
  graphics: ['threejs', 'react-three-fiber', 'canvas', 'webgl'],
  test: ['vitest', 'jest', 'playwright', 'cypress', 'pytest'],
  infra: ['docker', 'kubernetes', 'terraform', 'nginx', 'traefik', 'pm2'],
  ci: ['github-actions', 'gitlab-ci'],
  tool: ['cmake', 'figma', 'openpencil'],
};
export const technologyKeys = new Map(Object.entries(categories).flatMap(([category, names]) =>
  names.map(name => [name, category + ':' + name])));
export const nodeTechnologies = {
  typescript: 'typescript', next: 'nextjs', '@sveltejs/kit': 'sveltekit', svelte: 'svelte', react: 'react', vue: 'vue', nuxt: 'nuxt', 'react-native': 'react-native',
  '@angular/core': 'angular', '@nestjs/core': 'nestjs', express: 'express', '@strapi/strapi': 'strapi',
  pg: 'postgresql', postgres: 'postgresql', '@neondatabase/serverless': 'postgresql', mysql: 'mysql', mysql2: 'mysql',
  'better-sqlite3': 'sqlite', sqlite3: 'sqlite', mongodb: 'mongodb', mongoose: 'mongodb', redis: 'redis', ioredis: 'redis',
  prisma: 'prisma', '@prisma/client': 'prisma', 'drizzle-orm': 'drizzle', typeorm: 'typeorm',
  tailwindcss: 'tailwind', 'radix-ui': 'radix', three: 'threejs', '@react-three/fiber': 'react-three-fiber',
  canvas: 'canvas', 'skia-canvas': 'canvas', regl: 'webgl', gl: 'webgl',
  vitest: 'vitest', jest: 'jest', '@playwright/test': 'playwright', playwright: 'playwright', cypress: 'cypress', pm2: 'pm2',
};

export function nodeKey(specifier) {
  const dependency = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  if (!Object.hasOwn(nodeTechnologies, dependency)) return null;
  const technology = nodeTechnologies[dependency];
  return technologyKeys.get(technology) ?? 'lang:' + technology;
}
