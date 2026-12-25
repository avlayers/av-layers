/** Names and icons of the pilot types. */
import type { PilotId } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';

interface Kind {
  readonly icon: IconName;
  readonly name: string;
}
export const KINDS: Readonly<Record<PilotId, Kind>> = {
  student: { icon: 'learn', name: 'Student' },
  tandem: { icon: 'tandem', name: 'Tandem' },
  local: { icon: 'you', name: 'Local' },
  xc: { icon: 'xc', name: 'XC' }
};
