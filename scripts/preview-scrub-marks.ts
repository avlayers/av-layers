import { resolve } from 'node:path';

/** A readiness mark bound to a selection of one layer and view. */
export interface ScrubMark { name: string; at: number; layer: string | null; frame: string | null; buildId: string | null; view?: string; generation?: number }

type ScrubProfile = 'full' | 'reduced';

interface ScrubOptions {
  readonly url: string | null;
  readonly fixture: boolean;
  readonly profile: ScrubProfile;
  readonly steps: number;
  readonly fast: number;
  readonly gestures: boolean;
  readonly output: string;
}

interface FinalScrubPaintResult {
  readonly ok: boolean;
  readonly frame: string | null;
  readonly buildId: string | null;
  readonly generation: number | null;
  readonly paintedLayers: string[];
  readonly wrongBuilds: string[];
  readonly errors: string[];
}

interface RequestTracker {
  onStart(request: unknown, url: string): void;
  onEnd(request: unknown, url: string): void;
  inFlight(): number;
  lastActivity(): number;
  isQuiet(quietMs: number): boolean;
}

const KNOWN_VALUE_FLAGS = new Set(['--url', '--profile', '--steps', '--fast', '--out']);
const KNOWN_BOOL_FLAGS = new Set(['--fixture', '--gestures']);

/** Parses CLI arguments for `scripts/preview-scrub.ts`. */
export function parseScrubOptions(argv: readonly string[]): ScrubOptions {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith('--')) continue;
    if (KNOWN_VALUE_FLAGS.has(token)) {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('--')) throw new Error(`Missing value for ${token}`);
      i++;
      continue;
    }
    if (!KNOWN_BOOL_FLAGS.has(token)) throw new Error(`Unknown option ${token}`);
  }
  const option = (name: string, fallback: string) => { const index = argv.indexOf(name); return index < 0 ? fallback : argv[index + 1]!; };
  const fixture = argv.includes('--fixture');
  const hasUrl = argv.includes('--url');
  if (!fixture && !hasUrl) throw new Error('Usage: pnpm bench:scrub --url <preview url> | --fixture [--profile full|reduced] [--steps 4] [--fast 6] [--gestures] [--out output/preview-scrub.json]');
  if (fixture && hasUrl) throw new Error('Pass either --url or --fixture, not both');
  const profileRaw = option('--profile', 'full');
  if (profileRaw !== 'full' && profileRaw !== 'reduced') throw new Error(`Invalid --profile ${profileRaw}; use full or reduced`);
  const steps = Number(option('--steps', '4')), fast = Number(option('--fast', '6'));
  const gestures = argv.includes('--gestures');
  if (!Number.isInteger(steps) || !Number.isInteger(fast) || steps < 0 || fast < 0 || steps + fast + Number(gestures) < 1) {
    throw new Error('Invalid scrub options');
  }
  return {
    url: hasUrl ? new URL(option('--url', '')).href : null,
    fixture,
    profile: profileRaw,
    steps,
    fast,
    gestures,
    output: resolve(option('--out', 'output/preview-scrub.json'))
  };
}

/** Builds the bench URL with `benchObserver=1` and explicit `renderQuality` profile. */
export function scrubUrl(base: string, profile: ScrubProfile): string {
  const url = new URL(base);
  url.searchParams.set('benchObserver', '1');
  url.searchParams.set('renderQuality', profile);
  return url.href;
}

const isHttpUrl = (url: string): boolean => url.startsWith('http://') || url.startsWith('https://');

/** Tracks in-flight HTTP(S) requests and last network activity timestamp for `quiet()`. */
export function createRequestTracker(now: () => number = Date.now): RequestTracker {
  const pending = new Set<unknown>();
  let last = now();
  return {
    onStart(request: unknown, url: string): void {
      if (!isHttpUrl(url)) return;
      pending.add(request);
      last = now();
    },
    onEnd(request: unknown, url: string): void {
      if (!isHttpUrl(url)) return;
      pending.delete(request);
      last = now();
    },
    inFlight: () => pending.size,
    lastActivity: () => last,
    isQuiet: (quietMs: number) => pending.size === 0 && now() - last >= quietMs
  };
}

