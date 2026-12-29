type SatelliteSeason = 'q1' | 'q2' | 'q3' | 'q4';
/** @internal */
export type SatelliteMode = 'base' | SatelliteSeason;
/** Geographic bounding box `[west, south, east, north]` in WGS84 degrees; `west > east` crosses the antimeridian. */
type GeoBBox = readonly [west: number, south: number, east: number, north: number];

interface TileRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface TilesEnv {
  readonly TILE_RATE_LIMITER?: TileRateLimiter;
  readonly AV_DEPLOYMENT_ID?: string;
  readonly AV_ALLOWED_ORIGINS?: string;
  readonly AV_LOCAL_DEVELOPMENT?: string;
  readonly AV_TILE_CACHE?: string;
  readonly AV_REGIONAL_ORTHO?: string;
  readonly AV_SEASONAL_PRESET?: string;
  readonly SATELLITE_CONFIG?: string;
  readonly LINZ_API_KEY?: string;
  readonly MAPTILER_API_KEY?: string;
  readonly MAPBOX_ACCESS_TOKEN?: string;
  readonly CDSE_WMTS_INSTANCE_ID?: string;
  readonly SATELLITE_TILE_URL?: string;
  readonly SATELLITE_API_KEY?: string;
  readonly SATELLITE_MAX_ZOOM?: string;
  readonly SATELLITE_TILE_SIZE?: string;
  readonly SATELLITE_ATTRIBUTION?: string;
  readonly SATELLITE_SEASONAL_URL?: string;
  readonly SATELLITE_SEASONAL_KEY?: string;
  readonly SATELLITE_SEASONAL_ATTRIBUTION?: string;
  readonly SATELLITE_SEASONAL_MAX_ZOOM?: string;
}

interface SatelliteRuleConfig {
  readonly id: string;
  readonly url: string;
  readonly attribution: string;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly bounds?: readonly GeoBBox[];
  readonly seasons?: readonly SatelliteMode[];
  readonly priority?: number;
  readonly subdomains?: readonly string[];
  readonly keyEnv?: string;
  readonly missingEtags?: readonly string[];
  readonly minBytes?: number;
  readonly fallback?: boolean;
}

interface SatelliteCatalogConfig {
  readonly tileSize?: 256 | 512;
  readonly maxZoom?: number;
  readonly extendPresets?: boolean;
  readonly rules: readonly SatelliteRuleConfig[];
}

interface SatelliteSourceMeta {
  readonly id: string;
  readonly attribution: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly bounds?: readonly GeoBBox[];
  readonly seasons?: readonly SatelliteMode[];
}

/** @internal */
export type TileCache = Pick<Cache, 'match' | 'put'>;

/** @internal */
export interface TilesWaitContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** @internal */
export interface MosaicSearchCacheEntry {
  readonly searchId: string;
  readonly expiresAt: number;
}

/** @internal */
export interface SatelliteRule extends SatelliteSourceMeta {
  readonly priority: number;
  readonly fallback: boolean;
  readonly cacheKey: string;
  matches(mode: SatelliteMode, z: number, tileBounds: GeoBBox): boolean;
  resolveUrl(
    mode: SatelliteMode,
    z: number,
    x: number,
    y: number,
    fetchImpl: typeof fetch,
    signal: AbortSignal,
    nowMs?: number,
    cache?: TileCache | null,
    ctx?: TilesWaitContext,
    pcSearchCache?: Map<string, MosaicSearchCacheEntry>
  ): Promise<string>;
  isMissingTile(response: Response, byteLength?: number): boolean;
}

interface SatelliteCatalog {
  readonly publicFingerprint: string;
  readonly cacheFingerprint: string;
  readonly maxZoom: number;
  readonly seasonalMaxZoom: number;
  readonly tileSize: 256 | 512;
  readonly seasons: boolean;
  readonly attribution: string;
  readonly sources: readonly SatelliteSourceMeta[];
  readonly rules: readonly SatelliteRule[];
  candidates(mode: SatelliteMode, z: number, x: number, y: number): readonly SatelliteRule[];
}

type CatalogResolution =
  | { readonly ok: true; readonly catalog: SatelliteCatalog | null }
  | { readonly ok: false; readonly error: string };

export const MAX_SUPPORTED_ZOOM = 20;
const RULE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,47}$/;
const SECRET_ENV_RE = /^[A-Z][A-Z0-9_]*_(?:KEY|TOKEN)$/;
const SATELLITE_MODES: ReadonlySet<string> = new Set<SatelliteMode>(['base', 'q1', 'q2', 'q3', 'q4']);
/** ArcGIS World Imagery's fixed ETag for its 2,521 B "Map data not yet available" placeholder tile. */
const ARCGIS_MISSING_ETAG = 'vvvvvvvvvvvvf';
/** LINZ Basemaps Aerial's fixed ETag for its empty transparent offshore WebP tile. */
const LINZ_EMPTY_ETAG = 'HN2F15LHPwQz47oodeENHj4QFvEUrg6zTCsJfLwNNuCF';
/** LINZ Basemaps API key grammar (`c` or `d` prefix + 26 Crockford Base32 characters). */
const LINZ_BASEMAPS_KEY_RE = /^[cd][0-9a-hjkmnp-tv-z]{26}$/i;
const CROCKFORD_BASE32 = '0123456789abcdefghjkmnpqrstvwxyz';
const PC_REGISTER_URL = 'https://planetarycomputer.microsoft.com/api/data/v1/mosaic/register';
const PC_CACHE_URL_PREFIX = 'https://tiles.windmark.internal/v1/internal/pc-mosaic/v1';
const PC_SEARCH_ID_RE = /^[a-z0-9._-]{8,96}$/i;
const PC_TTL_MS = 6 * 3600_000;
const PC_CACHE_CONTROL = 'public, max-age=21600';
const PC_TIMEOUT_MS = 8_000;
const PC_MAX_JSON_BYTES = 16_384;

