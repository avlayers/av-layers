/**
 * A picture that explains itself. Who gets it has not learned the signs, so it carries words: the call, the reason, the place, the day.
 * One SVG, the same on the page and in the file that is sent.
 */
import { valueOf } from '@av/feed';
import { longest, PILOTS, REASONS, ROUTE_REASONS, VERDICTS, type PilotId, type Spot, type Verdict } from '@av/pilot';
import { light, type ColorName } from '@av/tokens';
import { escapeText, markSvg } from '@av/ui';
import { fromTo, launchBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS, hourOf } from '../core/time.ts';
import { dayLabel, feed, look, U, zonesAt } from '../core/world.ts';
import { numbered, type Bars } from '../paint/hills.ts';
import { picture } from '../paint/picture.ts';
import { text } from '../paint/text.ts';

export const SHOT_W = 362;
const HEAD_H = 70;
const HEAD_LONG = 86;
const PICTURE = 186;
const STRIP = 42;
const FOOT = 26;
const INSET = 10;
export interface Shot {
  readonly svg: string;
  readonly h: number;
  readonly words: string;
}

const FILL: Readonly<Record<Verdict, readonly [fill: string, ink: string, soft: string]>> = {
  ok: [light.ok, '#fff', light['ok-tint']],
  care: [light.care, light['on-care'], light['care-tint']],
  no: [light.no, '#fff', light['no-tint']],
  unknown: [light.tile, light.ink, light.tile]
};
/** Another drawing at a place inside this one. */
const inside = (svg: string, x: number, y: number, w: number, h: number): string =>
  svg.replace(
    /^<svg\b([^>]*)>/,
    (_, rest: string) =>
      `<svg x="${x}" y="${y}" width="${w}" height="${h}"${rest.replace(/ (?:width|height)="[^"]*"/g, '')}>`
  );
const cut = (words: string, most: number): string =>
  words.length > most ? `${words.slice(0, most - 1).trimEnd()}…` : words;

/** The call and why, and on the right the place and the time. A place with a long name gets a line of its own. */
interface HeadWords {
  readonly verdict: Verdict;
  readonly soft?: boolean;
  readonly title: string;
  readonly line: string;
  readonly place?: string;
  readonly time?: string;
}
const LETTER = 7.4;
const ROOM = SHOT_W - 80;
const headHeight = ({ line, place = '', time = '' }: Pick<HeadWords, 'line' | 'place' | 'time'>): number =>
  place.length * LETTER > 110 || (line.length + Math.max(place.length, time.length)) * LETTER > ROOM
    ? HEAD_LONG
    : HEAD_H;
function head(words: HeadWords): string {
  const { verdict, soft = false, title, line, place = '', time = '' } = words;
  const [strong, ink, tint] = FILL[verdict];
  const pale = soft && verdict !== 'no';
  const color = pale ? light.ink : ink;
  const h = headHeight(words);
  const long = h === HEAD_LONG && place !== '';
  const right = (y: number, said: string, weight: number): string =>
    text(SHOT_W - 12, y, escapeText(said), { size: 14, weight, color, align: 'end' });
  return (
    `<rect width="${SHOT_W}" height="${h}" fill="${pale ? tint : strong}"/>${inside(markSvg(verdict, 46, pale, !pale), 12, (h - 46) / 2, 46, 46)}` +
    text(68, 32, escapeText(cut(title, 22)), { size: 21, weight: 820, color }) +
    text(68, 53, escapeText(cut(line, Math.floor(ROOM / 6.6))), { size: 14, weight: 620, color }) +
    (long
      ? right(32, time, 620) +
        text(68, 73, escapeText(cut(place, Math.floor(ROOM / LETTER))), { size: 14, weight: 740, color })
      : place
        ? right(32, place, 740) + right(53, time, 620)
        : '')
  );
}
const wrap = (body: string, h: number, words: string): Shot => ({
  h,
  words,
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHOT_W} ${h}" width="${SHOT_W}" height="${h}" font-family="Inter, system-ui, sans-serif" role="img" aria-label="${escapeText(words)}"><defs><clipPath id="shot-clip"><rect width="${SHOT_W}" height="${h}" rx="14"/></clipPath></defs><g clip-path="url(#shot-clip)"><rect width="${SHOT_W}" height="${h}" fill="${light.paper}"/>${body}</g></svg>`
});

const NAMES: Readonly<Record<PilotId, string>> = { student: 'student', tandem: 'tandem', local: 'local', xc: 'XC' };
/** Whose limits: one of the four, or the pilot's own. */
export const limitsName = (): string => {
  const preset = PILOTS[S.pilot];
  return (['wind', 'gust', 'land', 'climb', 'gap'] as const).every(key => Math.abs(preset[key] - S.limits[key]) < 0.01)
    ? NAMES[S.pilot]
    : 'own';
};
/** The day in a few words. */
export function saysOf(bars: Bars): string {
  const hours = bars.map((bar, i) => [HOURS[i]!, bar] as const);
  const ok = longest(hours, 'ok');
  return ok
    ? `In limits ${fromTo(ok)}`
    : bars.some(({ verdict }) => verdict === 'care')
      ? 'Care all day'
      : bars.some(({ verdict }) => verdict === 'no')
        ? 'No all day'
        : 'Not known';
}
const foot = (y: number, left: string): string =>
  text(INSET, y, left, { size: 13, weight: 620 }) +
  text(SHOT_W - INSET, y, feed().invented ? 'Sample, windmark.app' : 'windmark.app', {
    size: 13,
    weight: 620,
    align: 'end'
  });
