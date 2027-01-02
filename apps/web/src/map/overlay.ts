import { render } from '@av/state';
import { part, request } from '../parts/lazy.ts';

/** A failed optional import can wait until the next use after the retry interval, without a loading message. */
export function optional<T>(load: () => Promise<T>, retryMs: number) {
  let pending = false;
  let value: T | undefined;
  return (wanted = true) => {
    if (wanted && !pending) {
      pending = true;
      void load().then(
        result => {
          value = result;
          render();
        },
        () =>
          setTimeout(() => {
            pending = false;
          }, retryMs)
      );
    }
    return value;
  };
}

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
