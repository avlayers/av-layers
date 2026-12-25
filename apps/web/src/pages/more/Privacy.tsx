/** What the app knows of you, and how to make it forget. */
import { valueOf } from '@av/feed';
import { Button, Icon } from '@av/ui';
import { define, toast } from '../../core/run.ts';
import { reset, S } from '../../core/state.ts';
import { phone, unitsIn, wipe } from '../../core/store/index.ts';
import { feed, forget } from '../../core/world.ts';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from './contact.ts';

const LINES = [
  'No cookies and no ad tracking. Your location, launches, limits and routes are saved on this phone.',
  'Visits are counted with Cloudflare Web Analytics.',
  CONTACT
];
export const Privacy = () => (
  <>
    <PageHead title="" />
    <div class="words" data-scroll>
      {LINES.map(line => (
        <p key={line}>{line}</p>
      ))}
      <Button act="wipe" label="Clear everything on this phone" wide>
        <Icon id="trash" size={22} weight={2} />
        Clear this phone
      </Button>
    </div>
  </>
);
define({
  /** As on a first visit, on the same part of the map at the same hour. */
  wipe() {
    const areas = valueOf(feed().areas());
    for (const { id } of areas?.list ?? []) areas!.drop(id);
    wipe(phone());
    const { x, y, k } = S.map;
    reset({ t: S.t, units: unitsIn(null, navigator.language) });
    Object.assign(S.map, { x, y, k });
    forget();
    toast('trash');
  }
});
