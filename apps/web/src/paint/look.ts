/** The look of the open theme. */
import { land, landUnderLayer, type LandTheme } from '@av/tokens';
import type { Theme } from '../core/design.ts';
import { S, shownLayer } from '../core/state.ts';
import { viewShade } from '../core/view.ts';

const styles = (): Readonly<Record<Theme, LandTheme>> => (shownLayer() ? landUnderLayer : land);
export const landNow = (): LandTheme => styles()[S.theme];
/** Whether the pages of the app are dark, and whether the land on the map is. */
export const isDarkPage = (): boolean => land[S.theme].pages === 'dark';
export const isDarkMap = (): boolean => landNow().isDark;
/** Whether the land on the screen is dark, also in the 3D view. */
export const isViewDark = (): boolean => viewShade()?.isDark ?? isDarkMap();
/** The same without the dusk, for the choice of colour scales. */
export const isSurfaceDark = (): boolean => viewShade()?.isSurfaceDark ?? isViewDark();
