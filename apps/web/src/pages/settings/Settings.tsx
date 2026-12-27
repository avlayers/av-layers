/** The settings: limits, units and appearance, links to the other pages, and the version of the app. */
import type { IconName } from '@av/tokens/icons';
import { Switch } from '@av/ui';
import { feed } from '../../core/feed.ts';
import { define } from '../../core/run.ts';
import { isWide } from '../../core/size.ts';
import { S, type FullPage } from '../../core/state.ts';
import { PageHead } from '../../parts/Head.tsx';
import { nameOfPage } from '../../parts/panes.ts';
import { linkTo, sendLink } from '../../share/send.ts';
import { CONTACT, reportLink } from '../contact.ts';
import { GoLine, LinkLine } from '../Line.tsx';
import { Appearance, UnitRows } from './appearance.tsx';
import { LimitRows } from './limits.tsx';
import { Versions } from './Versions.tsx';

const PageLine = ({ id, icon }: { readonly id: FullPage; readonly icon: IconName }) => (
  <GoLine act={`show:${id}`} icon={icon} name={nameOfPage(id)!} />
);
const Pages = () => (
  <section>
    <PageLine id="guide" icon="help" />
    <PageLine id="offline" icon="save" />
    <GoLine act="send-view" icon="share" name="Share this view" />
    <PageLine id="sources" icon="models" />
    <LinkLine href={reportLink()} icon="message" name="Report a problem" small={CONTACT} />
    {/* the demo cannot be installed */}
    {!feed().invented && <PageLine id="install" icon="phone" />}
    <PageLine id="privacy" icon="lock" />
    {isWide() && <PageLine id="keys" icon="kbd" />}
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
        <Switch act="words" label="Button labels" on={S.words}>
          Button labels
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
