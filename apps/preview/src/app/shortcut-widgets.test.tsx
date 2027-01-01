// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { ModelPicker } from '../features/controls/model-picker';
import { createDismissStack } from './dismiss-stack';
import { installShortcuts } from './shortcuts';
import type { PreviewStore } from '../stores/app-store';
import type { PreviewCommands } from './preview-commands';

it.each(['auto', 'gfs', 'rrfs'])('M opens on the active model (%s)', async model => {
  const root = document.createElement('div'), controller = new AbortController();
  document.body.appendChild(root);
  const store = { view: { intent: { value: { model } }, forecast: { value: {} }, notices: { value: {} } } } as unknown as PreviewStore;
  const selectModel = vi.fn();
  const commands = { modelInView: () => true, selectModel } as unknown as PreviewCommands;
  try {
    await act(() => render(<ModelPicker view={store.view} commands={commands} />, root));
    installShortcuts({
      root, signal: controller.signal, store, commands, popovers: createDismissStack(document, controller.signal),
      point: { isOpen: () => false, back() {} }, stepFrame: () => false
    });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
    const active = document.activeElement as HTMLButtonElement;
    expect(active.value).toBe(model);
    active.click();
    expect(selectModel).toHaveBeenCalledWith(model);
  } finally {
    controller.abort();
    render(null, root);
    root.remove();
  }
});
