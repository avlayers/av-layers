import { parseSpotSlug } from './src/features/sites/site-slug';

declare const LAUNCH_HEAD: {
  shell: string;
  policy: string;
  revision: string;
  names: Record<string, [name: string, region: string]>;
};

function escape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function segment(path: string): string {
  const value = /^\/launches\/([^/]+)\/?$/.exec(path)?.[1];
  try { return value ? decodeURIComponent(value).trim().toLowerCase() : ''; }
  catch { return ''; }
}

/** Pages Function for launch details. The static directory and the offline shell keep their own routes. */
export default {
  fetch(request: Request): Response {
    const { shell, names, policy, revision } = LAUNCH_HEAD;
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
    const slug = segment(new URL(request.url).pathname);
    const html = (body: string, status = 200) => new Response(request.method === 'HEAD' ? null : body, { status, headers });
    if (parseSpotSlug(slug)) {
      headers.set('X-Robots-Tag', 'noindex');
      return html(shell.replace('</head>', '<meta name="robots" content="noindex"></head>'));
    }
    if (!Object.hasOwn(names, slug)) {
      headers.set('X-Robots-Tag', 'noindex');
      return html(shell.replace(/<title>.*?<\/title>/, '<title>Launch unavailable · AV Layers</title>')
        .replace('<body>', '<body><noscript><a href="/launches">Launches</a></noscript>'), 404);
    }

    const [name, region] = names[slug]!;
    const etag = `W/"${revision}-${slug}"`;
    headers.set('ETag', etag);
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers });

    const canonical = `https://www.windmark.app/launches/${slug}`;
    const title = `${escape(name)} · AV Layers`;
    const description = escape([name, region].filter(Boolean).join(' · '));
    const tags = [
      `<title>${title}</title>`,
      `<link rel="canonical" href="${canonical}">`,
      `<meta name="description" content="${description}">`,
      '<meta property="og:site_name" content="AV Layers">',
      '<meta property="og:type" content="website">',
      `<meta property="og:title" content="${title}">`,
      `<meta property="og:description" content="${description}">`,
      `<meta property="og:url" content="${canonical}">`
    ];
    // Only a public launch may load the visit script. The cached shell also serves private links.
    return html(shell.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
      .replace(/<meta name="description"[^>]*>/, '').replace(/<title>.*?<\/title>/, () => tags.join('\n')));
  }
};
