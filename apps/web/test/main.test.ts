// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

it('says that a browser is too old, instead of loading for ever', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('AbortSignal', class {});
  await import('../src/main.ts');
  expect(document.querySelector('#app')!.textContent).toBe('Browser too old');
});
