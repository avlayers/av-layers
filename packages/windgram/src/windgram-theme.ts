/** Chart themes, in menu order. The first is the default. */
export const WINDGRAM_THEMES = ['paper', 'navy', 'window'] as const;

export type WindgramTheme = (typeof WINDGRAM_THEMES)[number];
