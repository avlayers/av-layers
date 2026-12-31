import { describe, expect, it } from 'vitest';
import { buildRedirects, PAGES_MAX_DYNAMIC_REDIRECTS, pagesPolicy } from './vite.config';

function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split('; ').map(entry => {
    const [name, ...sources] = entry.split(' ');
    return [name!, sources];
  }));
}

describe('pagesPolicy', () => {
  it('allowlists Cloudflare Web Analytics script and beacon without loosening default, script, or framing controls', () => {
    const map = directives(pagesPolicy('https://api.windmark.app/v1'));

    expect(map.get('default-src')).toEqual(["'self'"]);
    expect(map.get('script-src')).toEqual(["'self'", 'https://static.cloudflareinsights.com']);
    expect(map.get('script-src')).not.toContain("'unsafe-inline'");
    expect(map.get('script-src')).not.toContain("'unsafe-eval'");
    expect(map.get('connect-src')).toEqual([
      "'self'", 'https://api.windmark.app', 'https://tiles.openfreemap.org', 'https://tiles.mapterhorn.com', 'https://cloudflareinsights.com'
    ]);
    expect(map.get('img-src')).not.toContain('https://cloudflareinsights.com');
    expect(map.get('object-src')).toEqual(["'none'"]);
    expect(map.get('frame-ancestors')).toEqual(["'none'"]);
    expect(map.get('base-uri')).toEqual(["'self'"]);
    expect(map.get('form-action')).toEqual(["'self'"]);
    for (const sources of map.values()) {
      expect(sources).not.toContain('*');
    }
  });

  it('falls back to localhost:8787 when AV_API_BASE is unset', () => {
    const map = directives(pagesPolicy(undefined));
    expect(map.get('connect-src')).toContain('http://localhost:8787');
    expect(map.get('img-src')).toContain('http://localhost:8787');
  });

  it('adds external satellite tile proxy origin to connect-src and img-src while keeping relative paths on self', () => {
    const external = directives(pagesPolicy('https://api.windmark.app/v1', 'https://tiles.windmark.app/v1/satellite/{z}/{x}/{y}'));
    expect(external.get('connect-src')).toContain('https://tiles.windmark.app');
    expect(external.get('img-src')).toContain('https://tiles.windmark.app');

    const local = directives(pagesPolicy('https://api.windmark.app/v1', '/tiles/v1/satellite/{z}/{x}/{y}'));
    expect(local.get('connect-src')).toEqual([
      "'self'", 'https://api.windmark.app', 'https://tiles.openfreemap.org', 'https://tiles.mapterhorn.com', 'https://cloudflareinsights.com'
    ]);
  });
});

describe('buildRedirects', () => {
  it('emits 302 redirects for prior site versions and earlier same-format airspace releases without self-redirects', () => {
    const out = buildRedirects({
      base: '/launches/ /launches 301\n',
      siteVersion: '720f36c91a89',
      priorSiteVersions: ['8b1e4c2e9207', '29e9e0ade4be', '720f36c91a89', '29e9e0ade4be'],
      airspaceTag: 'airspace-2027-02-01-1',
      priorAirspaceTags: ['airspace-2027-01-18-1', 'airspace-2027-02-01-1', 'airspace-2027-01-11-1', 'airspace-2027-01-18-1']
    });

    expect(out).toBe([
      '/launches/ /launches 301',
      '/sites/8b1e4c2e9207/* /sites/720f36c91a89/:splat 302',
      '/sites/29e9e0ade4be/* /sites/720f36c91a89/:splat 302',
      '/airspace/airspace-2027-01-18-1/* /airspace/airspace-2027-02-01-1/:splat 302',
      '/airspace/airspace-2027-01-11-1/* /airspace/airspace-2027-02-01-1/:splat 302',
      ''
    ].join('\n'));
  });

  it('rejects malformed versions or prior airspace tags without a current airspace tag', () => {
    expect(() => buildRedirects({
      base: '/launches/ /launches 301\n',
      siteVersion: '720f36c91a89',
      priorSiteVersions: ['not-a-hash']
    })).toThrow(/Invalid site version/);

    expect(() => buildRedirects({
      base: '/launches/ /launches 301\n',
      siteVersion: '720f36c91a89',
      priorSiteVersions: [],
      priorAirspaceTags: ['airspace-2027-01-18-1']
    })).toThrow(/Missing current airspace tag/);

    expect(() => buildRedirects({
      base: '/launches/ /launches 301\n',
      siteVersion: '720f36c91a89',
      priorSiteVersions: [],
      airspaceTag: 'airspace-2027-02-01-1',
      priorAirspaceTags: ['../bad']
    })).toThrow(/Invalid airspace tag/);
  });

  it('allows up to the Cloudflare Pages dynamic redirect limit and throws when exceeded', () => {
    const versions = Array.from({ length: PAGES_MAX_DYNAMIC_REDIRECTS }, (_, i) => i.toString(16).padStart(12, '0'));
    const atLimit = buildRedirects({
      base: '/launches/ /launches 301\n',
      siteVersion: 'ffffffffffff',
      priorSiteVersions: versions
    });
    expect(atLimit.trim().split('\n')).toHaveLength(PAGES_MAX_DYNAMIC_REDIRECTS + 1);

    const overLimit = [...versions, 'eeeeeeeeeeee'];
    expect(() => buildRedirects({
      base: '/launches/ /launches 301\n',
      siteVersion: 'ffffffffffff',
      priorSiteVersions: overLimit
    })).toThrow(/exceeding Cloudflare Pages limit of 100/);
  });
});
