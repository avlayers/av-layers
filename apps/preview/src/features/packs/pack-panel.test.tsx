import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { KEEP_TEXT, KeepNote, keepNoted, keepToasted } from './pack-panel';

describe('Safari keep line', () => {
  it('is one short line that says what to do', () => {
    expect(KEEP_TEXT).toBe('Add to Home Screen to keep downloads');
    expect(KEEP_TEXT.length).toBeLessThanOrEqual(40);
  });
  it('shows over the sheet in an iOS browser tab while the device holds packs', () => {
    expect(keepNoted(true, 1)).toBe(true);
    expect(keepNoted(true, 0)).toBe(false);
    expect(keepNoted(false, 3)).toBe(false);
  });
  it('follows a download as a toast only when the device held no packs', () => {
    expect(keepToasted(true, 0)).toBe(true);
    expect(keepToasted(true, 1)).toBe(false);
    expect(keepToasted(false, 0)).toBe(false);
  });
  it('renders the line, or nothing', () => {
    const html = renderToString(<KeepNote shown />);
    expect(html).toContain(KEEP_TEXT);
    expect(html).toContain('data-tone="warn"');
    expect(renderToString(<KeepNote shown={false} />)).toBe('');
  });
  it('raises the frame above the line so the note covers none of the area that downloads', () => {
    const css = readFileSync(new URL('./packs.css', import.meta.url), 'utf8');
    const px = (rule: RegExp) => Number(rule.exec(css)?.[1]);
    const sheetTop = px(/\.packs-sheet \{[^}]*?bottom: calc\(env\(safe-area-inset-bottom, 0px\) \+ (\d+)px\)/) + px(/\.packs-sheet \{[^}]*?height: (\d+)px/);
    const lineGap = px(/\.packs-keep \{[^}]*?bottom: calc\(100% \+ (\d+)px\)/);
    const frame = px(/\.packs-frame\[data-keep\] \{ bottom: calc\(env\(safe-area-inset-bottom, 0px\) \+ (\d+)px\)/);
    // A one-line toast is about 44 px tall.
    expect(frame - (sheetTop + lineGap)).toBeGreaterThanOrEqual(44);
  });
});
