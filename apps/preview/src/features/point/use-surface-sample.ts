import { useEffect, useState } from 'preact/hooks';
import { readPointHour, type ForecastClient, type FrameSample, type GeoPoint, type PinnedBuild } from '@av/client';
import { online } from '../../platform/network';
import { parentLayers } from './parent-forecast';

type Reader = Partial<Pick<ForecastClient, 'sample' | 'profile'>>;

/** Key the row by run, frame and coordinates. Only read the hour where the scrub settles. */
export function useSurfaceSample(api: Reader, build: PinnedBuild, id: string, { lat, lon }: GeoPoint, profile = false) {
  const [frame, setFrame] = useState<FrameSample | null>();
  const connected = online.value;
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const timer = setTimeout(async () => {
      const layers = ([...parentLayers, 'wind-10m-u', 'wind-10m-v'] as const).filter(l => build.manifest.layers.includes(l));
      const hit = connected && !profile
        ? await api.sample?.(build, { lat, lon, frames: [id], layers, signal }).then(result => result.frames.find(f => f.id === id)).catch(() => null)
        : await readPointHour(api, build, id, { lat, lon }, signal);
      if (!signal.aborted) setFrame(hit ?? null);
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, build, id, lat, lon, connected, profile]);
  return frame;
}
