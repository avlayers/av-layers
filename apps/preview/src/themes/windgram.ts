import type { WindgramTheme } from '@av/windgram';

/** Chart menu, in order. The first is the default. Ids are `WindgramTheme`. */
export const CHART_THEMES: readonly { id: WindgramTheme; label: string; swatch: string; ink?: 'dark' }[] = [
  { id: 'paper', label: 'Paper', swatch: 'linear-gradient(#eef3f8 62%,#f2c12e 0 80%,#3ec483 0)', ink: 'dark' },
  { id: 'navy', label: 'Navy', swatch: '#16324f' },
  { id: 'window', label: 'Window', swatch: 'linear-gradient(#f8fafc 46%,#0f1a26 0)' },
];

export const parseChartTheme = (value: string | null | undefined): WindgramTheme | null =>
  CHART_THEMES.some(theme => theme.id === value) ? value as WindgramTheme : null;

export const WG_THEME_STORAGE_KEY = 'preview-windgram-theme';
export const DEFAULT_CHART_THEME: WindgramTheme = CHART_THEMES[0].id;
