// Emits and verifies signed-by-digest airspace release manifests for airspace.yml and deploy.yml.
// Usage:
//   node --import tsx scripts/airspace-release.ts manifest --archive <tgz> --tiles-index <tiles.json> --format <n> --source-revision <sha> --date <YYYY-MM-DD> --out <manifest.json>
//   node --import tsx scripts/airspace-release.ts check --repo <owner/repo> [--format <n>]
//   node --import tsx scripts/airspace-release.ts fetch --repo <owner/repo> --dest <dir> [--format <n>]
import { DAY_MS } from '@av/contracts/time';
import { execFile as execFileCallback } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { VectorTile } from '@mapbox/vector-tile';
import pRetry from 'p-retry';
import { PbfReader } from 'pbf';
import * as z from 'zod';
import { AIRSPACE_PRODUCTION_TAG_RE as PRODUCTION_TAG_RE, AIRSPACE_MAX_STALE_DAYS as MAX_STALE_DAYS, TILE_FORMAT, TILE_ZOOM } from '@av/contracts/airspace';

const execFile = promisify(execFileCallback);

const SHA256_RE = /^[0-9a-f]{64}$/;
const REVISION_RE = /^[0-9a-f]{40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ARCHIVE_FORMAT_RE = /^tiles-v(\d+)\.tgz$/;
const RETAINED_RELEASES = 2;
const TILES_PER_AXIS = 2 ** TILE_ZOOM;
const REQUIRED_EQUIPMENT_TAGS = [
  { code: 5, label: 'TMZ' },
  { code: 6, label: 'RMZ' }
] as const;
const REQUIRED_EQUIPMENT_CODES = new Set<number>(REQUIRED_EQUIPMENT_TAGS.map(({ code }) => code));

const isIsoCalendarDate = (value: string): boolean => {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const manifestSchema = z.object({
  format: z.number().int().positive(),
  archive: z.string().min(1),
  sha256: z.string().regex(SHA256_RE, 'sha256 must be 64 lowercase hex characters'),
  sourceRevision: z.string().regex(REVISION_RE, 'sourceRevision must be a 40-character lowercase git SHA'),
  date: z.string().refine(isIsoCalendarDate, 'date must be a valid YYYY-MM-DD UTC date'),
  tileCount: z.number().int().positive()
});

const releaseSchema = z.object({
  tag_name: z.string().min(1),
  draft: z.boolean(),
  prerelease: z.boolean().optional(),
  published_at: z.string().nullable().optional(),
  assets: z.array(z.object({ name: z.string().min(1) }))
});

export type AirspaceReleaseManifest = z.infer<typeof manifestSchema>;
export type GitHubRelease = z.infer<typeof releaseSchema>;

export interface ReleaseClient {
  listReleases(repo: string): Promise<readonly GitHubRelease[]>;
  downloadAsset(repo: string, tag: string, assetName: string, outPath: string): Promise<void>;
  extractArchive(archivePath: string, destDir: string): Promise<void>;
}

export interface FetchAirspaceOptions {
  readonly repo: string;
  readonly destRoot: string;
  readonly format?: number;
  readonly nowMs?: number;
  readonly client?: ReleaseClient;
}

export interface FetchAirspaceResult {
  readonly primaryTag: string;
  readonly stagedTags: readonly string[];
  /** Earlier published releases in the primary tile format that are not staged and should 302-redirect to `primaryTag`. */
  readonly redirectTags: readonly string[];
  readonly warnings: readonly string[];
  readonly manifests: Readonly<Record<string, AirspaceReleaseManifest>>;
  /** The primary is not the newest published release of its format, or is older than MAX_STALE_DAYS. */
  readonly stale: boolean;
}

export interface CheckAirspaceOptions {
  readonly repo: string;
  readonly format?: number;
  readonly client?: Pick<ReleaseClient, 'listReleases'>;
}

export interface CheckAirspaceResult {
  readonly primaryTag: string;
  readonly selectedTags: readonly string[];
  readonly skippedLegacy: readonly string[];
  readonly warnings: readonly string[];
}

export const archiveAssetName = (format: number): string => `tiles-v${format}.tgz`;
export const manifestAssetName = (format: number): string => `manifest-v${format}.json`;

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

function parseTileKeys(tilesJsonText: string): number[] {
  let parsed: unknown;
  try { parsed = JSON.parse(tilesJsonText); }
  catch (error) { throw new Error(`Invalid tiles.json: ${(error as Error).message}`); }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('tiles.json must be a non-empty array of tile keys');
  }
  const keys: number[] = [];
  for (const key of parsed) {
    if (typeof key !== 'number' || !Number.isInteger(key) || key < 0) {
      throw new Error(`tiles.json contains invalid tile key: ${String(key)}`);
    }
    keys.push(key);
  }
  return keys;
}

export function parseTileCount(tilesJsonText: string): number {
  return parseTileKeys(tilesJsonText).length;
}

async function verifyPrimaryEquipmentCanary(
  stageDir: string,
  tileKeys: readonly number[],
  tag: string
): Promise<void> {
  const seen = new Set<number>();
  for (const key of tileKeys) {
    const x = Math.floor(key / TILES_PER_AXIS);
    const y = key % TILES_PER_AXIS;
    const tilePath = join(stageDir, String(TILE_ZOOM), String(x), `${y}.pbf`);
    let bytes: Uint8Array;
    try {
      bytes = await readFile(tilePath);
    } catch (error) {
      throw new Error(`Airspace release ${tag} is missing tile ${TILE_ZOOM}/${x}/${y}.pbf: ${(error as Error).message}`);
    }
    try {
      const layer = new VectorTile(new PbfReader(bytes)).layers.area;
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const { k, e } = layer.feature(i).properties;
        if (k === 'radio' && typeof e === 'number' && REQUIRED_EQUIPMENT_CODES.has(e)) {
          seen.add(e);
          if (seen.size === REQUIRED_EQUIPMENT_CODES.size) return;
        }
      }
    } catch (error) {
      throw new Error(`Airspace release ${tag} failed to decode tile ${TILE_ZOOM}/${x}/${y}.pbf: ${(error as Error).message}`);
    }
  }
  const missing = REQUIRED_EQUIPMENT_TAGS
    .filter(({ code }) => !seen.has(code))
    .map(({ code, label }) => `e: ${code} (${label})`)
    .join(', ');
  throw new Error(`Airspace release ${tag} primary tiles failed equipment canary: missing ${missing}`);
}

