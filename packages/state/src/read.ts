/** State for views. Both entry points refer to the same live objects. */
import { frame as size } from './size.ts';
import { S as state } from './state.ts';

type ViewOf<T> = T extends (...args: never[]) => unknown ? T : { readonly [K in keyof T]: ViewOf<T[K]> };
export const S: ViewOf<typeof state> = state;
export const frame: Readonly<typeof size> = size;

export { zonesOver } from './airspace.ts';
export { assess, assessAll, assessNow, markOf, stillLoading, type Assessment } from './assessment.ts';
export { barsOf, GLIDE_DOWN, goodHours, liftIn, noBars, type Bars } from './bar.ts';
export { dayBars, forecastPlace, launchBars, modelBars, openBar, passingT, readBars } from './bars.ts';
export {
  clockNow,
  dayLabel,
  dayText,
  hoursThere,
  missedMoment,
  missedText,
  momentParts,
  momentText,
  msOf,
  nowT,
  timeText
} from './clock.ts';
export { firstBarDay, shownT } from './clockwork.ts';
export { placeText, type ArgumentOf, type Command } from './commands.ts';
export { cursorOver } from './cursor.ts';
export { canSaveAreas, chosen, dataVersion, isInvented, isOnline, runsAtMiddle } from './feed.ts';
export { runAt, runText, stableOrigin } from './forecast.ts';
export { format, heightText, isAbove } from './format.ts';
export { whyMissing, type Lack } from './lack.ts';
export { lazyUntilLoaded, loaded } from './lazy.ts';
export { limitsNow, limitsOf, verdictAtLaunch } from './limits.ts';
export { isStill } from './motion.ts';
export { hasRouteBelow, isReliefLast } from './navigation.ts';
export { isSavingData, knowsWifi } from './net.ts';
export { isSamePlace, launchAt, siteNow } from './placeat.ts';
export { reasonWithValue } from './reasons.ts';
export { CLEARANCE, isSameLine, keptRoute } from './routes.ts';
export { isLoadingCommand } from './run.ts';
export { BIG, inPane, isLandscape, isPaneFull, isShort, isWide, listWidth, paneWidth, type InPane } from './size.ts';
export {
  GUIDE_PAGES,
  isIn3d,
  isWindShown,
  LAUNCH_PAGES,
  launchPage,
  middle,
  OPACITY,
  openPlace,
  OVERLAYS,
  positionNow,
  ROUTE_PAGES,
  shownLayer,
  XC_SHAPES,
  XC_WINDOWS,
  XC_WING_NAMES,
  type FullPage,
  type GuidePage,
  type LaunchPage,
  type Message,
  type Overlay,
  type RoutePage,
  type SavedRoute
} from './state.ts';
export {
  dayHours,
  dayOf,
  DAYS,
  firstHour,
  forecastHourMs,
  hourOf,
  lastHour,
  noonOf,
  offsetOf,
  weekDays,
  wholeHour
} from './time.ts';
export { trendOf, type Trend } from './trend.ts';
export { isInView, viewNorth } from './view.ts';
export { XC_WING_OPTIONS } from './xc-wings.ts';
