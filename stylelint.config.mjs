/** Preview chrome CSS rules ([DESIGN.md](apps/preview/DESIGN.md)); `tokens.css` alone holds raw values and the theme. */
const COLOUR = /^(color|fill|stroke|outline-color|box-shadow|background(-color|-image)?|border(-(top|right|bottom|left))?(-color)?)$/;

export default {
  rules: {
    'declaration-property-value-allowed-list': { [`/${COLOUR.source}/`]: [/var\(/, /^url\(#/, /^(none|0|inherit)$/, /(^|\s)(transparent|currentcolor)$/i] },
    'declaration-no-important': true,
    'selector-max-id': 0,
    'selector-class-pattern': [/^(?!is-)/, { message: 'State lives in ARIA and data attributes, never an .is-* class' }],
    'selector-disallowed-list': [[/data-chrome/], { message: 'Only tokens.css reads data-chrome' }],
    'media-feature-name-allowed-list': ['max-width', 'min-width', 'max-height', 'hover', 'pointer', 'prefers-reduced-motion'],
    'media-feature-name-value-allowed-list': {
      'max-width': ['760px', '400px'], 'min-width': ['761px'], 'max-height': ['560px'],
      hover: ['hover', 'none'], pointer: ['coarse'], 'prefers-reduced-motion': ['reduce']
    }
  },
  overrides: [
    { files: ['**/styles/tokens.css'], rules: { 'declaration-property-value-allowed-list': null, 'selector-disallowed-list': null, 'selector-max-id': null } },
    { files: ['**/styles/base.css'], rules: { 'declaration-no-important': null } }
  ]
};
