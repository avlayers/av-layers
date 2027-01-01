/** Makes every tap of the journeys, and writes them with what is on the screen then into docs/journeys.md. `-u` updates the file. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FULL_PAGES, inPane, LAUNCH_PAGES, momentText, msOf, NEW_MAP, ROUTE_PAGES, S, type InPane } from '@av/state';
import { find, findAll, fullFeed, go, open, settle, textOf, use } from './app.ts';
import { JOURNEYS, type Step } from './journeys.ts';

/* ---- the taps ---- */
const nameOf = (el: Element): string => (el.getAttribute('aria-label') ?? el.textContent).trim();
/** The button with a name, or the first one with a longer name. */
function button(name: string): HTMLElement {
  /* The closed launch card already has its chart tabs in the DOM. A programmatic click bypasses inert. */
  const all = findAll('button');
  const enabled = (el: Element): boolean => !el.closest('[inert], [hidden], :disabled');
  const found =
    all.find(el => nameOf(el) === name && enabled(el)) ?? all.find(el => nameOf(el).startsWith(name) && enabled(el));
  if (!found) throw new Error(`No button "${name}" in ${screenName()}: ${all.map(nameOf).join(' | ')}`);
  return found;
}
async function make({ says, runs }: Step): Promise<void> {
  if (typeof runs === 'function') runs();
  else if (runs) return runs.startsWith('?') ? open(runs) : go(runs);
  else if (runs === undefined) button(says).click();
  await settle();
}
/** The text of an element without that of the elements in it. */
const ownText = (el: Element): string =>
  [...el.childNodes].map(node => (node.nodeType === Node.TEXT_NODE ? node.textContent : '')).join('');
const isOnScreen = (pattern: RegExp): boolean =>
  findAll('*').some(
    el => pattern.test((el.getAttribute('aria-label') ?? ownText(el)).trim()) && !el.closest('[inert], [hidden]')
  );

/* ---- what is on the screen ---- */
const PANES: Readonly<Record<InPane, string>> = {
  launch: 'Launch',
  board: 'Launches',
  layers: 'Layers',
  glide: 'Glide',
  route: 'Route',
  zone: 'Airspace',
  frame: 'Offline area'
};
/** The open pane with its page, over those below it. */
function screenName(): string {
  if (S.full) return S.full[0]!.toUpperCase() + S.full.slice(1);
  const page = textOf('.page-names [aria-selected=true]');
  const all = [...S.paneHistory.map(({ pane }) => pane), S.pane, S.isPicking ? ('layers' as const) : null];
  const panes = all.flatMap(pane => (pane ? PANES[pane] : []));
  return `${[S.relief ? '3D' : 'Map', ...panes].join(' › ')}${page && S.page ? `: ${page}` : ''}`;
}
/** Panes and pages that a journey led to. */
const visited = new Set<string | null>();
/** Without the panes below. */
const topOf = (screen: string): string => screen.split(' › ').at(-1)!;
/** What changes only with a tap that is for it. */
const context = () => ({
  place: S.site?.name ?? '',
  time: momentText(msOf(S.t)),
  layer: S.map.layer,
  altitude: S.map.height.kind === 'sea' ? `${S.map.height.metres} m` : S.map.height.kind,
  model: S.model ?? ''
});
type Context = ReturnType<typeof context>;
const changes = (from: Context, to: Context): string =>
  (Object.keys(from) as (keyof Context)[])
    .filter(key => from[key] !== to[key])
    .map(key => `${key} ${to[key]}`.trim())
    .join(', ');

/* ---- the document ---- */
const FILE = 'docs/journeys.md';
const [START, END] = ['<!-- journeys -->', '<!-- /journeys -->'];
const row = (...cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
const table = (names: readonly string[], rows: readonly string[]): readonly string[] => [
  row(...names),
  `|${'---|'.repeat(names.length)}`,
  ...rows,
  ''
];
const count = (n: number): string => `${n} ${n === 1 ? 'tap' : 'taps'}`;
const overview: string[] = [];
const chapters = new Map<string, string[]>();
/** The taps from screen to screen, by both of them. */
const ways = new Map<string, readonly [from: string, to: string, tap: string]>();
const map = (): readonly string[] => {
  const screens = [...new Set([...ways.values()].flatMap(([from, to]) => [from, to]))];
  return [
    '```mermaid',
    'flowchart LR',
    ...screens.map((name, i) => `  s${i}["${name}"]`),
    ...[...ways.values()].map(([from, to, tap]) => `  s${screens.indexOf(from)} -->|${tap}| s${screens.indexOf(to)}`),
    '```',
    ''
  ];
};

// Each question appends to the guide in the order of the pilot's decisions. Check the assembled guide last.
describe('pilot journeys', { shuffle: false }, () => {
  for (const [gate, questions] of Object.entries(JOURNEYS)) {
    chapters.set(gate, []);
    it.each(Object.entries(questions))('%s', async (question, steps) => {
      use(fullFeed);
      await open();
      Object.assign(S.map, NEW_MAP);
      await settle();
      const rows: string[] = [];
      let answered = screenName();
      for (const step of steps) {
        const { says, answer } = step;
        const [screen, before] = [topOf(screenName()), context()];
        await make(step);
        for (const view of [inPane(), S.page, S.full]) visited.add(view);
        if (answer) {
          expect(isOnScreen(answer[1]), `${says}: ${answer[1]}`).toBe(true);
          answered = topOf(screenName());
        }
        const next = topOf(screenName());
        if (next !== screen) ways.set(`${screen}|${next}`, ways.get(`${screen}|${next}`) ?? [screen, next, says]);
        rows.push(row(says || '–', screenName(), answer?.[0] ?? '', changes(before, context())));
      }
      const shown = context();
      const back: string[] = [];
      while (S.full || inPane() || S.relief) {
        find(S.full ? '[data-act=shut]' : '.corner[data-side=left] button').click();
        await settle();
        back.push(topOf(screenName()));
        if (back.length > 9) throw new Error(`No way back to the map: ${back.join(', ')}`);
      }
      expect({ ...context(), place: '' }).toEqual({ ...shown, place: '' });
      const taps = steps.filter(({ says }) => says).length;
      overview.push(row(question, answered, String(taps), String(back.length)));
      const text = [`### ${question}`, '', ...table(['Tap', 'Screen', 'Answer', 'Changes'], rows)];
      chapters
        .get(gate)!
        .push(...text, `${count(taps)}, ${count(back.length)} back${back.length ? `: ${back.join(', ')}` : ''}.`, '');
    });
  }
  it('need every pane and every page, apart from settings and what the law or a browser asks for', () => {
    const all = [...Object.keys(PANES), ...LAUNCH_PAGES, ...ROUTE_PAGES, ...FULL_PAGES];
    expect(all.filter(view => !visited.has(view))).toEqual(['keys', 'sources', 'privacy', 'install']);
  });
  it('are written down', async () => {
    const [head, , tail] = readFileSync(FILE, 'utf8').split(/<!-- \/?journeys -->/);
    const text = [
      head + START,
      '',
      ...table(['Question', 'View', 'Taps', 'Back'], overview),
      '## Screens',
      '',
      ...map(),
      ...[...chapters].flatMap(([gate, lines]) => [`## ${gate}`, '', ...lines]),
      END + tail
    ];
    await expect(text.join('\n')).toMatchFileSnapshot(`../../../${FILE}`);
  });
});