/** Builds and validates an airspace release manifest from the packed archive and tile index. */
export function buildAirspaceManifest(input: {
  readonly archiveBytes: Uint8Array;
  readonly tileCount: number;
  readonly format: number;
  readonly sourceRevision: string;
  readonly date: string;
}): AirspaceReleaseManifest {
  return manifestSchema.parse({
    format: input.format,
    archive: archiveAssetName(input.format),
    sha256: sha256Hex(input.archiveBytes),
    sourceRevision: input.sourceRevision,
    date: input.date,
    tileCount: input.tileCount
  });
}

/** Parses and validates a release manifest against the expected tile format. */
export function parseAirspaceManifest(raw: string, expectedFormat: number): AirspaceReleaseManifest {
  let json: unknown;
  try { json = JSON.parse(raw); }
  catch (error) { throw new Error(`Malformed airspace release manifest: ${(error as Error).message}`); }
  const manifest = manifestSchema.parse(json);
  if (manifest.format !== expectedFormat) {
    throw new Error(`Airspace manifest format v${manifest.format} does not match expected format v${expectedFormat}`);
  }
  const expectedArchive = archiveAssetName(expectedFormat);
  if (manifest.archive !== expectedArchive) {
    throw new Error(`Airspace manifest archive "${manifest.archive}" does not match expected "${expectedArchive}"`);
  }
  return manifest;
}

/** Verifies archive bytes against a validated manifest digest. */
export function verifyArchiveDigest(archiveBytes: Uint8Array, manifest: AirspaceReleaseManifest, tag: string): void {
  const actual = sha256Hex(archiveBytes);
  const expectedBuf = Buffer.from(manifest.sha256, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error(`Airspace release ${tag} digest mismatch for ${manifest.archive}: expected ${manifest.sha256}, got ${actual}`);
  }
}

