import { PRECIP_DRY_LIGHTNING } from '@av/contracts/weather';
import { assessHour, type HourAssessment, type PinnedBuild, type PointFrame } from '@av/client';
import { CLOUD_SUPPORT_MASK, cloudBandTops, SUPPORT_OVERDEVELOPED, type LayerId } from '@av/contracts/layers';
import { solarPosition } from '@av/solar';
import {
  classifySky,
  hasWarmMeltingLayerAloft,
  isProfileHighCloudOnly,
  RAIN_MIN_MM,
  SKY_LABELS,
  skySymbolShapes,
  type Sky,
  type SkyShape,
} from '@av/windgram/sky';
import { h, type VNode } from 'preact';
import type { PreviewStore } from '../../stores/app-store';

const readScalar = (frame: PointFrame, layer: LayerId): number | null => {
  const cell = frame.layers[layer];
  return cell?.status === 'valid' && cell.value !== null && Number.isFinite(cell.value) ? cell.value : null;
};

/** Classifies one forecast frame into a `Sky` symbol id. Nearby storms stay in the hazard row. */
export function pointSky(frame: PointFrame | undefined, stars: HourAssessment | null, build: PinnedBuild | null = null): Sky {
  if (!frame) return 'unknown';
  const hour = stars ?? assessHour(frame, build);
  const stormHazard = hour.hazards.find((item): item is Extract<typeof item, { id: 'storm' }> => item.id === 'storm');
  const rainMmHr = hour.rain.state === 'value' ? hour.rain.mmPerHour : null;
  const totalCover = readScalar(frame, 'cloud-cover-total');
  const lowCover = readScalar(frame, 'cloud-cover-low');
  const midCover = readScalar(frame, 'cloud-cover-mid');
  const highCover = readScalar(frame, 'cloud-cover-high');
  const cloudSupport = frame.layers['thermal-velocity']?.support ?? 0;
  const lowOrOd = hour.lowCloud || frame.derived?.overdeveloped === true || (cloudSupport & SUPPORT_OVERDEVELOPED) !== 0;
  const tempC = readScalar(frame, 'sfc-temp-c');
  const profile = frame.profile?.status === 'valid' ? frame.profile : null;
  return classifySky({
    storm: Boolean(stormHazard),
    dryLightning: stormHazard?.level === PRECIP_DRY_LIGHTNING,
    showery: hour.hazards.some(item => item.id === 'showers') || (cloudSupport & CLOUD_SUPPORT_MASK) !== 0,
    rainMmHr,
    tempC,
    dewPointC: readScalar(frame, 'sfc-dewpoint-c'),
    surfacePressureHpa: profile?.surfacePressureHpa ?? null,
    warmLayerAloft: (rainMmHr ?? 0) >= RAIN_MIN_MM && hasWarmMeltingLayerAloft(profile?.levels, tempC, profile?.modelTerrainM),
    totalCover,
    lowCover,
    midCover,
    highCover,
    highCloudOnly: isProfileHighCloudOnly({
      totalCover,
      lowCover,
      midCover,
      highCover,
      lowOrOd,
      cloudSupport,
      modelTerrainM: profile?.modelTerrainM,
      surfacePressureHpa: profile?.surfacePressureHpa,
      cloudBandTops: build ? cloudBandTops(build.manifest.model) : null,
      levels: profile?.levels ?? null,
    }),
    lowOrOd,
    weatherUnknown: hour.stormLevel.kind === 'unknown',
  });
}

export function pointHourFrame(point: PreviewStore['view']['point']['value']) {
  return point.series?.frames.find(f => Date.parse(f.validTime) === point.validMs);
}

export function PointSky(props: { frame?: PointFrame | undefined; point: PreviewStore['view']['point']['value']; build?: PinnedBuild | null; size: number }) {
  const { point, build = point.seriesBuild ?? null, size } = props;
  const { at, validMs, card } = point;
  if (!at || validMs == null) return null;
  const frame = 'frame' in props ? props.frame : pointHourFrame(point);
  const stars = frame && Date.parse(frame.validTime) === validMs ? card?.stars ?? null : null;
  return <WeatherIcon sky={pointSky(frame, stars, build)} night={!solarPosition(at.lat, at.lon, validMs).isDaylight} size={size} />;
}

const renderNode = ([tag, attrs, children]: SkyShape, key: number): VNode =>
  h(tag, { key, ...attrs } as Record<string, string | number>, children?.map(renderNode));

export function WeatherIcon({ sky, night, size }: { sky: Sky; night: boolean; size: number }) {
  const label = SKY_LABELS[sky];
  return (
    <svg class="glyph" width={size} height={size} viewBox="-12 -12 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label={label} data-sky={sky}>
      <title aria-hidden="true">{label}</title>
      {skySymbolShapes(sky, night).map(renderNode)}
    </svg>
  );
}
