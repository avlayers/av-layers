/** The stylesheets against the code and the tokens: no unknown token, no unused class, and one stylesheet for each class. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createSourceFile,
  forEachChild,
  isCallExpression,
  isJsxAttribute,
  isStringLiteralLike,
  isTemplateHead,
  isTemplateMiddleOrTemplateTail,
  ScriptKind,
  ScriptTarget,
  type Node
} from 'typescript';
import { expect, it } from 'vitest';
import { tokensCss } from '../../../packages/tokens/src/css.ts';
import { PATTERNS } from '../src/launch/models.tsx';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const filesIn = (folder: string, name: RegExp): readonly string[] =>
  readdirSync(`${ROOT}${folder}`, { recursive: true, encoding: 'utf8' })
    .filter(file => name.test(file) && !file.includes('.test.') && !file.includes('node_modules'))
    .map(file => `${folder}/${file}`);
const read = (file: string): string => readFileSync(`${ROOT}${file}`, 'utf8');
const SHEETS = ['apps/web/src/styles', 'packages/sky', 'packages/ui/src/styles'].flatMap(folder =>
  filesIn(folder, /\.css$/)
);
const css = new Map(SHEETS.map(file => [file, read(file).replace(/\/\*.*?\*\//gs, '')]));

/** Selectors that consist of a class with attributes or pseudo-classes, so they define the class. */
const DEFINITION = /^\.([a-z][\w-]*)(\[[^\]]*\]|::?[\w-]+(\([^()]*\))?)*$/;
const definedIn = (text: string): readonly string[] =>
  [...text.matchAll(/([^{};]+)\{/g)].flatMap(([, selectors]) =>
    selectors!
      .replace(/:is\([^()]*\)/g, '')
      .split(',')
      .flatMap(selector => DEFINITION.exec(selector.trim())?.[1] ?? [])
  );

it('uses no unknown tokens', () => {
  const known = new Set([...tokensCss().matchAll(/(--wm-[\w-]+):/g)].map(([, name]) => name));
  const unknown = [...css].flatMap(([file, text]) =>
    [...text.matchAll(/var\((--wm-[\w-]+)/g)]
      .filter(([, name]) => !known.has(name))
      .map(([, name]) => `${file}: ${name}`)
  );
  expect(unknown).toEqual([]);
});
it('defines each class in one stylesheet', () => {
  const owners = new Map<string, Set<string>>();
  for (const [file, text] of css)
    for (const name of definedIn(text)) owners.set(name, (owners.get(name) ?? new Set()).add(file));
  expect([...owners].filter(([, files]) => files.size > 1).map(([name, files]) => [name, ...files])).toEqual([]);
});
/** The words in the texts of a file, without its comments and the names in its code. */
function textsIn(file: string): readonly string[] {
  const found: string[] = [];
  const visit = (node: Node): void => {
    if (isStringLiteralLike(node) || isTemplateHead(node) || isTemplateMiddleOrTemplateTail(node))
      found.push(...(node.text.match(/[a-z][\w-]*/g) ?? []));
    forEachChild(node, visit);
  };
  visit(
    createSourceFile(file, read(file), ScriptTarget.Latest, false, file.endsWith('x') ? ScriptKind.TSX : undefined)
  );
  return found;
}
const code = ['apps/web/src', 'packages/sky/src', 'packages/ui/src', 'packages/map/src'].flatMap(folder =>
  filesIn(folder, /\.tsx?$/)
);
it('has no styles for classes that the code does not use', () => {
  const used = new Set([...code.flatMap(textsIn), ...(read('apps/web/index.html').match(/[a-z][\w-]*/g) ?? [])]);
  const names = [...css.values()].flatMap(text => [...text.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name!));
  expect([...new Set(names)].filter(name => !used.has(name))).toEqual([]);
});
it('has a line for each model in the comparison', () => {
  const patterns = css.get('apps/web/src/styles/drawings.css')!.match(/\.model-line\[data-pattern='\d'\]/g) ?? [];
  /* the first one is solid */
  expect(new Set(patterns).size + 1).toBe(PATTERNS);
});
/** Functions of @av/sky whose first argument is a class. */
const DRAWS = new Set(['circle', 'drawing', 'group', 'path', 'rect', 'words']);
/** The classes that a file writes, as far as they do not depend on a value. */
function classesIn(file: string): readonly string[] {
  const found: string[] = [];
  const add = (node: Node | undefined): void => {
    if (node && isStringLiteralLike(node)) found.push(...node.text.split(' ').filter(Boolean));
  };
  const visit = (node: Node): void => {
    if (isJsxAttribute(node) && node.name.getText(source) === 'class') add(node.initializer);
    if (isCallExpression(node) && DRAWS.has(node.expression.getText(source))) add(node.arguments[0]);
    forEachChild(node, visit);
  };
  const source = createSourceFile(
    file,
    read(file),
    ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ScriptKind.TSX : undefined
  );
  visit(source);
  return found;
}
it('has a style for every class', () => {
  const styled = new Set(
    [...css.values()].flatMap(text => [...text.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name!))
  );
  const bare = code.flatMap(file =>
    classesIn(file)
      .filter(name => !styled.has(name))
      .map(name => `${file}: ${name}`)
  );
  expect([...new Set(bare)]).toEqual([]);
});
