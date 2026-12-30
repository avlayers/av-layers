import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: fileURLToPath(new URL('..', import.meta.url)) });
async function problems(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result!.messages.filter(({ ruleId }) => ruleId === 'av/layers').map(({ message }) => message);
}
const MAP = 'apps/web/src/map/weather.ts';
const SKY = 'packages/sky/src/paint/live.ts';

describe('the layers of v2', () => {
  it.each([
    [MAP, "import { S } from '../core/state.ts';"],
    [MAP, "import { styles } from './photo.ts';"],
    [MAP, "import { fillQuantities } from '@av/pilot';"],
    ['apps/web/src/register.ts', "import('./share/index.ts');"],
    ['apps/web/src/launch/meteogram/sky.ts', "import { place } from '../../paint/place.ts';"],
    [SKY, "import { ink } from '@av/tokens';"],
    [SKY, "import { rect } from '../svg.ts';"],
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
    ['packages/air/src/rules.ts', "import { scales } from '@av/tokens';", 'tokens is not a lower layer than air'],
    ['packages/pilot/src/glide.ts', "import { icons } from '@av/tokens/icons';", 'tokens is not a lower layer than pilot'],
    ['packages/feed/src/open.ts', "import { paintDay } from '@av/sky';", 'sky is not a lower layer than feed'],
    [SKY, "import '../../../pilot/src/index.ts';", 'Import a package by its name'],
    ['packages/ui/src/pane.ts', "import '@av/map';", 'map is not a lower layer than ui'],
    ['packages/client/src/index.ts', "import '@av/sky';", 'sky is not a lower layer than client'],
    ['packages/radar/src/index.ts', "import '@av/sky';", 'sky is not a lower layer than radar']
  ])('does not let %s contain %s', async (file, code, message) => {
    expect(await problems(file, code)).toEqual([expect.stringContaining(message)]);
  });

  it('knows every folder of the app', async () => {
    expect(await problems('apps/web/src/radar/index.ts', 'export {};')).toEqual([expect.stringContaining('Add radar to WEB_FOLDERS')]);
  });
});
