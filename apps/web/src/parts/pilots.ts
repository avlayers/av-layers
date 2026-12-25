/** The four kinds of pilots, as the app shows and calls them. */
import type { PilotId } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';

interface Kind {
  readonly icon: IconName;
  readonly name: string;
  /** Within a sentence. */
  readonly word: string;
}
export const KINDS: Readonly<Record<PilotId, Kind>> = {
  student: { icon: 'learn', name: 'Student', word: 'student' },
  tandem: { icon: 'tandem', name: 'Tandem', word: 'tandem' },
  local: { icon: 'you', name: 'Local', word: 'local' },
  xc: { icon: 'xc', name: 'XC', word: 'XC' }
};