const QUARTER_START_MONTH: Readonly<Record<SatelliteSeason, string>> = { q1: '01', q2: '04', q3: '07', q4: '10' };
const QUARTER_END_DATE: Readonly<Record<SatelliteSeason, string>> = { q1: '03-31', q2: '06-30', q3: '09-30', q4: '12-31' };
const QUARTER_NUM: Readonly<Record<SatelliteSeason, string>> = { q1: '1', q2: '2', q3: '3', q4: '4' };
/** 8-day MODIS composite index (`0..45`, anchored on Jan 1 each year) near the middle of each calendar quarter. */
const MODIS_PERIOD_INDEX: Readonly<Record<SatelliteSeason, number>> = { q1: 5, q2: 16, q3: 27, q4: 38 };

export function parseSatelliteMode(raw: string): SatelliteMode | null {
  return SATELLITE_MODES.has(raw) ? (raw as SatelliteMode) : null;
}

/**
 * Web Mercator `(z, x, y)` tile geographic bounds `[west, south, east, north]` in degrees.
 * @internal
 */
export function tileToGeoBBox(z: number, x: number, y: number): GeoBBox {
  const span = 2 ** z;
  const west = (x / span) * 360 - 180;
  const east = ((x + 1) / span) * 360 - 180;
  const latAt = (row: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / span))) * 180) / Math.PI;
  return [west, latAt(y + 1), east, latAt(y)];
}

/**
 * True when two WGS84 bounding boxes overlap, supporting antimeridian-crossing rule boxes (`west > east`).
 * @internal
 */
export function bboxesIntersect(tile: GeoBBox, region: GeoBBox): boolean {
  const [tw, ts, te, tn] = tile;
  const [rw, rs, re, rn] = region;
  if (tn <= rs || ts >= rn) return false;
  if (rw <= re) return tw < re && te > rw;
  return (tw < 180 && te > rw) || (tw < re && te > -180);
}

function quadkey(z: number, x: number, y: number): string {
  let out = '';
  for (let i = z; i > 0; i--) {
    const mask = 1 << (i - 1);
    let digit = 0;
    if ((x & mask) !== 0) digit += 1;
    if ((y & mask) !== 0) digit += 2;
    out += String(digit);
  }
  return out;
}

/**
 * Most recent fully completed calendar year for `season` at `nowMs` (`q4` completes only after Jan 1 of the next year).
 * @internal
 */
export function completedSeasonYear(season: SatelliteSeason, nowMs = Date.now()): number {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth(); // 0..11
  const completed =
    season === 'q1' ? month >= 3 :
    season === 'q2' ? month >= 6 :
    season === 'q3' ? month >= 9 :
    false;
  return completed ? year : year - 1;
}

function modisEightDayDate(season: SatelliteSeason, nowMs = Date.now()): string {
  const year = completedSeasonYear(season, nowMs);
  const dayOfYear = 1 + MODIS_PERIOD_INDEX[season] * 8;
  return new Date(Date.UTC(year, 0, dayOfYear)).toISOString().slice(0, 10);
}

/** Deterministic daily client ULID (`c` + 26 Crockford Base32 chars) accepted by LINZ Basemaps. */
function linzDailyClientKey(nowMs = Date.now()): string {
  let dayMs = Math.floor(nowMs / 86_400_000) * 86_400_000;
  let timePart = '';
  for (let i = 0; i < 10; i++) {
    timePart = CROCKFORD_BASE32[dayMs % 32]! + timePart;
    dayMs = Math.floor(dayMs / 32);
  }
  return `c${timePart}0123456789abcdef`;
}

/**
 * Normalizes a LINZ Basemaps ULID key (`c`/`d` + 26 Crockford Base32 chars), returning null when
 * an incompatible key format (such as a 32-hex-character `data.linz.govt.nz` key) was supplied.
 * @internal
 */
export function normalizeLinzApiKey(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return LINZ_BASEMAPS_KEY_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

function clampZoom(raw: string | number | undefined, fallback: number): number {
  const parsed = typeof raw === 'number' ? raw : raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_SUPPORTED_ZOOM ? parsed : fallback;
}

function cleanEtag(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/^W\//i, '').replaceAll('"', '');
}

function isDisallowedHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.+$/, '');
  if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.startsWith('[')) {
    return true;
  }
  // Reject integer/hex/octal IP literals and reserved/private/CGNAT/benchmark/multicast IPv4 blocks.
  if (/^[0-9.x]+$/i.test(host)) {
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!ipv4) return true;
    const a = Number(ipv4[1]), b = Number(ipv4[2]), c = Number(ipv4[3]), d = Number(ipv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an upstream URL before fetch and on every redirect hop to prevent SSRF to private, link-local, or plaintext hosts.
 * @internal
 */
export function validateUpstreamUrl(rawUrl: string, localDev: boolean): string | null {
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return 'Invalid upstream URL'; }
  if (parsed.username || parsed.password) return 'Upstream URL credentials are disallowed';
  if (parsed.protocol !== 'https:' && !(localDev && parsed.protocol === 'http:')) {
    return 'Upstream URL must use https';
  }
  if (!localDev && isDisallowedHost(parsed.hostname)) {
    return 'Upstream URL host is disallowed';
  }
  return null;
}

