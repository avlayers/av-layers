import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, stat, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { activationConfirmationSchema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, parseBoundedJson, type ActivationConfirmation, type ModelId } from '@av/contracts';
import { MODEL_IDS, type Environment } from '@av/contracts/models';
import { compactPointGenerations, decodeCompactedPartZst, resolveLatestCompactionCatalog } from './compact.js';
import { readArchivedRosterCoordinates, runArchiveCycle, type RunArchiveCycleSummary } from './cycle.js';
import { decodeLayerState, decodePointsZst, extractBuildPoints, parseArchiveGenerationManifest, forEachGenerationPointsPart, type PointSampleRow } from './extract.js';
import { archiveBuildGrid, restoreGridSample } from './grids.js';
import { runIfsGustCoeffSweep, type GustStudySample } from './gust-study.js';
import { loadLaunchCoordinates } from './launches.js';
import { drainLedger, ledgerSegmentSchema, resolveAsOf, type LedgerSegment } from './ledger.js';
import { joinAsIssuedStationForecast, type ForecastDescriptorsSnapshot, type MatchupInput } from './matchup.js';
import { benchmarkProfileReads, decodeProfilesZst, extractBuildProfiles, forEachArchivedProfilesPart, parseProfileArchiveManifest } from './profiles.js';
import { createR2ArchiveStore, createR2ReadOnlyStore } from './r2-store.js';
import {
  compilePublicDomainRoster,
  compileRightsClearedRoster,
  loadLatestStationRoster,
  uploadPublicDomainStationRoster,
  type StationEpochInput
} from './roster.js';
import { buildVerificationEligibilityMatrix, generateHoldoutSplits, type GenerateHoldoutSplitsOptions } from './splits.js';
import { archiveStationObservations, readArchivedObservations, type RawStationObservation, type StationObsFetchSource } from './station-obs.js';
import { listedObjects, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const LOCAL_DIGEST_CACHE_MAX = 1024;
const LOCAL_HASH_CHUNK_BYTES = 64 * 1024;

interface LocalDigestEntry {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly sha256: string;
}

const sameFileStat = (
  a: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number },
  b: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }
): boolean => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

async function readHandleBytes(handle: FileHandle, start: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let readTotal = 0;
  while (readTotal < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(bytes, readTotal, length - readTotal, start + readTotal);
    if (bytesRead === 0) break;
    readTotal += bytesRead;
  }
  signal?.throwIfAborted();
  return readTotal === length ? bytes : bytes.slice(0, readTotal);
}

