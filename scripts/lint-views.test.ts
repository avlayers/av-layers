import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

const eslint = new ESLint({ cwd: fileURLToPath(new URL('..', import.meta.url)) });
const VIEW = 'apps/web/src/launch/Launch.tsx';
async function problems(code: string, filePath = VIEW) {
  const [result] = await eslint.lintText(code, { filePath });
  return result!.messages.map(({ ruleId }) => ruleId);
}

it.each([
  "import { S } from '@av/state';",
  "import { closeRelief } from '@av/state';",
  "import { feed } from '@av/state';",
  "import { define as add } from '@av/state';",
  "import * as state from '@av/state';",
  "export { feed } from '@av/state';",
  "export * from '@av/state';",
  "import { choose } from '@av/state/store';",
  "import { slider } from '../dom/touch.ts';",
  "import { explain as label } from '../dom/touch.ts';",
  "import { tool } from '../map/tools.ts';"
])('keeps shared actions out of a view: %s', async code => {
  expect(await problems(code)).toContain('no-restricted-imports');
  expect(await problems(code, 'apps/web/src/launch/commands.ts')).not.toContain('no-restricted-imports');
});

it.each([
  'Object.assign(map, { layer: null });',
  "Object['assign'](map, { layer: null });",
  'const set = Object.assign; set(map, { layer: null });',
  'const { assign } = Object; assign(map, { layer: null });',
  "Reflect.set(map, 'layer', null);"
])('keeps %s out of views', async code => {
  expect(await problems(code)).toEqual(['no-restricted-properties']);
  expect(await problems(code, 'apps/web/src/launch/commands.ts')).toEqual([]);
});

it('also prevents a view from importing the writer on demand', async () => {
  expect(await problems("void import('@av/state');")).toContain('av/view-imports');
  expect(await problems("void import('@av/state/view');")).toEqual([]);
});

it.each(["void fetch('/v1/catalog');", "localStorage.setItem('a', 'b');", "sessionStorage.getItem('a');"])('keeps %s out of views', async code => {
  expect(await problems(code)).toEqual(['no-restricted-globals']);
  expect(await problems(code, 'apps/web/src/launch/commands.ts')).toEqual([]);
});

it.each([
  "import { isOnline, S } from '@av/state/view'; export const t = isOnline() ? S.t : 0;",
  'export const B = () => <button onClick={() => undefined} />;',
  'export const copy = (base: object) => ({ ...base, day: 2 });',
  'export const A = () => <span>Clear the route to start over from this place</span>;',
  "export const A = () => <span>{'Clear the route to start over from this place'}</span>;",
  'let n = 0; n++; n = 2; export { n };',
  'const next = [0, 1]; next[0] = 2;',
  'last.current = 1;',
  'el.scrollLeft = 10;',
  "days.style.transform = '';"
])('a view can contain %s', async code => {
  expect(await problems(code)).toEqual([]);
});

it('gives the map view the same read boundary as the other views', async () => {
  const write = "import { setView } from '@av/state'; void setView;";
  expect(await problems(write, 'apps/web/src/map/MapView.tsx')).toContain('no-restricted-imports');
  expect(await problems(write, 'apps/web/src/map/stage.ts')).toEqual([]);
});

it.each([VIEW, 'apps/web/src/map/MapView.tsx', 'apps/web/src/launch/commands.ts'])('preserves web restrictions in %s', async file => {
  expect(await problems('void caches; void indexedDB;', file)).toEqual(['no-restricted-globals', 'no-restricted-globals']);
  expect(await problems("import '@av/preview';", file)).toContain('no-restricted-imports');
});