function expandTemplate(
  template: string,
  params: {
    mode: SatelliteMode;
    z: number;
    x: number;
    y: number;
    subdomains?: readonly string[];
    key?: string;
    nowMs?: number;
  }
): string {
  const { mode, z, x, y, subdomains, key = '', nowMs = Date.now() } = params;
  const season: SatelliteSeason = mode === 'base' ? 'q3' : mode;
  const year = String(completedSeasonYear(season, nowMs));
  const tmsY = String((2 ** z) - 1 - y);
  const sub = subdomains?.length ? subdomains[(x + y) % subdomains.length]! : '';
  return template
    .replaceAll('{z}', String(z))
    .replaceAll('{x}', String(x))
    .replaceAll('{y}', String(y))
    .replaceAll('{-y}', tmsY)
    .replaceAll('{q}', () => quadkey(z, x, y))
    .replaceAll('{s}', sub)
    .replaceAll('{season}', season)
    .replaceAll('{SEASON}', season.toUpperCase())
    .replaceAll('{quarter}', QUARTER_NUM[season])
    .replaceAll('{month}', QUARTER_START_MONTH[season])
    .replaceAll('{quarterEnd}', `${year}-${QUARTER_END_DATE[season]}`)
    .replaceAll('{year}', year)
    .replaceAll('{modisDate}', () => modisEightDayDate(season, nowMs))
    .replaceAll('{key}', encodeURIComponent(key));
}

function validateTemplateUrl(template: string, subdomains: readonly string[] | undefined, localDev: boolean): string | null {
  const schemeEnd = template.indexOf('://');
  if (schemeEnd < 0) return 'Invalid URL template';
  const pathStart = template.indexOf('/', schemeEnd + 3);
  const authority = (pathStart >= 0 ? template.slice(0, pathStart) : template).replaceAll('{s}', '');
  if (authority.includes('{') || authority.includes('}')) {
    return 'Only {s} subdomain placeholders are permitted in URL host';
  }
  if (template.includes('{s}') && (!subdomains || subdomains.length === 0)) {
    return 'Template uses {s} without subdomains list';
  }
  const subsToTest = subdomains?.length ? subdomains : [''];
  for (const sub of subsToTest) {
    const sample = expandTemplate(template, {
      mode: 'q1',
      z: 10,
      x: 512,
      y: 512,
      subdomains: sub ? [sub] : undefined,
      key: 'token',
      nowMs: 1_766_000_000_000
    });
    const err = validateUpstreamUrl(sample, localDev);
    if (err) return err;
  }
  return null;
}

function validateBounds(bounds: unknown): readonly GeoBBox[] | string {
  if (!Array.isArray(bounds) || bounds.length === 0 || bounds.length > 16) {
    return 'Rule bounds must be a non-empty array of up to 16 [west, south, east, north] boxes';
  }
  const checked: GeoBBox[] = [];
  for (const box of bounds) {
    if (!Array.isArray(box) || box.length !== 4 || box.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      return 'Each bounding box must contain 4 finite numbers [west, south, east, north]';
    }
    const [w, s, e, n] = box as [number, number, number, number];
    if (w < -180 || w > 180 || e < -180 || e > 180 || s < -90 || n > 90 || s >= n || w === e) {
      return 'Invalid geographic coordinates in rule bounds';
    }
    checked.push([w, s, e, n]);
  }
  return checked;
}

