import { readStored, writeStored } from '../../platform/storage';
/** Single-character keys can be turned off (WCAG 2.1.4); the rest always work. */
const KEY = 'preview-single-keys';

/** Whether single-character shortcuts are on: on unless the pilot turned them off on this device. */
export function singleKeysEnabled(): boolean {
  return readStored(KEY) !== '0';
}

export function setSingleKeysEnabled(enabled: boolean): void {
  writeStored(KEY, enabled ? '1' : '0');
}
