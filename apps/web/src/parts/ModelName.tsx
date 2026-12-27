/** A forecast model beside its hours: 'ICON' and '7 km'. */
import type { Run } from '@av/feed';

/** The name without its region, which the grid already tells: ICON-EU, WRF Caucasus. */
export const familyOf = (name: string): string => name.split(/[- ]/)[0]!;

export const ModelName = ({ run: { name, gridKm } }: { readonly run: Run }) => (
  <span class="model-name">
    <b>{familyOf(name)}</b>
    <small>{gridKm} km</small>
  </span>
);