/** @internal */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function compileStaticRule(
  config: SatelliteRuleConfig,
  env: TilesEnv,
  localDev: boolean,
  dynamicKey?: (nowMs?: number) => string,
  keySalt?: string
): SatelliteRule | string {
  if (typeof config.id !== 'string' || !RULE_ID_RE.test(config.id)) return `Invalid rule id "${String(config.id)}"`;
  if (typeof config.url !== 'string' || !config.url) return `Rule "${config.id}" requires a url template`;
  if (typeof config.attribution !== 'string' || !config.attribution.trim()) return `Rule "${config.id}" requires attribution`;
  let subdomains: readonly string[] | undefined;
  if (config.subdomains !== undefined) {
    if (!Array.isArray(config.subdomains) || config.subdomains.length === 0 || config.subdomains.some(s => typeof s !== 'string' || !/^[a-z0-9-]+$/i.test(s))) {
      return `Rule "${config.id}" has invalid subdomains`;
    }
    subdomains = config.subdomains;
  }
  const urlErr = validateTemplateUrl(config.url, subdomains, localDev);
  if (urlErr) return `Rule "${config.id}": ${urlErr}`;
  const minZoom = config.minZoom ?? 0;
  const maxZoom = config.maxZoom ?? 19;
  if (!Number.isInteger(minZoom) || !Number.isInteger(maxZoom) || minZoom < 0 || maxZoom > MAX_SUPPORTED_ZOOM || minZoom > maxZoom) {
    return `Rule "${config.id}" has invalid zoom bounds`;
  }
  let bounds: readonly GeoBBox[] | undefined;
  if (config.bounds !== undefined) {
    const validated = validateBounds(config.bounds);
    if (typeof validated === 'string') return `Rule "${config.id}": ${validated}`;
    bounds = validated;
  }
  let seasons: readonly SatelliteMode[] | undefined;
  let seasonSet: ReadonlySet<SatelliteMode> | null = null;
  if (config.seasons !== undefined) {
    if (!Array.isArray(config.seasons) || config.seasons.length === 0 || config.seasons.some(s => typeof s !== 'string' || !SATELLITE_MODES.has(s))) {
      return `Rule "${config.id}" has invalid seasons`;
    }
    seasons = [...new Set(config.seasons)];
    seasonSet = new Set(seasons);
  }
  let staticKey = '';
  if (config.keyEnv !== undefined) {
    if (typeof config.keyEnv !== 'string' || !SECRET_ENV_RE.test(config.keyEnv)) {
      return `Rule "${config.id}" keyEnv must name a *_KEY or *_TOKEN secret`;
    }
    const secret = (env as Record<string, unknown>)[config.keyEnv];
    staticKey = typeof secret === 'string' ? secret.trim() : '';
  }
  const etagSet = config.missingEtags?.length ? new Set(config.missingEtags.map(e => cleanEtag(e))) : null;
  const minBytes = typeof config.minBytes === 'number' && config.minBytes > 0 ? config.minBytes : 0;
  const priority = typeof config.priority === 'number' && Number.isFinite(config.priority) ? config.priority : 50;
  const fallback = config.fallback !== false;
  const effectiveKeySalt = keySalt !== undefined
    ? (keySalt ? fnv1aHex(keySalt) : '')
    : (config.keyEnv ? `${config.keyEnv}=${staticKey ? fnv1aHex(staticKey) : ''}` : '');
  const cacheKey = fnv1aHex(JSON.stringify([
    config.id,
    config.url,
    subdomains ?? null,
    minZoom,
    maxZoom,
    bounds ?? null,
    seasons ?? null,
    priority,
    fallback,
    etagSet ? [...etagSet] : null,
    minBytes,
    effectiveKeySalt
  ]));

  return {
    id: config.id,
    attribution: config.attribution.trim(),
    minZoom,
    maxZoom,
    ...(bounds ? { bounds } : {}),
    ...(seasons ? { seasons } : {}),
    priority,
    fallback,
    cacheKey,
    matches(mode, z, tileBounds) {
      if (z < minZoom || z > maxZoom) return false;
      if (seasonSet && !seasonSet.has(mode)) return false;
      if (bounds && !bounds.some(region => bboxesIntersect(tileBounds, region))) return false;
      return true;
    },
    resolveUrl(mode, z, x, y, _fetchImpl, _signal, nowMs) {
      const key = dynamicKey ? dynamicKey(nowMs) : staticKey;
      return Promise.resolve(expandTemplate(config.url, { mode, z, x, y, subdomains, key, nowMs }));
    },
    isMissingTile(response, byteLength) {
      if (etagSet) {
        const etag = cleanEtag(response.headers.get('etag'));
        if (etag && etagSet.has(etag)) return true;
      }
      if (minBytes > 0 && byteLength !== undefined && byteLength < minBytes) return true;
      return false;
    }
  };
}

function seasonWindow(season: SatelliteSeason, year: number): { readonly interval: readonly [string, string]; readonly maxCloud: number } {
  switch (season) {
    case 'q1': return { interval: [`${year}-01-01T00:00:00Z`, `${year}-03-31T23:59:59Z`], maxCloud: 35 };
    case 'q2': return { interval: [`${year}-04-01T00:00:00Z`, `${year}-06-30T23:59:59Z`], maxCloud: 20 };
    case 'q3': return { interval: [`${year}-07-01T00:00:00Z`, `${year}-09-30T23:59:59Z`], maxCloud: 15 };
    case 'q4': return { interval: [`${year}-10-01T00:00:00Z`, `${year}-12-31T23:59:59Z`], maxCloud: 30 };
  }
}

async function readSmallJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.body) return JSON.parse(await response.text());
  const reader = response.body.getReader();
  const buf = new Uint8Array(maxBytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (offset + value.byteLength > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error('JSON payload exceeded budget');
      }
      buf.set(value, offset);
      offset += value.byteLength;
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    throw err;
  }
  return JSON.parse(new TextDecoder().decode(buf.subarray(0, offset)));
}

