/**
 * ESLint rule for imports (docs/decisions/0014-two-front-ends.md). In v2 a file imports only from its own folder or package and from lower
 * layers. A package that any front end can use imports no look and no UI framework, and does not read the settings of a build.
 */
import { posix, relative, resolve, sep } from 'node:path';

type Layers = readonly (readonly string[])[];
/** Folders of apps/web/src, lowest layer first. The files beside them are the highest layer. */
const WEB_FOLDERS: Layers = [
  ['dom'],
  ['paint'],
  ['parts'],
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
/** The packages of v2, lowest layer first. */
export const V2_PACKAGES: Layers = [['air'], ['pilot'], ['feed'], ['state'], ['tokens'], ['sky'], ['map', 'ui', 'sample'], ['charts']];

/** Packages that are not listed import none of these. `windgram` draws v1's charts from them. */
const PACKAGES: Layers = [...V2_PACKAGES, ['windgram']];

/** The packages that hold a look. Every other package has to work under any front end. */
export const LOOK_PACKAGES = ['tokens', 'sky', 'map', 'ui', 'charts', 'windgram', 'route3d'];
/** The apps, and the libraries and files that decide how a front end is built. */
const FRONT_END = /^(@av\/(web|preview)|preact|@preact\/.+|maplibre-gl)(\/|$)|\.css(\?|$)/;
/** Whether an import or a dependency ties a package to one front end. */
export const isLook = (source: string): boolean =>
  FRONT_END.test(source) || LOOK_PACKAGES.includes(/^@av\/([^/]+)/.exec(source)?.[1] ?? '');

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
  return { root: `${area}/${name}`, name, layers: PACKAGES };
}
const levelOf = ({ layers, name }: Home): number => layers.findIndex(line => line.includes(name));

/** What is wrong with the place of a file, or null. */
function placeError(file: string): string | null {
  const home = homeOf(file);
  const isMissing = home.layers === WEB_FOLDERS && levelOf(home) < 0;
  if (isMissing) return `Add ${home.name} to WEB_FOLDERS in scripts/lint-layers.ts.`;
  return isOffPage(file) && file.endsWith('.tsx') ? OFF_PAGE : null;
}
/** Whether a file is in a package that any front end can use. */
const isShared = (file: string): boolean => file.startsWith('packages/') && !LOOK_PACKAGES.includes(homeOf(file).name);
/** Whether a file is in a package of v2 without a look. It works without a page too. */
const isOffPage = (file: string): boolean => isShared(file) && V2_PACKAGES.flat().includes(homeOf(file).name);
const OFF_PAGE = 'The page belongs to the app (apps/web/src/dom).';
/** What is wrong with an import of a look in a file, or null. */
function lookError(file: string, source: string): string | null {
  if (!isShared(file) || !isLook(source)) return null;
  return `${homeOf(file).name} serves every front end and cannot import ${source} (scripts/lint-layers.ts).`;
}
/** What is wrong with the order of an import of `source` in a file, or null. */
function importError(file: string, source: string): string | null {
  const home = homeOf(file);
  const [, named] = /^@av\/([^/]+)/.exec(source) ?? [];
  const isNear = source.startsWith('.');
  if (!isNear && !named) return null;
  const target = homeOf(isNear ? posix.join(posix.dirname(file), source) : `packages/${named}/`);
  if (isNear && target.root !== home.root) return 'Import a package by its name.';
  const isSame = target.root === home.root && target.name === home.name;
  const isOther = target.layers !== home.layers || (target.layers === PACKAGES && levelOf(target) < 0);
  if (isSame || isOther || levelOf(target) < levelOf(home)) return null;
  return `${target.name || 'src'} is not a lower layer than ${home.name || 'src'} (scripts/lint-layers.ts). Move what both need to a lower ${home.layers === WEB_FOLDERS ? 'folder, or to @av/state' : 'package'}.`;
}

interface Node {
  readonly source?: { readonly value?: unknown } | null;
  /** Of `typeof import('…')`. */
  readonly argument?: { readonly literal?: { readonly value?: unknown } };
  /** Of `import.meta`, which is `import` here, and of `new.target`. */
  readonly meta?: { readonly name: string };
  readonly parent?: { readonly type: string; readonly computed?: boolean; readonly property?: { readonly name?: string } };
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
      if (typeof source === 'string') report(node, lookError(file, source) ?? importError(file, source));
    };
    return {
      Program: (node: Node) => report(node, placeError(file)),
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
      'Identifier[name="document"], TSTypeReference[typeName.name=/^((HTML|SVG).*)?Element$/]': (node: Node) =>
        report(node, isOffPage(file) ? OFF_PAGE : null),
      MetaProperty: (node: Node) => {
        // Only `import.meta.name` shows what is read.
        const { type, computed, property } = node.parent!;
        const isPlain = type === 'MemberExpression' && !computed && property?.name !== 'env';
        if (node.meta?.name === 'import' && !isPlain && isShared(file)) report(node, 'Take the setting as an argument: a shared package has no build of its own.');
      }
    };
  }
};
