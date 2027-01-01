import { part, request } from '../parts/lazy.ts';

export function overlay<T>(load: () => Promise<T>) {
  const feature = part(load);
  let stop: (() => void) | undefined;
  return Object.assign(feature, {
    prepare(wanted: boolean) {
      if (wanted && !feature.value) stop ??= request(feature);
      else if (stop) {
        stop();
        stop = undefined;
      }
      return feature.value;
    }
  });
}

export const onDemand = overlay(() => import('./ondemand.ts').then(m => m.ON_DEMAND));
