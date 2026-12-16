import { expect, it } from 'vitest';
import { SHORTCUT_LIST } from '../features/controls/shortcut-list';
import { helpGroups } from './help';

it('shows every listed shortcut beside the control it reaches', () => {
  const shown = new Set(helpGroups(null).flatMap(group => group.rows).flatMap(row => row.keys ?? []));
  // The four Fields and four overlays each carry their own letter; `?` opens the sheet itself.
  const own = new Set(['L / T / C / K', 'W / O / R / I', '?']);
  expect(SHORTCUT_LIST.map(item => item.keys).filter(keys => !shown.has(keys) && !own.has(keys))).toEqual([]);
  expect(['L', 'T', 'C', 'K', 'W', 'O', 'R', 'I'].filter(letter => !shown.has(letter))).toEqual([]);
});
