/** How the app gets onto this phone: with one tap where the browser offers it, else the taps that lead there. */
import type { ComponentChildren } from 'preact';
import { Button, Icon } from '@av/ui';
import { canInstall, install } from '../../core/install.ts';
import { define } from '../../core/run.ts';
import { keepsAreas } from '../../core/world.ts';
import { PageHead } from '../../parts/Head.tsx';

/** A picture of a button of the browser. */
const Theirs = ({ children }: { readonly children: ComponentChildren }) => <span class="button">{children}</span>;
const Then = () => <Icon id="next" size={20} weight={2.6} />;
const OnApple = () => (
  <>
    <Theirs>
      <Icon id="share" size={26} weight={2} />
    </Theirs>
    <Then />
    <Theirs>
      <Icon id="plus" size={24} weight={2.4} />
      Add to Home Screen
    </Theirs>
  </>
);
const OneTap = () => (
  <Button act="install" label="Install" tone="strong">
    <Icon id="phone" size={24} weight={2.2} />
    Install
  </Button>
);
const InMenu = () => (
  <>
    <Theirs>
      <Icon id="more" size={24} weight={2.6} />
    </Theirs>
    <Then />
    <Theirs>Install app</Theirs>
  </>
);
/** An iPad calls itself a Mac, but no Mac has a screen to touch. */
const isApple = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
function wayIn() {
  if (isApple()) return OnApple;
  return canInstall() ? OneTap : InMenu;
}
export function Install() {
  const Way = wayIn();
  return (
    <>
      <PageHead title="" />
      <div class="install" data-scroll>
        <img src="/icons/icon-192.png" width="104" height="104" alt="" />
        <b>{keepsAreas() ? 'Works with no signal' : 'Opens like an app'}</b>
        <p>
          <Way />
        </p>
      </div>
    </>
  );
}
define({ install });