const stamp = (t: number): string => {
  const day = dayLabel(dayOf(t));
  return `${day.short} ${day.number}, ${U().clock(hourOf(t))}`;
};

/** A picture for somebody else is drawn in the light look, whatever this phone wears. */
function inLight<T>(draw: () => T): T {
  const { theme } = S;
  if (theme === 'slate') S.theme = 'stone';
  try {
    return draw();
  } finally {
    S.theme = theme;
  }
}
/** One launch at one hour, with its day under it. `bar: false` leaves the day out, for a page that has a real bar there. */
export function launchShot(spot: Spot, t: number, bar = true): Shot {
  const now = look(spot, t);
  const {
    call: { verdict, soft, reason }
  } = now;
  const bars = launchBars(spot, dayOf(t));
  const why = reason ? REASONS[reason].name : verdict === 'ok' ? 'All checks pass' : 'No forecast here';
  const words = { verdict, soft, title: VERDICTS[verdict], line: why, place: spot.name, time: stamp(t) };
  const top = headHeight(words);
  const h = top + PICTURE + (bar ? STRIP + FOOT + 10 : 0);
  const under = top + PICTURE + 8;
  const body =
    head(words) +
    inside(
      inLight(() => picture(spot, t, now, { w: SHOT_W, h: PICTURE, id: 'shot' })),
      0,
      top,
      SHOT_W,
      PICTURE
    ) +
    (bar
      ? inside(
          numbered(bars, SHOT_W - INSET * 2, STRIP, Math.round(hourOf(t))),
          INSET,
          under,
          SHOT_W - INSET * 2,
          STRIP
        ) + foot(under + STRIP + 18, `${saysOf(bars)}, ${limitsName()} limits`)
      : '');
  return wrap(body, h, `${spot.name}, ${stamp(t)}: ${VERDICTS[verdict]}${reason ? `, ${why.toLowerCase()}` : ''}`);
}
/** The open route: where, when, and the whole flight from the side. */
async function routeShot(): Promise<Shot | null> {
  const [{ routeNow, reliefOf, zonesOf }, { routeProfile }, { miniLine }] = await Promise.all([
    import('../route/model.ts'),
    import('../route/profile.ts'),
    import('./mini.ts')
  ]);
  const { points } = S.route;
  const flown = routeNow();
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return null;
  const { verdict, reason, metres, times } = flown;
  const day = dayLabel(dayOf(S.t));
  const title = `${U().distance(metres)}, start ${U().clock(hourOf(S.t))}`;
  const line = `Lands about ${U().clock(hourOf(times.at(-1)!))}, ${day.long}${reason && verdict !== 'ok' ? `. ${ROUTE_REASONS[reason].name}` : ''}`;
  const map = 214;
  const side = 104;
  return wrap(
    head({ verdict, title, line }) +
      `<svg y="${HEAD_H}" width="${SHOT_W}" height="${map}" viewBox="0 0 ${SHOT_W} ${map}">${miniLine(points, SHOT_W, map)}</svg>` +
      inside(
        inLight(() => routeProfile(flown, points, relief, zonesOf(points), SHOT_W, side)),
        0,
        HEAD_H + map,
        SHOT_W,
        side
      ) +
      foot(
        HEAD_H + map + side + 18,
        `${limitsName()} limits`.replace(/^./, letter => letter.toUpperCase())
      ),
    HEAD_H + map + side + FOOT,
    `${title}. ${line}`
  );
}
/** The open glide. null when the goal is farther than any wing gets. */
async function glideShot(): Promise<Shot | null> {
  const [{ glideNow }, { glideProfile }] = await Promise.all([
    import('../glide/model.ts'),
    import('../glide/profile.ts')
  ]);
  const now = glideNow();
  if (!now?.line || !now.verdict) return null;
  const { line, start, map, verdict, soft, zone } = now;
  const title = line.arrive >= 0 && line.ok ? `Arrives ${U().altitude(line.arrive)} up` : 'Too low';
  const words = `${zone ? `Through ${zone.name}. ` : ''}${start.spot?.name ?? 'Glide'}, ${U().distance(line.metres)}, ${stamp(S.t)}`;
  return wrap(
    head({ verdict, soft, title, line: words }) +
      inside(
        inLight(() => glideProfile(line, start, map.relief, zonesAt(start.at), SHOT_W, 150)),
        0,
        HEAD_H,
        SHOT_W,
        150
      ) +
      foot(HEAD_H + 150 + 18, `${S.wing.ratio}:1, ${U().wind(S.wing.speed)} ${U().units.wind}`),
    HEAD_H + 150 + FOOT,
    `${title}. ${words}`
  );
}
/** What is open, as a picture. */
export async function shotNow(): Promise<Shot | null> {
  if (S.pane === 'route' && S.route.points.length > 1) return routeShot();
  if (S.pane === 'glide') {
    const shot = await glideShot();
    if (shot) return shot;
  }
  return S.site ? launchShot(S.site, S.t) : null;
}

/** Colours by name become colours by value: a file cannot read the page's stylesheet. */
const plainColors = (svg: string): string =>
  svg.replace(/var\(--wm-([\w-]+)\)/g, (_, name: string) => light[name as ColorName] ?? light.ink);
/** The picture as a PNG, three times as sharp as the screen shows it. */
export async function pngOf({ svg, h }: Shot, scale = 3): Promise<Blob> {
  const image = new Image();
  const url = URL.createObjectURL(new Blob([plainColors(svg)], { type: 'image/svg+xml' }));
  try {
    image.src = url;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: SHOT_W * scale, height: h * scale });
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((done, fail) => {
      canvas.toBlob(blob => {
        if (blob) done(blob);
        else fail(new Error('No picture'));
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
