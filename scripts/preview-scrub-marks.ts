import { resolve } from 'node:path';

interface Interval { start: number; ready: number }

/** A readiness mark bound to a selection of one layer and view. */
export interface ScrubMark {
  name: string; at: number; layer: string | null; frame: string | null; buildId: string | null; view?: string; generation?: number;
  wind?: {
    load?: Interval & { chunks: Interval[] };
    grid?: Interval;
    install: number; uploadMs: number; prewarmMs: number;
  };
}

type ScrubProfile = 'full' | 'reduced';

interface ScrubOptions {
  readonly url: string | null;
  readonly fixture: boolean;
  readonly profile: ScrubProfile;
  readonly steps: number;
  readonly fast: number;
  readonly gestures: boolean;
  readonly touch: boolean;
  readonly output: string;
}

interface FinalScrubPaintOptions {
  readonly requireWind?: boolean;
  readonly requiredLayers?: readonly string[];
}

interface FinalScrubPaintResult {
  readonly ok: boolean;
  readonly frame: string | null;
  readonly buildId: string | null;
  readonly generation: number | null;
  readonly requiredLayers: string[];
  readonly paintedLayers: string[];
  readonly missingLayers: string[];
  readonly wrongBuilds: string[];
  readonly wrongFrames: string[];
  readonly errors: string[];
}

