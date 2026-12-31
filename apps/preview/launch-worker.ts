import { parseSpotSlug } from './src/features/sites/site-slug';

interface LaunchPreload {
  readonly scripts: readonly string[];
  readonly styles: readonly string[];
  readonly catalog?: string;
}

declare const LAUNCH_HEAD: {
  shell: string;
  policy: string;
  revision: string;
  analytics?: string;
  preload?: LaunchPreload;
  names: Record<string, [name: string, region: string, timeZone: string]>;
  /** Old slug to the current slug of its launch. */
  moved: Record<string, string>;
};

function escape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function preloadTags(preload: LaunchPreload | undefined): string {
  if (!preload) return '';
  return [
    ...preload.scripts.map(href => `<link rel="modulepreload" href="${escape(href)}" crossorigin>`),
    ...preload.styles.map(href => `<link rel="preload" as="style" href="${escape(href)}" crossorigin>`),
    ...(preload.catalog ? [`<link rel="preload" as="fetch" href="${escape(preload.catalog)}" crossorigin>`] : [])
  ].join('\n');
}

function segment(path: string): string {
  const value = /^\/launches\/([^/]+)\/?$/.exec(path)?.[1];
  try { return value ? decodeURIComponent(value).trim().toLowerCase() : ''; }
  catch { return ''; }
}

function sharedHour(params: URLSearchParams): Date | null {
  const [value, duplicate] = params.getAll('t');
  if (!value || duplicate !== undefined || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const hour = new Date(value);
  // Date can silently roll 30 February into March. Check the supplied day before applying its offset.
  const day = value.slice(0, 10);
  return Number.isFinite(hour.getTime()) && new Date(day).toISOString().startsWith(day) ? hour : null;
}

function localTime(hour: Date, timeZone: string): string {
  try {
    return hour.toLocaleString('en-GB', {
      timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset'
    });
  } catch {
    return hour.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
}

/** Pages Function for launch details. The static directory and the offline shell keep their own routes. */
export default {
  fetch(request: Request): Response {
    const { shell, names, moved, policy, revision, analytics, preload } = LAUNCH_HEAD;
    const headers = new Headers({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': policy,
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store'
    });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      headers.set('Allow', 'GET, HEAD');
      return new Response(null, { status: 405, headers });
    }
    const url = new URL(request.url), slug = segment(url.pathname);
    const html = (body: string, status = 200) => new Response(request.method === 'HEAD' ? null : body, { status, headers });
    const links = preloadTags(preload);
    if (parseSpotSlug(slug)) {
      headers.set('X-Robots-Tag', 'noindex');
      const head = [links, '<meta name="robots" content="noindex">'].filter(Boolean).join('\n');
      return html(shell.replace('</head>', () => `${head}\n</head>`));
    }
    if (Object.hasOwn(moved, slug)) {
      return new Response(null, { status: 301, headers: { Location: `/launches/${moved[slug]}${url.search}`, 'Cache-Control': 'public, max-age=3600' } });
    }
    if (!Object.hasOwn(names, slug)) {
      headers.set('X-Robots-Tag', 'noindex');
      return html(shell.replace(/<title>.*?<\/title>/, '<title>Launch unavailable · AV Layers</title>')
        .replace('<body>', '<body><noscript><a href="/launches">Launches</a></noscript>'), 404);
    }

    const [name, region, timeZone] = names[slug]!;
    const hour = sharedHour(url.searchParams);
    const etag = `W/"${revision}-${slug}${hour ? `:${hour.getTime()}` : ''}"`;
    headers.set('ETag', etag);
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers });

    const canonical = `https://www.windmark.app/launches/${slug}`;
    const title = `${escape(name)} · AV Layers`;
    const socialTitle = hour ? `${escape(name)} · ${localTime(hour, timeZone)} · AV Layers` : title;
    const socialUrl = hour ? `${canonical}?t=${encodeURIComponent(hour.toISOString())}` : canonical;
    const description = escape([name, region].filter(Boolean).join(' · '));
    const tags = [
      `<title>${title}</title>`,
      `<link rel="canonical" href="${canonical}">`,
      `<meta name="description" content="${description}">`,
      '<meta property="og:site_name" content="AV Layers">',
      '<meta property="og:type" content="website">',
      `<meta property="og:title" content="${socialTitle}">`,
      `<meta property="og:description" content="${description}">`,
      `<meta property="og:url" content="${socialUrl}">`,
      ...(analytics ? [analytics] : [])
    ];
    // Only a public launch may load the visit script. The cached shell also serves private links.
    const body = shell.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
      .replace(/<meta name="description"[^>]*>/, '').replace(/<title>.*?<\/title>/, () => tags.join('\n'));
    return html(links ? body.replace('</head>', () => `${links}\n</head>`) : body);
  }
};
