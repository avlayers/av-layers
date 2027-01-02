import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { expect, it } from 'vitest';

/** The snippets belong to no TypeScript project. */
const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked, cwd: fileURLToPath(new URL('..', import.meta.url)) });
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
  'av/no-index-key': 'export const Rows = (rows: string[]) => rows.map((row, i) => <b key={i}>{row}</b>);',
  'av/raw-frames': 'requestAnimationFrame(() => {});',
  'av/state-writes': 'Object.assign(S.map, { layer: null });',
  'av/style-props': 'export const Art = () => <i style="top:0" />;',
  'av/style-values': "export const art = 'fill=\"red\"';",
  'av/ui-copy': "export const note = 'Guidance only';",
  'av/view-imports': "void import('@av/state');",
  'av/zod-namespace': "import { z } from '@av/contracts/zod'; void z;"
};
const SHARED = ['av/no-html-sinks', 'av/zod-namespace'];
const DRAWN = [...SHARED, 'av/raw-frames', 'av/state-writes', 'av/style-values', 'av/ui-copy'];
const inPackages = (names: string, file: string, rules: readonly string[]) => names.split(' ').map(name => ({ file: `packages/${name}/src/${file}`, rules }));
it.each([
  { file: 'apps/web/src/launch/new.tsx', rules: [...SHARED, 'av/no-index-key', 'av/raw-frames', 'av/style-props', 'av/style-values', 'av/ui-copy', 'av/view-imports'] },
  { file: 'apps/web/src/launch/new.ts', rules: DRAWN },
  { file: 'apps/preview/src/features/point/new.tsx', rules: [...SHARED, 'av/style-props', 'av/style-values', 'av/ui-copy'] },
  ...inPackages('charts map ui', 'new.tsx', [...DRAWN, 'av/no-index-key', 'av/style-props']),
  ...inPackages('state', 'new.ts', DRAWN),
  ...inPackages('air feed pilot sample sky', 'new.ts', [...SHARED, 'av/raw-frames', 'av/style-values']),
  ...inPackages('tokens', 'new.ts', [...SHARED, 'av/raw-frames']),
  ...inPackages('client packs windgram', 'new.ts', [...SHARED, 'av/ui-copy']),
  ...inPackages('windgram', 'guide.ts', ['av/ui-copy', 'av/zod-namespace']),
  ...inPackages('contracts forecast records route3d soaring solar thermodynamics versions xc', 'new.ts', SHARED)
])('bans what belongs elsewhere in $file', async ({ file, rules }) => {
  const lines = { ...BANNED, ...(file.endsWith('.ts') && { 'av/no-index-key': '', 'av/style-props': '' }) };
  const found = await problems(Object.values(lines).join('\n'), file);
  expect([...new Set(found.filter(id => id! in BANNED))].sort()).toEqual([...rules].sort());
});

it.each(['packages/state/src/frames.ts', 'packages/map/src/stage.ts', 'apps/web/src/parts/hooks.ts', 'apps/web/src/map/flow.test.ts'])(
  'lets %s ask for frames itself',
  async file => {
    expect(await problems(BANNED['av/raw-frames'], file)).not.toContain('av/raw-frames');
  }
);

it('disables one ban and keeps the others on the same line', async () => {
  const code = "// eslint-disable-next-line av/no-html-sinks -- test\nel.innerHTML = 'Guidance only';";
  expect(await problems(code, 'apps/web/src/launch/commands.ts')).toEqual(['av/ui-copy']);
});

it('lets v1 keep its size and no more', async () => {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const baselined = new ESLint({ applySuppressions: true, cwd });
  const filePath = 'apps/preview/src/app/create-preview-app.ts';
  const code = readFileSync(new URL(`../${filePath}`, import.meta.url), 'utf8');
  const reports = async (text: string) => (await baselined.lintText(text, { filePath }))[0]!.messages.map(({ ruleId }) => ruleId);
  expect(await reports(code)).toEqual([]);
  expect(await reports(`${code}\nexport function planted() {${'\n  void 0;'.repeat(80)}\n}`)).toContain('max-lines-per-function');
});

it.each([
  ['a key of what the item is', 'rows.map(row => <b key={row.id} />)', []],
  ['an index key', 'rows.map((row, i) => <b key={i} />)', ['av/no-index-key']],
  ['an index key in a template', 'rows.map((row, i) => <b key={`r${i}`} />)', ['av/no-index-key']],
  ['an index key as a string', 'rows.map((row, index) => <b key={String(index)} />)', ['av/no-index-key']],
  ['an index key said to be positional', '// eslint-disable-next-line av/no-index-key -- positional\nrows.map((row, i) => <b key={i} />)', []],
  ['a day key counted from the first day', 'rows.map((row, i) => <b key={first + i} />)', []]
])('takes %s', async (_, code, rules) => {
  expect((await problems(`export const Rows = (rows: { id: string }[], first: number) => ${code};`)).filter(id => id === 'av/no-index-key')).toEqual(rules);
});