/** @internal */
export function createLocalDirStore(rootDir: string): ArchiveWriteStore {
  const root = resolve(rootDir);
  const digestCache = new Map<string, LocalDigestEntry>();
  const safePath = (key: string): string => {
    const full = resolve(root, key);
    if (full !== root && !full.startsWith(`${root}${sep}`)) throw new Error(`Path escapes store root: ${key}`);
    return full;
  };
  const getCachedDigest = (filePath: string, info: Stats): string | undefined => {
    const cached = digestCache.get(filePath);
    if (!cached || !sameFileStat(cached, info)) return undefined;
    digestCache.delete(filePath);
    digestCache.set(filePath, cached);
    return cached.sha256;
  };
  const setCachedDigest = (filePath: string, entry: LocalDigestEntry): void => {
    if (digestCache.has(filePath)) digestCache.delete(filePath);
    else if (digestCache.size >= LOCAL_DIGEST_CACHE_MAX) {
      const oldest = digestCache.keys().next().value;
      if (oldest !== undefined) digestCache.delete(oldest);
    }
    digestCache.set(filePath, entry);
  };
  const digestHandle = async (handle: FileHandle, filePath: string, info: Stats, signal?: AbortSignal): Promise<string> => {
    signal?.throwIfAborted();
    const cached = getCachedDigest(filePath, info);
    if (cached !== undefined) return cached;
    const hash = createHash('sha256');
    if (info.size > 0) {
      const chunk = Buffer.allocUnsafe(Math.min(LOCAL_HASH_CHUNK_BYTES, info.size));
      let position = 0;
      for (;;) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, position);
        if (bytesRead === 0) break;
        hash.update(bytesRead === chunk.byteLength ? chunk : chunk.subarray(0, bytesRead));
        position += bytesRead;
      }
    }
    signal?.throwIfAborted();
    const sha256 = hash.digest('hex');
    const after = await handle.stat();
    signal?.throwIfAborted();
    if (sameFileStat(info, after)) {
      setCachedDigest(filePath, { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, sha256 });
    }
    return sha256;
  };
  return {
    async get(key, range, maxBytes, signal) {
      signal?.throwIfAborted();
      try {
        const filePath = safePath(key);
        const handle = await open(filePath, 'r');
        try {
          signal?.throwIfAborted();
          const info = await handle.stat();
          signal?.throwIfAborted();
          if (!info.isFile()) return null;
          if (!range) {
            if (maxBytes !== undefined && info.size > maxBytes) {
              throw new Error(`Object exceeds maxBytes (${info.size} > ${maxBytes}): ${key}`);
            }
            const bytes = await readHandleBytes(handle, 0, info.size, signal);
            const cached = bytes.byteLength === info.size ? getCachedDigest(filePath, info) : undefined;
            const etag = cached ?? sha256Hex(bytes);
            if (cached === undefined && bytes.byteLength === info.size) {
              const after = await handle.stat();
              signal?.throwIfAborted();
              if (sameFileStat(info, after)) {
                setCachedDigest(filePath, { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, sha256: etag });
              }
            }
            return { bytes, etag };
          }
          if (!Number.isSafeInteger(range.offset) || range.offset < 0 || !Number.isSafeInteger(range.length) || range.length < 0) {
            throw new RangeError(`Invalid byte range for ${key}`);
          }
          const start = Math.min(info.size, range.offset);
          const end = Math.max(start, Math.min(info.size, range.offset + range.length));
          const sliceLength = end - start;
          if (maxBytes !== undefined && sliceLength > maxBytes) {
            throw new Error(`Object slice exceeds maxBytes (${sliceLength} > ${maxBytes}): ${key}`);
          }
          const bytes = await readHandleBytes(handle, start, sliceLength, signal);
          const etag = await digestHandle(handle, filePath, info, signal);
          return { bytes, etag };
        } finally {
          await handle.close();
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'EISDIR') return null;
        throw error;
      }
    },
    async head(key, signal) {
      signal?.throwIfAborted();
      try {
        const filePath = safePath(key);
        const info = await stat(filePath);
        signal?.throwIfAborted();
        if (!info.isFile()) return null;
        const cached = getCachedDigest(filePath, info);
        if (cached !== undefined) {
          return { size: info.size, etag: cached, metadata: { sha256: cached } };
        }
        const handle = await open(filePath, 'r');
        try {
          signal?.throwIfAborted();
          const handleInfo = await handle.stat();
          signal?.throwIfAborted();
          if (!handleInfo.isFile()) return null;
          const digest = await digestHandle(handle, filePath, handleInfo, signal);
          return { size: handleInfo.size, etag: digest, metadata: { sha256: digest } };
        } finally {
          await handle.close();
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'EISDIR') return null;
        throw error;
      }
    },
    async list(prefix, signal, window) {
      const results: { key: string }[] = [];
      const walk = async (dir: string, namePrefix = ''): Promise<void> => {
        signal?.throwIfAborted();
        let entries;
        try { entries = await readdir(dir, { withFileTypes: true }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        for (const entry of entries) {
          if (!entry.name.startsWith(namePrefix)) continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (entry.isFile()) {
            const key = relative(root, full).split(sep).join('/');
            if (key.startsWith(prefix) && key > (window?.startAfter ?? '')) results.push({ key });
          }
        }
      };
      const base = prefix.slice(0, prefix.lastIndexOf('/') + 1);
      await walk(safePath(base), prefix.slice(base.length));
      const listed = listedObjects(results, prefix, window);
      if (window?.delimiter) return listed;
      for (const item of listed) {
        const s = await stat(safePath(item.key));
        Object.assign(item, { size: s.size, lastModified: s.mtime });
      }
      return listed;
    },
    async put(key, bytes, condition) {
      const full = safePath(key);
      await mkdir(dirname(full), { recursive: true });
      try {
        await writeFile(full, bytes, { flag: condition.ifNoneMatch === '*' ? 'wx' : 'w' });
        digestCache.delete(full);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
        }
        throw error;
      }
    }
  };
}

/** Bad CLI arguments: the entry point prints the message and exits 2. */
class UsageError extends Error {}

const ARCHIVE_OPTIONS = {
  archive: { type: 'string' },
  live: { type: 'string' },
  env: { type: 'string' },
  model: { type: 'string' },
  models: { type: 'string' },
  build: { type: 'string' },
  roster: { type: 'string' },
  input: { type: 'string' },
  out: { type: 'string' },
  candidates: { type: 'string' },
  'baseline-coeff': { type: 'string' },
  'holdout-start': { type: 'string' },
  'embargo-hours': { type: 'string' },
  'tail-threshold-mps': { type: 'string' },
  'sites-dir': { type: 'string' },
  'include-launches': { type: 'string' },
  'extract-points': { type: 'string' },
  'extract-profiles': { type: 'string' },
  'archive-grids': { type: 'string' },
  'compact-date': { type: 'string' },
  'auto-compact-yesterday': { type: 'string' },
  'max-duration-seconds': { type: 'string' },
  'summary-path': { type: 'string' },
  part: { type: 'string' },
  epoch: { type: 'string' },
  'as-of': { type: 'string' },
  'public-domain-only': { type: 'string' },
  sources: { type: 'string' },
  concurrency: { type: 'string' },
  'timeout-ms': { type: 'string' },
  now: { type: 'string' },
  dates: { type: 'string' },
  'truth-cutoff': { type: 'string' },
  lat: { type: 'string' },
  lon: { type: 'string' },
  'read-mode': { type: 'string' },
  manifest: { type: 'string' },
  profiles: { type: 'string' },
  points: { type: 'string' },
  help: { type: 'boolean', short: 'h' }
} as const;

