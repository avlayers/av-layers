/** No signal. What was kept is an area, or a strip along a route, for a few days. Without a connection only that can be shown; everything else is unknown and looks unknown. */
import { valueOf, type KeptArea } from '@av/feed';
import { edges } from '@av/map';
import type { Pos } from '@av/pilot';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { Blank, Fab, Icon, IconButton, Svg } from '@av/ui';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { clockNow, dayLabel, feed, U } from '../core/world.ts';
import { mapStage } from '../map/MapView.tsx';
import { tool } from '../map/tools.ts';
import { Head, PageHead } from '../shell/Head.tsx';
import type { PaneView } from '../shell/panes.ts';
import { miniMap } from '../share/mini.ts';

const MB = 1_000_000;
const BLUES = [light.plan, '#7ba4ee', '#123a8c', '#afc9f6'];
const THUMB = 56;
const mb = (bytes: number): string => `${Math.round(bytes / MB)} MB`;

const ring = (share: number, stopped: boolean): string =>
  `<svg width="34" height="34" viewBox="0 0 36 36" fill="none" stroke-width="5" role="img" aria-label="${Math.round(share * 100)} percent"><circle cx="18" cy="18" r="14" stroke="var(--wm-line)"/><circle cx="18" cy="18" r="14" stroke="${stopped ? light.care : light.plan}" stroke-dasharray="${f(share * 88)} 100" stroke-linecap="round" transform="rotate(-90 18 18)"/></svg>`;
