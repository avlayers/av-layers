import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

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

// `import * as z` lets the Worker and browser bundles drop zod's locales (docs/decisions/0002-libraries-and-kept-infrastructure.md);
// contract schemas use `zod/mini` through `@av/contracts/zod`. ESLint replaces a rule's options per block, so every later
// `no-restricted-syntax` block over these files repeats it.
const ZOD_NAMESPACE = {
  selector: ":matches(ImportDeclaration[source.value='zod'], ImportDeclaration[source.value='zod/mini'], ImportDeclaration[source.value='@av/contracts/zod'], ImportDeclaration[source.value='./zod.ts']) > :matches(ImportDefaultSpecifier, ImportSpecifier[imported.name='z'])",
  message: "Use import * as z from '@av/contracts/zod' in code the Worker or browser loads, or from 'zod' in Node code."
};

// Views: markup through JSX and islands, style through custom properties, short copy (apps/preview/DESIGN.md). Both front ends keep them.
const VIEW_RULES = [
  ZOD_NAMESPACE,
  HTML_SINKS,
  {
    selector: 'JSXAttribute[name.name="style"] Property[key.type="Identifier"], JSXAttribute[name.name="style"] Property > Literal.key[value=/^(?!--)/], JSXAttribute[name.name="style"] > Literal, JSXAttribute[name.name="style"] > JSXExpressionContainer > :not(ObjectExpression, ConditionalExpression), JSXAttribute[name.name="style"] > JSXExpressionContainer > ConditionalExpression > :matches(.consequent, .alternate):not(ObjectExpression, Identifier[name="undefined"]), JSXAttribute[name.name="style"] SpreadElement',
    message: 'JSX style is an object literal of custom properties (--name).'
  },
  { selector: 'JSXText[value=/(\\S+\\s+){8}\\S/]', message: 'Keep JSX text to eight words.' },
  { selector: 'JSXAttribute[name.name="title"] Literal[value=/^.{41}/]', message: 'Keep titles to 40 characters.' },
  ...COPY_RULES
];

// v2 draws with class names and data attributes. Colours, sizes and weights are in @av/tokens and in the stylesheets (packages/tokens/README.md).
const STYLES = [
  String.raw`#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch)\(`,
  String.raw`(^|[\s"'])(fill|stroke|color|opacity|fill-opacity|stroke-[a-z]+|font-[a-z]+|letter-spacing|paint-order|stop-color|stop-opacity|style)=`,
  String.raw`var\(--`
];
const STYLE_RULES = STYLES.flatMap(pattern =>
  ['Literal[value', 'TemplateElement[value.raw'].map(node => ({
    selector: `${node}=/${pattern}/]`,
    message: 'Colours and styles belong in @av/tokens and the stylesheets.'
  }))
);

