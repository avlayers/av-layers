/** CSS rules of both front ends ([DESIGN.md](apps/preview/DESIGN.md)); a `tokens.css` alone holds raw colours and the theme. */
const COLOUR = /^(color|fill|stroke|outline(-color)?|box-shadow|text-shadow|caret-color|background(-color|-image)?|border(-(top|right|bottom|left))?(-color)?)$/;
const COLOURS = { [`/${COLOUR.source}/`]: [/var\(/, /^url\(#/, /^(none|0|inherit)$/, /(^|\s)(transparent|currentcolor|Highlight)$/i] };
const RADIUS = String.raw`(0|var\(--wm-radius-[a-z0-9]+\))`;
/** v2 takes sizes, weights, corners, layers and tracking from packages/tokens. Numbers from 0 to 3 order the parts of one component. */
const TOKENS = {
  font: ['inherit'],
  'font-size': [/var\(--wm-(text|drawn)-/, 'inherit'],
  'font-weight': [/^var\(--wm-weight-/, 'inherit'],
  'letter-spacing': [/^var\(--wm-tracking/, 'normal', 'inherit'],
  'z-index': [/^var\(--wm-z-/, /^-?[0-3]$/],
  '/^border(-[a-z-]+)?-radius$/': [new RegExp(`^${RADIUS}( ${RADIUS})*$`), 'inherit']
};
/** Durations, and shadows with a blur. Rings have none. */
const LITERALS = {
  '/^(transition|animation)(-duration|-delay)?$/': [/(^|[\s,(])[\d.]+m?s\b/],
  'box-shadow': [/(^|, )(inset )?\S+ \S+ [1-9]\S* /]
};

export default {
  extends: ['stylelint-config-recommended'],
  rules: {
    // Layers and state attributes order the cascade; source-order specificity is not a signal here.
    'no-descending-specificity': null,
    'declaration-property-value-allowed-list': COLOURS,
    'color-no-hex': true,
    'color-named': 'never',
    'function-disallowed-list': ['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color'],
    'declaration-no-important': true,
    'declaration-property-unit-disallowed-list': { 'font-size': ['px'], '/^--av-text-/': ['px'] },
    'selector-max-id': 0,
    'selector-class-pattern': [/^(?!is-)/, { message: 'State lives in ARIA and data attributes, never an .is-* class' }],
    'selector-disallowed-list': [[/data-chrome/], { message: 'Only tokens.css reads data-chrome' }],
    'media-feature-name-allowed-list': ['max-width', 'min-width', 'max-height', 'min-height', 'orientation', 'hover', 'pointer', 'prefers-reduced-motion', 'prefers-contrast', 'forced-colors'],
    'media-feature-name-value-allowed-list': {
      'max-width': ['760px', '520px', '400px', '299px'], 'min-width': ['761px'], 'max-height': ['560px', '420px'], 'min-height': ['330px'], orientation: ['landscape'],
      hover: ['hover', 'none'], pointer: ['coarse'], 'prefers-reduced-motion': ['reduce'], 'prefers-contrast': ['more'], 'forced-colors': ['active']
    }
  },
  overrides: [
    { files: ['apps/web/src/styles/*.css', 'packages/{sky,ui}/**/*.css'], rules: {
      'declaration-property-value-allowed-list': { ...COLOURS, ...TOKENS },
      'declaration-property-value-disallowed-list': LITERALS
    } },
    // Standalone Windgram owns its chart palette and SVG classes.
    { files: ['packages/windgram/src/styles/*.css'], rules: {
      'declaration-property-value-allowed-list': null, 'color-no-hex': null, 'color-named': null, 'selector-class-pattern': null, 'declaration-property-unit-disallowed-list': null
    } },
    { files: ['**/styles/tokens.css', 'packages/tokens/tokens.css'], rules: { 'declaration-property-value-allowed-list': null, 'color-no-hex': null, 'color-named': null, 'function-disallowed-list': null, 'selector-disallowed-list': null, 'selector-max-id': null } },
    { files: ['**/styles/base.css', 'packages/windgram/src/styles/windgram-panel.css'], rules: { 'declaration-no-important': null } },
    { files: ['**/features/map/maplibre.css'], rules: { 'declaration-property-value-allowed-list': null, 'color-no-hex': null, 'function-disallowed-list': null, 'media-feature-name-allowed-list': null } }
  ]
};
