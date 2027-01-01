import { Window } from 'happy-dom';
import { render } from 'preact';
import { expect, it, onTestFinished, vi } from 'vitest';
import { PeekButton } from './peek-button';

function mount() {
  const win = new Window();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  const capture = vi.fn();
  const changed = vi.fn((peeking: boolean) => {
    render(<PeekButton peeking={peeking} disabled={false} onPeek={changed} />, host);
  });
  changed(false);
  changed.mockClear();
  const button = host.querySelector('button')!;
  button.setPointerCapture = capture;
  const send = (type: string, pointerId = 1) => {
    button.dispatchEvent(new win.PointerEvent(type, { pointerId, button: 0, detail: 1 }) as unknown as PointerEvent);
  };
  onTestFinished(() => {
    render(null, host);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    void win.happyDOM.close();
  });
  return { win, button, send, capture, changed };
}

it('captures a hold across the map, ignores other pointers and still accepts a keyboard click', () => {
  const { send, capture, changed, button } = mount();
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  send('pointerdown');
  expect(capture).toHaveBeenCalledWith(1);
  send('pointerup', 2);
  now.mockReturnValue(320);
  send('pointerup');
  button.click();
  expect(changed.mock.calls).toEqual([[true], [false], [true]]);
});

it.each(['pointercancel', 'lostpointercapture', 'blur'])('ends a temporary peek on %s and preserves a latched tap', event => {
  const { win, changed, send } = mount();
  const cancel = () => event === 'blur' ? win.dispatchEvent(new win.Event(event)) : send(event);
  send('pointerdown');
  cancel();
  send('pointerdown');
  send('pointerup');
  send('click');
  send('pointerdown');
  cancel();
  expect(changed.mock.calls).toEqual([[true], [false], [true]]);
});
