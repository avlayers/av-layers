/** You: whose limits, which units, which look, and the way to the pages behind them. */
import { IconButton } from '@av/ui';
import { writeLink } from '../../core/link/index.ts';
import { define } from '../../core/run.ts';
import { isWide } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { clockNow, feed } from '../../core/world.ts';
import { PageHead } from '../../parts/Head.tsx';
import { GoLine } from '../Line.tsx';
import { Kinds, LimitSteppers } from './limits.tsx';
import { Looks } from './looks.tsx';

const Gap = () => <div class="setting-gap" />;
export function You() {
  /* the demo has nothing to install and no older app beside it */
  const isLive = !feed().invented;
  return (
    <>
      <PageHead title="">
        <IconButton
          act="words"
          icon="words"
          label={S.words ? 'Words are on. Tap for quiet' : 'Show words everywhere'}
          pressed={S.words}
        />
      </PageHead>
      <div data-scroll>
        <Kinds />
        <LimitSteppers />
        <Gap />
        <Looks />
        <Gap />
        <GoLine act="show:offline" icon="save" name="Saved areas" />
        <GoLine act="show:guide" icon="help" name="What the signs mean" />
        <GoLine act="show:sources" icon="models" name="Forecasts and sources" />
        <GoLine act="show:report" icon="message" name="Report a problem" />
        {isLive && <GoLine act="show:install" icon="phone" name="Put it on this phone" />}
        <GoLine act="show:privacy" icon="lock" name="Privacy" />
        <GoLine act="show:robot" icon="robot" name="AI assistants" />
        {isWide() && <GoLine act="show:keys" icon="kbd" name="Shortcut keys" />}
        {isLive && <GoLine act="v1" icon="swap" name="v1" />}
        <Gap />
      </div>
    </>
  );
}
define({
  /** The same view in the app of before (docs/swap.md). */
  v1() {
    const beside = document.querySelector('meta[name="v1"]')?.getAttribute('content') ?? '/v1/';
    location.assign(`${beside}${writeLink(S, clockNow())}`);
  }
});
