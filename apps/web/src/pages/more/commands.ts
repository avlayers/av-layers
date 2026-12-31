/** Commands of the rarely used pages. */
import { define, S } from '@av/state';
import { install } from '../../dom/install.ts';

define({
  install,
  'single-keys'() {
    S.hasNoLetterKeys = !S.hasNoLetterKeys;
  }
});