async function resolvePlanetaryComputerSearchId(
  season: SatelliteSeason,
  fetchImpl: typeof fetch,
  callerSignal: AbortSignal,
  nowMs = Date.now(),
  cache: TileCache | null = null,
  ctx?: TilesWaitContext,
  localCache?: Map<string, MosaicSearchCacheEntry>
): Promise<string> {
  const year = completedSeasonYear(season, nowMs);
  const cacheKey = `${year}:${season}`;
  const existing = localCache?.get(cacheKey);
  if (existing) {
    if (existing.expiresAt > nowMs) return existing.searchId;
    localCache?.delete(cacheKey);
  }
  let searchId: string | undefined;
  let ttlMs = PC_TTL_MS;
  const edgeCacheKey = cache ? new Request(`${PC_CACHE_URL_PREFIX}/${year}/${season}`) : null;
  if (edgeCacheKey) {
    const hit = await cache!.match(edgeCacheKey).catch(() => undefined);
    if (hit) {
      if (hit.ok) {
        const cachedId = (await hit.text().catch(() => '')).trim();
        if (PC_SEARCH_ID_RE.test(cachedId)) {
          const age = Number(hit.headers.get('age'));
          ttlMs = Number.isFinite(age) && age > 0 ? Math.max(0, PC_TTL_MS - age * 1000) : PC_TTL_MS;
          searchId = cachedId;
        }
      } else {
        void hit.body?.cancel?.().catch(() => {});
      }
    }
  }
  if (!searchId) {
    const { interval, maxCloud } = seasonWindow(season, year);
    // Perform registration inside the current request's own IoContext and cache only the plain resolved searchId value.
    const response = await fetchImpl(PC_REGISTER_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'WindmarkTiles/1.0 (+https://www.windmark.app)'
      },
      redirect: 'manual',
      body: JSON.stringify({
        collections: ['sentinel-2-l2a'],
        'filter-lang': 'cql2-json',
        filter: {
          op: 'and',
          args: [
            { op: '=', args: [{ property: 'collection' }, 'sentinel-2-l2a'] },
            { op: 'anyinteracts', args: [{ property: 'datetime' }, { interval }] },
            { op: '<=', args: [{ property: 'eo:cloud_cover' }, maxCloud] }
          ]
        },
        sortby: [{ field: 'eo:cloud_cover', direction: 'asc' }]
      }),
      signal: AbortSignal.any([callerSignal, AbortSignal.timeout(PC_TIMEOUT_MS)])
    });
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => {});
      throw Object.assign(new Error(`Mosaic register status ${response.status}`), { status: response.status });
    }
    const payload = await readSmallJson(response, PC_MAX_JSON_BYTES) as { searchid?: unknown };
    if (typeof payload.searchid !== 'string' || !PC_SEARCH_ID_RE.test(payload.searchid)) {
      throw new Error('Invalid mosaic searchid');
    }
    searchId = payload.searchid;
    if (edgeCacheKey) {
      const put = cache!.put(
        edgeCacheKey,
        new Response(searchId, {
          status: 200,
          headers: {
            'content-type': 'text/plain',
            'cache-control': PC_CACHE_CONTROL
          }
        })
      ).catch(() => {});
      ctx?.waitUntil(put);
    }
  }
  if (localCache && ttlMs > 0) {
    if (!localCache.has(cacheKey) && localCache.size >= 16) {
      const oldest = localCache.keys().next().value;
      if (oldest !== undefined) localCache.delete(oldest);
    }
    localCache.set(cacheKey, { searchId, expiresAt: nowMs + ttlMs });
  }
  return searchId;
}

function createOpenSentinelSeasonalRule(): SatelliteRule {
  const seasons: readonly SatelliteMode[] = ['q1', 'q2', 'q3', 'q4'];
  const seasonSet = new Set<SatelliteMode>(seasons);
  return {
    id: 'sentinel2-seasonal',
    attribution: 'Contains modified Copernicus Sentinel data',
    minZoom: 9,
    maxZoom: 14,
    seasons,
    priority: 80,
    fallback: true,
    cacheKey: 'sentinel2-seasonal',
    matches(mode, z) {
      return z >= 9 && z <= 14 && seasonSet.has(mode);
    },
    async resolveUrl(mode, z, x, y, fetchImpl, signal, nowMs, cache, ctx, localCache) {
      const season: SatelliteSeason = mode === 'base' ? 'q3' : mode;
      const searchId = await resolvePlanetaryComputerSearchId(season, fetchImpl, signal, nowMs, cache, ctx, localCache);
      return `https://planetarycomputer.microsoft.com/api/data/v1/mosaic/${searchId}/tiles/WebMercatorQuad/${z}/${x}/${y}@1x?collection=sentinel-2-l2a&assets=visual&format=webp`;
    },
    isMissingTile() {
      return false;
    }
  };
}

interface RoutingInputs {
  readonly localDev: boolean;
  readonly regional: string;
  readonly seasonal: string;
  readonly config: string;
  readonly linz: string;
  readonly linzValid: string | null;
  readonly maptiler: string;
  readonly mapbox: string;
  readonly cdse: string;
  readonly tileUrl: string;
  readonly apiKey: string;
  readonly maxZoom: string;
  readonly tileSize: string;
  readonly attr: string | undefined;
  readonly seasonalUrl: string;
  readonly seasonalKey: string;
  readonly seasonalAttr: string | undefined;
  readonly seasonalMaxZoom: string;
  readonly memoKey: string;
}

function trimEnv(raw: string | undefined): string {
  return raw?.trim() ?? '';
}

function secretFingerprintSalt(env: TilesEnv): string {
  const out: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!SECRET_ENV_RE.test(k) || typeof v !== 'string') continue;
    const raw = v.trim();
    if (!raw) continue;
    const eff = k === 'LINZ_API_KEY' ? (normalizeLinzApiKey(raw) ?? 'linz-daily-ulid') : raw;
    out.push(`${k}=${fnv1aHex(eff)}`);
  }
  return out.sort().join('&');
}

