import { pilotOf } from '@av/pilot';
import { Fab } from '@av/ui';
import { S } from '../core/state.ts';
import { KINDS } from '../parts/pilots.ts';

export const YouButton = ({ word }: { readonly word?: string }) => (
  <Fab act="show:you" icon={KINDS[pilotOf(S.limits) ?? 'local'].icon} label="Settings" {...(word ? { word } : {})} />
);
