import type { PilotId } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Fab } from '@av/ui';
import { S } from '../core/state.ts';

const PILOTS: Readonly<Record<PilotId, IconName>> = { student: 'learn', tandem: 'tandem', local: 'you', xc: 'xc' };
export const YouButton = ({ word }: { readonly word?: string }) => (
  <Fab act="show:you" icon={PILOTS[S.pilot]} label="You: limits and settings" {...(word ? { word } : {})} />
);