it('keeps writers in v1 wiring and the existing client restrictions in its views', async () => {
  const leaf = 'apps/preview/src/features/point/point-card.tsx';
  for (const symbol of ['PreviewStore', 'PreviewWriter', 'createPreviewStore']) {
    const code = `import { ${symbol} as owner } from '../../stores/app-store';`;
    expect(await problems(code, leaf)).toContain('no-restricted-imports');
    expect(await problems(code, 'apps/preview/src/app/context.ts')).not.toContain('no-restricted-imports');
  }
  expect(await problems("import type { PreviewView } from '../../stores/app-store';", leaf)).not.toContain('no-restricted-imports');
  for (const path of ['@av/web', '@av/forecast', '@av/contracts/models'])
    expect(await problems(`import '${path}';`, leaf)).toContain('no-restricted-imports');
});

it.each([VIEW, 'apps/preview/src/features/point/point-card.tsx'])('allows typed variables in %s and keeps declarations in CSS',async path=>{
  const code = "const vars = { '--offset': '1px' } satisfies Record<`--${string}`, string>; export const Label=()=> <span style={vars} />;";
  expect(await problems(code,path)).toEqual([]);
  for (const attr of ['style="color:red"', 'style={{color: tone}}', "style={{'font-size': size}}"]) {
    expect(await problems(`export const Label=()=> <span ${attr} />;`, path)).toContain('av/style-props');
  }
});

it('distinguishes an element selector from a hardcoded colour in a view',async()=>{
  expect(await problems("document.querySelector('#face');")).toEqual([]);
  for(const colour of ['#face', 'rgb(1 2 3)']) {
    expect(await problems(`export const Dot=()=> <circle fill="${colour}" />;`)).toContain('av/style-values');
  }
});

it('reserves the mutable state fixture for tests', async () => {
  const fixture = "import { S } from '@av/state/testing'; S.t = 0;";
  expect(await problems(fixture, 'apps/web/src/map/stage.ts')).toContain('no-restricted-imports');
  expect(await problems(fixture, 'apps/web/test/map.test.ts')).toEqual([]);
});

const BANNED = {
  'av/no-html-sinks': "el.innerHTML = '<b>';",
  'av/state-writes': 'Object.assign(S.map, { layer: null });',
  'av/style-values': "export const art = 'fill=\"red\"';",
  'av/ui-copy': "export const note = 'Guidance only';",
  'av/zod-namespace': "import { z } from '@av/contracts/zod'; void z;"
};
const SHARED = ['av/no-html-sinks', 'av/zod-namespace'];
/** Each ban reaches a file by its own block, so a later block cannot drop it. */
it.each([
  ['apps/web/src/launch/commands.ts', Object.keys(BANNED)],
  ['packages/state/src/run.ts', Object.keys(BANNED)],
  ['packages/map/src/stage.ts', Object.keys(BANNED)],
  ['packages/sky/src/svg.ts', [...SHARED, 'av/style-values']],
  ['packages/feed/src/reading.ts', [...SHARED, 'av/style-values']],
  ['packages/client/src/client-view.ts', [...SHARED, 'av/ui-copy']],
  ['packages/packs/src/session.ts', [...SHARED, 'av/ui-copy']],
  ['packages/windgram/src/sky.ts', [...SHARED, 'av/ui-copy']],
  ['packages/windgram/src/guide.ts', ['av/ui-copy', 'av/zod-namespace']],
  ['packages/route3d/src/viewer.ts', SHARED],
  ['packages/tokens/src/theme.ts', SHARED],
  ['apps/preview/src/app/context.ts', [...SHARED, 'av/ui-copy']]
])('bans what belongs elsewhere in %s', async (file, rules) => {
  const found = await problems(Object.values(BANNED).join('\n'), file);
  expect([...new Set(found.filter(id => id?.startsWith('av/')))].sort()).toEqual([...rules].sort());
});

it('disables one ban and keeps the others on the same line', async () => {
  const code = "// eslint-disable-next-line av/no-html-sinks -- test\nel.innerHTML = 'Guidance only';";
  expect(await problems(code, 'apps/web/src/launch/commands.ts')).toEqual(['av/ui-copy']);
});
