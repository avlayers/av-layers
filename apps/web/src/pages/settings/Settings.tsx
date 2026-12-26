/** The settings: limits, units and appearance, links to the other pages, and the version of the app. */
import { Switch } from '@av/ui';
import { feed } from '../../core/feed.ts';
import { define } from '../../core/run.ts';
import { isWide } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { PageHead } from '../../parts/Head.tsx';
import { linkTo, sendLink } from '../../share/send.ts';
import { CONTACT, reportLink } from '../contact.ts';
import { GoLine, LinkLine } from '../Line.tsx';
import { Appearance, UnitRows } from './appearance.tsx';
import { LimitRows } from './limits.tsx';
import { Versions } from './Versions.tsx';

const Pages = () => (
  <section>
    <GoLine act="send-view" icon="share" name="Share this view" />
    <GoLine act="show:offline" icon="save" name="Offline areas" />
    <GoLine act="show:guide" icon="help" name="Guide" />
    <GoLine act="show:sources" icon="models" name="Data sources" />
    <LinkLine href={reportLink()} icon="message" name="Report a problem" small={CONTACT} />
    {/* the demo cannot be installed */}
    {!feed().invented && <GoLine act="show:install" icon="phone" name="Install app" />}
    <GoLine act="show:privacy" icon="lock" name="Privacy" />
    {isWide() && <GoLine act="show:keys" icon="kbd" name="Keyboard shortcuts" />}
  </section>
);
export const Settings = () => (
  <>
    <PageHead />
    <div class="settings" data-scroll>
      <LimitRows />
      <UnitRows />
      <section>
        <h2>Display</h2>
        <Appearance />
        <Switch act="words" label="Labels" on={S.words}>
          Labels
        </Switch>
      </section>
      <Pages />
      <Versions />
    </div>
  </>
);
define({
  'send-view': () => sendLink(linkTo({}), async () => undefined),
  words() {
    S.words = !S.words;
  }
});
