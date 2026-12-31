/** Every test in the shared web worker starts and ends with fresh app state. */
import { afterEach } from 'vitest';
import { reset } from '@av/state';

afterEach(() => {
  reset();
});
