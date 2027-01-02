// The keys of the Windgram and the Sounding in the layer Key's form (host ui/key.css): titled groups of chips with the samples of @av/charts.

import type { DisplayUnits } from '@av/client';
import { barbSamples, CHART_CLOUDS, CHART_LINES, CHART_ROWS, CLIMB_RATE, climbSteps, cloudSample, lineSample, rowSample, SOUNDING_ROWS, soundingSample, weatherSamples, windLimits, type Entry } from '@av/charts';
import { fillQuantities, type Format } from '@av/pilot';
import { drawingText, type DrawingParts } from '@av/sky/svg';
import { keyGroup } from './key-markup.ts';
import { formatFor } from './view.ts';
import { escapeMarkup as escape } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';

/** A chip: a sample and its name; what it means shows on hover. */
const chip = ({ units }: Format, sample: DrawingParts, name: string, entry: readonly (string | undefined)[] = []) => {
  const title = entry.filter(Boolean).map(text => fillQuantities(text!, units)).join('. ');
  return `<span class="mini-chip"${title ? ` title="${escape(title)}"` : ''}>${drawingText(sample)}${escape(name)}</span>`;
};
const rows = (format: Format, of: readonly (readonly [id: string, name: string, ...entry: Entry])[], sample: (id: never) => DrawingParts) =>
  of.map(([id, name, ...entry]) => chip(format, sample(id as never), name, entry));
const winds = (format: Format, samples: readonly { readonly art: DrawingParts; readonly text: string }[]) =>
  keyGroup(`Wind (${format.units.wind})`, samples.map(({ art, text }) => chip(format, art, text)));
/** The charts of a theme other than Paper are dark. */
const legend = (theme: WindgramTheme, groups: readonly string[]) =>
  `<div class="windgram-legend" data-look="${theme === 'paper' ? 'light' : 'dark'}">${groups.join('')}</div>`;

export function windgramKeyMarkup(units: DisplayUnits, theme: WindgramTheme, south: boolean): string {
  const { format } = formatFor(units);
  const steps = climbSteps(format).map(({ step, text }) =>
    `<div class="key-stop" role="listitem" data-lift="${step}"><span style="--swatch-bg:var(--lift)"></span><span>${escape(text)}</span></div>`);
  return legend(theme, [
    `<p class="key-title" title="${escape(fillQuantities(CLIMB_RATE, format.units))}">Climb (${escape(format.units.climb)})</p>`,
    `<div class="key-ramp" data-banded="" role="list" aria-label="Climb rate">${steps.join('')}</div>`,
    keyGroup('Lines', rows(format, CHART_LINES, lineSample)),
    keyGroup('Marks', rows(format, CHART_ROWS, id => rowSample(id, format))),
    keyGroup('Clouds', CHART_CLOUDS.map((cloud, i) => chip(format, cloudSample(cloud, i), cloud.name))),
    keyGroup('Weather', weatherSamples().map(({ name, art }) => chip(format, art, name))),
    winds(format, [...barbSamples(format, south), ...windLimits(format)]),
  ]);
}

export function soundingKeyMarkup(units: DisplayUnits, theme: WindgramTheme): string {
  const { format } = formatFor(units);
  return legend(theme, [keyGroup('Air', rows(format, SOUNDING_ROWS, soundingSample)), winds(format, windLimits(format))]);
}