type OptionName = Exclude<keyof typeof ARCHIVE_OPTIONS, 'help'>;
type ParsedValues = Partial<Record<OptionName, string>>;

interface CommandSpec {
  readonly required: readonly OptionName[];
  readonly optional?: readonly OptionName[];
}

const ARCHIVE_COMMANDS = {
  drain: { required: ['archive', 'live', 'env', 'model'] },
  extract: { required: ['archive', 'live', 'roster', 'env', 'model', 'build'] },
  resolve: { required: ['archive', 'env', 'model', 'epoch', 'as-of'] },
  'compile-roster': { required: ['input'], optional: ['public-domain-only'] },
  'upload-station-roster': { required: ['archive', 'env', 'input'] },
  'archive-station-obs': {
    required: ['archive', 'env'],
    optional: ['input', 'sources', 'roster', 'concurrency', 'timeout-ms', 'now']
  },
  'read-station-obs': { required: ['archive', 'env', 'dates'], optional: ['truth-cutoff'] },
  'gust-study': {
    required: ['input'],
    optional: ['candidates', 'baseline-coeff', 'holdout-start', 'embargo-hours', 'tail-threshold-mps', 'out']
  },
  'load-launches': { required: ['input'] },
  matchup: { required: ['archive', 'input'] },
  'archive-grid': { required: ['archive', 'live', 'env', 'model', 'build'] },
  'restore-grid': { required: ['archive', 'env', 'model', 'build', 'lat', 'lon'] },
  'extract-profiles': { required: ['archive', 'live', 'roster', 'env', 'model', 'build'], optional: ['read-mode'] },
  'benchmark-profiles': { required: ['live', 'roster', 'env', 'model', 'build'] },
  compact: { required: ['archive', 'input', 'env', 'model'] },
  'run-cycle': {
    required: ['live', 'archive', 'env'],
    optional: [
      'models',
      'sites-dir',
      'include-launches',
      'extract-points',
      'extract-profiles',
      'archive-grids',
      'compact-date',
      'auto-compact-yesterday',
      'max-duration-seconds',
      'summary-path'
    ]
  },
  'eligibility-matrix': { required: [], optional: ['models'] },
  'generate-splits': { required: ['input'] },
  'inspect-profiles': { required: ['archive'], optional: ['manifest', 'profiles'] },
  'inspect-compacted': { required: ['archive', 'part'] },
  inspect: { required: ['archive', 'points'] }
} as const satisfies Record<string, CommandSpec>;

type CommandName = keyof typeof ARCHIVE_COMMANDS;

const SIGNED_NUMERIC_TOKEN = /^-(?:\d|\.\d)/;

function isStringOption(name: string): boolean {
  return Object.hasOwn(ARCHIVE_OPTIONS, name) && ARCHIVE_OPTIONS[name as keyof typeof ARCHIVE_OPTIONS].type === 'string';
}

function formatCommandUsage(command: CommandName): string {
  const spec: CommandSpec = ARCHIVE_COMMANDS[command];
  const flags = [
    ...spec.required.map(option => `--${option} <value>`),
    ...(spec.optional ?? []).map(option => `[--${option} <value>]`)
  ];
  return flags.length > 0 ? `${command} ${flags.join(' ')}` : command;
}

function formatUsage(command?: CommandName): string {
  if (command) {
    return `Usage: pnpm --filter @av/archive run archive -- ${formatCommandUsage(command)}`;
  }
  const commands = Object.keys(ARCHIVE_COMMANDS) as CommandName[];
  return [
    `Usage: pnpm --filter @av/archive run archive -- <${commands.join('|')}> [options]`,
    '',
    'Commands:',
    ...commands.map(name => `  ${formatCommandUsage(name)}`)
  ].join('\n');
}

/**
 * Rewrites separated negative numeric option values (`--lon -119`, `--candidates -1,5.0`)
 * to inline `--opt=value` form before `parseArgs`, which rejects leading-dash option arguments.
 */
function normalizeNegativeOptionValues(args: readonly string[]): string[] {
  const normalized: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === '--') {
      normalized.push(...args.slice(i));
      break;
    }
    if (token.startsWith('--') && !token.includes('=') && isStringOption(token.slice(2))) {
      const next = args[i + 1];
      if (next !== undefined && SIGNED_NUMERIC_TOKEN.test(next)) {
        normalized.push(`${token}=${next}`);
        i++;
        continue;
      }
      if (next !== undefined && !next.startsWith('-')) {
        normalized.push(token, next);
        i++;
        continue;
      }
    }
    normalized.push(token);
  }
  return normalized;
}