/** Paints for requests begun within one input interval; all layers share the requested generation. */
export function scrubPaints(marks: readonly ScrubMark[], from: number, until: number) {
  const requests = marks.filter(mark => mark.name === 'av:requested' && mark.at >= from && mark.at < until);
  const frame = requests[0]?.frame ?? null, painted: Record<string, number> = {};
  for (const mark of marks) {
    if (mark.name !== 'av:painted' || mark.frame !== frame || mark.at < from || mark.at >= until || mark.layer === null || mark.layer in painted) continue;
    if (!requests.some(request => request.at <= mark.at && request.frame === mark.frame
        && request.buildId === mark.buildId && request.generation === mark.generation)) continue;
    painted[mark.layer] = Math.round(mark.at - from);
  }
  return { frame, painted };
}

/**
 * Verifies that the final selected hour during scrub presses painted with the expected build.
 * Fails if no hour was requested, if the requested or painted build mismatches, or if no layer painted.
 */
export function checkFinalScrubPaint(
  marks: readonly ScrubMark[],
  presses: readonly number[],
  until: number,
  expectedBuildId?: string | null
): FinalScrubPaintResult {
  if (presses.length === 0) {
    return { ok: true, frame: null, buildId: expectedBuildId ?? null, generation: null, paintedLayers: [], wrongBuilds: [], errors: [] };
  }
  const firstPress = presses[0]!;
  const requests = marks.filter(mark => mark.name === 'av:requested' && mark.at >= firstPress && mark.at < until && mark.frame !== null);
  const finalReq = requests.at(-1) ?? null;
  if (!finalReq) {
    return { ok: false, frame: null, buildId: null, generation: null, paintedLayers: [], wrongBuilds: [], errors: ['Final selected hour was never requested (no av:requested mark after scrub presses)'] };
  }
  const targetBuild = expectedBuildId ?? finalReq.buildId;
  const errors: string[] = [];
  if (expectedBuildId && finalReq.buildId !== expectedBuildId) {
    errors.push(`Final selected hour ${finalReq.frame} requested build ${finalReq.buildId ?? 'none'}, expected ${expectedBuildId}`);
  }
  const paintedLayers = new Set<string>();
  const wrongBuilds = new Set<string>();
  for (const mark of marks) {
    if (mark.name !== 'av:painted' || mark.layer === null || mark.at < finalReq.at || mark.at >= until) continue;
    if (mark.frame !== finalReq.frame) continue;
    const isWrongBuild = (targetBuild !== null && mark.buildId !== targetBuild) || mark.buildId !== finalReq.buildId;
    if (isWrongBuild) {
      if (mark.generation === 0 || mark.generation === finalReq.generation || mark.generation === undefined) {
        wrongBuilds.add(mark.buildId ?? 'none');
      }
      continue;
    }
    if (mark.generation !== finalReq.generation) continue;
    paintedLayers.add(mark.layer);
  }
  if (wrongBuilds.size > 0) {
    errors.push(`Final selected hour ${finalReq.frame} painted wrong build (${[...wrongBuilds].join(', ')}; expected ${targetBuild ?? 'none'})`);
  }
  if (paintedLayers.size === 0) {
    errors.push(`Final selected hour ${finalReq.frame} (build ${finalReq.buildId ?? 'none'}, generation ${finalReq.generation ?? 'none'}) never painted`);
  }
  return {
    ok: errors.length === 0,
    frame: finalReq.frame,
    buildId: finalReq.buildId,
    generation: finalReq.generation ?? null,
    paintedLayers: [...paintedLayers],
    wrongBuilds: [...wrongBuilds],
    errors
  };
}
