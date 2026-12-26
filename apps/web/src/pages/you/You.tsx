/** The settings: limits, units and appearance, and links to the other pages. */
import { IconButton } from '@av/ui';
import { clockNow } from '../../core/clock.ts';
import { feed } from '../../core/feed.ts';
import { writeLink } from '../../core/link/index.ts';
import { define } from '../../core/run.ts';
import { isWide } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { PageHead } from '../../parts/Head.tsx';
import { linkTo, sendLink } from '../../share/send.ts';
import { GoLine } from '../Line.tsx';
import { Appearance } from './appearance.tsx';
import { Kinds, LimitSteppers } from './limits.tsx';

const Gap = () => <div class="setting-gap" />;
export function You() {
  /* the demo cannot be installed and has no v1 */
  const isLive = !feed().invented;
  return (
    <>
      <PageHead>
        <IconButton act="words" icon="words" label={S.words ? 'Hide labels' : 'Show labels'} pressed={S.words} />
      </PageHead>
      <div data-scroll>
        <Kinds />
        <LimitSteppers />
        <Gap />
        <Appearance />
        <Gap />
        <GoLine act="send-view" icon="share" name="Send this map" />
        <GoLine act="show:offline" icon="save" name="Saved areas" />
        <GoLine act="show:guide" icon="help" name="Guide" />
        <GoLine act="show:sources" icon="models" name="Models and sources" />
        <GoLine act="show:report" icon="message" name="Report a problem" />
        {isLive && <GoLine act="show:install" icon="phone" name="Install" />}
        <GoLine act="show:privacy" icon="lock" name="Privacy" />
        <GoLine act="show:robot" icon="robot" name="AI assistants" />
        {isWide() && <GoLine act="show:keys" icon="kbd" name="Keyboard shortcuts" />}
        {isLive && <GoLine act="v1" icon="swap" name="v1" />}
        <Gap />
      </div>
    </>
  );
}
define({
  'send-view': () => sendLink(linkTo({}), async () => undefined),
  /** Opens the same view in v1 (docs/swap.md). */
  v1() {
    const beside = document.querySelector('meta[name="v1"]')?.getAttribute('content') ?? '/v1/';
    location.assign(`${beside}${writeLink(S, clockNow())}`);
  }
});