function parseCommandArgs(rawArgs: readonly string[]): { readonly kind: 'help'; readonly usage: string } | { readonly kind: 'command'; readonly command: CommandName; readonly values: ParsedValues } {
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  if (args.length === 0) return { kind: 'help', usage: formatUsage() };
  const command = args[0]!;
  if (command === '--help' || command === '-h') {
    if (args.length > 1) throw new UsageError(`Unexpected argument: ${args[1]}`);
    return { kind: 'help', usage: formatUsage() };
  }
  if (command === 'help') {
    if (args.length === 1) return { kind: 'help', usage: formatUsage() };
    if (args.length > 2) throw new UsageError(`Unexpected argument: ${args[2]}`);
    const target = args[1]!;
    if (target === '--help' || target === '-h') return { kind: 'help', usage: formatUsage() };
    if (!Object.hasOwn(ARCHIVE_COMMANDS, target)) throw new UsageError(`Unknown command: ${target}`);
    return { kind: 'help', usage: formatUsage(target as CommandName) };
  }
  if (!Object.hasOwn(ARCHIVE_COMMANDS, command)) {
    throw new UsageError(`Unknown command: ${command}`);
  }
  const commandName = command as CommandName;
  const spec: CommandSpec = ARCHIVE_COMMANDS[commandName];
  const allowed = new Set<keyof typeof ARCHIVE_OPTIONS>(['help', ...spec.required, ...(spec.optional ?? [])]);
  // Older scripts had to pass --archive even though compile-roster only reads --input.
  if (commandName === 'compile-roster') allowed.add('archive');
  let parsed: ReturnType<typeof parseArgs<{ options: typeof ARCHIVE_OPTIONS; strict: true; allowPositionals: false; tokens: true }>>;
  try {
    parsed = parseArgs({
      args: normalizeNegativeOptionValues(args.slice(1)),
      options: ARCHIVE_OPTIONS,
      strict: true,
      allowPositionals: false,
      tokens: true
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS')) {
      throw new UsageError((error as Error).message);
    }
    throw error;
  }
  const seen = new Set<keyof typeof ARCHIVE_OPTIONS>();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') {
      throw new UsageError('Unexpected argument: --');
    }
    if (!allowed.has(token.name)) {
      throw new UsageError(`${commandName} does not take --${token.name}`);
    }
    if (seen.has(token.name)) {
      throw new UsageError(`Duplicate flag: --${token.name}`);
    }
    seen.add(token.name);
    if (token.value?.trim().length === 0) {
      throw new UsageError(`Missing value for --${token.name}`);
    }
  }
  const { help, ...values } = parsed.values;
  if (help) {
    return { kind: 'help', usage: formatUsage(commandName) };
  }
  for (const option of spec.required) requiredOption(values, option);
  return { kind: 'command', command: commandName, values };
}

function requiredOption(values: ParsedValues, name: OptionName): string {
  const value = values[name];
  if (value === undefined) throw new UsageError(`Missing --${name}`);
  return value;
}

function parseBooleanOption(raw: string | undefined, name: OptionName, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new UsageError(`Invalid --${name}: ${raw} (expected "true" or "false")`);
}

function openReadStore(spec: string): ArchiveReadStore {
  if (spec.startsWith('r2://')) {
    const bucket = spec.slice('r2://'.length);
    return createR2ReadOnlyStore({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? '',
      bucket,
      accessKeyId: process.env.R2_ARCHIVE_ACCESS_KEY_ID ?? '',
      secretAccessKey: process.env.R2_ARCHIVE_SECRET_ACCESS_KEY ?? ''
    });
  }
  return createLocalDirStore(spec);
}

function openWriteStore(spec: string): ArchiveWriteStore {
  if (spec.startsWith('r2://')) {
    const bucket = spec.slice('r2://'.length);
    return createR2ArchiveStore({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? '',
      bucket,
      accessKeyId: process.env.R2_ARCHIVE_ACCESS_KEY_ID ?? '',
      secretAccessKey: process.env.R2_ARCHIVE_SECRET_ACCESS_KEY ?? ''
    });
  }
  return createLocalDirStore(spec);
}

async function readStationForecast(
  archiveStore: ArchiveReadStore,
  key: string,
  coordId: string,
  matches: (row: PointSampleRow) => boolean
) {
  const manObj = await archiveStore.get(key, undefined, MAX_MANIFEST_BYTES);
  if (!manObj) throw new Error(`Missing build archive manifest: ${key}`);
  const genMan = parseArchiveGenerationManifest(manObj.bytes);
  const expectedPrefix = `runs/${genMan.environment}/${genMan.model}/${genMan.buildId}/${genMan.generationHash}/`;
  if (key !== `${expectedPrefix}manifest.json`) {
    throw new Error(`Build archive manifest key outside generation prefix: ${key}`);
  }
  if (genMan.files.descriptors.key !== `${expectedPrefix}descriptors.json`) {
    throw new Error(`Descriptors key outside generation prefix: ${genMan.files.descriptors.key}`);
  }
  const descObj = await archiveStore.get(genMan.files.descriptors.key, undefined, MAX_MANIFEST_BYTES);
  if (!descObj || descObj.bytes.byteLength !== genMan.files.descriptors.bytes || sha256Hex(descObj.bytes) !== genMan.files.descriptors.sha256) {
    throw new Error(`Descriptors missing or corrupt: ${genMan.files.descriptors.key}`);
  }
  const descriptors = parseBoundedJson(descObj.bytes, MAX_MANIFEST_JSON_TOKENS) as ForecastDescriptorsSnapshot;
  if (descriptors.model !== genMan.model || descriptors.buildId !== genMan.buildId) {
    throw new Error(`Descriptors identity mismatch: ${genMan.files.descriptors.key}`);
  }
  let row: PointSampleRow | undefined;
  await forEachGenerationPointsPart(archiveStore, genMan, rows => {
    row ??= rows.find(matches);
  });
  if (genMan.omitUncoveredPoints) {
    const snap = await readArchivedRosterCoordinates(archiveStore, genMan.environment, genMan.rosterHash);
    return { descriptors, row, omitted: !row && snap.coordinates.some(c => c.coordId === coordId) };
  }
  return { descriptors, row };
}