function effectiveRoutingInputs(env: TilesEnv): RoutingInputs {
  const localDev = env.AV_LOCAL_DEVELOPMENT === 'true';
  const regional = trimEnv(env.AV_REGIONAL_ORTHO);
  const seasonal = trimEnv(env.AV_SEASONAL_PRESET);
  const config = trimEnv(env.SATELLITE_CONFIG);
  const linz = trimEnv(env.LINZ_API_KEY);
  const linzValid = normalizeLinzApiKey(linz);
  const maptiler = trimEnv(env.MAPTILER_API_KEY);
  const mapbox = trimEnv(env.MAPBOX_ACCESS_TOKEN);
  const cdse = trimEnv(env.CDSE_WMTS_INSTANCE_ID);
  const tileUrl = trimEnv(env.SATELLITE_TILE_URL);
  const apiKey = trimEnv(env.SATELLITE_API_KEY);
  const maxZoom = trimEnv(env.SATELLITE_MAX_ZOOM);
  const tileSize = trimEnv(env.SATELLITE_TILE_SIZE);
  const attr = env.SATELLITE_ATTRIBUTION === undefined ? undefined : env.SATELLITE_ATTRIBUTION.trim();
  const seasonalUrl = trimEnv(env.SATELLITE_SEASONAL_URL);
  const seasonalKey = trimEnv(env.SATELLITE_SEASONAL_KEY);
  const seasonalAttr = env.SATELLITE_SEASONAL_ATTRIBUTION === undefined ? undefined : env.SATELLITE_SEASONAL_ATTRIBUTION.trim();
  const seasonalMaxZoom = trimEnv(env.SATELLITE_SEASONAL_MAX_ZOOM);
  const memoKey = JSON.stringify([
    localDev ? '1' : '',
    regional,
    seasonal,
    config,
    linz ? (linzValid ?? 'linz-daily-ulid') : '',
    maptiler ? '1' : '',
    mapbox ? '1' : '',
    cdse,
    tileUrl,
    maxZoom,
    tileSize,
    attr ?? null,
    seasonalUrl,
    seasonalAttr ?? null,
    seasonalMaxZoom,
    secretFingerprintSalt(env)
  ]);
  return {
    localDev,
    regional,
    seasonal,
    config,
    linz,
    linzValid,
    maptiler,
    mapbox,
    cdse,
    tileUrl,
    apiKey,
    maxZoom,
    tileSize,
    attr,
    seasonalUrl,
    seasonalKey,
    seasonalAttr,
    seasonalMaxZoom,
    memoKey
  };
}

