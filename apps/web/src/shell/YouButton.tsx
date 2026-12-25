import { Fab } from '@av/ui';
import { S } from '../core/state.ts';
import { KINDS } from '../parts/pilots.ts';

export const YouButton = ({ word }: { readonly word?: string }) => (
  <Fab act="show:you" icon={KINDS[S.pilot].icon} label="You: limits and settings" {...(word ? { word } : {})} />
);
