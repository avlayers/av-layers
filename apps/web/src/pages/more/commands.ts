/** Commands of the rarely used pages. */
import { update, define, S } from '@av/state';
import { install } from '../../dom/install.ts';

define({
  install,
  'single-keys'() {
    update(S, { hasNoLetterKeys: !S.hasNoLetterKeys });
  }
});