function buildPresetRules(env: TilesEnv, inputs: RoutingInputs): { rules: SatelliteRule[]; preferredTileSize: 256 | 512; error?: string } {
  const {
    localDev,
    regional,
    seasonal,
    linz,
    linzValid,
    maptiler,
    mapbox,
    cdse,
    tileUrl,
    apiKey,
    maxZoom,
    tileSize,
    attr,
    seasonalUrl,
    seasonalKey,
    seasonalAttr,
    seasonalMaxZoom
  } = inputs;
  const rules: SatelliteRule[] = [];
  let globalTileSize: 256 | 512 = 256;
  const regionalEnabled = regional !== 'off' && (
    regional === 'on' ||
    regional === 'linz-only' ||
    localDev ||
    Boolean(linz)
  );
  const seasonalEnabled = Boolean(
    seasonalUrl ||
    cdse ||
    seasonal === 'open' ||
    (localDev && seasonal !== 'off' && !tileUrl)
  );
  const uses256Grid = regionalEnabled || seasonalEnabled;

  // 1. Global base layer (priority 10..12).
  if (tileUrl) {
    globalTileSize = tileSize === '512' ? 512 : 256;
    const compiled = compileStaticRule({
      id: 'custom',
      url: tileUrl,
      attribution: attr ?? 'Satellite imagery',
      minZoom: 0,
      maxZoom: clampZoom(maxZoom, 20),
      priority: 10,
      fallback: false
    }, env, localDev, () => apiKey, apiKey);
    if (typeof compiled === 'string') return { rules: [], preferredTileSize: 256, error: compiled };
    rules.push(compiled);
  } else if (mapbox || maptiler) {
    globalTileSize = 512;
    const both = Boolean(mapbox && maptiler);
    if (mapbox) {
      const mbSuffix = uses256Grid ? '.jpg90' : '@2x.jpg90';
      const compiled = compileStaticRule({
        id: 'mapbox',
        url: `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}${mbSuffix}?access_token={key}`,
        attribution: '<a href="https://www.mapbox.com/about/maps/" target="_blank">© Mapbox</a> © Maxar',
        minZoom: 0,
        maxZoom: 20,
        priority: both ? 12 : 10,
        keyEnv: 'MAPBOX_ACCESS_TOKEN',
        fallback: both
      }, env, localDev);
      if (typeof compiled === 'string') return { rules: [], preferredTileSize: 256, error: compiled };
      rules.push(compiled);
    }
    if (maptiler) {
      const compiled = compileStaticRule({
        id: 'maptiler',
        url: 'https://api.maptiler.com/tiles/satellite-v2/{z}/{x}/{y}.jpg?key={key}',
        attribution: '<a href="https://www.maptiler.com/copyright/" target="_blank">© MapTiler</a>',
        minZoom: 0,
        maxZoom: 20,
        priority: 10,
        keyEnv: 'MAPTILER_API_KEY',
        fallback: false
      }, env, localDev);
      if (typeof compiled === 'string') return { rules: [], preferredTileSize: 256, error: compiled };
      rules.push(compiled);
    }
  } else if (localDev) {
    const compiled = compileStaticRule({
      id: 'local-world-imagery',
      url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Esri, Maxar, Earthstar Geographics',
      minZoom: 0,
      maxZoom: 19,
      priority: 10,
      missingEtags: [ARCGIS_MISSING_ETAG],
      fallback: false
    }, env, localDev);
    if (typeof compiled === 'string') return { rules: [], preferredTileSize: 256, error: compiled };
    rules.push(compiled);
  }

  if (rules.length === 0) return { rules: [], preferredTileSize: 256 };

  // 2. Open high-resolution national orthophoto overrides (priority 40..50), cascading to global base at borders/offshore.
  if (regionalEnabled) {
    const linzRule = compileStaticRule({
      id: 'linz-nz',
      url: 'https://basemaps.linz.govt.nz/v1/tiles/aerial/WebMercatorQuad/{z}/{x}/{y}.webp?api={key}',
      attribution: '<a href="https://www.linz.govt.nz/data/licensing-and-using-data/attributing-linz-data" target="_blank">CC BY 4.0 LINZ</a>',
      minZoom: 8,
      maxZoom: 19,
      bounds: [[166.2, -47.5, 178.7, -34.0], [-177.3, -44.5, -175.7, -43.6]],
      priority: 50,
      missingEtags: [LINZ_EMPTY_ETAG],
      fallback: true
    }, env, localDev, (nowMs) => linzValid ?? linzDailyClientKey(nowMs), linzValid ?? 'linz-daily-ulid');
    if (typeof linzRule === 'string') return { rules: [], preferredTileSize: 256, error: linzRule };
    rules.push(linzRule);
  }
  if (regionalEnabled && regional !== 'linz-only') {
    const nationalConfigs: readonly SatelliteRuleConfig[] = [
      {
        id: 'swisstopo-ch',
        url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
        attribution: '<a href="https://www.swisstopo.admin.ch/" target="_blank">© swisstopo</a>',
        minZoom: 14,
        maxZoom: 19,
        bounds: [[5.95, 45.81, 10.50, 47.81]],
        priority: 50,
        fallback: true
      },
      {
        id: 'ign-fr',
        url: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
        attribution: '<a href="https://www.ign.fr/" target="_blank">© IGN</a>',
        minZoom: 14,
        maxZoom: 19,
        bounds: [[-5.15, 41.33, 9.56, 51.09]],
        priority: 45,
        fallback: true
      },
      {
        id: 'usgs-us',
        url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
        attribution: 'USGS',
        minZoom: 13,
        maxZoom: 16,
        bounds: [[-124.8, 24.5, -66.9, 49.4]],
        priority: 40,
        fallback: true
      }
    ];
    for (const cfg of nationalConfigs) {
      const compiled = compileStaticRule(cfg, env, localDev);
      if (typeof compiled === 'string') return { rules: [], preferredTileSize: 256, error: compiled };
      rules.push(compiled);
    }
  }

  // 3. Seasonal quarterly cloudless mosaics (`q1`..`q4`, priority 75..80).
  const seasonalSeasons: readonly SatelliteMode[] = ['q1', 'q2', 'q3', 'q4'];
  if (seasonalUrl) {
    const effSeasonalKey = seasonalKey || apiKey;
    const seasonalRule = compileStaticRule({
      id: 'custom-seasonal',
      url: seasonalUrl,
      attribution: seasonalAttr ?? 'Contains modified Copernicus Sentinel data',
      minZoom: 0,
      maxZoom: clampZoom(seasonalMaxZoom, 14),
      seasons: seasonalSeasons,
      priority: 80,
      fallback: true
    }, env, localDev, () => effSeasonalKey, effSeasonalKey);
    if (typeof seasonalRule === 'string') return { rules: [], preferredTileSize: 256, error: seasonalRule };
    rules.push(seasonalRule);
  } else if (cdse) {
    if (!/^[a-f0-9-]{16,64}$/i.test(cdse)) {
      return { rules: [], preferredTileSize: 256, error: 'Invalid CDSE_WMTS_INSTANCE_ID' };
    }
    const cdseRule = compileStaticRule({
      id: 'cdse-s2-quarterly',
      url: `https://sh.dataspace.copernicus.eu/ogc/wmts/${cdse}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=TRUE-COLOR&STYLE=default&FORMAT=image/jpeg&TILEMATRIXSET=PopularWebMercator256&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&TIME={year}-{month}-01/{quarterEnd}`,
      attribution: 'Contains modified Copernicus Sentinel data',
      minZoom: 0,
      maxZoom: 14,
      seasons: seasonalSeasons,
      priority: 80,
      fallback: true
    }, env, localDev);
    if (typeof cdseRule === 'string') return { rules: [], preferredTileSize: 256, error: cdseRule };
    rules.push(cdseRule);
  } else if (seasonal === 'open' || (localDev && seasonal !== 'off' && !tileUrl)) {
    const modis = compileStaticRule({
      id: 'modis-seasonal',
      url: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_L3_SurfaceReflectance_Bands143_8Day/default/{modisDate}/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg',
      attribution: 'NASA EOSDIS GIBS',
      minZoom: 0,
      maxZoom: 8,
      seasons: seasonalSeasons,
      priority: 75,
      fallback: true
    }, env, localDev);
    if (typeof modis === 'string') return { rules: [], preferredTileSize: 256, error: modis };
    rules.push(modis, createOpenSentinelSeasonalRule());
  }

  // Keep 256 px tile grid whenever 256 px regional or seasonal sources join the catalog, so every WMTS/XYZ level aligns 1:1.
  const preferredTileSize: 256 | 512 = uses256Grid ? 256 : globalTileSize;
  return { rules, preferredTileSize };
}

