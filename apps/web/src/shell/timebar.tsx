/**
 * The bar of time. Top: one day by the hour. Below it: every day, hanging like sheet tabs. Both draw the same hills, so "which day" and
 * "what hour" are one look. Drag the hours, drag the days, or press play.
 */
import { useMemo } from 'preact/hooks';
import { clamp, f, mix } from '@av/sky/math';
import { blankAt, hatch, Icon, markSvg, Svg } from '@av/ui';
import { barsOf, bestOf, hoursOf, sayDay, turned, type Hours } from '../core/bars.ts';
import { beat } from '../core/beat.ts';
import { setDay, shownHour, stopPlay, toward } from '../core/clockwork.ts';
import { animate, calm, halt } from '../core/motion.ts';
import { act, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { DAYS, dayOf, FIRST_HOUR, heldToDay, hourOf, HOURS, LAST_HOUR } from '../core/time.ts';
import { dayLabel, nowT, U } from '../core/world.ts';
import { flats, hillAt, hills, hourNumbers, NO_BAR, NO_BARS, signs, weather, wing, type Bars } from '../paint/hills.ts';
import { EDGE, GUTTER, TIME } from '../paint/text.ts';
import { useBeat, useWidth } from './hooks.ts';
import { frame, isBeside } from './size.ts';
import { slider, type Touch } from './sliders.ts';

const COUNT = HOURS.length;
const NIGHT = 26;
const HIGH = 44;
const TAB = 37;
const FLOOR = HIGH - 2;
const tall = (v: number): number => (v > 0.001 ? (v < 0.3 ? 12 + v * 16 : 17 + clamp((v - 0.3) / 0.7) * 21) : 0);
const small = (v: number): number => (v > 0.001 ? 3 + 19 * v : 0);

/** One day at the size of the hour bar. `blank` names a day nobody can fill. */
function dayArt(bars: Bars, w: number, day: number, blank: string | null = null): string {
  const hour = w / COUNT;
  const now = nowT();
  let art = blank
    ? blankAt(blank, 0, 2, w, 24) + hourNumbers(bars, hour, FLOOR - 2, 12.5)
    : weather(bars, 0, hour, 0, FLOOR, false) +
      flats(bars, 0, hour, FLOOR + 0.5, 3, 1.5) +
      hills(bars, 0, hour, FLOOR + 2, tall) +
      signs(bars, 0, hour, FLOOR, tall) +
      hourNumbers(bars, hour, FLOOR - 4, 12.5);
  if (day === dayOf(now)) {
    const x = (hourOf(now) - FIRST_HOUR + 0.5) * hour;
    art += `<rect width="${f(clamp(x, 0, w))}" height="${HIGH}" fill="var(--wm-sky-low)" fill-opacity=".62"/><path d="M${f(x - 4.5)} 0h9l-4.500 6z" fill="${TIME}"/>`;
  }
  return art;
}
const tabArt = (bars: Bars, w: number, blank: string | null): string => {
  const hour = (w - 7) / COUNT;
  if (blank)
    return `<svg width="${f(w)}" height="${TAB}" viewBox="0 0 ${f(w)} ${TAB}" aria-hidden="true">${hatch(`${blank}-tab`, 3.5, 17, w - 7, TAB - 20)}</svg>`;
  return `<svg width="${f(w)}" height="${TAB}" viewBox="0 0 ${f(w)} ${TAB}" aria-hidden="true">${weather(bars, 3.5, hour, 14, TAB - 2, true)}${flats(bars, 3.5, hour, TAB - 1.5, 2.2, 0)}${hills(bars, 3.5, hour, TAB - 0.5, small, { line: 1.3 })}</svg>`;
};
const same = (a: Bars, b: Bars): boolean =>
  a === b ||
  a.every((bar, i) => {
    const c = b[i]!;
    return (
      bar.verdict === c.verdict &&
      bar.soon === c.soon &&
      bar.soft === c.soft &&
      bar.sky === c.sky &&
      bar.sign === c.sign &&
      Math.abs(bar.height - c.height) < 0.005
    );
  });

interface Page {
  bars: Bars;
  blank: boolean;
  w: number;
  now: number;
  day: number;
  art: string;
  tab: string;
}
class Bar {
  /** Days the page is pushed, and the hour under the wing; both run on between whole numbers. */
  off = 0;
  mark = 12;
  w = 390;
  private readonly pages: Page[] = [];
  private seen = false;
  private to = 0;
  private lean = 0;
  private last = 12;
  /** The open day growing from its old shape into the new one. */
  private grow: { readonly from: Bars; readonly to: Bars; share: number } | null = null;
  drag: { x: number; readonly from: number; edge: number; timer: number } | null = null;
  bubble: { x: number; readonly html: string; readonly words: string } | null = null;
  readonly name: Hours;
  constructor(name: Hours) {
    this.name = name;
  }

  get first(): number {
    return Math.min(0, dayOf(S.t));
  }
  get hourW(): number {
    return (this.w - GUTTER - EDGE) / COUNT;
  }
  get dayW(): number {
    return this.w - GUTTER - EDGE;
  }
  get tabW(): number {
    return (this.w - 8) / DAYS;
  }
  /** Pixels of the wing from the left of the hours. */
  get x(): number {
    return this.drag ? this.drag.x : (this.mark - FIRST_HOUR + 0.5) * this.hourW;
  }

  /** Brings everything in line with the state; called on every draw. */
  sync(w: number): void {
    const fresh = !this.seen || w !== this.w;
    const day = dayOf(S.t) - this.first;
    const now = Math.floor(nowT() * 12);
    this.w = w;
    for (let i = 0; i < DAYS; i++) {
      const today = this.first + i;
      const answer = hoursOf(this.name, today);
      const bars = barsOf(answer);
      const blank = answer.state === 'blank';
      const old = this.pages[i];
      if (
        old &&
        old.w === w &&
        old.day === today &&
        old.blank === blank &&
        (today !== 0 || old.now === now) &&
        same(old.bars, bars)
      )
        continue;
      const name = blank ? `hours-${this.name}-${i}` : null;
      this.pages[i] = {
        bars,
        blank,
        w,
        now,
        day: today,
        art: dayArt(bars, this.dayW, today, name),
        tab: tabArt(bars, this.tabW, name)
      };
      if (i !== day || !old || old.day !== today || old.blank || blank || calm()) continue;
      const grow = (this.grow = { from: this.grow ? this.shape(i) : old.bars, to: bars, share: 0 });
      animate(`grow-${this.name}`, 340, share => {
        grow.share = share;
        if (share === 1 && this.grow === grow) this.grow = null;
        beat();
      });
    }
    this.seen = true;
    if (this.drag) return;
    const hour = shownHour();
    if (fresh || calm()) {
      halt(`pan-${this.name}`);
      this.off = this.to = day;
      this.mark = this.last = hour;
      return;
    }
    if (this.to !== day) {
      const from = this.off;
      this.to = day;
      animate(`pan-${this.name}`, 300 + 60 * Math.min(3, Math.abs(from - day)), share => {
        this.off = mix(from, day, share);
        beat();
      });
    }
    this.mark = hour;
  }
  bars(i: number): Bars {
    return this.pages[i]?.bars ?? NO_BARS;
  }
  /** The hills of a page as they stand right now. */
  shape(i: number): Bars {
    const { grow } = this;
    return !grow || i !== dayOf(S.t) - this.first
      ? this.bars(i)
      : grow.to.map((bar, k) => ({
          ...(bar.height > 0.001 ? bar : (grow.from[k] ?? NO_BAR)),
          height: mix(grow.from[k]?.height ?? 0, bar.height, grow.share)
        }));
  }
  page(i: number): string {
    return this.grow && i === dayOf(S.t) - this.first
      ? dayArt(this.shape(i), this.dayW, this.first + i)
      : (this.pages[i]?.art ?? '');
  }
  tab(i: number): string {
    return this.pages[i]?.tab ?? '';
  }

  /** The wing over the hill, or a dot where nobody flies, with the time under it. */
  marker(): string {
    const page = Math.round(clamp(this.off, 0, DAYS - 1));
    const h = hillAt(this.shape(page), this.mark - FIRST_HOUR + 0.5, tall);
    const fly = h > 9;
    const y = fly ? FLOOR - h - 6 : FLOOR - 27;
    const hour = hourOf(S.t);
    const words = hour % 1 ? U().clock(hour) : String(hour);
    const wide = words.length > 2 ? 44 : 27;
    this.lean = this.lean * 0.7 + clamp((this.mark - this.last) * 60, -14, 14) * 0.3;
    this.last = this.mark;
    const chip = `<rect x="${-wide / 2}" y="${FLOOR - 16}" width="${wide}" height="17.500" rx="6" fill="${TIME}" stroke="#fff" stroke-width="1.800"/><text y="${FLOOR - 2.8}" font-size="13.500" font-weight="800" fill="var(--wm-on-time)" text-anchor="middle" letter-spacing="-.3">${words}</text>`;
    /* under the open sky the line runs on from the picture above, and the wing flies up there */
    const joined = S.pane === 'launch' && S.page === 'sky' && !S.week && !isBeside();
    const top = joined ? -1 : fly ? y + 6 : FLOOR - 24;
    return (
      `<svg viewBox="-30 0 60 ${HIGH}" width="60" height="${HIGH}" aria-hidden="true"><path d="M0 ${f(top)}V${FLOOR - 16}" stroke="#fff" stroke-width="5"/><path d="M0 ${f(top)}V${FLOOR - 14}" stroke="${TIME}" stroke-width="2.600"/>${chip}` +
      (joined
        ? ''
        : fly
          ? `<g transform="translate(0 ${f(y)}) rotate(${f(this.lean)})">${wing(0.92)}</g>`
          : `<circle cy="${FLOOR - 24}" r="4.200" fill="${TIME}" stroke="#fff" stroke-width="2"/>`) +
      '</svg>'
    );
  }

  /* ---- fingers. Near an edge the days keep rolling, night and all, so a drag never hits a wall ---- */
  private timeAt(x: number): readonly [day: number, hour: number] {
    const page = this.dayW + NIGHT;
    const p = this.off * page + x;
    const i = clamp(Math.floor(p / page), 0, DAYS - 1);
    const rest = p - i * page;
    return rest > this.dayW + NIGHT / 2 && i < DAYS - 1
      ? [i + 1 + this.first, FIRST_HOUR]
      : [i + this.first, clamp(rest / this.hourW + FIRST_HOUR - 0.5, FIRST_HOUR, LAST_HOUR)];
  }
  pull(touch: Touch): void {
    this.drag ??= { x: 0, from: touch.clientX, edge: 0, timer: 0 };
    halt(`pan-${this.name}`);
    const { drag } = this;
    const x = (drag.x = clamp(touch.x * this.dayW, 0, this.dayW));
    const edge = x > this.dayW - 9 ? 1 : x < 9 ? -1 : 0;
    if (edge !== drag.edge) {
      drag.edge = edge;
      clearTimeout(drag.timer);
      if (edge && Math.abs(touch.clientX - drag.from) > 12)
        drag.timer = window.setTimeout(() => this.roll(performance.now(), 0), 260);
    }
    this.read();
  }
  private read(): void {
    if (!this.drag) return;
    const [day, hour] = this.timeAt(this.drag.x);
    const steps = S.pane === 'route' ? 4 : 1;
    const t = day * 24 + heldToDay(Math.round(hour * steps) / steps);
    this.mark = hour;
    toward(day * 24 + hour);
    if (t !== S.t) {
      S.t = t;
      render();
    }
    const bar = this.bars(dayOf(S.t) - this.first)[Math.round(heldToDay(hourOf(S.t))) - FIRST_HOUR] ?? NO_BAR;
    const name = dayLabel(dayOf(S.t)).short;
    this.bubble = {
      x: GUTTER + this.drag.x,
      words: `${name} ${U().clock(S.t)}`,
      html: bar.verdict === 'unknown' ? '' : markSvg(bar.verdict, 22, bar.soft)
    };
    beat();
  }
  private roll(was: number, held: number): void {
    requestAnimationFrame(now => {
      if (!this.drag?.edge) return;
      const dt = clamp(now - was, 0, 50) / 1000;
      const long = held + dt;
      const next = clamp(
        this.off + (this.drag.edge * (250 + 330 * clamp(long / 1.6)) * dt) / (this.dayW + NIGHT),
        0,
        DAYS - 1
      );
      const more = next !== this.off;
      this.off = next;
      this.read();
      if (more) this.roll(now, long);
    });
  }
  drop(): void {
    this.bubble = null;
    if (!this.drag) return;
    clearTimeout(this.drag.timer);
    /* the page may sit between two days: the finger's place moves with it onto the settled page */
    const day = dayOf(S.t) - this.first;
    const off = this.off;
    const x = this.drag.x;
    const mark = this.mark;
    const hour = hourOf(S.t);
    const goal = (hour - FIRST_HOUR + 0.5) * this.hourW;
    const drag = (this.drag = { ...this.drag, edge: 0 });
    this.to = day;
    animate(
      `pan-${this.name}`,
      260,
      share => {
        this.off = mix(off, day, share);
        drag.x = mix(x, goal, share);
        this.mark = mix(mark, hour, share);
        beat();
      },
      () => {
        this.drag = null;
        this.mark = hour;
        beat();
      }
    );
  }
  sayDay(): void {
    const day = dayOf(S.t);
    const bars = this.bars(day - this.first);
    const best = bestOf(bars);
    const { short, number } = dayLabel(day);
    this.bubble = {
      x: (day - this.first + 0.5) * this.tabW + 4,
      words: best
        ? `${short} ${number}  ${best[0] === best[1] ? best[0] : `${best[0]}–${best[1]}`}`
        : `${short} ${number}`,
      html: best
        ? markSvg(best[2].verdict, 22, best[2].soft)
        : bars.some(bar => bar.verdict === 'no')
          ? markSvg('no', 22, bars[0]!.soft)
          : ''
    };
    beat();
  }
}
const made = new Map<Hours, Bar>();
const barNamed = (name: string): Bar => {
  const own = name as Hours;
  let bar = made.get(own);
  if (!bar) made.set(own, (bar = new Bar(own)));
  return bar;
};

slider('bar', {
  sideways: true,
  start(touch) {
    stopPlay();
    S.scrub = true;
    barNamed(touch.arg).pull(touch);
  },
  move: touch => barNamed(touch.arg).pull(touch),
  end(touch) {
    barNamed(touch.arg).drop();
    S.scrub = false;
    toward(S.t);
    render();
  }
});
let opened = 0;
slider('days', {
  start(touch) {
    stopPlay();
    opened = dayOf(S.t);
    pickDay(touch);
  },
  move(touch) {
    pickDay(touch);
    if (Math.abs(touch.dx) > 7) barNamed(touch.arg).sayDay();
  },
  end(touch, tap) {
    const bar = barNamed(touch.arg);
    bar.bubble = null;
    /* the open day, tapped again, zooms out to all of them */
    if (tap && opened === dayOf(S.t)) act('week');
    else render();
  }
});
function pickDay({ x }: Touch): void {
  const day = Math.floor(clamp(x, 0, 0.999) * DAYS) + Math.min(0, dayOf(S.t));
  if (day !== dayOf(S.t)) {
    setDay(day);
    render();
  }
}

export function TimeBar({ hours = 'main' }: { readonly hours?: Hours }) {
  const [ref, w] = useWidth<HTMLDivElement>(frame.w);
  const bar = useMemo(() => barNamed(hours), [hours]);
  useBeat();
  bar.sync(w);
  const { first, dayW, tabW, bubble } = bar;
  const open = dayOf(S.t) - first;
  const page = dayW + NIGHT;
  return (
    <div class="timebar" ref={ref}>
      <button class="play" data-act="play" aria-label={S.play ? 'Stop' : 'Play the day'}>
        <Icon id={S.play ? 'pause' : 'play'} size={22} weight={2.2} fill={S.play ? 'none' : 'currentColor'} />
      </button>
      <div
        class="hours"
        data-slide={`bar:${hours}`}
        role="slider"
        tabIndex={0}
        aria-label="Hour"
        aria-valuemin={FIRST_HOUR}
        aria-valuemax={LAST_HOUR}
        aria-valuenow={hourOf(S.t)}
        aria-valuetext={`${dayLabel(dayOf(S.t)).long} ${U().clock(S.t)}`}
        style={{ '--w': `${f(dayW)}px` }}
      >
        <div class="pages">
          <div style={{ '--x': `${f(-bar.off * page)}px` }}>
            {Array.from(
              { length: DAYS },
              (_, i) =>
                Math.abs(i - bar.off) < 1.2 && (
                  <DayPage
                    key={first + i}
                    art={bar.page(i)}
                    at={i * page}
                    w={dayW}
                    night={i > 0}
                    hidden={i === open ? bar.x : null}
                  />
                )
            )}
          </div>
        </div>
        <span class="marker" style={{ '--x': `${f(bar.x - 30)}px` }}>
          <Svg of={bar.marker()} />
        </span>
      </div>
      <div class="days" data-slide={`days:${hours}`} role="tablist" aria-label="Day">
        <i class="open" style={{ '--x': `${f(bar.off * tabW)}px`, '--w': `${f(tabW)}px` }} />
        {Array.from({ length: DAYS }, (_, i) => {
          const day = first + i;
          const label = dayLabel(day);
          const turn = turned(hours, day);
          return (
            <button
              key={day}
              role="tab"
              aria-selected={i === open}
              data-weekend={/^S/.test(label.short) ? '' : undefined}
              data-key-act={i === open ? 'week' : `day:${day}`}
              aria-label={`${label.long} ${label.number}: ${sayDay(bar.bars(i))}${turn ? `. ${turn > 0 ? 'Better' : 'Worse'} than in the forecast before` : ''}`}
            >
              <Svg of={bar.tab(i)} />
              <b>
                {label.short} {label.number}
                {turn !== 0 && <i data-turn={turn > 0 ? 'up' : 'down'} />}
              </b>
            </button>
          );
        })}
        <i
          class="dot"
          style={{ '--x': `${f(bar.off * tabW + 3.5 + ((bar.mark - FIRST_HOUR + 0.5) * (tabW - 7)) / COUNT)}px` }}
        />
      </div>
      {bubble && (
        <div class="bubble" aria-hidden="true" style={{ '--x': `${f(clamp(bubble.x, 64, w - 64))}px` }}>
          <b>{bubble.words}</b>
          {bubble.html && <Svg of={bubble.html} />}
        </div>
      )}
    </div>
  );
}
/** Signs under the wing fade, so it never flies through one; the reason of its own hour stands in the head of the pane anyway. */
const SIGN = /<g data-sign="([-\d.]+)">/g;
function DayPage({
  art,
  at,
  w,
  night,
  hidden
}: {
  readonly art: string;
  readonly at: number;
  readonly w: number;
  readonly night: boolean;
  readonly hidden: number | null;
}) {
  const shown =
    hidden === null
      ? art
      : art.replace(SIGN, (tag, x: string) => (Math.abs(Number(x) - hidden) < 18 ? '<g opacity="0">' : tag));
  return (
    <div class="day" style={{ '--x': `${f(at)}px` }}>
      {night && <i class="night" />}
      <Svg
        of={`<svg viewBox="0 0 ${f(w)} ${HIGH}" width="${f(w)}" height="${HIGH}" aria-hidden="true">${shown}</svg>`}
      />
    </div>
  );
}
