/** Installing the app: a button if the browser offers it, else the steps in its menu. */
import { Button, Icon } from '@av/ui';
import { canSaveAreas } from '../../core/feed.ts';
import { canInstall, install } from '../../core/install.ts';
import { define } from '../../core/run.ts';
import { PageHead } from '../../parts/Head.tsx';

const Then = () => <Icon id="next" size="sm" bold />;
const OnApple = () => (
  <>
    Safari <Icon id="share" size="lg" />
    <Then />
    <Icon id="plus" size="lg" /> Add to Home Screen
  </>
);
const OneTap = () => (
  <Button act="install" label="Install" tone="strong">
    <Icon id="phone" size="lg" />
    Install
  </Button>
);
const InMenu = () => (
  <>
    Browser menu <Icon id="more" size="lg" bold />
    <Then />
    Install app
  </>
);
/** An iPad identifies itself as a Mac, but no Mac has a touch screen. */
const isApple = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
function stepsHere() {
  if (isApple()) return OnApple;
  return canInstall() ? OneTap : InMenu;
}
export function Install() {
  const Steps = stepsHere();
  return (
    <>
      <PageHead />
      <div class="install" data-scroll>
        <img src="/icons/icon-192.png" width="104" height="104" alt="" />
        <b>{canSaveAreas() ? 'Works offline' : 'Full screen, with its own icon'}</b>
        <p>
          <Steps />
        </p>
      </div>
    </>
  );
}
define({ install });
