/** The address of the MCP server for AI assistants. */
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';

const ADDRESS = 'mcp.windmark.app/mcp';
const TEXT = 'AI assistants can read the forecast of a launch from this MCP server.';
export const Robot = () => (
  <>
    <PageHead title="" />
    <div class="words" data-scroll>
      <p>{TEXT}</p>
      <Button act={`copy:https://${ADDRESS}`} label="Copy the address" wide>
        <Icon id="copy" />
        {ADDRESS}
      </Button>
    </div>
  </>
);
