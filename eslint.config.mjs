import { builtinRules } from 'eslint/use-at-your-own-risk';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { layers, V2_PACKAGES } from './scripts/lint-layers.ts';

// ESLint replaces a rule's options block by block, so each syntax ban has a rule name of its own and one block that configures it.
// Core rules have no supported export.
const syntax = builtinRules.get('no-restricted-syntax');
const globals = builtinRules.get('no-restricted-globals');
const AV = {
  rules: {
    layers,
    'no-html-sinks': syntax,
    'no-index-key': syntax,
    'raw-frames': globals,
    'state-writes': syntax,
    'style-props': syntax,
    'style-values': syntax,
    'ui-copy': syntax,
    'view-imports': syntax,
    'zod-namespace': syntax
  }
};

// UI copy is glanced at, not read: no disclaimers and no "X, not Y" contrasts (AGENTS.md, UI text).
const COPY_NODES = ['Literal[value', 'TemplateElement[value.raw', 'JSXText[value'];
const COPY_RULES = [
  ...COPY_NODES.map(node => ({
    selector: `${node}=/not (a|for) (flight|navigation)|guidance only|official briefing|not a measure of|disclaimer|use at your own risk|for (informational|reference) (purposes )?only/i]`,
    message: 'No disclaimers in UI text (AGENTS.md, UI text).'
  })),
  ...COPY_NODES.map(node => ({ selector: `${node}=/[a-z], not [a-z]/]`, message: 'No "X, not Y" contrasts in UI text (AGENTS.md, UI text).' }))
];
// Markup strings reach the DOM only through reviewed islands that escape their data (preview islands, windgram renderers).
const HTML_SINKS = {
  selector: 'AssignmentExpression > MemberExpression.left:matches([property.name=/^(innerHTML|outerHTML)$/], [property.value=/^(innerHTML|outerHTML)$/]), CallExpression[callee.property.name="insertAdjacentHTML"], JSXAttribute[name.name="dangerouslySetInnerHTML"]',
  message: 'Only the imperative islands write HTML.'
};

// A key names the item, so focus and state follow it when the list shifts. Lists that are only positions say so beside the key.
const INDEX_KEY = {
  selector: [
    'JSXAttribute[name.name="key"] > JSXExpressionContainer > Identifier',
    'JSXAttribute[name.name="key"] > JSXExpressionContainer > TemplateLiteral > Identifier',
    'JSXAttribute[name.name="key"] > JSXExpressionContainer > CallExpression[callee.name="String"] > Identifier'
  ]
    .map(key => `${key}[name=/^(i|j|index|idx)$/]`)
    .join(', '),
  message: 'Key by what the item is, not its place in the list.'
};

// `import * as z` lets the Worker and browser bundles drop zod's locales (docs/decisions/0002-libraries-and-kept-infrastructure.md);
// contract schemas use `zod/mini` through `@av/contracts/zod`.
const ZOD_NAMESPACE = {
  selector: ":matches(ImportDeclaration[source.value='zod'], ImportDeclaration[source.value='zod/mini'], ImportDeclaration[source.value='@av/contracts/zod'], ImportDeclaration[source.value='./zod.ts']) > :matches(ImportDefaultSpecifier, ImportSpecifier[imported.name='z'])",
  message: "Use import * as z from '@av/contracts/zod' in code the Worker or browser loads, or from 'zod' in Node code."
};

// Views take style through custom properties (apps/preview/DESIGN.md). Both front ends keep them.
const STYLE_PROPS = {
  selector: 'JSXAttribute[name.name="style"] > Literal, JSXAttribute[name.name="style"] > JSXExpressionContainer > :matches(Literal, TemplateLiteral), JSXAttribute[name.name="style"] Property:matches([key.type="Identifier"], [key.value=/^(?!--)/])',
  message: 'Use CSS custom properties (--name) for values supplied by JSX.'
};

// Drawings use class names and data attributes. Colours, sizes and weights are in @av/tokens and in the stylesheets (packages/tokens/README.md).
const COLOUR = String.raw`#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch)\(`;
const DRAWING_STYLE = String.raw`(^|[\s"'])(fill|stroke|color|opacity|fill-opacity|stroke-[a-z]+|font-[a-z]+|letter-spacing|paint-order|stop-color|stop-opacity|style)=|var\(--`;
const STYLE_RULES = ['Literal[value', 'TemplateElement[value.raw'].map(node => ({
  selector: `${node}=/${DRAWING_STYLE}/], JSXAttribute[name.name=/^(fill|stroke|color|style|stop-color)$/] ${node}=/${COLOUR}/]`,
  message: 'Colours and styles belong in @av/tokens and the stylesheets.'
}));

