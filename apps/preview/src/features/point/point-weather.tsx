import { assessHour, type PointCardStars, type PointFrame } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { solarPosition } from '@av/solar';
import { classifySky, SKY_LABELS, skySymbolShapes, type Sky, type SkyShape, type WeatherLabel } from '@av/windgram/sky';
import { h, type VNode } from 'preact';
import type { PreviewStore } from '../../stores/app-store';
import { themeChrome, type MapTheme } from '../../themes/registry';

const readScalar = (frame: PointFrame, layer: LayerId): number | null => {
  const cell = frame.layers[layer];
  return cell?.status === 'valid' && cell.value !== null && Number.isFinite(cell.value) ? cell.value : null;
};

/** Checks whether a full sounding (`>= 4.5 km` AGL) has dry low/mid levels (`< 78%` RH below `5.5 km` AGL), confirming high-only cloud on models without `cloud-cover-high`. */
function profileHighCloudOnly(frame: PointFrame, totalCover: number | null, lowCover: number | null): boolean {
  if (totalCover === null || totalCover < 35 || (lowCover !== null && lowCover >= 22)) return false;
  const profile = frame.profile;
  if (profile?.status !== 'valid' || profile.levels.length < 4) return false;
  const groundM = profile.modelTerrainM ?? 0;
  const lowCeilM = groundM + 2000;
  const midCeilM = groundM + 5500;
  let checked = 0;
  let hasMidReach = false;
  for (const level of profile.levels) {
    if (level.heightM === null || level.temperatureC === null || level.dewPointC === null) continue;
    if (level.heightM >= groundM + 4500) hasMidReach = true;
    if (level.heightM > midCeilM) continue;
    checked++;
    const td = Math.min(level.temperatureC, level.dewPointC);
    const rh = 100 * Math.exp((17.67 * td) / (td + 243.5) - (17.67 * level.temperatureC) / (level.temperatureC + 243.5));
    if (rh >= (lowCover === null && level.heightM <= lowCeilM ? 72 : 78)) return false;
  }
  return hasMidReach && checked >= 3;
}

/** Classifies one forecast frame into a `Sky` symbol id. Nearby storms stay in the hazard row. */
function pointSkyId(frame: PointFrame | undefined, stars: PointCardStars | null): Sky {
  if (!frame) return 'unknown';
  const hour = stars ?? assessHour(frame, null);
  const storm = hour.hazards.some(item => item.id === 'storm');
  const rainMmHr = hour.rain.state === 'value' ? hour.rain.mmPerHour : null;
  const totalCover = readScalar(frame, 'cloud-cover-total');
  const lowCover = readScalar(frame, 'cloud-cover-low');
  const midCover = readScalar(frame, 'cloud-cover-mid');
  const highCover = readScalar(frame, 'cloud-cover-high');
  const lowOrOd = hour.lowCloud || frame.derived?.overdeveloped === true;
  return classifySky({
    storm,
    rainMmHr,
    tempC: readScalar(frame, 'sfc-temp-c'),
    dewPointC: readScalar(frame, 'sfc-dewpoint-c'),
    totalCover,
    lowCover,
    midCover,
    highCover,
    highCloudOnly: !lowOrOd && highCover === null && profileHighCloudOnly(frame, totalCover, lowCover),
    lowOrOd,
    weatherUnknown: hour.stormLevel.kind === 'unknown',
  });
}

/** One forecast sample's human-readable sky label. Nearby storms stay in the hazard row. */
export function pointWeather(frame: PointFrame | undefined, stars: PointCardStars | null): WeatherLabel {
  return SKY_LABELS[pointSkyId(frame, stars)];
}

export type Weather = WeatherLabel;

const SKY_BY_LABEL = Object.fromEntries(
  (Object.entries(SKY_LABELS) as [Sky, WeatherLabel][]).map(([id, label]) => [label, id]),
) as Readonly<Record<WeatherLabel, Sky>>;

export function pointHourFrame(point: PreviewStore['view']['point']['value']) {
  return point.series?.frames.find(f => Date.parse(f.validTime) === point.validMs);
}

export function PointSky({ point, frame = pointHourFrame(point), size, theme }: { frame?: PointFrame | undefined; point: PreviewStore['view']['point']['value']; size: number; theme?: MapTheme }) {
  const { at, validMs, card } = point;
  if (!at || validMs == null) return null;
  const dark = theme ? Boolean(themeChrome(theme).darkChrome) : false;
  return <WeatherIcon weather={pointWeather(frame, card?.stars ?? null)} night={!solarPosition(at.lat, at.lon, validMs).isDaylight} size={size} dark={dark} />;
}

const renderNode = ([tag, attrs, children]: SkyShape, key: number): VNode =>
  h(tag, { key, ...attrs } as Record<string, string | number>, children?.map(renderNode));

export function WeatherIcon({ weather, night, size, dark = false }: { weather: Weather; night: boolean; size: number; dark?: boolean }) {
  const sky = SKY_BY_LABEL[weather] ?? 'unknown';
  return (
    <svg width={size} height={size} viewBox="-12 -12 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label={weather} data-sky={sky}>
      <title>{weather}</title>
      {skySymbolShapes(sky, night, dark).map(renderNode)}
    </svg>
  );
}
