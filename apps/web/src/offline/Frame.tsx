/** Selecting an area on the map to save it for offline use: its size, and Download while nothing stops it. */
import { Icon, IconButton, Loading } from '@av/ui';
import { Head } from '../parts/Head.tsx';
import type { PaneView } from '../parts/panes.ts';
import { sizeText } from './size.ts';
import { frameNow, type FrameNow } from './square.ts';
import { paneIcons } from '@av/tokens/pane-icons';

const COVERED = { whole: 'Saved', active: 'Downloading', waiting: 'Waiting', stopped: 'Stopped' } as const;
/** The size, or why the frame does not download. */
function Size({ weight, tooLong, covered, isOffline }: FrameNow) {
  if (isOffline)
    return (
      <span data-care="">
        <Icon id="nosignal" size="xs" />
        Offline
      </span>
    );
  if (covered) return <>{COVERED[covered]}</>;
  if (tooLong !== null) return <span data-care="">{tooLong} km</span>;
  if (weight.state === 'loading') return <Loading label="Loading" />;
  if (weight.state === 'blank') return null;
  const { bytes, fits } = weight.value;
  return fits ? <>{sizeText(bytes)}</> : <span data-care="">{sizeText(bytes)}</span>;
}
function Frame() {
  const now = frameNow();
  return (
    <Head
      tools={
        <span class="sizer">
          <IconButton act="area-size:-1" icon={paneIcons.minus} label="Smaller" word="" bold />
          <output class="numbers">{now && <Size {...now} />}</output>
          <IconButton act="area-size:1" icon="plus" label="Larger" word="" bold />
        </span>
      }
    >
      <button class="button" data-tone="plan" data-act="area-keep" aria-label="Download" disabled={!now?.canKeep}>
        <Icon id="save" size="lg" />
      </button>
    </Head>
  );
}
export const framePane: PaneView = {
  Body: Frame,
  isAlone: true
};
