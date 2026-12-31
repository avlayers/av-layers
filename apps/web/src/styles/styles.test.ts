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
  ScriptTarget,
  type Node
} from 'typescript';
import { expect, it } from 'vitest';
import { tokensCss } from '../../../../packages/tokens/src/css.ts';
import { PATTERNS } from '../launch/models.tsx';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const filesIn = (folder: string, name: RegExp): readonly string[] =>
  readdirSync(`${ROOT}${folder}`, { recursive: true, encoding: 'utf8' })
    .filter(file => name.test(file) && !file.includes('.test.') && !file.includes('node_modules'))
    .map(file => `${folder}/${file}`);
const read = (file: string): string => readFileSync(`${ROOT}${file}`, 'utf8');
const SHEETS = [
  'apps/web/src/styles',
  'apps/web/src/relief',
  'packages/sky',
  'packages/charts',
  'packages/ui/src/styles',
  'packages/route3d/src'
].flatMap(folder => filesIn(folder, /\.css$/));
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
const SOURCES = [
  'apps/web/src',
  'packages/sky/src',
  'packages/charts/src',
  'packages/ui/src',
  'packages/map/src',
  'packages/route3d/src'
].flatMap(folder => filesIn(folder, /\.tsx?$/));
/** Functions of @av/sky whose first argument is a class. */
const DRAWS = new Set(['circle', 'drawing', 'group', 'path', 'rect', 'words']);
/** The words in all texts of the code, and the classes that it writes, as far as they do not depend on a value. */
const used = new Set(read('apps/web/index.html').match(/[a-z][\w-]*/g) ?? []);
const written = new Map<string, string>();
for (const file of SOURCES) {
  const source = createSourceFile(file, read(file), ScriptTarget.Latest, true);
  const write = (node: Node | undefined): void => {
    if (node && isStringLiteralLike(node))
      for (const name of node.text.split(' ').filter(Boolean)) written.set(name, file);
  };
  const visit = (node: Node): void => {
    if (isStringLiteralLike(node) || isTemplateHead(node) || isTemplateMiddleOrTemplateTail(node))
      for (const word of node.text.match(/[a-z][\w-]*/g) ?? []) used.add(word);
    if (isJsxAttribute(node) && node.name.getText(source) === 'class') write(node.initializer);
    if (isCallExpression(node) && DRAWS.has(node.expression.getText(source))) write(node.arguments[0]);
    forEachChild(node, visit);
  };
  visit(source);
}
const styled = new Set(
  [...css.values()].flatMap(text => [...text.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name!))
);
it('has a style for every class, and no style for a class that the code does not use', () => {
  expect([...styled].filter(name => !used.has(name))).toEqual([]);
  expect([...written].filter(([name]) => !styled.has(name))).toEqual([]);
});
it('has a line for each model in the comparison', () => {
  const patterns = css.get('apps/web/src/styles/drawings.css')!.match(/\.model-line\[data-pattern='\d'\]/g) ?? [];
  /* the first one is solid */
  expect(new Set(patterns).size + 1).toBe(PATTERNS);
});
