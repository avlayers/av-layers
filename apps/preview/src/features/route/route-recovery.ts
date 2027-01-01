import { online } from '../../platform/network';

/** Recover on reconnect or return to the page. Missing chart assets can also retry on a timer. */
export function onRouteRecovery(retry: () => void, afterMs?: number) {
  // A backgrounded page may have missed the online event.
  const shown = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) retry(); };
  let was = online.peek();
  const stop = online.subscribe(on => { if (on && !was) retry(); was = on; });
  const timer = afterMs && window.setTimeout(retry, afterMs);
  document.addEventListener('visibilitychange', shown);
  return () => {
    clearTimeout(timer);
    stop();
    document.removeEventListener('visibilitychange', shown);
  };
}