// v2 and its packages (docs/decisions/0014-two-front-ends.md).
const V2 = ['apps/web/**/*.{ts,tsx}', `packages/{${V2_PACKAGES.flat().join(',')}}/**/*.{ts,tsx}`];
const SIZE = {
  complexity: ['error', 20],
  'max-depth': ['error', 3],
  'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
  'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
  'max-params': ['error', 6]
};
const READABLE = {
  ...SIZE,
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'no-cond-assign': ['error', 'always'],
  'no-multi-assign': 'error',
  'no-nested-ternary': 'error',
  'no-return-assign': ['error', 'always'],
  'no-sequences': 'error',
  'no-unneeded-ternary': 'error',
  'object-shorthand': ['error', 'properties'],
  'one-var': ['error', 'never'],
  '@typescript-eslint/no-shadow': 'error'
};
// The two front ends share packages, link formats and stored data, but no code (docs/swap.md).
const NO_V1 = ['**/preview/**', '@av/preview'];
const PREVIEW_IMPORTS = {
  paths: ['@av/contracts', '@av/contracts/models'],
  patterns: ['@av/forecast', '@av/forecast/*', '**/apps/batch/**', '**/apps/api/**', '**/models.json', '**/web/src/**', '@av/web']
};
const OFFLINE_STORAGE = ['caches', 'indexedDB'];
const VIEW_MESSAGE = 'Read from @av/state/view. Put shared updates in a domain action (apps/web/README.md, Write a view).';
const DEVICE_PROPERTIES = [{ object: 'navigator', property: 'serviceWorker' }, { object: 'navigator', property: 'storage' }];
const NOT_FROM_PACKAGES = ['**/apps/**', '**/scripts/**'];
const STATE_WRITES = {
  selector:
    'CallExpression[callee.object.name="Object"][callee.property.name="assign"]:matches([arguments.0.name="S"], [arguments.0.object.name="S"])',
  message: 'Use update() of @av/state so the patch is checked and published.'
};

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/.wrangler/**', '**/output/**', '**/.cache/**', '**/.tools/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }]
    }
  },
  { plugins: { av: AV } },
  {
    files: ['{apps,packages,scripts}/**/*.{ts,tsx}'],
    rules: { 'av/zod-namespace': ['error', ZOD_NAMESPACE] }
  },
  {
    // `Svg` puts drawings on the page; every drawing escapes its data (`escapeText`). The others are imperative islands.
    files: ['{apps/{preview,web},packages/*}/src/**/*.{ts,tsx}'],
    ignores: [
      '**/*.test.{ts,tsx}',
      'packages/ui/src/svg.tsx',
      'packages/windgram/src/{guide,point-panel-dom,point-windgram,launch-deck,route-section}.{ts,tsx}',
      'apps/preview/src/features/{lift-map/map-reticle,lift-map/map-readout,route/route-editor}.ts'
    ],
    rules: { 'av/no-html-sinks': ['error', HTML_SINKS] }
  },
  {
    files: ['{apps/{preview,web},packages/{ui,map,charts,state,client,packs,windgram}}/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: { 'av/ui-copy': ['error', ...COPY_RULES] }
  },
  {
    files: ['{apps/{preview,web},packages/{ui,map,charts}}/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: { 'av/style-props': ['error', STYLE_PROPS] }
  },
  {
    // `elements.ts` writes the attributes of all drawings.
    files: ['{apps/{preview,web},packages/{ui,map,charts,air,sky,pilot,feed,sample,state}}/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'packages/sky/src/elements.ts'],
    rules: { 'av/style-values': ['error', ...STYLE_RULES] }
  },
  {
    // Views reject every `Object.assign` below.
    files: ['{apps/web,packages/{ui,map,charts,state}}/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'apps/web/src/**/*.tsx'],
    rules: { 'av/state-writes': ['error', STATE_WRITES] }
  },
  {
    // One frame loop: steps run in frames.ts, which draws once after them. @av/map has no runtime @av/state; the hover hook keeps its own frame.
    files: [`{apps/web,packages/{${V2_PACKAGES.flat().join(',')}}}/src/**/*.{ts,tsx}`],
    ignores: ['**/*.test.{ts,tsx}', 'packages/state/src/frames.ts', 'packages/map/src/{stage,gestures}.ts', 'apps/web/src/parts/hooks.ts'],
    rules: {
      'av/raw-frames': [
        'error',
        ...['requestAnimationFrame', 'cancelAnimationFrame'].map(name => ({ name, message: 'Use nextFrame of @av/state, the one frame loop.' }))
      ]
    }
  },
  {
    // Preact hooks follow React's rules; the plugin's recommended preset adds React Compiler checks that do not apply.
    files: ['apps/{preview,web}/src/**/*.{ts,tsx}', 'packages/{ui,charts,windgram,route3d}/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' }
  },
  {
    files: ['packages/**/*.ts', 'packages/**/*.tsx'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: NOT_FROM_PACKAGES }]
    }
  },
  {
    files: ['packages/*/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: { 'av/layers': 'error' }
  },
  {
    files: ['packages/{client,packs,records,windgram,xc}/src/**/*.{ts,tsx}', 'apps/preview/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', PREVIEW_IMPORTS]
    }
  },
  { files: V2, rules: READABLE },
  {
    // v1 keeps what it has until it is deleted (docs/decisions/0014-two-front-ends.md). eslint-suppressions.json counts the reports of
    // each file, and one more fails. A file or function already over a limit can still grow. `eslint . --prune-suppressions`
    // takes off what a change removed.
    files: ['{apps/preview,packages/route3d}/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: SIZE
  },
  {
    files: V2,
    ignores: ['**/*.test.{ts,tsx}'],
    rules: { 'av/no-index-key': ['error', INDEX_KEY] }
  },
  {
    files: V2,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }]
    }
  },
  { files: ['**/*.test.ts'], rules: { 'max-lines-per-function': 'off' } },
  {
    // Only tests that compare them see both front ends.
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/test/parity/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: NO_V1 }] }
  },
  {
    files: ['apps/web/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [...NO_V1, '@av/state/testing'] }]
    }
  },
  {
    files: ['apps/preview/**/*.{ts,tsx}'],
    ignores: ['apps/preview/src/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['**/web/**', '@av/web'] }] }
  },
  {
    // Features request URLs; only the service worker and the packs know where bytes are stored (docs/decisions/0006-service-worker.md).
    files: ['packages/**/*.{ts,tsx}', 'apps/{preview,web}/src/**/*.{ts,tsx}'],
    ignores: ['packages/packs/src/**', 'apps/preview/src/sw/**', 'apps/preview/src/features/packs/**', 'apps/web/src/shell/{offline,wipe,worker}.ts'],
    rules: {
      'no-restricted-globals': ['error', ...OFFLINE_STORAGE],
      'no-restricted-properties': ['error', ...DEVICE_PROPERTIES]
    }
  },
  {
    files: ['apps/preview/src/**/*.tsx'],
    ignores: ['**/*.test.tsx'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: PREVIEW_IMPORTS.paths,
        patterns: [
          { group: PREVIEW_IMPORTS.patterns },
          {
            group: ['**/stores/app-store*'],
            importNames: ['PreviewStore', 'PreviewWriter', 'createPreviewStore'],
            message: 'Pass read-only PreviewView signals and callbacks from the owner (apps/preview/DESIGN.md).'
          }
        ]
      }]
    }
  },
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['**/*.test.tsx'],
    rules: {
      'av/view-imports': ['error', { selector: String.raw`ImportExpression[source.value=/^@av\/state($|\/(?!view$))/]`, message: VIEW_MESSAGE }],
      'no-restricted-imports': ['error', {
        patterns: [
          { group: NO_V1 },
          { regex: '^@av/state($|/(?!view$))', message: VIEW_MESSAGE },
          { group: ['**/dom/touch.ts'], importNames: ['slider', 'explain'], message: VIEW_MESSAGE },
          { group: ['**/map/tools.ts'], importNames: ['tool'], message: VIEW_MESSAGE }
        ]
      }],
      'no-restricted-globals': ['error', ...OFFLINE_STORAGE, 'fetch', 'localStorage', 'sessionStorage'],
      'no-restricted-properties': ['error', ...DEVICE_PROPERTIES,
        // Object.assign also accepts readonly aliases. Keep copies explicit and shared writes in actions.
        { object: 'Object', property: 'assign', message: 'Copy with object spread in views. ' + VIEW_MESSAGE },
        { object: 'Reflect', property: 'set', message: VIEW_MESSAGE }
      ]
    }
  }
);