interface ScrubStepsResult {
  readonly ok: boolean;
  readonly initialFrame: string | null;
  readonly frames: (string | null)[];
  readonly distinctFrames: string[];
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
const KNOWN_BOOL_FLAGS = new Set(['--fixture', '--gestures', '--touch']);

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
  if (!fixture && !hasUrl) throw new Error('Usage: pnpm bench:scrub --url <preview url> [--touch] | --fixture [--profile full|reduced] [--steps 4] [--fast 6] [--gestures] [--out output/preview-scrub.json]');
  if (fixture && hasUrl) throw new Error('Pass either --url or --fixture, not both');
  const profileRaw = option('--profile', 'full');
  if (profileRaw !== 'full' && profileRaw !== 'reduced') throw new Error(`Invalid --profile ${profileRaw}; use full or reduced`);
  const steps = Number(option('--steps', '4')), fast = Number(option('--fast', '6'));
  const gestures = argv.includes('--gestures'), touch = argv.includes('--touch');
  if (touch && (fixture || gestures || argv.includes('--steps') || argv.includes('--fast'))) {
    throw new Error('--touch runs a fixed phone sequence with --url. Omit --fixture, --gestures, --steps and --fast.');
  }
  if (!Number.isInteger(steps) || !Number.isInteger(fast) || steps < 0 || fast < 0 || steps + fast + Number(gestures) < 1) {
    throw new Error('Invalid scrub options');
  }
  return {
    url: hasUrl ? new URL(option('--url', '')).href : null,
    fixture,
    profile: profileRaw,
    steps,
    fast,
    gestures, touch,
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

function windStages(marks: readonly ScrubMark[], from: number, request: ScrubMark, paint: ScrubMark) {
  const match = (mark: ScrubMark) => mark.layer === 'wind' && mark.at >= request.at && mark.at <= paint.at
    && mark.frame === paint.frame && mark.buildId === paint.buildId && mark.generation === paint.generation;
  const draw = marks.findLast(mark => mark.name === 'av:wind' && match(mark));
  if (!draw?.wind) return;
  const { load, grid, install, uploadMs, prewarmMs } = draw.wind;
  const installed = marks.findLast(mark => mark.name === 'av:uploaded' && mark.at >= install && mark.at <= draw.at && match(mark));
  const ms = (duration: number) => Math.round(duration * 10) / 10;
  const wait = (stage: Interval) => Math.max(0, stage.ready - Math.max(from, stage.start));
  return {
    cache: grid && grid.ready <= from ? 'grid' : load && load.ready <= from ? 'decoded' : 'miss',
    loadMs: load && ms(wait(load)), decodeMs: load && ms(load.chunks.reduce((sum, chunk) => sum + wait(chunk), 0)),
    prepareMs: grid && ms(wait(grid)), gridMs: grid && ms(grid.ready - grid.start), requestMs: ms(request.at - from),
    waitMs: ms(install - request.at), installMs: installed && ms(installed.at - install),
    uploadMs: ms(uploadMs), prewarmMs: ms(prewarmMs), drawMs: installed && ms(draw.at - installed.at)
  };
}

/** Paints for requests begun within one input interval; all layers share the requested generation. */
export function scrubPaints(marks: readonly ScrubMark[], from: number, until: number) {
  const request = marks.find(mark => mark.name === 'av:requested' && mark.at >= from && mark.at < until && mark.frame !== null);
  const frame = request?.frame ?? null, painted: Record<string, number> = {};
  let wind: ReturnType<typeof windStages>;
  for (const mark of marks) {
    if (mark.name !== 'av:painted' || mark.frame !== frame || mark.at < from || mark.at >= until || mark.layer === null || mark.layer in painted) continue;
    if (!request || mark.at < request.at || mark.buildId !== request.buildId || mark.generation !== request.generation) continue;
    painted[mark.layer] = Math.round(mark.at - from);
    if (mark.layer === 'wind') wind = windStages(marks, from, request, mark);
  }
  return { frame, painted, wind };
}

/**
 * Verifies that every scrub press advances to a distinct forecast hour without clamping on a repeated frame.
 */
export function checkScrubSteps(
  marks: readonly ScrubMark[],
  presses: readonly number[],
  until: number
): ScrubStepsResult {
  if (presses.length === 0) {
    return { ok: true, initialFrame: null, frames: [], distinctFrames: [], errors: [] };
  }
  const firstPress = presses[0]!;
  const initialFrame = marks
    .filter(mark => mark.name === 'av:requested' && mark.at < firstPress && mark.frame !== null)
    .at(-1)?.frame ?? null;
  let prevFrame = initialFrame;
  const frames: (string | null)[] = [];
  const distinct = new Set<string>();
  const errors: string[] = [];
  for (let index = 0; index < presses.length; index++) {
    const from = presses[index]!;
    const next = presses[index + 1] ?? until;
    const frame = marks.find(mark => mark.name === 'av:requested' && mark.at >= from && mark.at < next && mark.frame !== null)?.frame ?? null;
    frames.push(frame);
    if (frame === null) {
      errors.push(`Scrub press ${index + 1} selected no forecast hour`);
      continue;
    }
    distinct.add(frame);
    if (prevFrame !== null && frame === prevFrame) {
      errors.push(`Scrub press ${index + 1} clamped on repeated frame ${frame}`);
    }
    prevFrame = frame;
  }
  return {
    ok: errors.length === 0,
    initialFrame,
    frames,
    distinctFrames: [...distinct],
    errors
  };
}

/**
 * Verifies that the final selected hour during scrub presses reaches terminal agreement across required active layers
 * (active Field layer plus `wind` when enabled), allowing either a fresh paint for the final request or an already-painted
 * matching `(buildId, frame, view)` with no subsequent `av:cleared` or wrong-frame/wrong-build overwrite.
 */
export function checkFinalScrubPaint(
  marks: readonly ScrubMark[],
  presses: readonly number[],
  until: number,
  expectedBuildId?: string | null,
  options?: FinalScrubPaintOptions
): FinalScrubPaintResult {
  if (presses.length === 0) {
    return {
      ok: true,
      frame: null,
      buildId: expectedBuildId ?? null,
      generation: null,
      requiredLayers: [],
      paintedLayers: [],
      missingLayers: [],
      wrongBuilds: [],
      wrongFrames: [],
      errors: []
    };
  }
  const firstPress = presses[0]!;
  const requests = marks.filter(mark => mark.name === 'av:requested' && mark.at >= firstPress && mark.at < until && mark.frame !== null);
  const finalReq = requests.at(-1) ?? null;
  if (!finalReq) {
    return {
      ok: false,
      frame: null,
      buildId: null,
      generation: null,
      requiredLayers: [],
      paintedLayers: [],
      missingLayers: [],
      wrongBuilds: [],
      wrongFrames: [],
      errors: ['Final selected hour was never requested (no av:requested mark after scrub presses)']
    };
  }
  const requiredLayers = options?.requiredLayers
    ? [...new Set(options.requiredLayers)]
    : [...new Set([
        ...(finalReq.layer !== null ? [finalReq.layer] : []),
        ...(options?.requireWind === false ? [] : ['wind'])
      ])];
  const targetBuild = expectedBuildId ?? finalReq.buildId;
  const errors: string[] = [];
  if (expectedBuildId && finalReq.buildId !== expectedBuildId) {
    errors.push(`Final selected hour ${finalReq.frame} requested build ${finalReq.buildId ?? 'none'}, expected ${expectedBuildId}`);
  }
  const ordered = marks
    .filter(mark => mark.at < until && mark.layer !== null && (mark.name === 'av:painted' || mark.name === 'av:cleared'))
    .map((mark, index) => ({ mark, index }))
    .sort((a, b) => a.mark.at - b.mark.at || a.index - b.index);
  const latestByLayer = new Map<string, { kind: 'painted' | 'cleared'; mark: ScrubMark }>();
  const wrongBuilds = new Set<string>();
  const wrongFrames = new Set<string>();
  for (const { mark } of ordered) {
    const layer = mark.layer!;
    if (mark.name === 'av:cleared') {
      latestByLayer.set(layer, { kind: 'cleared', mark });
      continue;
    }
    latestByLayer.set(layer, { kind: 'painted', mark });
    if (mark.at >= finalReq.at) {
      const isTerminalOrUntracked = mark.generation === 0 || mark.generation === finalReq.generation || mark.generation === undefined;
      const isWrongBuild = (targetBuild !== null && mark.buildId !== targetBuild) || mark.buildId !== finalReq.buildId;
      if (isWrongBuild && isTerminalOrUntracked) {
        wrongBuilds.add(mark.buildId ?? 'none');
      }
    }
  }
  const requiredSet = new Set(requiredLayers);
  const paintedLayers = new Set<string>();
  for (const [layer, entry] of latestByLayer) {
    if (entry.kind !== 'painted') continue;
    const { mark } = entry;
    const matchesBuild = mark.buildId === finalReq.buildId && (targetBuild === null || mark.buildId === targetBuild);
    const matchesFrame = mark.frame === finalReq.frame;
    const matchesView = finalReq.view === undefined || mark.view === finalReq.view;
    const validGeneration = mark.generation !== 0 && (
      mark.at < finalReq.at
      || mark.generation === finalReq.generation
      || (typeof mark.generation === 'number' && mark.generation > 0 && typeof finalReq.generation === 'number' && mark.generation < finalReq.generation)
    );
    if (matchesBuild && matchesFrame && matchesView && validGeneration) {
      paintedLayers.add(layer);
      continue;
    }
    if (mark.at >= finalReq.at && !matchesFrame) {
      const isTerminalOrUntracked = mark.generation === 0 || mark.generation === finalReq.generation || mark.generation === undefined;
      if (isTerminalOrUntracked || requiredSet.has(layer)) {
        wrongFrames.add(`${layer}:${mark.frame ?? 'none'}`);
      }
    }
  }
  const missingLayers = requiredLayers.filter(layer => !paintedLayers.has(layer));
  if (wrongBuilds.size > 0) {
    errors.push(`Final selected hour ${finalReq.frame} painted wrong build (${[...wrongBuilds].join(', ')}; expected ${targetBuild ?? 'none'})`);
  }
  if (wrongFrames.size > 0) {
    errors.push(`Final selected hour ${finalReq.frame} painted wrong frame (${[...wrongFrames].join(', ')})`);
  }
  if (requiredLayers.length > 0 && missingLayers.length > 0) {
    if (paintedLayers.size === 0) {
      errors.push(`Final selected hour ${finalReq.frame} (build ${finalReq.buildId ?? 'none'}, generation ${finalReq.generation ?? 'none'}) never painted required layers (${missingLayers.join(', ')})`);
    } else {
      errors.push(`Final selected hour ${finalReq.frame} missing required layers (${missingLayers.join(', ')}; painted ${[...paintedLayers].join(', ')})`);
    }
  } else if (requiredLayers.length === 0 && paintedLayers.size === 0) {
    errors.push(`Final selected hour ${finalReq.frame} (build ${finalReq.buildId ?? 'none'}, generation ${finalReq.generation ?? 'none'}) never painted`);
  }
  return {
    ok: errors.length === 0,
    frame: finalReq.frame,
    buildId: finalReq.buildId,
    generation: finalReq.generation ?? null,
    requiredLayers,
    paintedLayers: [...paintedLayers],
    missingLayers,
    wrongBuilds: [...wrongBuilds],
    wrongFrames: [...wrongFrames],
    errors
  };
}
