import { resolve } from 'node:path';
import type { HtmlTagDescriptor, Plugin } from 'vite';

/** Build-time variable that adds Cloudflare Web Analytics to production builds and the smoke check. */
export const ANALYTICS_ENV = 'AV_WEB_ANALYTICS';

/** Pinned Cloudflare Web Analytics beacon script URL and SHA-512 integrity hash from the live site. */
export const ANALYTICS_SCRIPT_SRC =
  'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092';
export const ANALYTICS_INTEGRITY =
  'sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==';
const ANALYTICS_TOKEN = '1b3cd216d04c4981a557e4906ef725e2';
const BEACON_CONFIG = JSON.stringify({ token: ANALYTICS_TOKEN, spa: false });

const isEnabled = (env: NodeJS.ProcessEnv): boolean => env[ANALYTICS_ENV] === '1';

/**
 * Script tag for named public launch pages served by `launch-worker.ts`, or empty when disabled.
 * @internal
 */
export function analyticsTag(env: NodeJS.ProcessEnv = process.env): string {
  if (!isEnabled(env)) return '';
  return `<script defer src="${ANALYTICS_SCRIPT_SRC}" integrity="${ANALYTICS_INTEGRITY}" crossorigin="anonymous" data-cf-beacon='${BEACON_CONFIG}'></script>`;
}

/**
 * Adds the Cloudflare Web Analytics script to `index.html` in production builds, with SPA tracking off.
 * @internal
 */
export function webAnalytics(env: NodeJS.ProcessEnv = process.env): Plugin {
  let indexPath = '';
  return {
    name: 'web-analytics',
    apply: 'build',
    configResolved(config) {
      indexPath = resolve(config.root, 'index.html');
    },
    transformIndexHtml(_html, ctx): HtmlTagDescriptor[] {
      if (!isEnabled(env) || resolve(ctx.filename) !== indexPath) return [];
      return [
        {
          tag: 'script',
          attrs: {
            defer: true,
            src: ANALYTICS_SCRIPT_SRC,
            integrity: ANALYTICS_INTEGRITY,
            crossorigin: 'anonymous',
            'data-cf-beacon': BEACON_CONFIG
          },
          injectTo: 'head'
        }
      ];
    }
  };
}
