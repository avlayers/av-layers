/** The address of the MCP server for AI assistants. */
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';

const ADDRESS = 'mcp.windmark.app/mcp';
const TEXT = 'Give your AI assistant this MCP address and it can look up the forecast for any launch.';
export const Robot = () => (
  <>
    <PageHead />
    <div class="words" data-scroll>
      <p>{TEXT}</p>
      <Button act={`copy:https://${ADDRESS}`} label={`Copy ${ADDRESS}`} wide>
        <Icon id="copy" />
        {ADDRESS}
      </Button>
    </div>
  </>
);
