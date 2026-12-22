import { describe, expect, it } from 'vitest';
import { pagesPolicy } from './vite.config';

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
