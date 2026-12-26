import { Fab } from '@av/ui';

export const SettingsButton = ({ word }: { readonly word?: string }) => (
  <Fab act="show:settings" icon="settings" label="Settings" {...(word ? { word } : {})} />
);