// Size and complexity of v2 and its packages (docs/decisions/0012-two-front-ends.md).
const V2 = ['apps/web/**/*.{ts,tsx}', 'packages/{tokens,sky,pilot,feed,map,ui,sample}/**/*.{ts,tsx}'];
const READABLE = {
  complexity: ['error', 20],
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'max-depth': ['error', 3],
  'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
  'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
  'max-params': ['error', 6],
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
// Folders of apps/web/src, from the lowest layer up. A folder imports only from the lines above its own.
const WEB_FOLDERS = [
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
  ['shell']
];
// The two front ends share packages, link formats and stored data, but no code (docs/swap.md).
const NO_V1 = ['**/preview/**', '@av/preview'];
const NO_V1_LATER = {
  selector: 'ImportExpression[source.value=/\\bpreview\\//]',
  message: 'v2 uses no code of v1 (docs/swap.md).'
};
// The packages of v2, from the lowest layer up. A package imports only from the lines above its own.
const V2_PACKAGES = [['tokens'], ['sky'], ['pilot'], ['feed'], ['map', 'ui', 'sample']];
const NOT_FROM_PACKAGES = ['**/apps/**', '**/scripts/**'];
const v2Packages = V2_PACKAGES.flatMap((line, i) =>
  line.map(name => {
    const closed = [...line.filter(other => other !== name), ...V2_PACKAGES.slice(i + 1).flat()].join('|');
    const message = `${name} is a lower layer than this package (V2_PACKAGES in eslint.config.mjs).`;
    const higher = closed ? [{ regex: `^@av/(${closed})(/|$)`, message }] : [];
    return {
      files: [`packages/${name}/src/**/*.{ts,tsx}`],
      ignores: ['**/*.test.ts'],
      rules: { 'no-restricted-imports': ['error', { patterns: [{ group: NOT_FROM_PACKAGES }, ...higher] }] }
    };
  })
);
const STATE_WRITES = {
  selector:
    'CallExpression[callee.object.name="Object"][callee.property.name="assign"]:matches([arguments.0.name="S"], [arguments.0.object.name="S"])',
  message: 'Use assign() from core/state.ts, which checks the types.'
};
const webFolders = WEB_FOLDERS.flatMap((line, i) =>
  line.map(folder => {
    const closed = [...line.filter(other => other !== folder), ...WEB_FOLDERS.slice(i + 1).flat()].join('|');
    const message = `${folder}/ is a lower layer than this folder (WEB_FOLDERS in eslint.config.mjs).`;
    const patterns = [{ group: NO_V1 }, ...(closed ? [{ regex: `^(\\.\\./)+(${closed})/`, message }] : [])];
    /* also for dynamic imports */
    const later = { selector: `ImportExpression[source.value=/^(\\.\\.\\/)+(${closed})\\//]`, message };
    return {
      files: [`apps/web/src/${folder}/**/*.{ts,tsx}`],
      ignores: ['**/*.test.ts'],
      rules: {
        'no-restricted-imports': ['error', { patterns }],
        'no-restricted-syntax': ['error', ...VIEW_RULES, ...STYLE_RULES, STATE_WRITES, NO_V1_LATER, ...(closed ? [later] : [])]
      }
    };
  })
);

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
  {
    files: ['{apps,packages,scripts}/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ZOD_NAMESPACE] }
  },
  {
    // Preact hooks follow React's rules; the plugin's recommended preset adds React Compiler checks that do not apply.
    files: ['apps/{preview,web}/src/**/*.tsx', 'packages/ui/src/**/*.tsx'],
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
  ...v2Packages,
  {
    files: ['packages/{client,windgram}/src/**/*.{ts,tsx}', 'apps/preview/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: ['@av/contracts', '@av/contracts/models', '@av/forecast', '@av/forecast/frame', '@av/forecast/refinement'],
        patterns: ['**/apps/batch/**', '**/apps/api/**', '**/models.json', '**/web/src/**', '@av/web']
      }]
    }
  },
  {
    files: ['apps/{preview,web}/src/**/*.{ts,tsx}', 'packages/{ui,map}/src/**/*.{ts,tsx}'],
    // `Svg` puts drawings on the page; every drawing escapes its data (`escapeText`).
    ignores: ['**/*.test.{ts,tsx}', 'packages/ui/src/svg.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...VIEW_RULES]
    }
  },
  {
    files: ['apps/web/src/*.{ts,tsx}', 'packages/{ui,map}/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'packages/ui/src/svg.tsx'],
    rules: { 'no-restricted-syntax': ['error', ...VIEW_RULES, ...STYLE_RULES] }
  },
  {
    // `svg.ts` writes the attributes of all drawings.
    files: ['packages/{sky,pilot,feed,sample}/src/**/*.ts'],
    ignores: ['**/*.test.ts', 'packages/sky/src/svg.ts'],
    rules: { 'no-restricted-syntax': ['error', ZOD_NAMESPACE, ...STYLE_RULES] }
  },
  { files: V2, rules: READABLE },
  { files: ['**/*.test.ts'], rules: { 'max-lines-per-function': 'off' } },
  {
    // Only tests that compare them see both front ends.
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/test/parity/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: NO_V1 }] }
  },
  ...webFolders,
  {
    files: ['apps/preview/**/*.{ts,tsx}'],
    ignores: ['apps/preview/src/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['**/web/**', '@av/web'] }] }
  },
  {
    // Features request URLs; only the service worker and the pack feature know where bytes are stored (docs/decisions/0006-service-worker.md).
    files: ['packages/**/*.{ts,tsx}', 'apps/{preview,web}/src/**/*.{ts,tsx}'],
    ignores: ['apps/preview/src/sw/**', 'apps/preview/src/features/packs/**', 'apps/web/src/shell/{wipe,worker}.ts'],
    rules: {
      'no-restricted-globals': ['error', 'caches', 'indexedDB'],
      'no-restricted-properties': ['error', { object: 'navigator', property: 'serviceWorker' }, { object: 'navigator', property: 'storage' }]
    }
  },
  {
    files: ['packages/client/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: { 'no-restricted-syntax': ['error', ZOD_NAMESPACE, ...COPY_RULES] }
  },
  {
    files: ['packages/windgram/src/**/*.ts'],
    ignores: ['**/*.test.ts', 'packages/windgram/src/{point-panel-dom,point-windgram,launch-deck,windgram-dom,route-section,fixtures/gallery}.ts'],
    rules: { 'no-restricted-syntax': ['error', ZOD_NAMESPACE, HTML_SINKS, ...COPY_RULES] }
  },
  {
    files: ['packages/windgram/src/{point-panel-dom,point-windgram,launch-deck,windgram-dom,route-section,fixtures/gallery}.ts'],
    rules: { 'no-restricted-syntax': ['error', ZOD_NAMESPACE, ...COPY_RULES] }
  },
  {
    files: ['apps/preview/src/features/{lift-map/map-reticle,lift-map/map-readout,route/route-editor}.ts'],
    rules: { 'no-restricted-syntax': ['error', ZOD_NAMESPACE, ...COPY_RULES] }
  }
);
