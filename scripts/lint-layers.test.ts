import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { isLook, LOOK_PACKAGES } from './lint-layers.ts';

/** The snippets belong to no TypeScript project. */
const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked, cwd: fileURLToPath(new URL('..', import.meta.url)) });
async function problems(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result!.messages.filter(({ ruleId }) => ruleId === 'av/layers').map(({ message }) => message);
}
const MAP = 'apps/web/src/map/weather.ts';
const SKY = 'packages/sky/src/paint/live.ts';

describe('the layers of v2', () => {
  it.each([
    [MAP, "import { S } from '@av/state';"],
    [MAP, "import { styles } from './photo.ts';"],
    [MAP, "import { fillQuantities } from '@av/pilot';"],
    ['apps/web/src/register.ts', "import('./share/index.ts');"],
    ['apps/web/src/launch/meteogram/sky.ts', "import { place } from '../../paint/place.ts';"],
    [SKY, "import { ink } from '@av/tokens';"],
    [SKY, "import { rect } from '../svg.ts';"],
    ['packages/windgram/src/view.ts', "import { sky } from '@av/charts';"],
    ['packages/feed/src/open.ts', "import { units } from '@av/contracts/units';"],
    ['packages/client/src/index.ts', "import { units } from '@av/contracts/units';"]
  ])('lets %s contain %s', async (file, code) => {
    expect(await problems(file, code)).toEqual([]);
  });

  it.each([
    [MAP, "import { open } from '../launch/index.ts';", 'launch is not a lower layer than map'],
    [MAP, "import '../register.ts';", 'src is not a lower layer than map'],
    [MAP, "export * from '../shell/App.tsx';", 'shell is not a lower layer than map'],
    [MAP, "export { App } from '../shell/App.tsx';", 'shell is not a lower layer than map'],
    [MAP, "import('../shell/App.tsx');", 'shell is not a lower layer than map'],
    [MAP, "type App = typeof import('../shell/App.tsx');", 'shell is not a lower layer than map'],
    [MAP, "import '../../../../packages/sky/src/index.ts';", 'Import a package by its name'],
    ['apps/web/src/launch/index.ts', "import '../glide/index.ts';", 'glide is not a lower layer than launch'],
    [SKY, "import '@av/ui';", 'ui is not a lower layer than sky'],
    ['packages/air/src/read/index.ts', "import('@av/pilot/limits');", 'pilot is not a lower layer than air'],
    ['packages/air/src/read/index.ts', "import '@av/feed';", 'feed is not a lower layer than air'],
    [SKY, "import '../../../pilot/src/index.ts';", 'Import a package by its name'],
    ['packages/ui/src/pane.ts', "import '@av/map';", 'map is not a lower layer than ui'],
    ['packages/charts/src/sky.ts', "import '@av/windgram';", 'windgram is not a lower layer than charts'],
    ['packages/client/src/index.ts', "import '@av/sky';", 'client serves every front end and cannot import @av/sky'],
    ['packages/radar/src/index.ts', "import '@av/sky';", 'radar serves every front end and cannot import @av/sky']
  ])('does not let %s contain %s', async (file, code, message) => {
    expect(await problems(file, code)).toEqual([expect.stringContaining(message)]);
  });

  it('knows every folder of the app', async () => {
    expect(await problems('apps/web/src/radar/index.ts', 'export {};')).toEqual([expect.stringContaining('Add radar to WEB_FOLDERS')]);
  });
});

describe('the packages that any front end can use', () => {
  it.each([
    ['packages/air/src/rules.ts', "import { scales } from '@av/tokens';"],
    ['packages/pilot/src/glide.ts', "import { icons } from '@av/tokens/icons';"],
    ['packages/feed/src/open.ts', "import type { Frame } from '@av/sky';"],
    ['packages/state/src/state.ts', "import type { LandTheme } from '@av/tokens';"],
    ['packages/state/src/view.ts', "import type { Stage } from '@av/map';"],
    ['packages/client/src/index.ts', "export { meteogram } from '@av/windgram';"],
    ['packages/radar/src/index.ts', "import { signal } from '@preact/signals';"],
    ['packages/radar/src/index.ts', "import { h } from 'preact';"],
    ['packages/radar/src/index.ts', "const load = () => import('maplibre-gl');"],
    ['packages/pilot/src/glide.ts', "import '@av/web/src/app.ts';"],
    ['packages/client/src/index.ts', "import type { App } from '@av/preview';"],
    ['packages/air/src/rules.ts', "import './look.css';"],
    ['packages/air/src/rules.ts', "import look from './look.css?inline';"]
  ])('do not let %s contain %s', async (file, code) => {
    expect(await problems(file, code)).toEqual([expect.stringContaining('serves every front end')]);
  });

  it.each(['import.meta.env.VITE_API_BASE', "import.meta['env'].VITE_API_BASE", '(({ env }) => env)(import.meta)'])(
    'take the settings of a build as arguments and do not read %s',
    async value => {
      const code = `export const base = ${value};`;
      expect(await problems('packages/feed/src/open.ts', code)).toEqual([expect.stringContaining('Take the setting as an argument')]);
      expect(await problems('packages/map/src/open.ts', code)).toEqual([]);
    }
  );

  it.each(['document.title', 'window.document.body', '(el: HTMLElement) => el.id', '(el: Element) => el.id'])(
    'of v2 do not touch the page with %s',
    async code => {
      expect(await problems('packages/state/src/probe.ts', `export const probe = ${code};`)).toEqual([expect.stringContaining('The page belongs to the app')]);
      expect(await problems('packages/ui/src/probe.ts', `export const probe = ${code};`)).toEqual([]);
    }
  );

  it('of v2 hold no markup', async () => {
    expect(await problems('packages/state/src/probe.tsx', 'export {};')).toEqual([expect.stringContaining('The page belongs to the app')]);
  });

  it('can find their own files', async () => {
    expect(await problems('packages/feed/src/open.ts', "export const at = new URL('a.json', import.meta.url);")).toEqual([]);
  });

  it('do not depend on a look', () => {
    const root = new URL('../packages/', import.meta.url);
    const found = readdirSync(root)
      // A package of another branch leaves its node_modules behind.
      .filter(name => !LOOK_PACKAGES.includes(name) && existsSync(new URL(`${name}/package.json`, root)))
      .flatMap(name => {
        type Names = Readonly<Record<string, string>>;
        const { dependencies, peerDependencies, optionalDependencies } = JSON.parse(
          readFileSync(new URL(`${name}/package.json`, root), 'utf8')
        ) as Readonly<Record<string, Names | undefined>>;
        return Object.keys({ ...dependencies, ...peerDependencies, ...optionalDependencies })
          .filter(isLook).map(one => `${name} → ${one}`);
      });
    expect(found).toEqual([]);
  });
});
