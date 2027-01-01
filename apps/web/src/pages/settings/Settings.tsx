/** The settings: limits, units and appearance, links to the other pages, and the version of the app. */
import { canSaveAreas, isInvented, isWide, S, type FullPage } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { Switch } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';
import { nameOfPage } from '../../parts/panes.ts';
import { CONTACT } from '../contact.ts';
import { reportLink } from './report.ts';
import { GoLine, LinkLine } from '../../parts/Line.tsx';
import { Appearance, UnitRows } from './appearance.tsx';
import './commands.ts';
import { LimitRows } from './limits.tsx';
import { Versions } from './Versions.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

const PageLine = ({ id, icon }: { readonly id: FullPage; readonly icon: IconRef }) => (
  <GoLine act={`show:${id}`} icon={icon} name={nameOfPage(id)!} />
);
const Pages = () => (
  <section>
    <PageLine id="guide" icon="help" />
    {canSaveAreas() && <PageLine id="offline" icon="save" />}
    <GoLine act="send-view" icon={paneIcons.share} name="Share this view" />
    <PageLine id="sources" icon="models" />
    <LinkLine href={reportLink()} icon={paneIcons.message} name="Report a problem" small={CONTACT} />
    {/* the demo cannot be installed */}
    {!isInvented() && <PageLine id="install" icon="phone" />}
    <PageLine id="privacy" icon="lock" />
    {isWide() && <PageLine id="keys" icon={paneIcons.kbd} />}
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
        <Switch act="words" label="Icon labels" on={S.words}>
          Icon labels
        </Switch>
      </section>
      <Pages />
      <Versions />
    </div>
  </>
);