function finalizeCatalog(
  rawRules: readonly SatelliteRule[],
  tileSize: 256 | 512,
  explicitMaxZoom: number | undefined
): SatelliteCatalog | null {
  if (rawRules.length === 0) return null;
  const sorted = rawRules
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => (b.rule.priority - a.rule.priority) || (a.index - b.index))
    .map(entry => entry.rule);

  const maxZoom = explicitMaxZoom !== undefined
    ? clampZoom(explicitMaxZoom, 19)
    : Math.min(MAX_SUPPORTED_ZOOM, Math.max(...sorted.map(r => r.maxZoom)));
  const seasonalRules = sorted.filter(rule => rule.seasons !== undefined && rule.seasons.some(s => s !== 'base'));
  const seasons = seasonalRules.length > 0;
  // Cap seasonal modes (`q1`..`q4`) to the highest explicit seasonal rule zoom so MapLibre overzooms seasonal snow/foliage at z15+ instead of swapping to summer orthophotos.
  const seasonalMaxZoom = seasons
    ? Math.min(maxZoom, Math.max(...seasonalRules.map(r => r.maxZoom)))
    : maxZoom;

  const sources: SatelliteSourceMeta[] = sorted.map(r => ({
    id: r.id,
    attribution: r.attribution,
    minZoom: r.minZoom,
    maxZoom: r.maxZoom,
    ...(r.bounds ? { bounds: r.bounds } : {}),
    ...(r.seasons ? { seasons: r.seasons } : {})
  }));
  const globalCredits = [...new Set(sorted.filter(r => !r.bounds && (!r.seasons || r.seasons.includes('base'))).map(r => r.attribution))];
  const attribution = (globalCredits.length ? globalCredits : [...new Set(sorted.map(r => r.attribution))]).join(' · ');
  const publicFingerprint = fnv1aHex(JSON.stringify([maxZoom, seasonalMaxZoom, tileSize, seasons, attribution, sources]));
  const cacheFingerprint = fnv1aHex(JSON.stringify([tileSize, maxZoom, seasonalMaxZoom, sorted.map(r => r.cacheKey)]));

  return {
    publicFingerprint,
    cacheFingerprint,
    maxZoom,
    seasonalMaxZoom,
    tileSize,
    seasons,
    attribution,
    sources,
    rules: sorted,
    candidates(mode, z, x, y) {
      const ceiling = mode === 'base' ? maxZoom : seasonalMaxZoom;
      if (z > ceiling) return [];
      const bbox = tileToGeoBBox(z, x, y);
      return sorted.filter(rule => rule.matches(mode, z, bbox));
    }
  };
}

const memoizedCatalogs = new Map<string, CatalogResolution>();

/** Compiles and memoizes the active `SatelliteCatalog` from `SATELLITE_CONFIG` JSON and Worker environment presets. */
export function resolveCatalog(env: TilesEnv): CatalogResolution {
  const inputs = effectiveRoutingInputs(env);
  const memoKey = inputs.memoKey;
  const hit = memoizedCatalogs.get(memoKey);
  if (hit) return hit;

  let result: CatalogResolution;

  if (inputs.config) {
    let parsed: unknown;
    try { parsed = JSON.parse(inputs.config); } catch { return { ok: false, error: 'SATELLITE_CONFIG is invalid JSON' }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'SATELLITE_CONFIG must be a JSON object' };
    }
    const cfg = parsed as Partial<SatelliteCatalogConfig>;
    if (!Array.isArray(cfg.rules) || (cfg.rules.length === 0 && !cfg.extendPresets) || cfg.rules.length > 32) {
      return { ok: false, error: 'SATELLITE_CONFIG.rules must contain 1 to 32 rules' };
    }
    if (cfg.tileSize !== undefined && cfg.tileSize !== 256 && cfg.tileSize !== 512) {
      return { ok: false, error: 'SATELLITE_CONFIG.tileSize must be 256 or 512' };
    }
    const compiledRules: SatelliteRule[] = [];
    const seenIds = new Set<string>();
    let failed: string | null = null;
    for (const rawRule of cfg.rules) {
      if (!rawRule || typeof rawRule !== 'object') { failed = 'Invalid rule object in SATELLITE_CONFIG'; break; }
      const compiled = compileStaticRule(rawRule, env, inputs.localDev);
      if (typeof compiled === 'string') { failed = compiled; break; }
      if (seenIds.has(compiled.id)) { failed = `Duplicate rule id "${compiled.id}"`; break; }
      seenIds.add(compiled.id);
      compiledRules.push(compiled);
    }
    if (failed) {
      result = { ok: false, error: failed };
    } else {
      let preferredTileSize: 256 | 512 = cfg.tileSize ?? 256;
      let presetError: string | undefined;
      if (cfg.extendPresets) {
        const presets = buildPresetRules(env, inputs);
        if (presets.error) presetError = presets.error;
        else {
          for (const preset of presets.rules) {
            if (!seenIds.has(preset.id)) compiledRules.push(preset);
          }
          if (cfg.tileSize === undefined && compiledRules.length === 1) preferredTileSize = presets.preferredTileSize;
        }
      }
      result = presetError
        ? { ok: false, error: presetError }
        : { ok: true, catalog: finalizeCatalog(compiledRules, preferredTileSize, cfg.maxZoom) };
    }
  } else {
    const presets = buildPresetRules(env, inputs);
    result = presets.error
      ? { ok: false, error: presets.error }
      : { ok: true, catalog: finalizeCatalog(presets.rules, presets.preferredTileSize, undefined) };
  }

  if (memoizedCatalogs.size >= 8) {
    const oldest = memoizedCatalogs.keys().next().value;
    if (oldest !== undefined) memoizedCatalogs.delete(oldest);
  }
  memoizedCatalogs.set(memoKey, result);
  return result;
}