function formatArchiveStepSummary(summary: RunArchiveCycleSummary): string {
  const lines: string[] = [
    `## Forecast archive (\`${summary.environment}\`)`,
    '',
    `- Recoverable: ${summary.recoverableBuilds} (expiring soon: ${summary.expiringSoonBuilds})`,
    `- Deferred: ${summary.deferredBuilds}`,
    `- Permanently lost: ${summary.permanentlyLostBuilds} (newly lost: ${summary.newlyPermanentlyLostBuilds})`,
    `- Extracted: ${summary.pointsExtracted.length} points, ${summary.gridsArchived.length} grids, ${summary.profilesExtracted.length} profiles, ${summary.compactions.length} compactions`,
    '',
    '| Model | Segments | Confirmations | Grids | Points | Profiles | Compactions | Recoverable | Expiring soon | Deferred | Permanently lost |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for (const [model, stats] of Object.entries(summary.models)) {
    const lostCell = stats.newlyPermanentlyLostBuilds > 0
      ? `${stats.permanentlyLostBuilds} (+${stats.newlyPermanentlyLostBuilds} new)`
      : String(stats.permanentlyLostBuilds);
    lines.push(
      `| ${model} | ${stats.segmentsWritten} | ${stats.confirmationsCopied} | ${stats.gridsArchived} | ${stats.pointsExtracted} | ${stats.profilesExtracted} | ${stats.compactions} | ${stats.recoverableBuilds} | ${stats.expiringSoonBuilds} | ${stats.deferredBuilds} | ${lostCell} |`
    );
  }
  if (summary.failures.length > 0) {
    lines.push('', '### Failures', '');
    for (const failure of summary.failures.slice(0, 20)) {
      lines.push(`- ${failure}`);
    }
    if (summary.failures.length > 20) {
      lines.push(`- ...and ${summary.failures.length - 20} more`);
    }
  }
  return lines.join('\n');
}

