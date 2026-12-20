import { appendFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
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

function createLocalDirStore(rootDir: string): ArchiveWriteStore {
  const root = resolve(rootDir);
  const safePath = (key: string): string => {
    const full = resolve(root, key);
    if (full !== root && !full.startsWith(`${root}${sep}`)) throw new Error(`Path escapes store root: ${key}`);
    return full;
  };
  return {
    async get(key, range, maxBytes, signal) {
      signal?.throwIfAborted();
      try {
        const filePath = safePath(key);
        const file = await stat(filePath);
        if (!file.isFile()) return null;
        if (!range && maxBytes !== undefined && file.size > maxBytes) {
          throw new Error(`Object exceeds maxBytes (${file.size} > ${maxBytes}): ${key}`);
        }
        const bytes = await readFile(filePath);
        const slice = range ? bytes.subarray(range.offset, range.offset + range.length) : bytes;
        if (maxBytes !== undefined && slice.byteLength > maxBytes) {
          throw new Error(`Object slice exceeds maxBytes (${slice.byteLength} > ${maxBytes}): ${key}`);
        }
        return { bytes: new Uint8Array(slice), etag: sha256Hex(bytes) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async head(key, signal) {
      signal?.throwIfAborted();
      try {
        const filePath = safePath(key);
        const file = await stat(filePath);
        if (!file.isFile()) return null;
        const digest = sha256Hex(await readFile(filePath));
        return { size: file.size, etag: digest, metadata: { sha256: digest } };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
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
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
        }
        throw error;
      }
    }
  };
}

function flagValue(args: readonly string[], name: string): string {
  const index = args.indexOf(`--${name}`);
  const value = index >= 0 ? args[index + 1] : undefined;
  if (!value || value.startsWith('--')) throw new Error(`Missing --${name}`);
  return value;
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

function optionalFlagValue(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`Missing value for --${name}`);
  }
  return value;
}

function parseBooleanFlag(args: readonly string[], name: string, defaultValue: boolean): boolean {
  const raw = optionalFlagValue(args, name);
  if (raw === undefined) return defaultValue;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`Invalid --${name}: ${raw} (expected "true" or "false")`);
}

function assertAllowedFlags(args: readonly string[], allowed: ReadonlySet<string>): void {
  const seen = new Set<string>();
  for (let i = 1; i < args.length; i++) {
    const token = args[i]!;
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected argument: ${token}`);
    }
    const flagName = token.slice(2);
    if (!allowed.has(flagName)) {
      throw new Error(`Unknown flag: ${token}`);
    }
    if (seen.has(flagName)) {
      throw new Error(`Duplicate flag: ${token}`);
    }
    seen.add(flagName);
    const value = args[i + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${token}`);
    }
    i++; // Advance past verified flag value token.
  }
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
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const command = args[0] ?? 'help';
  if (command === 'help' || command === '--help') {
    console.log('Usage: pnpm --filter @av/archive run archive -- <drain|extract|resolve|compile-roster|upload-station-roster|archive-station-obs|read-station-obs|gust-study|load-launches|matchup|archive-grid|restore-grid|extract-profiles|benchmark-profiles|compact|run-cycle|eligibility-matrix|generate-splits|inspect-profiles|inspect-compacted|inspect> ...');
    return;
  }
  if (command === 'gust-study') {
    assertAllowedFlags(args, new Set([
      'input',
      'candidates',
      'baseline-coeff',
      'holdout-start',
      'embargo-hours',
      'tail-threshold-mps',
      'out'
    ]));
    const raw: unknown = JSON.parse((await readFile(flagValue(args, 'input'))).toString('utf8'));
    const samples = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { samples?: unknown }).samples)
        ? (raw as { samples: unknown[] }).samples
        : null;
    if (!samples) {
      throw new Error('gust-study --input must contain a JSON array or { "samples": [...] }');
    }
    const candidatesRaw = optionalFlagValue(args, 'candidates');
    const candidates = candidatesRaw
      ? candidatesRaw.split(',').map(v => Number(v.trim()))
      : undefined;
    const baselineRaw = optionalFlagValue(args, 'baseline-coeff');
    const embargoRaw = optionalFlagValue(args, 'embargo-hours');
    const tailRaw = optionalFlagValue(args, 'tail-threshold-mps');
    const holdoutStartUtc = optionalFlagValue(args, 'holdout-start');
    const report = runIfsGustCoeffSweep({
      samples: samples as GustStudySample[],
      ...(candidates ? { candidates } : {}),
      ...(baselineRaw !== undefined ? { baselineCoeff: Number(baselineRaw) } : {}),
      ...(holdoutStartUtc ? { holdoutStartUtc } : {}),
      ...(embargoRaw !== undefined ? { embargoHours: Number(embargoRaw) } : {}),
      ...(tailRaw !== undefined ? { tailThresholdMps: Number(tailRaw) } : {})
    });
    const outPath = optionalFlagValue(args, 'out');
    if (outPath) {
      await mkdir(dirname(resolve(outPath)), { recursive: true });
      await writeFile(resolve(outPath), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (command === 'eligibility-matrix') {
    const modelsRaw = optionalFlagValue(args, 'models');
    const models = modelsRaw ? modelsRaw.split(',').map(m => m.trim()).filter(Boolean) : undefined;
    console.log(JSON.stringify(buildVerificationEligibilityMatrix(models), null, 2));
    return;
  }
  if (command === 'generate-splits') {
    const input = JSON.parse((await readFile(flagValue(args, 'input'))).toString('utf8')) as GenerateHoldoutSplitsOptions;
    console.log(JSON.stringify(generateHoldoutSplits(input), null, 2));
    return;
  }
  if (command === 'load-launches') {
    const raw = JSON.parse((await readFile(flagValue(args, 'input'))).toString('utf8'));
    const compiled = loadLaunchCoordinates(raw);
    console.log(JSON.stringify({ totalPins: compiled.totalPins, uniqueCoordinates: compiled.uniqueCoordinates.length, pge: compiled.bySource.pge.length, osm: compiled.bySource.osm.length }, null, 2));
    return;
  }
  if (command === 'benchmark-profiles') {
    const liveStore = openReadStore(flagValue(args, 'live'));
    const rosterBytes = await readFile(flagValue(args, 'roster'));
    const roster = JSON.parse(rosterBytes.toString('utf8'));
    const report = await benchmarkProfileReads({
      liveStore,
      environment: flagValue(args, 'env') as Environment,
      model: flagValue(args, 'model') as ModelId,
      buildId: flagValue(args, 'build'),
      roster,
      rosterHash: sha256Hex(rosterBytes)
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const archiveStore = openWriteStore(flagValue(args, 'archive'));
  if (command === 'drain') {
    const liveStore = openReadStore(flagValue(args, 'live'));
    const result = await drainLedger({
      liveStore, archiveStore,
      environment: flagValue(args, 'env') as Environment,
      model: flagValue(args, 'model') as ModelId
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'run-cycle') {
    assertAllowedFlags(args, new Set([
      'live',
      'archive',
      'env',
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
    ]));
    const liveStore = openReadStore(flagValue(args, 'live'));
    const env = flagValue(args, 'env') as Environment;
    const modelsRaw = optionalFlagValue(args, 'models');
    const models = (modelsRaw !== undefined ? modelsRaw.split(',').map(m => m.trim()).filter(Boolean) : [...MODEL_IDS]) as ModelId[];
    if (models.length === 0) {
      throw new Error('run-cycle requires at least one model ID');
    }
    const sitesDirFlag = optionalFlagValue(args, 'sites-dir');
    const defaultSitesDir = resolve(import.meta.dirname, '../../preview/public/sites');
    const includeLaunches = parseBooleanFlag(args, 'include-launches', true);
    const extractPoints = parseBooleanFlag(args, 'extract-points', true);
    const extractProfiles = parseBooleanFlag(args, 'extract-profiles', false);
    const archiveRegionalGrids = parseBooleanFlag(args, 'archive-grids', true);
    const autoCompactYesterday = parseBooleanFlag(args, 'auto-compact-yesterday', false);
    const compactDate = optionalFlagValue(args, 'compact-date');
    const maxDurationSecRaw = optionalFlagValue(args, 'max-duration-seconds');
    let maxDurationMs: number | undefined;
    if (maxDurationSecRaw !== undefined) {
      const sec = Number(maxDurationSecRaw);
      if (!Number.isFinite(sec) || sec <= 0) {
        throw new Error(`Invalid --max-duration-seconds: ${maxDurationSecRaw}`);
      }
      maxDurationMs = sec * 1000;
    }
    const summaryPathFlag = optionalFlagValue(args, 'summary-path');
    const summaryPath = summaryPathFlag !== undefined
      ? resolve(summaryPathFlag)
      : resolve(import.meta.dirname, '../../../output/archive/summary.json');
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
    const input = JSON.parse((await readFile(flagValue(args, 'input'))).toString('utf8')) as {
      partitionKey: string;
      sourceManifestKeys: readonly string[];
      spatialCellByCoordId: Readonly<Record<string, string>>;
      maxPartBytes?: number;
      maxPartRows?: number;
    };
    const env = flagValue(args, 'env') as Environment;
    const model = flagValue(args, 'model') as ModelId;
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
    const obj = await archiveStore.get(flagValue(args, 'part'));
    if (!obj) throw new Error('Compacted part not found');
    const rows = decodeCompactedPartZst(obj.bytes);
    console.log(JSON.stringify({ rows: rows.length, firstSpatialCellId: rows[0]?.spatialCellId ?? null, lastSpatialCellId: rows[rows.length - 1]?.spatialCellId ?? null }, null, 2));
  } else if (command === 'extract') {
    const liveStore = openReadStore(flagValue(args, 'live'));
    const rosterBytes = await readFile(flagValue(args, 'roster'));
    const roster = JSON.parse(rosterBytes.toString('utf8'));
    const manifest = await extractBuildPoints({
      liveStore, archiveStore,
      environment: flagValue(args, 'env') as Environment,
      model: flagValue(args, 'model') as ModelId,
      buildId: flagValue(args, 'build'),
      roster,
      rosterHash: sha256Hex(rosterBytes)
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === 'resolve') {
    const env = flagValue(args, 'env') as Environment, model = flagValue(args, 'model') as ModelId;
    const epoch = Number(flagValue(args, 'epoch')), asOfUtc = flagValue(args, 'as-of');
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
  } else if (command === 'compile-roster') {
    const raw = JSON.parse((await readFile(flagValue(args, 'input'))).toString('utf8')) as StationEpochInput[];
    const publicDomainOnly = parseBooleanFlag(args, 'public-domain-only', false);
    const compiled = publicDomainOnly ? compilePublicDomainRoster(raw) : compileRightsClearedRoster(raw);
    console.log(JSON.stringify(compiled, null, 2));
  } else if (command === 'upload-station-roster') {
    assertAllowedFlags(args, new Set(['archive', 'env', 'input']));
    const raw: unknown = JSON.parse((await readFile(flagValue(args, 'input'))).toString('utf8'));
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
      environment: flagValue(args, 'env') as Environment,
      inputs: inputs as StationEpochInput[]
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'archive-station-obs') {
    assertAllowedFlags(args, new Set(['archive', 'env', 'input', 'sources', 'roster', 'concurrency', 'timeout-ms', 'now']));
    const env = flagValue(args, 'env') as Environment;
    const inputPath = optionalFlagValue(args, 'input');
    const sourcesPath = optionalFlagValue(args, 'sources');
    const rosterPath = optionalFlagValue(args, 'roster');
    if (!inputPath && !sourcesPath) {
      throw new Error('archive-station-obs requires --input or --sources');
    }
    let inputs: RawStationObservation[] = [];
    if (inputPath) {
      const parsed: unknown = JSON.parse((await readFile(inputPath)).toString('utf8'));
      const rows = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { observations?: unknown }).observations)
          ? (parsed as { observations: unknown[] }).observations
          : null;
      if (!rows) {
        throw new Error('archive-station-obs --input must contain a JSON array or { "observations": [...] }');
      }
      inputs = rows as RawStationObservation[];
    }
    let sources: StationObsFetchSource[] = [];
    if (sourcesPath) {
      const parsed: unknown = JSON.parse((await readFile(sourcesPath)).toString('utf8'));
      if (!Array.isArray(parsed)) {
        throw new Error('archive-station-obs --sources must contain a JSON array');
      }
      sources = parsed as StationObsFetchSource[];
    }
    let rosterStations: readonly StationEpochInput[] | undefined;
    if (rosterPath) {
      const parsed: unknown = JSON.parse((await readFile(rosterPath)).toString('utf8'));
      if (!Array.isArray(parsed)) {
        throw new Error('archive-station-obs --roster must contain a JSON array');
      }
      rosterStations = parsed as StationEpochInput[];
    } else {
      const latest = await loadLatestStationRoster(archiveStore, env);
      if (latest) rosterStations = latest.stations;
    }
    const concurrencyRaw = optionalFlagValue(args, 'concurrency');
    const timeoutRaw = optionalFlagValue(args, 'timeout-ms');
    const nowUtc = optionalFlagValue(args, 'now');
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
    assertAllowedFlags(args, new Set(['archive', 'env', 'dates', 'truth-cutoff']));
    const dates = flagValue(args, 'dates').split(',').map(d => d.trim()).filter(Boolean);
    const truthCutoffUtc = optionalFlagValue(args, 'truth-cutoff');
    const records = await readArchivedObservations(archiveStore, flagValue(args, 'env') as Environment, dates, { truthCutoffUtc });
    console.log(JSON.stringify(records, null, 2));
  } else if (command === 'matchup') {
    const input = JSON.parse(await readFile(flagValue(args, 'input'), 'utf8')) as MatchupInput & {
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
    const liveStore = openReadStore(flagValue(args, 'live'));
    const manifest = await archiveBuildGrid({
      liveStore, archiveStore,
      environment: flagValue(args, 'env') as Environment,
      model: flagValue(args, 'model') as ModelId,
      buildId: flagValue(args, 'build')
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === 'restore-grid') {
    const sample = await restoreGridSample({
      archiveStore,
      environment: flagValue(args, 'env') as Environment,
      model: flagValue(args, 'model') as ModelId,
      buildId: flagValue(args, 'build'),
      lat: Number(flagValue(args, 'lat')),
      lon: Number(flagValue(args, 'lon'))
    });
    console.log(JSON.stringify(sample, null, 2));
  } else if (command === 'extract-profiles') {
    const liveStore = openReadStore(flagValue(args, 'live'));
    const rosterBytes = await readFile(flagValue(args, 'roster'));
    const roster = JSON.parse(rosterBytes.toString('utf8'));
    const modeIdx = args.indexOf('--read-mode');
    const rawMode = modeIdx >= 0 ? args[modeIdx + 1] : 'whole';
    if (rawMode !== 'whole' && rawMode !== 'range') {
      throw new Error(`Invalid --read-mode: ${String(rawMode)} (expected "whole" or "range")`);
    }
    const manifest = await extractBuildProfiles({
      liveStore, archiveStore,
      environment: flagValue(args, 'env') as Environment,
      model: flagValue(args, 'model') as ModelId,
      buildId: flagValue(args, 'build'),
      roster,
      rosterHash: sha256Hex(rosterBytes),
      readMode: rawMode
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === 'inspect-profiles') {
    const manifestFlag = optionalFlagValue(args, 'manifest');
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
      const obj = await archiveStore.get(flagValue(args, 'profiles'));
      if (!obj) throw new Error('Profiles object not found');
      const payload = decodeProfilesZst(obj.bytes);
      console.log(JSON.stringify({ model: payload.model, buildId: payload.buildId, donors: payload.rosterDonors.length, rows: payload.rows.length }, null, 2));
    }
  } else if (command === 'inspect') {
    const obj = await archiveStore.get(flagValue(args, 'points'));
    if (!obj) throw new Error('Points object not found');
    const rows = decodePointsZst(obj.bytes);
    console.log(JSON.stringify({ rows: rows.length, sampleStates: rows[0] ? Object.fromEntries(Object.entries(rows[0].states).map(([k, v]) => [k, decodeLayerState(v)])) : {} }, null, 2));
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(String(error)); process.exitCode = 2; });
}
