/** The way for an AI assistant to the same forecast. */
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';

const ADDRESS = 'mcp.windmark.app/mcp';
const WHAT = 'Ask an AI assistant about a launch. It reads the same forecast you do and gives the same call.';
export const Robot = () => (
  <>
    <PageHead title="" />
    <div class="words" data-scroll>
      <p>{WHAT}</p>
      <Button act={`copy:https://${ADDRESS}`} label="Copy the address" wide>
        <Icon id="copy" size={21} weight={2.1} />
        {ADDRESS}
      </Button>
    </div>
  </>
);