// Primary releases must match the requested/current format; retained secondary releases may fall back to v1 so open tabs keep working.
function releaseFormat(release: GitHubRelease, requested?: number, allowLegacyFallback = true): number | undefined {
  const formats = requested === undefined
    ? (allowLegacyFallback ? [TILE_FORMAT, 1] : [TILE_FORMAT])
    : [requested];
  return formats.find(version => release.assets.some(asset => asset.name === archiveAssetName(version)));
}

const newestFirst = (releases: readonly GitHubRelease[]): GitHubRelease[] => releases
  .filter(release => !release.draft && !release.prerelease && PRODUCTION_TAG_RE.test(release.tag_name))
  .sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? '') || b.tag_name.localeCompare(a.tag_name));

/**
 * Selects up to `limit` newest published `airspace-*` releases.
 * The primary is the newest release in `format ?? TILE_FORMAT` with its manifest; newer ones without it are skipped.
 * Fails closed when no release in that format has its manifest.
 * Retained secondary releases (`index > 0`) may fall back to v1 when `format` is omitted so open tabs keep working.
 * Older pre-manifest secondary releases are skipped so verified deploys stay green while never serving unverified tiles.
 */
export function selectAirspaceReleases(
  releases: readonly GitHubRelease[],
  format: number | undefined,
  limit = RETAINED_RELEASES
): { readonly selected: readonly GitHubRelease[]; readonly skippedLegacy: readonly string[] } {
  const primaryFormat = format ?? TILE_FORMAT;
  const publishedAirspace = newestFirst(releases);
  const hasManifest = (release: GitHubRelease, version: number): boolean =>
    release.assets.some(asset => asset.name === manifestAssetName(version));

  const primaries = publishedAirspace.filter(release => releaseFormat(release, primaryFormat, false) !== undefined);
  if (!primaries.length) {
    const otherFormats = [...new Set(
      publishedAirspace.flatMap(release =>
        release.assets
          .map(asset => ARCHIVE_FORMAT_RE.exec(asset.name)?.[1])
          .filter((value): value is string => value !== undefined)
          .map(Number)
      )
    )].sort((a, b) => a - b);
    const available = otherFormats.length > 0 ? ` (published formats: ${otherFormats.map(value => `v${value}`).join(', ')})` : '';
    throw new Error(`No published airspace release found for tile format v${primaryFormat}${available}`);
  }
  const primary = primaries.find(release => hasManifest(release, primaryFormat));
  if (!primary) throw new Error(`Airspace release ${primaries[0]!.tag_name} is missing ${manifestAssetName(primaryFormat)}`);
  const unverified = primaries.slice(0, primaries.indexOf(primary));

  const secondaryCandidates = publishedAirspace.filter(
    release => release !== primary && !unverified.includes(release) && releaseFormat(release, format, true) !== undefined
  );
  const selected: GitHubRelease[] = [primary];
  const skippedLegacy = unverified.map(release => release.tag_name);
  for (const release of secondaryCandidates.slice(0, limit - 1)) {
    if (hasManifest(release, releaseFormat(release, format, true)!)) selected.push(release);
    else skippedLegacy.push(release.tag_name);
  }
  return { selected, skippedLegacy };
}

