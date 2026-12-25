/** Installing the app: a button if the browser offers it, else the steps in its menu. */
import type { ComponentChildren } from 'preact';
import { Button, Icon } from '@av/ui';
import { canSaveAreas } from '../../core/feed.ts';
import { canInstall, install } from '../../core/install.ts';
import { define } from '../../core/run.ts';
import { PageHead } from '../../parts/Head.tsx';

/** A button of the browser, as an illustration. */
const BrowserButton = ({ children }: { readonly children: ComponentChildren }) => (
  <span class="button">{children}</span>
);
const Then = () => <Icon id="next" bold />;
const OnApple = () => (
  <>
    <BrowserButton>
      <Icon id="share" size="lg" />
    </BrowserButton>
    <Then />
    <BrowserButton>
      <Icon id="plus" size="lg" />
      Add to Home Screen
    </BrowserButton>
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
    <BrowserButton>
      <Icon id="more" size="lg" bold />
    </BrowserButton>
    <Then />
    <BrowserButton>Install app</BrowserButton>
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
      <PageHead title="" />
      <div class="install" data-scroll>
        <img src="/icons/icon-192.png" width="104" height="104" alt="" />
        <b>{canSaveAreas() ? 'Works offline' : 'Opens in its own window'}</b>
        <p>
          <Steps />
        </p>
      </div>
    </>
  );
}
define({ install });
