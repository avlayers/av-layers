import { describe, expect, it } from 'vitest';
import type { HtmlTagDescriptor, IndexHtmlTransformContext, ResolvedConfig } from 'vite';
import { ANALYTICS_ENV, ANALYTICS_INTEGRITY, ANALYTICS_SCRIPT_SRC, analyticsTag, webAnalytics } from './analytics';

function runPlugin(env: NodeJS.ProcessEnv, root: string, filename: string): HtmlTagDescriptor[] {
  const plugin = webAnalytics(env);
  const configResolved = plugin.configResolved as (config: ResolvedConfig) => void;
  const transform = plugin.transformIndexHtml as (html: string, ctx: IndexHtmlTransformContext) => HtmlTagDescriptor[];
  configResolved({ root } as ResolvedConfig);
  return transform('<html><head></head></html>', { filename, path: '/index.html' } as IndexHtmlTransformContext);
}

describe('webAnalytics', () => {
  it('omits the script tag unless AV_WEB_ANALYTICS=1', () => {
    for (const env of [{}, { [ANALYTICS_ENV]: '' }, { [ANALYTICS_ENV]: '0' }, { [ANALYTICS_ENV]: 'true' }]) {
      expect(analyticsTag(env)).toBe('');
      expect(runPlugin(env, '/app', '/app/index.html')).toEqual([]);
    }
  });

  it('injects the Cloudflare beacon with spa disabled and SRI integrity only into index.html', () => {
    const env = { [ANALYTICS_ENV]: '1' };
    const tags = runPlugin(env, '/app', '/app/index.html');
    expect(tags).toHaveLength(1);
    const [tag] = tags;
    expect(tag).toMatchObject({
      tag: 'script',
      injectTo: 'head',
      attrs: {
        defer: true,
        src: ANALYTICS_SCRIPT_SRC,
        integrity: ANALYTICS_INTEGRITY,
        crossorigin: 'anonymous'
      }
    });
    expect(JSON.parse(String(tag!.attrs!['data-cf-beacon']))).toEqual({
      token: '1b3cd216d04c4981a557e4906ef725e2',
      spa: false
    });
    expect(runPlugin(env, '/app', '/app/windgram-fixtures.html')).toEqual([]);
    expect(runPlugin(env, '/app', '/app/launches.html')).toEqual([]);
  });

  it('formats the launch-worker script tag with spa disabled and SRI integrity', () => {
    const tag = analyticsTag({ [ANALYTICS_ENV]: '1' });
    expect(tag).toContain(`src="${ANALYTICS_SCRIPT_SRC}"`);
    expect(tag).toContain(`integrity="${ANALYTICS_INTEGRITY}"`);
    expect(tag).toContain('crossorigin="anonymous"');
    expect(tag).toContain(`data-cf-beacon='{"token":"1b3cd216d04c4981a557e4906ef725e2","spa":false}'`);
  });
});