export async function main(rawArgs: readonly string[]): Promise<void> {
  const parsed = parseCommandArgs(rawArgs);
  if (parsed.kind === 'help') {
    console.log(parsed.usage);
    return;
  }
  const { command, values } = parsed;
  if (command === 'gust-study') {
    const inputPath = requiredOption(values, 'input');
    const candidates = values.candidates !== undefined
      ? values.candidates.split(',').map(v => Number(v.trim()))
      : undefined;
    const baselineRaw = values['baseline-coeff'];
    const embargoRaw = values['embargo-hours'];
    const tailRaw = values['tail-threshold-mps'];
    const holdoutStartUtc = values['holdout-start'];
    const outPath = values.out;
    const raw: unknown = JSON.parse((await readFile(inputPath)).toString('utf8'));
    const samples = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { samples?: unknown }).samples)
        ? (raw as { samples: unknown[] }).samples
        : null;
    if (!samples) {
      throw new Error('gust-study --input must contain a JSON array or { "samples": [...] }');
    }
    const report = runIfsGustCoeffSweep({
      samples: samples as GustStudySample[],
      ...(candidates ? { candidates } : {}),
      ...(baselineRaw !== undefined ? { baselineCoeff: Number(baselineRaw) } : {}),
      ...(holdoutStartUtc ? { holdoutStartUtc } : {}),
      ...(embargoRaw !== undefined ? { embargoHours: Number(embargoRaw) } : {}),
      ...(tailRaw !== undefined ? { tailThresholdMps: Number(tailRaw) } : {})
    });
    if (outPath) {
      await mkdir(dirname(resolve(outPath)), { recursive: true });
      await writeFile(resolve(outPath), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (command === 'eligibility-matrix') {
    const models = values.models ? values.models.split(',').map(m => m.trim()).filter(Boolean) : undefined;
    console.log(JSON.stringify(buildVerificationEligibilityMatrix(models), null, 2));
    return;
  }
  if (command === 'generate-splits') {
    const input = JSON.parse((await readFile(requiredOption(values, 'input'))).toString('utf8')) as GenerateHoldoutSplitsOptions;
    console.log(JSON.stringify(generateHoldoutSplits(input), null, 2));
    return;
  }
  if (command === 'load-launches') {
    const raw = JSON.parse((await readFile(requiredOption(values, 'input'))).toString('utf8'));
    const compiled = loadLaunchCoordinates(raw);
    console.log(JSON.stringify({ totalPins: compiled.totalPins, uniqueCoordinates: compiled.uniqueCoordinates.length, pge: compiled.bySource.pge.length, osm: compiled.bySource.osm.length }, null, 2));
    return;
  }
  if (command === 'benchmark-profiles') {
    const liveStore = openReadStore(requiredOption(values, 'live'));
    const rosterBytes = await readFile(requiredOption(values, 'roster'));
    const roster = JSON.parse(rosterBytes.toString('utf8'));
    const report = await benchmarkProfileReads({
      liveStore,
      environment: requiredOption(values, 'env') as Environment,
      model: requiredOption(values, 'model') as ModelId,
      buildId: requiredOption(values, 'build'),
      roster,
      rosterHash: sha256Hex(rosterBytes)
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (command === 'compile-roster') {
    const publicDomainOnly = parseBooleanOption(values['public-domain-only'], 'public-domain-only', false);
    const raw = JSON.parse((await readFile(requiredOption(values, 'input'))).toString('utf8')) as StationEpochInput[];
    const compiled = publicDomainOnly ? compilePublicDomainRoster(raw) : compileRightsClearedRoster(raw);
    console.log(JSON.stringify(compiled, null, 2));
    return;
  }
  if (command === 'drain') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const liveStore = openReadStore(requiredOption(values, 'live'));
    const result = await drainLedger({
      liveStore, archiveStore,
      environment: requiredOption(values, 'env') as Environment,
      model: requiredOption(values, 'model') as ModelId
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'run-cycle') {
    const env = requiredOption(values, 'env') as Environment;
    const models = (values.models !== undefined ? values.models.split(',').map(m => m.trim()).filter(Boolean) : [...MODEL_IDS]) as ModelId[];
    if (models.length === 0) {
      throw new UsageError('run-cycle requires at least one model ID');
    }
    const sitesDirFlag = values['sites-dir'];
    const defaultSitesDir = resolve(import.meta.dirname, '../../preview/public/sites');
    const includeLaunches = parseBooleanOption(values['include-launches'], 'include-launches', true);
    const extractPoints = parseBooleanOption(values['extract-points'], 'extract-points', true);
    const extractProfiles = parseBooleanOption(values['extract-profiles'], 'extract-profiles', false);
    const archiveRegionalGrids = parseBooleanOption(values['archive-grids'], 'archive-grids', true);
    const autoCompactYesterday = parseBooleanOption(values['auto-compact-yesterday'], 'auto-compact-yesterday', false);
    const compactDate = values['compact-date'];
    const maxDurationSecRaw = values['max-duration-seconds'];
    let maxDurationMs: number | undefined;
    if (maxDurationSecRaw !== undefined) {
      const sec = Number(maxDurationSecRaw);
      if (!Number.isFinite(sec) || sec <= 0) {
        throw new UsageError(`Invalid --max-duration-seconds: ${maxDurationSecRaw}`);
      }
      maxDurationMs = sec * 1000;
    }
    const summaryPathFlag = values['summary-path'];
    const summaryPath = summaryPathFlag !== undefined
      ? resolve(summaryPathFlag)
      : resolve(import.meta.dirname, '../../../output/archive/summary.json');
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const liveStore = openReadStore(requiredOption(values, 'live'));
    const summary = await runArchiveCycle({
      liveStore,
      archiveStore,
      environment: env,
      models,
      includeLaunches,
      sitesRootDir: sitesDirFlag ?? defaultSitesDir,
      extractPoints,
      extractProfiles,
      archiveRegionalGrids,
      autoCompactYesterday,
      ...(compactDate ? { compactDate } : {}),
      ...(maxDurationMs !== undefined ? { maxDurationMs } : {})
    });
    await mkdir(dirname(summaryPath), { recursive: true });
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `${formatArchiveStepSummary(summary)}\n`, 'utf8');
    }
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failures.length > 0 || summary.newlyPermanentlyLostBuilds > 0) {
      process.exitCode = 1;
    }
  } else if (command === 'compact') {
    const env = requiredOption(values, 'env') as Environment;
    const model = requiredOption(values, 'model') as ModelId;
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const input = JSON.parse((await readFile(requiredOption(values, 'input'))).toString('utf8')) as {
      partitionKey: string;
      sourceManifestKeys: readonly string[];
      spatialCellByCoordId: Readonly<Record<string, string>>;
      maxPartBytes?: number;
      maxPartRows?: number;
    };
    const out = await compactPointGenerations({
      archiveStore,
      environment: env,
      model,
      partitionKey: input.partitionKey,
      sourceManifestKeys: input.sourceManifestKeys,
      spatialCellByCoordId: new Map(Object.entries(input.spatialCellByCoordId)),
      maxPartBytes: input.maxPartBytes,
      maxPartRows: input.maxPartRows
    });
    const latest = await resolveLatestCompactionCatalog(archiveStore, env, model, input.partitionKey);
    console.log(JSON.stringify({ catalog: latest, compactionId: out.manifest.compactionId, totalRows: out.manifest.totalRows, parts: out.manifest.parts.length }, null, 2));
  } else if (command === 'inspect-compacted') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const obj = await archiveStore.get(requiredOption(values, 'part'));
    if (!obj) throw new Error('Compacted part not found');
    const rows = decodeCompactedPartZst(obj.bytes);
    console.log(JSON.stringify({ rows: rows.length, firstSpatialCellId: rows[0]?.spatialCellId ?? null, lastSpatialCellId: rows[rows.length - 1]?.spatialCellId ?? null }, null, 2));
  } else if (command === 'extract') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const liveStore = openReadStore(requiredOption(values, 'live'));
    const rosterBytes = await readFile(requiredOption(values, 'roster'));
    const roster = JSON.parse(rosterBytes.toString('utf8'));
    const manifest = await extractBuildPoints({
      liveStore, archiveStore,
      environment: requiredOption(values, 'env') as Environment,
      model: requiredOption(values, 'model') as ModelId,
      buildId: requiredOption(values, 'build'),
      roster,
      rosterHash: sha256Hex(rosterBytes)
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === 'resolve') {
    const env = requiredOption(values, 'env') as Environment;
    const model = requiredOption(values, 'model') as ModelId;
    const epoch = Number(requiredOption(values, 'epoch'));
    const asOfUtc = requiredOption(values, 'as-of');
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const segments: LedgerSegment[] = [], confirmations: ActivationConfirmation[] = [];
    for (const item of await archiveStore.list(`ledger/v1/${env}/${model}/segments/`)) {
      const obj = await archiveStore.get(item.key);
      if (obj) segments.push(ledgerSegmentSchema.parse(parseBoundedJson(obj.bytes)));
    }
    for (const item of await archiveStore.list(`ledger/v1/${env}/${model}/confirmed/`)) {
      const obj = await archiveStore.get(item.key);
      if (obj) confirmations.push(activationConfirmationSchema.parse(parseBoundedJson(obj.bytes)));
    }
    console.log(JSON.stringify(resolveAsOf(segments, confirmations, epoch, asOfUtc), null, 2));
  } else if (command === 'upload-station-roster') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const raw: unknown = JSON.parse((await readFile(requiredOption(values, 'input'))).toString('utf8'));
    const inputs = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { stations?: unknown }).stations)
        ? (raw as { stations: unknown[] }).stations
        : null;
    if (!inputs) {
      throw new Error('upload-station-roster --input must contain a JSON array or { "stations": [...] }');
    }
    const result = await uploadPublicDomainStationRoster({
      archiveStore,
      environment: requiredOption(values, 'env') as Environment,
      inputs: inputs as StationEpochInput[]
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'archive-station-obs') {
    const env = requiredOption(values, 'env') as Environment;
    const inputPath = values.input;
    const sourcesPath = values.sources;
    const rosterPath = values.roster;
    if (!inputPath && !sourcesPath) {
      throw new UsageError('archive-station-obs requires --input or --sources');
    }
    const concurrencyRaw = values.concurrency;
    const timeoutRaw = values['timeout-ms'];
    const nowUtc = values.now;
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    let inputs: RawStationObservation[] = [];
    if (inputPath) {
      const parsedInput: unknown = JSON.parse((await readFile(inputPath)).toString('utf8'));
      const rows = Array.isArray(parsedInput)
        ? parsedInput
        : parsedInput && typeof parsedInput === 'object' && Array.isArray((parsedInput as { observations?: unknown }).observations)
          ? (parsedInput as { observations: unknown[] }).observations
          : null;
      if (!rows) {
        throw new Error('archive-station-obs --input must contain a JSON array or { "observations": [...] }');
      }
      inputs = rows as RawStationObservation[];
    }
    let sources: StationObsFetchSource[] = [];
    if (sourcesPath) {
      const parsedSources: unknown = JSON.parse((await readFile(sourcesPath)).toString('utf8'));
      if (!Array.isArray(parsedSources)) {
        throw new Error('archive-station-obs --sources must contain a JSON array');
      }
      sources = parsedSources as StationObsFetchSource[];
    }
    let rosterStations: readonly StationEpochInput[] | undefined;
    if (rosterPath) {
      const parsedRoster: unknown = JSON.parse((await readFile(rosterPath)).toString('utf8'));
      if (!Array.isArray(parsedRoster)) {
        throw new Error('archive-station-obs --roster must contain a JSON array');
      }
      rosterStations = parsedRoster as StationEpochInput[];
    } else {
      const latest = await loadLatestStationRoster(archiveStore, env);
      if (latest) rosterStations = latest.stations;
    }
    const result = await archiveStationObservations({
      archiveStore,
      environment: env,
      inputs,
      sources,
      ...(rosterStations !== undefined ? { rosterStations } : {}),
      ...(concurrencyRaw !== undefined ? { concurrency: Number(concurrencyRaw) } : {}),
      ...(timeoutRaw !== undefined ? { timeoutMs: Number(timeoutRaw) } : {}),
      ...(nowUtc ? { nowUtc } : {})
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'read-station-obs') {
    const dates = requiredOption(values, 'dates').split(',').map(d => d.trim()).filter(Boolean);
    const truthCutoffUtc = values['truth-cutoff'];
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const records = await readArchivedObservations(archiveStore, requiredOption(values, 'env') as Environment, dates, { truthCutoffUtc });
    console.log(JSON.stringify(records, null, 2));
  } else if (command === 'matchup') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const input = JSON.parse(await readFile(requiredOption(values, 'input'), 'utf8')) as MatchupInput & {
      buildManifestKeys?: readonly string[];
    };
    const result = await joinAsIssuedStationForecast({
      ...input,
      builds: async (active, matches) => {
        const segment = input.segments.findLast(s => s.epoch === active.epoch && s.entries.some(e => e.seq === active.seq))!;
        const prefix = `runs/${segment.environment}/${segment.model}/${active.buildId}/`;
        // As with the build map, the last supplied generation for this build wins.
        const key = input.buildManifestKeys?.findLast(k => k.startsWith(prefix));
        if (!key) return undefined;
        return readStationForecast(archiveStore, key, input.stationEpoch.coordId, matches);
      }
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'archive-grid') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const liveStore = openReadStore(requiredOption(values, 'live'));
    const manifest = await archiveBuildGrid({
      liveStore, archiveStore,
      environment: requiredOption(values, 'env') as Environment,
      model: requiredOption(values, 'model') as ModelId,
      buildId: requiredOption(values, 'build')
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === 'restore-grid') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const sample = await restoreGridSample({
      archiveStore,
      environment: requiredOption(values, 'env') as Environment,
      model: requiredOption(values, 'model') as ModelId,
      buildId: requiredOption(values, 'build'),
      lat: Number(requiredOption(values, 'lat')),
      lon: Number(requiredOption(values, 'lon'))
    });
    console.log(JSON.stringify(sample, null, 2));
  } else if (command === 'extract-profiles') {
    const rawMode = values['read-mode'] ?? 'whole';
    if (rawMode !== 'whole' && rawMode !== 'range') {
      throw new UsageError(`Invalid --read-mode: ${rawMode} (expected "whole" or "range")`);
    }
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const liveStore = openReadStore(requiredOption(values, 'live'));
    const rosterBytes = await readFile(requiredOption(values, 'roster'));
    const roster = JSON.parse(rosterBytes.toString('utf8'));
    const manifest = await extractBuildProfiles({
      liveStore, archiveStore,
      environment: requiredOption(values, 'env') as Environment,
      model: requiredOption(values, 'model') as ModelId,
      buildId: requiredOption(values, 'build'),
      roster,
      rosterHash: sha256Hex(rosterBytes),
      readMode: rawMode
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === 'inspect-profiles') {
    const manifestFlag = values.manifest;
    const profilesFlag = values.profiles;
    if (Boolean(manifestFlag) === Boolean(profilesFlag)) {
      throw new UsageError('inspect-profiles requires exactly one of --manifest or --profiles');
    }
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    if (manifestFlag) {
      const manObj = await archiveStore.get(manifestFlag);
      if (!manObj) throw new Error(`Profile manifest not found: ${manifestFlag}`);
      const profMan = parseProfileArchiveManifest(manObj.bytes);
      let rows = 0;
      let donors = 0;
      let parts = 0;
      await forEachArchivedProfilesPart(archiveStore, profMan, (part, idx) => {
        if (idx === 0) donors = part.rosterDonors.length;
        rows += part.rows.length;
        parts++;
      });
      console.log(JSON.stringify({ model: profMan.model, buildId: profMan.buildId, parts, donors, rows }, null, 2));
    } else {
      const obj = await archiveStore.get(profilesFlag!);
      if (!obj) throw new Error('Profiles object not found');
      const payload = decodeProfilesZst(obj.bytes);
      console.log(JSON.stringify({ model: payload.model, buildId: payload.buildId, donors: payload.rosterDonors.length, rows: payload.rows.length }, null, 2));
    }
  } else if (command === 'inspect') {
    const archiveStore = openWriteStore(requiredOption(values, 'archive'));
    const obj = await archiveStore.get(requiredOption(values, 'points'));
    if (!obj) throw new Error('Points object not found');
    const rows = decodePointsZst(obj.bytes);
    console.log(JSON.stringify({ rows: rows.length, sampleStates: rows[0] ? Object.fromEntries(Object.entries(rows[0].states).map(([k, v]) => [k, decodeLayerState(v)])) : {} }, null, 2));
  } else {
    const unknown: never = command;
    throw new UsageError(`Unknown command: ${String(unknown)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof UsageError ? `${error.message} (--help for usage)` : String(error));
    process.exitCode = 2;
  });
}
