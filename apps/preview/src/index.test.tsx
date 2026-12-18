// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

const createPreviewApp = vi.fn();
vi.mock('./app/create-preview-app', () => ({ createPreviewApp }));

it('names a browser below the floor instead of starting the app', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  // Safari 17.3: AbortSignal without its static any().
  vi.stubGlobal('AbortSignal', { timeout: AbortSignal.timeout });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await import('./index');
  const toast = document.querySelector('[role="alert"]');
  expect(toast?.textContent).toBe('Browser too old');
  expect(createPreviewApp).not.toHaveBeenCalled();
});
