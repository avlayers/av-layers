/** `pnpm compare`: v1 and v2 of the built site (`pnpm build:site`) side by side, each the size of a phone. An arrow opens the view of one in the other. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const ROOT = fileURLToPath(new URL('../apps/preview', import.meta.url));
if (!existsSync(`${ROOT}/dist/v1/index.html`) && !existsSync(`${ROOT}/dist/v2/index.html`))
  throw new Error('Run pnpm build:site first');
const swapped = existsSync(`${ROOT}/dist/v1/index.html`);
const paths = { v1: swapped ? '/v1/' : '/', v2: swapped ? '/' : '/v2/' };

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>v1 and v2</title>
<style>
  body { margin: 0; height: 100vh; display: grid; grid-template-columns: 1fr auto 1fr; gap: 16px; align-items: center; background: #10202c; color: #fff; font: 600 16px system-ui; }
  figure { margin: 0; display: grid; gap: 8px; justify-items: center; }
  iframe { width: 390px; height: min(844px, 90vh); border: 0; border-radius: 24px; background: #fff; }
  nav { display: grid; gap: 12px; } button { width: 56px; height: 56px; border: 0; border-radius: 28px; font: 700 24px system-ui; }
</style>
<figure>v1<iframe id="v1" title="v1"></iframe></figure>
<nav><button data-from="v1" data-to="v2" aria-label="Open the view of v1 in v2">&#8594;</button><button data-from="v2" data-to="v1" aria-label="Open the view of v2 in v1">&#8592;</button></nav>
<figure>v2<iframe id="v2" title="v2"></iframe></figure>
<script>
  const paths = ${JSON.stringify(paths)}, frame = id => document.getElementById(id), open = (id, search) => { frame(id).src = paths[id] + search; };
  for (const id of ['v1', 'v2']) open(id, location.search);
  for (const button of document.querySelectorAll('button')) button.onclick = () => open(button.dataset.to, frame(button.dataset.from).contentWindow.location.search);
</script>`;

const server = await preview({
  root: ROOT,
  configFile: false,
  appType: 'mpa',
  preview: { port: 5200, host: '127.0.0.1' },
  plugins: [
    {
      name: 'compare',
      configurePreviewServer({ middlewares }) {
        middlewares.use('/compare', (_request, response) => {
          response.setHeader('content-type', 'text/html');
          response.end(PAGE);
        });
      }
    }
  ]
});
console.log(`${server.resolvedUrls!.local[0]}compare`);
