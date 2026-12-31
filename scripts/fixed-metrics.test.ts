import { realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { useTempDirs } from '~tests/temp-dirs.js';
import { fixedMetrics } from './fixed-metrics.ts';

const temp = useTempDirs();
const tokens = ':root,\n#app { --av-hit: 44px; --av-type-1: .6875rem; --av-ink: #fff; --av-bar: calc(50px + 1vh) }';

/** Exercise Vite's own import expansion, separate lazy CSS and generated HTML. */
async function site({ owner = tokens, layer = 'layer(tokens)', css = '', lazy = '', js = '', html = '', colours = false } = {}) {
  const root = await realpath(await temp.dir());
  const file = join(root, 'tokens.css');
  await writeFile(file, owner);
  await symlink(file, join(root, 'linked.css'));
  await writeFile(join(root, 'index.html'), `${html}<script type="module" src="./main.js"></script>`);
  await writeFile(join(root, 'main.js'), `import './main.css'; import('./later.css'); ${js}`);
  await writeFile(join(root, 'main.css'), `@import "./linked.css" ${layer}; ${css}`);
  await writeFile(join(root, 'later.css'), `.later { height: var(--av-hit) } ${lazy}`);
  const result = await build({
    root, configFile: false, logLevel: 'silent', plugins: [fixedMetrics(file, { colours })],
    build: { write: false, cssMinify: false }
  });
  if (!('output' in result)) throw new Error('Expected one build');
  return result.output.flatMap(item => item.type === 'asset' && item.fileName.endsWith('.css') ? [item.source] : []).join('\n');
}

it('resolves metrics in both sheets and keeps literals, colours, computed sizes and local values', async () => {
  const built = await site({ css: `
    .text {
      font-size: var(--av-type-1, 0.78rem);
      width: calc(var(--av-other, var(--av-hit)) * 2);
      color: var(--av-ink);
      content: "var(--av-hit)";
      background: url("data:text/plain,var(--av-hit)");
      --av-local: 12px;
      top: var(--av-local);
    }
  ` });
  expect(built).toContain('height: 44px');
  expect(built).toContain('font-size: .6875rem');
  expect(built).toContain('calc(var(--av-other, 44px) * 2)');
  expect(built).toContain('color: var(--av-ink)');
  expect(built).toContain('--av-bar: calc(50px + 1vh)');
  expect(built).toContain('top: var(--av-local)');
  expect(built).toContain('"var(--av-hit)"');
  expect(built).toContain('data:text/plain,var(--av-hit)');
  expect(built).not.toContain('--av-hit:');
});

it('keeps look and conditional overrides in the drawing layer while resolving the shared sizes', async () => {
  const built = await site({
    layer: '',
    owner: `@layer tokens {
      :root { --wm-gap: 8px; --wm-speed: 120ms; --wm-weight: 700; --wm-rim: max(10px, 1vw) }
      :root, [data-look="light"] { --wm-tint: .2 }
      [data-look="dark"] { --wm-tint: .5 }
      @media (width > 600px) { :root { --wm-rim: 20px } }
    }`,
    css: `@layer drawing {
      .chart { padding: var(--wm-rim) var(--wm-gap); transition: opacity var(--wm-speed);
        font-weight: var(--wm-weight); opacity: var(--wm-tint); }
    }`
  });
  expect(built).toContain('padding: var(--wm-rim) 8px');
  expect(built).toContain('transition: opacity 120ms');
  expect(built).toContain('font-weight: 700');
  expect(built).toContain('opacity: var(--wm-tint)');
  expect(built).toContain('--wm-tint: .2');
  expect(built).toContain('--wm-tint: .5');
  expect(built).toContain('--wm-rim: 20px');
});

it('resolves the colours that every look shares', async () => {
  const built = await site({
    colours: true,
    owner: `:root { --wm-cloud: #ffffff; } :root, [data-look="light"] { --wm-ink: #15304f } [data-look="dark"] { --wm-ink: #eaf1f8 }`,
    css: '.item { fill: var(--wm-cloud); stroke: var(--wm-ink) }',
    lazy: '.later { fill: var(--wm-cloud) }'
  });
  expect(built).toContain('fill: #ffffff; stroke: var(--wm-ink)');
  expect(built).not.toContain('--wm-cloud');
});

it.each([
  { owner: `${tokens} :root { --av-hit: 44px }` },
  { owner: `${tokens} @media (width > 600px) { :root { --av-hit: 44px } }` },
  { css: '[data-theme] { --av-hit: 42px }' },
  { lazy: ':root { --av-hit: 44px }' },
  { css: '@container style(--av-hit: 40px) { .item { color: red } }' },
  { js: "document.body.style.setProperty('--av-hit', '48px')" },
  { html: '<p style="width:var(--av-hit)"></p>' }
])('rejects an override or runtime dependency in %j', async options => {
  await expect(site(options)).rejects.toThrow('fixed metric --av-hit');
});
