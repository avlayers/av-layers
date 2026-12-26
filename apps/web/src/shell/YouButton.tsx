import { pilotOf } from '@av/pilot';
import { Fab } from '@av/ui';
import { limitsNow } from '../core/limits.ts';
import { KINDS } from '../parts/pilots.ts';

export const YouButton = ({ word }: { readonly word?: string }) => (
  <Fab act="show:you" icon={KINDS[pilotOf(limitsNow()) ?? 'local'].icon} label="Settings" {...(word ? { word } : {})} />
);
