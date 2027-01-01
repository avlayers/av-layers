/** Runs `task` as a new task, after input and rendering get their turn. */
export type PostTask = (task: () => void) => void;

/** Posts tasks through a MessageChannel, which, unlike nested `setTimeout(0)`, is not clamped to 4 ms. */
export function messageTasks(): { post: PostTask; close(): void } {
  if (typeof MessageChannel !== 'function') return { post: task => { setTimeout(task, 0); }, close() {} };
  const channel = new MessageChannel(), queue: (() => void)[] = [];
  channel.port1.onmessage = () => queue.shift()?.();
  // Node only: a waiting port must not keep a test process alive.
  (channel.port1 as { unref?: () => void }).unref?.();
  return { post: task => { queue.push(task); channel.port2.postMessage(null); }, close: () => { queue.length = 0; channel.port1.close(); } };
}
