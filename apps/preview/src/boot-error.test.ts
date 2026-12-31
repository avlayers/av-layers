// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../../..');
const SCRIPT_PATH = resolve(REPO_ROOT, 'apps/preview/public/boot-error.js');
const HTML_PAGES = [
  'apps/preview/index.html',
  'apps/preview/launches.html',
  'apps/web/index.html'
] as const;

let scriptSource = '';

function installScript(): void {
  scriptSource = readFileSync(SCRIPT_PATH, 'utf8');
  new Function(scriptSource)();
}

function scriptWith(attrs: { type?: string; defer?: boolean; src: string }): HTMLScriptElement {
  const el = document.createElement('script');
  if (attrs.type) el.type = attrs.type;
  if (attrs.defer) el.defer = true;
  Object.defineProperty(el, 'src', { value: attrs.src, configurable: true });
  document.head.append(el);
  return el;
}

function fireError(el: Element): void {
  el.dispatchEvent(new Event('error', { bubbles: false }));
}

describe('boot-error.js', () => {
  const cleanups: (() => void)[] = [];

  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<div id="app"></div>';
    const origAdd = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      origAdd(type, listener, options);
      cleanups.push(() => window.removeEventListener(type, listener, options));
    });
  });

  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
    vi.restoreAllMocks();
  });

  it('stays under 1 kB and is included in the <head> of all three HTML pages', () => {
    const bytes = readFileSync(SCRIPT_PATH).byteLength;
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(1024);
    for (const rel of HTML_PAGES) {
      const html = readFileSync(resolve(REPO_ROOT, rel), 'utf8');
      const head = /<head>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? '';
      expect(head, `${rel} <head> must load /boot-error.js`).toContain('<script src="/boot-error.js"></script>');
    }
  });

  it('shows the Reload box when a same-origin module script fails while #app is empty', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: window.location.origin, reload });
    installScript();

    const entry = scriptWith({ type: 'module', src: `${window.location.origin}/assets/index-abc123.js` });

    fireError(entry);

    const alert = document.querySelector('#app [role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.className).toBe('toast glass');
    expect(alert?.getAttribute('data-tone')).toBe('error');
    expect(alert?.textContent).toContain("Couldn't load");

    const button = alert?.querySelector('button');
    expect(button?.type).toBe('button');
    expect(button?.textContent).toBe('Reload');
    button?.click();
    expect(reload).toHaveBeenCalledOnce();

    // A second error does not duplicate the box.
    fireError(entry);
    expect(document.querySelectorAll('#app [role="alert"]')).toHaveLength(1);
  });

  it('waits for DOMContentLoaded when the entry module fails before #app is parsed', () => {
    document.body.innerHTML = '';
    installScript();

    const entry = scriptWith({ type: 'module', src: `${window.location.origin}/assets/w-abc123.js` });

    fireError(entry);
    expect(document.querySelector('[role="alert"]')).toBeNull();

    document.body.innerHTML = '<div id="app"></div>';
    document.dispatchEvent(new Event('DOMContentLoaded'));

    const button = document.querySelector('#app [role="alert"] button');
    expect(button?.textContent).toBe('Reload');
  });

  it('ignores blocked third-party scripts, cross-origin modules, and modulepreload link errors', () => {
    installScript();

    const analytics = scriptWith({ defer: true, src: 'https://static.cloudflareinsights.com/beacon.min.js/v1' });
    fireError(analytics);

    const crossOriginModule = scriptWith({ type: 'module', src: 'https://other.example/entry.js' });
    fireError(crossOriginModule);

    const preload = document.createElement('link');
    preload.rel = 'modulepreload';
    preload.href = `${window.location.origin}/assets/m-chunk.js`;
    document.head.append(preload);
    fireError(preload);

    expect(document.querySelector('#app')?.hasChildNodes()).toBe(false);
  });

  it('does nothing when #app has already mounted', () => {
    installScript();
    document.getElementById('app')!.append(document.createElement('main'));

    const entry = scriptWith({ type: 'module', src: `${window.location.origin}/assets/index-abc123.js` });
    fireError(entry);

    expect(document.querySelector('#app [role="alert"]')).toBeNull();
  });
});