const ghReleaseClient: ReleaseClient = {
  async listReleases(repo: string): Promise<readonly GitHubRelease[]> {
    return pRetry(async () => {
      const { stdout } = await execFile(
        'gh',
        ['api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`],
        { maxBuffer: 20 * 1024 * 1024 }
      );
      const pages = z.array(z.array(releaseSchema)).parse(JSON.parse(stdout));
      return pages.flat();
    }, { retries: 3 });
  },
  async downloadAsset(repo: string, tag: string, assetName: string, outPath: string): Promise<void> {
    await pRetry(async () => {
      await execFile('gh', ['release', 'download', tag, '--repo', repo, '--pattern', assetName, '--clobber', '--output', outPath]);
    }, { retries: 3 });
  },
  async extractArchive(archivePath: string, destDir: string): Promise<void> {
    await execFile('tar', ['-xzf', archivePath, '-C', destDir, '--strip-components=1']);
  }
};

function skippedWarning(tag: string, releases: readonly GitHubRelease[], requested?: number): string {
  const version = releaseFormat(releases.find(release => release.tag_name === tag)!, requested)!;
  return `Skipping unverified airspace release ${tag} without ${manifestAssetName(version)}`;
}

/** Verifies that at least one published airspace release satisfies `format` and has its manifest, without downloading archives. */
export async function checkAirspaceReleases(options: CheckAirspaceOptions): Promise<CheckAirspaceResult> {
  const requested = options.format;
  const client = options.client ?? ghReleaseClient;

  const releases = await client.listReleases(options.repo);
  const { selected, skippedLegacy } = selectAirspaceReleases(releases, requested);
  const selectedTags = selected.map(release => release.tag_name);
  const warnings = skippedLegacy.map(
    tag => skippedWarning(tag, releases, requested)
  );

  return {
    primaryTag: selectedTags[0]!,
    selectedTags,
    skippedLegacy,
    warnings
  };
}

/** Downloads, verifies and stages one release at `destRoot/<tag>`; throws without staging when any check fails. */
async function stageRelease(client: ReleaseClient, repo: string, release: GitHubRelease, format: number, primary: boolean, destRoot: string): Promise<AirspaceReleaseManifest> {
  const archiveName = archiveAssetName(format), manifestName = manifestAssetName(format);
  const tag = release.tag_name;
  const tagMatch = PRODUCTION_TAG_RE.exec(tag);
  if (!tagMatch) {
    throw new Error(`Invalid airspace release tag: ${tag}`);
  }
  const workDir = await mkdtemp(join(tmpdir(), 'airspace-release-'));
  try {
    const manifestPath = join(workDir, manifestName);
    const archivePath = join(workDir, archiveName);
    const stageDir = join(workDir, 'stage');
    await mkdir(stageDir, { recursive: true });

    await client.downloadAsset(repo, tag, manifestName, manifestPath);
    const manifest = parseAirspaceManifest(await readFile(manifestPath, 'utf8'), format);

    const tagDate = tagMatch[1];
    if (tagDate !== manifest.date) {
      throw new Error(`Airspace release ${tag} date ${tagDate} does not match manifest date ${manifest.date}`);
    }

    await client.downloadAsset(repo, tag, archiveName, archivePath);
    const archiveBytes = await readFile(archivePath);
    verifyArchiveDigest(archiveBytes, manifest, tag);

    await client.extractArchive(archivePath, stageDir);
    const tileKeys = parseTileKeys(await readFile(join(stageDir, 'tiles.json'), 'utf8'));
    if (tileKeys.length !== manifest.tileCount) {
      throw new Error(`Airspace release ${tag} tile count mismatch: manifest has ${manifest.tileCount}, tiles.json has ${tileKeys.length}`);
    }
    if (primary && format >= 2) {
      await verifyPrimaryEquipmentCanary(stageDir, tileKeys, tag);
    }

    const destDir = join(destRoot, tag);
    await rm(destDir, { recursive: true, force: true });
    await mkdir(destRoot, { recursive: true });
    await cp(stageDir, destDir, { recursive: true });
    return manifest;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Stages the verified primary and optional fallback chosen by `selectAirspaceReleases`.
 * A release that fails download or verification is skipped with a warning and the next older one takes its place;
 * fails closed with the first rejection when no primary-format release passes.
 */
export async function fetchAirspaceReleases(options: FetchAirspaceOptions): Promise<FetchAirspaceResult> {
  const requested = options.format;
  const client = options.client ?? ghReleaseClient;
  const nowMs = options.nowMs ?? Date.now();
  const primaryFormat = requested ?? TILE_FORMAT;

  const releases = await client.listReleases(options.repo);
  const rejected = new Map<string, Error>();
  const manifests: Record<string, AirspaceReleaseManifest> = {};
  for (;;) {
    let selection: ReturnType<typeof selectAirspaceReleases>;
    try {
      selection = selectAirspaceReleases(releases.filter(release => !rejected.has(release.tag_name)), requested);
    } catch (error) {
      throw rejected.values().next().value ?? error;
    }
    const { selected, skippedLegacy } = selection;
    let complete = true;
    for (const [index, release] of selected.entries()) {
      const tag = release.tag_name;
      if (manifests[tag]) continue;
      const format = index === 0 ? primaryFormat : releaseFormat(release, requested, true)!;
      try {
        manifests[tag] = await stageRelease(client, options.repo, release, format, index === 0, options.destRoot);
      } catch (error) {
        rejected.set(tag, error instanceof Error ? error : new Error(String(error)));
        complete = false;
        break;
      }
    }
    if (!complete) continue;

    const stagedTags = selected.map(release => release.tag_name);
    const stagedSet = new Set(stagedTags);
    const redirectTags = newestFirst(releases)
      .filter(release => !stagedSet.has(release.tag_name) && !rejected.has(release.tag_name) && releaseFormat(release, primaryFormat, false) !== undefined)
      .map(release => release.tag_name);
    const warnings = [
      ...[...rejected].map(([tag, error]) => `Skipping airspace release ${tag}: ${error.message}`),
      ...skippedLegacy.map(tag => skippedWarning(tag, releases, requested))
    ];
    const primaryTag = stagedTags[0]!;
    const ageDays = Math.floor((nowMs - Date.parse(`${manifests[primaryTag]!.date}T00:00:00Z`)) / DAY_MS);
    if (ageDays > MAX_STALE_DAYS) {
      warnings.push(`Airspace ${primaryTag} is ${ageDays} days old`);
    }
    const newest = newestFirst(releases).find(release => releaseFormat(release, primaryFormat, false) !== undefined);
    const stale = newest?.tag_name !== primaryTag || ageDays > MAX_STALE_DAYS;
    return { primaryTag, stagedTags, redirectTags, warnings, manifests: Object.fromEntries(stagedTags.map(tag => [tag, manifests[tag]!])), stale };
  }
}

function parseFlags(argv: readonly string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid flag argument near "${key ?? ''}"`);
    }
    flags[key.slice(2)] = value;
  }
  return flags;
}

function requireFlag(flags: Record<string, string>, name: string): string {
  const value = flags[name];
  if (!value) throw new Error(`Missing required --${name}`);
  return value;
}

function parseFormatFlag(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --format value: "${value}"`);
  }
  return parsed;
}

export async function runCli(argv: readonly string[], client?: ReleaseClient): Promise<void> {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  if (command === 'manifest') {
    const archivePath = requireFlag(flags, 'archive');
    const tilesIndexPath = requireFlag(flags, 'tiles-index');
    const format = parseFormatFlag(requireFlag(flags, 'format'));
    const sourceRevision = requireFlag(flags, 'source-revision');
    const date = requireFlag(flags, 'date');
    const outPath = requireFlag(flags, 'out');
    const [archiveBytes, tilesJsonText] = await Promise.all([
      readFile(archivePath),
      readFile(tilesIndexPath, 'utf8')
    ]);
    const manifest = buildAirspaceManifest({
      archiveBytes,
      tileCount: parseTileCount(tilesJsonText),
      format,
      sourceRevision,
      date
    });
    await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }

  if (command === 'check') {
    const repo = flags.repo ?? process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('Missing required --repo or GITHUB_REPOSITORY');
    const version = flags.format === undefined ? {} : { format: parseFormatFlag(flags.format) };
    const result = await checkAirspaceReleases({ repo, ...version, client });
    for (const warning of result.warnings) console.log(`::warning::${warning}`);
    console.log(`Airspace release check passed: ${result.selectedTags.join(', ')}`);
    return;
  }

  if (command === 'fetch') {
    const repo = flags.repo ?? process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('Missing required --repo or GITHUB_REPOSITORY');
    const destRoot = requireFlag(flags, 'dest');
    const version = flags.format === undefined ? {} : { format: parseFormatFlag(flags.format) };
    const result = await fetchAirspaceReleases({ repo, destRoot, ...version, client });
    for (const warning of result.warnings) console.log(`::warning::${warning}`);
    if (process.env.GITHUB_ENV) {
      appendFileSync(process.env.GITHUB_ENV, `VITE_AIRSPACE=${result.primaryTag}\nAV_AIRSPACE_REDIRECTS=${result.redirectTags.join(',')}\n`);
    }
    if (process.env.GITHUB_OUTPUT && result.stale) {
      appendFileSync(process.env.GITHUB_OUTPUT, `stale=${result.primaryTag}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Airspace: ${result.stagedTags.join(' ')}\n`);
    }
    return;
  }

  throw new Error('Usage: airspace-release.ts <manifest|check|fetch> ...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).catch(error => {
    console.error(`::error::${(error as Error).message}`);
    process.exit(1);
  });
}
