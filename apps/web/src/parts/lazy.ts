/** A shared import for a feature's commands, its view and idle preloading. Reads never request code. */
import { useLayoutEffect } from 'preact/hooks';
import { loadWithRetry } from '@av/feed';
import { render, toastNotLoaded } from '@av/state';

export interface Part<T> {
  readonly value: T | null;
  readonly load: () => Promise<T>;
}
export function part<T>(load: () => Promise<T>): Part<T> {
  let pending: Promise<T> | undefined;
  let value: T | null = null;
  return {
    get value() {
      return value;
    },
    load: () => {
      pending ??= load().then(
        result => {
          value = result;
          return result;
        },
        error => {
          pending = undefined;
          throw error;
        }
      );
      return pending;
    }
  };
}

/** Retry only for the lifetime of the consumer. The import itself can still finish and warm the cache. */
export function request<T>(feature: Part<T>): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  void loadWithRetry(() => feature.load(), toastNotLoaded, signal).then(
    () => {
      if (!signal.aborted) render();
    },
    () => {
      /* The owner stopped waiting. */
    }
  );
  return () => controller.abort();
}

export function usePart<T>(feature: Part<T>, wanted = true): T | null {
  useLayoutEffect(() => {
    if (wanted && !feature.value) return request(feature);
  }, [feature, wanted]);
  return feature.value;
}
