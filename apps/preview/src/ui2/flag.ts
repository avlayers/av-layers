import { readStored, safeStorage } from '../platform/storage';

const KEY = 'av.ui';

/** The redesigned shell is on when `?ui=2` asked for it; the choice is stored, since the app rewrites its query. `?ui=1` returns to the current shell. */
export function ui2Enabled(params: URLSearchParams): boolean {
  const asked = params.get('ui');
  try {
    if (asked === '2') safeStorage()?.setItem(KEY, '2');
    else if (asked !== null) safeStorage()?.removeItem?.(KEY);
  } catch { /* A blocked store: the choice lasts this page. */ }
  return asked === '2' || asked === null && readStored(KEY) === '2';
}
