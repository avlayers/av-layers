import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

const eslint = new ESLint({ cwd: fileURLToPath(new URL('..', import.meta.url)) });
async function problems(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result!.messages.filter(({ ruleId }) => ruleId === 'av/views').map(({ message }) => message);
}
const VIEW = 'apps/web/src/launch/Launch.tsx';

it.each([
  "import { feed } from '@av/state';",
  "import { setStartHour } from '@av/state';",
  "import { define as add } from '@av/state';",
  "import * as state from '@av/state';",
  "export { feed } from '@av/state';",
  "import { dragGlide as move } from '@av/state/glide';",
  "import { releaseRoute } from '@av/state/route';",
  "import { undoRoute } from '@av/state/route';",
  "import { choose } from '@av/state/store';",
  "import { slider } from '../dom/touch.ts';",
  "import { tool } from '../map/tools.ts';",
  'S.t = 1;',
  "S.map.layer = 'top';",
  "const { map } = S; map.layer = 'top';",
  "const map = S.map; map.layer = 'top';",
  "S.map['layer'] = 'top';",
  'S.t++;',
  '[S.t] = [3];',
  '({ t: S.t } = { t: 3 });',
  'delete S.site;',
  'Object.assign(map, { layer: null });',
  'export const B = () => <button onClick={() => undefined} />;',
  "void fetch('/v1/catalog');",
  "localStorage.setItem('a', 'b');"
])('a view does not contain %s', async code => {
  expect(await problems(VIEW, code)).toEqual([expect.stringContaining('A view only draws')]);
  expect(await problems('apps/web/src/launch/commands.ts', code.includes('<') ? '' : code)).toEqual([]);
});

it.each([
  "import { glideNow } from '@av/state/glide'; export const read = glideNow;",
  "import { routeNow } from '@av/state/route'; export const read = routeNow;",
  "import { isOnline, S } from '@av/state'; export const t = isOnline() ? S.t : 0;",
  'let n = 0; n++; n = 2;',
  'const next = [0, 1]; next[0] = 2;',
  'last.current = 1;',
  'el.scrollLeft = 10;',
  "days.style.transform = '';"
])('a view can contain %s', async code => {
  expect(await problems(VIEW, code)).toEqual([]);
});

it.each(['map/scene', 'map/MapView', 'relief/host'])('%s holds a canvas, and can change the state', async file => {
  expect(await problems(`apps/web/src/${file}.tsx`, 'S.t = 1;')).toEqual([]);
});
