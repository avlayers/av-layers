import type { ComponentProps } from 'preact';
import type { PointCard } from '../src/features/point/point-card';

export const cardCommands = {
  pointAction() {},
  pointElsewhere: () => null,
  selectReference() {},
  closePoint() {},
  revealPoint() {},
  openSite() {},
  copyPointCoords() {},
  hint() {},
  togglePacks() {},
  retryPacks() {},
  toggleSaved() {},
  renameSaved() {}
} satisfies ComponentProps<typeof PointCard>['commands'];
