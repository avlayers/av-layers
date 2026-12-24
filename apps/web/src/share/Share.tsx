/** What other people get to see: a picture that explains itself, a link, and one page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import { valueOf } from '@av/feed';
import { distance, latLon, type Pos } from '@av/pilot';
import { Icon, Svg } from '@av/ui';
import type { IconName } from '@av/tokens/icons';
import { act, define, toast } from '../core/run.ts';
import { S } from '../core/state.ts';
import { HOURS, dayOf, hourOf } from '../core/time.ts';
import { clockNow, feed, landingAt, U, weekOf } from '../core/world.ts';
import { writeLink } from '../core/link.ts';
import { nameAround } from '../map/near.ts';
import { PageHead } from '../shell/Head.tsx';
import { miniMap } from './mini.ts';
import { pngOf, shotNow, type Shot } from './shot.ts';

const linkOut = (): string => `${location.origin}${location.pathname}${writeLink(S, clockNow(), Date.now())}`;
const Way = ({
  act: name,
  icon,
  label,
  strong
}: {
  readonly act: string;
  readonly icon: IconName;
  readonly label: string;
  readonly strong?: boolean;
}) => (
  <button class="button" data-act={name} data-tone={strong ? 'strong' : undefined}>
    <Icon id={icon} size={25} weight={2} />
    {label}
  </button>
);
/** The picture of what is open, made again when it changes. */
function useShot(): Shot | null {
  const [shot, set] = useState<Shot | null>(null);
  const key = `${S.pane}${S.site?.id}${S.t}`;
  useEffect(() => {
    let on = true;
    void shotNow().then(made => {
      if (on) set(made);
    });
    return () => {
      on = false;
    };
  }, [key]);
  return shot;
}
export function Share() {
  const shot = useShot();
  return (
    <>
      <PageHead title="" />
      <div class="share" data-scroll>
        {shot ? (
          <div class="shot">
            <Svg of={shot.svg} data-look="light" />
          </div>
        ) : (
          <div class="shot" data-wait />
        )}
        <div class="ways">
          <Way act="send" icon="message" label="Send" strong />
          <Way act="send-link" icon="link" label="Link" />
          <Way act="send-picture" icon="camera" label="Picture" />
          <Way act="show:driver" icon="car" label="Driver" />
        </div>
      </div>
    </>
  );
}

/* ---- the driver: one job, where and when ---- */
const FIELD_M = 1500;
const BEFORE_H = 0.35;
const AFTER_H = 0.5;
interface Pick {
  readonly at: Pos;
  readonly name: string;
  readonly t: number;
}
/** Where the open flight comes down, and when. */
function pickUp(end: Pos | null, lands: number | null): Pick | null {
  const spot = S.site;
  const landing = spot && valueOf(landingAt(spot));
  const at = end ?? landing?.at ?? spot?.at;
  if (!at) return null;
  const r = FIELD_M / 73;
  const field = (valueOf(feed().landings([at[0] - r, at[1] - r, at[0] + r, at[1] + r])) ?? [])
    .map(one => ({ one, d: distance(one.at, at) }))
    .sort((a, b) => a.d - b.d)[0];
  return {
    at,
    name: field && field.d < FIELD_M ? field.one.name : valueOf(feed().spot(latLon(at)))?.name || nameAround(at),
    t: lands ?? S.t + 0.5
  };
}
/** Rain or storm where he comes down, in the words of somebody who does not fly. */
function dryUntil(at: Pos, t: number): { readonly icon: IconName; readonly words: string } | null {
  const week = valueOf(weekOf(latLon(at)));
  const day = dayOf(t) * 24;
  const hours = HOURS.map(hour => ({ hour, air: week?.at(day + hour) ?? null }));
  if (!hours.some(({ air }) => air)) return null;
  const bad = hours.find(
    ({ hour, air }) => air && day + hour >= t - 3 && ((air.storm ?? 0) >= 2 || (air.rain ?? 0) > 0.3)
  );
  if (!bad) return { icon: 'sun', words: 'Dry all day' };
  const storm = (bad.air!.storm ?? 0) >= 2;
  const what = storm ? 'Storms' : 'Rain';
  const from = U().clock(bad.hour);
  return {
    icon: storm ? 'storm' : 'rain',
    words:
      day + bad.hour < t + 1.5
        ? `${what} from ${from}. The flight may end earlier, somewhere else`
        : `Dry until ${from}`
  };
}
export function Driver() {
  const [flight, set] = useState<{ readonly end: Pos; readonly t: number } | null>(null);
  const { t } = S;
  const route = S.pane === 'route' && S.route.points.length > 1;
  useEffect(() => {
    if (route)
      void import('../route/model.ts').then(({ routeNow }) => {
        const flown = routeNow();
        if (flown) set({ end: S.route.points.at(-1)!, t: flown.times.at(-1)! });
      });
  }, [route, t]);
  const pick = pickUp(flight?.end ?? (route ? S.route.points.at(-1)! : null), flight?.t ?? null);
  if (!pick) return <PageHead title="Pick up" />;
  const tens = (t: number, way: (v: number) => number) => U().clock(way(hourOf(t) * 6) / 6);
  const weather = dryUntil(pick.at, pick.t);
  const { lat, lon } = latLon(pick.at);
  return (
    <>
      <PageHead title="Pick up" />
      <div class="driver" data-scroll>
        <h2>{pick.name}</h2>
        <p class="driver-when">
          <b>{tens(pick.t, Math.round)}</b>
          {tens(pick.t - BEFORE_H, Math.floor)} to {tens(pick.t + AFTER_H, Math.ceil)}
        </p>
        <div class="driver-map">
          <Svg
            of={`<svg viewBox="0 0 358 250" width="100%" role="img" aria-label="Map of the landing">${miniMap(pick.at, 358, 250)}</svg>`}
          />
        </div>
        {weather && (
          <p class="driver-note">
            <Icon id={weather.icon} size={21} weight={2.1} />
            {weather.words}
          </p>
        )}
        <a
          class="button"
          data-tone="plan"
          data-wide
          href={`https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)},${lon.toFixed(5)}`}
          target="_blank"
          rel="noreferrer"
        >
          <Icon id="car" size={26} weight={2.1} />
          Drive there
        </a>
        <p class="quiet">Planned landing. The time follows the forecast.</p>
      </div>
    </>
  );
}

/* ---- ways out of the phone ---- */
const gone = (error: unknown): boolean => (error as { name?: string } | null)?.name === 'AbortError';
define({
  async send() {
    const url = linkOut();
    const shot = await shotNow();
    const text = shot?.words ?? 'Windmark';
    if (!navigator.share) {
      act(`copy:${url}`);
      return;
    }
    await navigator.share({ title: 'Windmark', text, url }).catch((error: unknown) => {
      if (!gone(error)) act(`copy:${url}`);
    });
  },
  'send-link'() {
    act(`copy:${linkOut()}`);
  },
  async 'send-picture'() {
    const shot = await shotNow();
    if (!shot) return;
    const blob = await pngOf(shot);
    const file = new File([blob], 'windmark.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] }).catch(() => {});
      return;
    }
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast('camera');
  }
});
