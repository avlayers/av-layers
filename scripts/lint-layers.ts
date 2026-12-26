/** ESLint rule for v2: a file imports only from its own folder or package and from lower layers (docs/decisions/0012-two-front-ends.md). */
import { posix, relative, resolve, sep } from 'node:path';

type Layers = readonly (readonly string[])[];
/** Folders of apps/web/src, lowest layer first. The files beside them are the highest layer. */
const WEB_FOLDERS: Layers = [
  ['core'],
  ['paint'],
  ['parts'],
  ['live'],
  ['map'],
  ['places'],
  ['timebar'],
  ['layers'],
  ['launch', 'glide', 'route', 'zone', 'board'],
  ['relief'],
  ['share'],
  ['pages', 'guide', 'offline'],
  ['shell'],
  ['']
];
/** The packages of v2, lowest layer first. Packages that are not listed are shared with v1 and import none of these. */
export const V2_PACKAGES: Layers = [['tokens'], ['sky'], ['pilot'], ['feed'], ['map', 'ui', 'sample']];

interface Home {
  /** Folder of the package or app. */
  readonly root: string;
  readonly name: string;
  readonly layers: Layers;
}
/** Where a path of the repo belongs. */
function homeOf(path: string): Home {
  const [, folder = ''] = /^apps\/web\/src\/(?:([^/]+)\/)?/.exec(path) ?? [];
  if (path.startsWith('apps/web/')) return { root: 'apps/web', name: folder, layers: WEB_FOLDERS };
  const [, area = '', name = ''] = /^([^/]+)\/([^/]+)/.exec(path) ?? [];
  return { root: `${area}/${name}`, name, layers: V2_PACKAGES };
}
const levelOf = ({ layers, name }: Home): number => layers.findIndex(line => line.includes(name));

/** What is wrong with the place of a file, or null. */
function placeError(file: string): string | null {
  const home = homeOf(file);
  const isMissing = home.layers === WEB_FOLDERS && levelOf(home) < 0;
  return isMissing ? `Add ${home.name} to WEB_FOLDERS in scripts/lint-layers.ts.` : null;
}
/** What is wrong with an import of `source` in a file, or null. */
function importError(file: string, source: string): string | null {
  const home = homeOf(file);
  const [, named] = /^@av\/([^/]+)/.exec(source) ?? [];
  const isNear = source.startsWith('.');
  if (!isNear && !named) return null;
  const target = homeOf(isNear ? posix.join(posix.dirname(file), source) : `packages/${named}/`);
  if (isNear && target.root !== home.root) return 'Import a package by its name.';
  const isSame = target.root === home.root && target.name === home.name;
  const isOther = target.layers !== home.layers || (target.layers === V2_PACKAGES && levelOf(target) < 0);
  if (isSame || isOther || levelOf(target) < levelOf(home)) return null;
  return `${target.name || 'src'} is not a lower layer than ${home.name || 'src'} (scripts/lint-layers.ts).`;
}

interface Node {
  readonly source?: { readonly value?: unknown } | null;
  /** Of `typeof import('…')`. */
  readonly argument?: { readonly literal?: { readonly value?: unknown } };
}
interface Context {
  readonly filename: string;
  report(problem: { readonly node: Node; readonly message: string }): void;
}
const ROOT = resolve(import.meta.dirname, '..');
/** @internal For eslint.config.mjs. */
export const layers = {
  meta: { type: 'problem', schema: [] },
  create(context: Context) {
    const file = relative(ROOT, context.filename).split(sep).join('/');
    const report = (node: Node, message: string | null): void => {
      if (message) context.report({ node, message });
    };
    const check = (node: Node): void => {
      const source = node.source?.value ?? node.argument?.literal?.value;
      if (typeof source === 'string') report(node, importError(file, source));
    };
    return {
      Program: (node: Node) => report(node, placeError(file)),
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check
    };
  }
};
