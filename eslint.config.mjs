import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/.wrangler/**', '**/output/**', '**/.cache/**', '**/.tools/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error'
    }
  },
  {
    files: ['packages/**/*.ts', 'packages/**/*.tsx'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['**/apps/**', '**/scripts/**'] }]
    }
  },
  {
    files: ['packages/{client,windgram}/src/**/*.{ts,tsx}', 'apps/preview/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: ['@av/contracts', '@av/contracts/models', '@av/forecast', '@av/forecast/frame', '@av/forecast/refinement'],
        patterns: ['**/apps/batch/**', '**/apps/api/**', '**/models.json']
      }]
    }
  },
  {
    // Preview views: markup through JSX and islands, style through custom properties, short copy (apps/preview/DESIGN.md).
    files: ['apps/preview/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: 'AssignmentExpression > MemberExpression.left:matches([property.name=/^(innerHTML|outerHTML)$/], [property.value=/^(innerHTML|outerHTML)$/]), CallExpression[callee.property.name="insertAdjacentHTML"], JSXAttribute[name.name="dangerouslySetInnerHTML"]',
          message: 'Only the imperative islands write HTML.'
        },
        {
          selector: 'JSXAttribute[name.name="style"] Property[key.type="Identifier"], JSXAttribute[name.name="style"] Property > Literal.key[value=/^(?!--)/], JSXAttribute[name.name="style"] > Literal, JSXAttribute[name.name="style"] > JSXExpressionContainer > :not(ObjectExpression, ConditionalExpression), JSXAttribute[name.name="style"] > JSXExpressionContainer > ConditionalExpression > :matches(.consequent, .alternate):not(ObjectExpression, Identifier[name="undefined"]), JSXAttribute[name.name="style"] SpreadElement',
          message: 'JSX style is an object literal of custom properties (--name).'
        },
        { selector: 'JSXText[value=/(\\S+\\s+){8}\\S/]', message: 'Keep JSX text to eight words.' },
        { selector: 'JSXAttribute[name.name="title"] Literal[value=/^.{41}/]', message: 'Keep titles to 40 characters.' }
      ]
    }
  },
  {
    files: ['apps/preview/src/features/{timeline/timeline-view,wind/wind-controls,lift-map/map-reticle,lift-map/map-readout,route/route-editor}.ts'],
    rules: { 'no-restricted-syntax': 'off' }
  }
);