function strip(points: readonly Pos[], size: number): string {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const my = (Math.min(...ys) + Math.max(...ys)) / 2;
  const k = (size - 18) / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1);
  const path = points
    .map(([x, y], i) => `${i ? 'L' : 'M'}${f(size / 2 + (x - mx) * k)} ${f(size / 2 + (y - my) * k)}`)
    .join('');
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect width="${size}" height="${size}" rx="10" fill="#dde4d8"/><path d="${path}" stroke="#fff" stroke-width="15"/><path d="${path}" stroke="${light.plan}" stroke-width="3"/></svg>`;
}
function Thumb({ area: { extent } }: { readonly area: KeptArea }) {
  if ('line' in extent) return <Svg of={strip(extent.line, THUMB)} />;
  const [x0, y0, x1, y1] = extent.box;
  return (
    <Svg
      of={`<svg class="thumb" width="${THUMB}" height="${THUMB}" viewBox="0 0 ${THUMB} ${THUMB}" aria-hidden="true">${miniMap(
        [(x0 + x1) / 2, (y0 + y1) / 2],
        THUMB,
        THUMB,
        THUMB / (x1 - x0),
        [
          [x0, y0],
          [x0, y0]
        ]
      )}</svg>`}
    />
  );
}
function Area({ area }: { readonly area: KeptArea }) {
  const { id, name, bytes, made, days, share, stopped } = area;
  const clock = clockNow();
  const t = clock.t(made);
  const old = dayOf(t) < dayOf(clock.now);
  const done = share >= 1;
  return (
    <div class="line" data-size="tall">
      <Thumb area={area} />
      <b>
        {name}
        <small>
          {done ? (
            <>
              <span data-old={old ? '' : undefined}>
                {old && <Icon id="clock" size={14} weight={2.6} />}
                {dayLabel(dayOf(t)).short} {U().clock(hourOf(t))}
              </span>
              {days} d, {mb(bytes)}
            </>
          ) : (
            `${Math.round((bytes * share) / MB)} / ${mb(bytes)}`
          )}
        </small>
      </b>
      <span>
        {done ? (
          <>
            <IconButton act={`area-refresh:${id}`} icon="loop" label="Update now" size={22} />
            <IconButton act={`area-drop:${id}`} icon="trash" label="Delete" size={22} weight={2} />
          </>
        ) : (
          <>
            {stopped ? (
              <IconButton act={`area-refresh:${id}`} icon="loop" label="Stopped. Try again" size={22} />
            ) : (
              <IconButton act={`area-stop:${id}`} icon="close" label="Stop" size={20} />
            )}
            <Svg of={ring(share, stopped)} />
          </>
        )}
      </span>
    </div>
  );
}
export function Offline() {
  const areas = feed().areas();
  const value = valueOf(areas);
  const used = value?.list.reduce((sum, { bytes, share }) => sum + bytes * share, 0) ?? 0;
  return (
    <>
      <PageHead title="">
        {value && <IconButton act="frame" icon="plus" label="Save another area" weight={2.6} />}
      </PageHead>
      <div data-scroll>
        {value ? (
          <>
            {value.list.map(area => (
              <Area key={area.id} area={area} />
            ))}
            <div class="room">
              <div>
                {value.list.map((area, i) => (
                  <i
                    key={area.id}
                    style={{ '--w': `${(area.bytes / value.room) * 100}%`, '--c': BLUES[i % BLUES.length]! }}
                  />
                ))}
              </div>
              <p>
                <span>{mb(used)}</span>
                <span>{mb(value.room)}</span>
              </p>
            </div>
          </>
        ) : (
          <Blank icon="save" label="Saving areas for no signal is on its way" size="pane" />
        )}
      </div>
    </>
  );
}

/* ---- a frame on the map: this much, please ---- */
const LEAST = 130;
const MOST = 350;
const extent = () => {
  const { x, y, k } = S.map;
  const half = S.cut / k / 2;
  return { box: [x - half, y - half, x + half, y + half] } as const;
};
function Frame() {
  const areas = valueOf(feed().areas());
  return (
    <Head
      tone="plain"
      title={
        <span class="sizer">
          <IconButton act="cut:-1" icon="minus" label="Smaller" weight={2.6} />
          <output class="numbers">{areas ? mb(areas.weigh(extent())) : ''}</output>
          <IconButton act="cut:1" icon="plus" label="Larger" weight={2.6} />
        </span>
      }
    >
      <button class="button" data-tone="plan" data-act="area-keep" aria-label="Save this area">
        <Icon id="save" size={24} weight={2.3} />
      </button>
    </Head>
  );
}
export const framePane: PaneView = {
  Body: Frame,
  timeless: true,
  fixed: true,
  tool: true,
  Low: () => null,
  Top: () => (
    <div class="corner" data-side="left">
      <Fab act="close" icon="close" label="Cancel" />
    </div>
  )
};
tool('frame', {
  tap() {},
  hold() {},
  over(stage, c) {
    const [w, free] = edges(stage.size);
    const side = S.cut;
    const x = (w - side) / 2;
    const y = (free - side) / 2;
    const arm = 24;
    c.fillStyle = 'rgba(21,48,79,.42)';
    for (const [a, b, wide, high] of [
      [0, 0, w, y],
      [0, y + side, w, free - y - side],
      [0, y, x, side],
      [x + side, y, x, side]
    ] as const)
      c.fillRect(a, b, wide, high);
    c.strokeStyle = light.plan;
    c.lineWidth = 4;
    c.strokeRect(x, y, side, side);
    c.lineWidth = 8;
    c.lineCap = 'square';
    for (const [a, b, p, q] of [
      [x, y, 1, 1],
      [x + side, y, -1, 1],
      [x, y + side, 1, -1],
      [x + side, y + side, -1, -1]
    ] as const) {
      c.beginPath();
      c.moveTo(a + p * arm, b);
      c.lineTo(a, b);
      c.lineTo(a, b + q * arm);
      c.stroke();
    }
  }
});
define({
  frame() {
    S.full = null;
    S.trail = [];
    S.pane = 'frame';
    S.page = null;
    S.site = null;
    S.cut = 250;
  },
  cut(by) {
    S.cut = clamp(S.cut + Number(by) * 30, LEAST, Math.min(MOST, (mapStage()?.size.w ?? MOST) - 20));
  },
  'area-keep'() {
    valueOf(feed().areas())?.keep(nameHere() || dayLabel(dayOf(clockNow().now)).long, extent());
    S.pane = null;
    S.full = 'offline';
  },
  'area-refresh'(id) {
    valueOf(feed().areas())?.refresh(id);
  },
  'area-stop'(id) {
    valueOf(feed().areas())?.stop(id);
  },
  'area-drop'(id) {
    valueOf(feed().areas())?.drop(id);
  }
});
/** What the map calls its middle: the nearest town. */
function nameHere(): string {
  const names = mapStage()?.land?.names() ?? [];
  const { x, y } = S.map;
  return (
    names
      .filter(({ rank }) => rank < 3)
      .map(name => ({ name, d: Math.hypot(name.at[0] - x, name.at[1] - y) }))
      .sort((a, b) => a.d - b.d)[0]?.name.text ?? ''
  );
}
