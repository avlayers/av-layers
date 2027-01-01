import { appendFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import { budgets } from '../budgets.js';

const serverModules = [
  /\/apps\/(?:api|batch|tiles)\//,
  /\/packages\/contracts\/config\/models\.json/,
  /\/packages\/contracts\/src\/(?:products|publication-storage|regional-publication|refinement)\.ts/,
  /\/packages\/forecast\/src\/(?:frame|refinement|terrain-column|science)\.ts/
];

/** MapLibre GL's modules, which each app's `manualChunks` puts in a chunk of their own. @public (Vite config) */
export const MAPLIBRE = /\/node_modules\/maplibre-gl\//;
/** The 3D view's chunk prefix. It loads on first open, so the precache leaves it out. */
export const ON_OPEN = '3d-';
/** `chunkFileNames` that puts the 3D view's dynamic entry under `ON_OPEN` and the rest under `prefix`. @public (Vite config) */
export const chunkNames = (prefix: string) => (chunk: { facadeModuleId: string | null }): string =>
  chunk.facadeModuleId?.replaceAll('\\', '/').endsWith('/packages/route3d/src/index.ts') ? `assets/${ON_OPEN}[hash].js` : `assets/${prefix}-[hash].js`;

interface FeatureBudget {
  entries: readonly RegExp[]; label: string; limit: number; css?: number;
  /** Modules that must load with the feature's own chunks, not from a shared one. */
  holds?: readonly RegExp[];
}

interface BundleLimits {
  /** Entry chunk and its static imports. */
  entry: number;
  /** Entry plus the dynamically imported app modules a first forecast needs. */
  firstForecast: number;
  /** Every other chunk. */
  lazy: number;
  /** Separately measured dynamic entries. Shared imports count against the original limits. */
  features?: readonly FeatureBudget[];
  /**
   * Module ids of the dynamically imported app modules counted in `firstForecast`; when set,
   * the build must load them dynamically. Without it the first forecast is the entry closure.
   */
  firstForecastModules?: RegExp;
  /** CSS gzip budgets for the stylesheets the same chunk groups import. */
  css?: { entry: number; firstForecast: number; lazy: number };
  /** gzip budget for a worker script the bundle emits as an asset, which no chunk counts; the build must emit it. */
  worker?: { file: RegExp; limit: number };
}

type BrowserBuild = 'map' | 'launches' | 'web';
type BuildModules<B extends BrowserBuild> = {
  /** The dynamic entries of each feature that `budgets.ts` caps. */
  features: Record<keyof (typeof budgets)[B]['features'], readonly RegExp[]>;
  /** Modules that must load with a feature's own chunks. */
  holds?: Partial<Record<keyof (typeof budgets)[B]['features'], readonly RegExp[]>>;
  firstForecastModules?: RegExp;
} & ((typeof budgets)[B] extends { mapWorker: number } ? { mapWorker: RegExp } : { mapWorker?: never });

/** {@link browserBundleBudget} with the caps of one build in `budgets.ts`. @public (Vite config) */
export function bundleBudget<B extends BrowserBuild>(build: B, modules: BuildModules<B>): Plugin {
  const budget: (typeof budgets)[BrowserBuild] = budgets[build], entries: Partial<Record<string, readonly RegExp[]>> = modules.features, holds: Partial<Record<string, readonly RegExp[]>> = modules.holds ?? {};
  const file: RegExp | undefined = modules.mapWorker;
  return browserBundleBudget({
    ...budget.js, css: budget.css, firstForecastModules: modules.firstForecastModules,
    worker: 'mapWorker' in budget ? { file: file ?? /$^/, limit: budget.mapWorker } : undefined,
    features: Object.entries(budget.features).map(([label, f]: [string, { js: number; css?: number }]) => ({ label, entries: entries[label] ?? [/$^/], limit: f.js, css: f.css, holds: holds[label] }))
  });
}

let summaryStarted = false;

/**
 * With `AV_BUNDLE_REPORT` set, prints measured gzip bytes against their limits and, in GitHub Actions, adds them to the
 * job summary, where each CI run keeps them. Called before a budget fails, so a failing build still shows its numbers.
 */
export function reportBundle(rows: readonly (readonly [group: string, bytes: number, limit?: number])[]): void {
  if (!process.env.AV_BUNDLE_REPORT) return;
  const n = (bytes: number) => bytes.toLocaleString('en-US');
  for (const [group, bytes, limit] of rows) console.log(`BUNDLE ${group}: ${n(bytes)}${limit === undefined ? '' : ` / ${n(limit)}`} B`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary) return;
  const lines = rows.map(([group, bytes, limit]) => limit === undefined
    ? `| ${group} | ${n(bytes)} | — | — |` : `| ${group} | ${n(bytes)} | ${n(limit)} | ${n(limit - bytes)} |`);
  if (!summaryStarted) lines.unshift('### Preview bundle (B gzip)', '', '| Group | Measured | Limit | Headroom |', '| --- | ---: | ---: | ---: |');
  summaryStarted = true;
  appendFileSync(summary, `${lines.join('\n')}\n`);
}

/** Fails on a size overrun, or warns and notes it in the job summary when `AV_BUNDLE_WARN` is set. @public (Vite config) */
export function bundleOverrun(context: { error(message: string): never; warn?(message: string): void }, message: string): void {
  if (!process.env.AV_BUNDLE_WARN) context.error(message);
  if (context.warn) context.warn(message);
  else console.warn(message);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary) return;
  summaryStarted = false;
  appendFileSync(summary, `\n> [!WARNING]\n> ${message}\n\n`);
}

/** gzip budgets for a browser bundle's JS and CSS; the entry may not reach MapLibre GL, and MapLibre's chunk imports nothing. Vite configs use {@link bundleBudget}. */
export function browserBundleBudget(limits: BundleLimits): Plugin {
  let measureBytes = true;
  return {
    name: 'browser-bundle-budget',
    apply: 'build',
    configResolved({ mode, build, env }) {
      // Only a loopback smoke site built with esbuild has different byte counts. Keep its module and worker checks.
      measureBytes = !(mode === 'fixture' && build.minify === 'esbuild' && env['VITE_BUILD_REVISION'] === 'smoke'
        && /^http:\/\/127\.0\.0\.1:\d+$/.test(env['AV_API_BASE'] ?? ''));
    },
    generateBundle(_options, bundle) {
      const closure = (roots: string[], dynamic = false) => {
        const seen = new Set<string>();
        const visit = (name: string): void => {
          const output = bundle[name];
          if (output?.type !== 'chunk' || seen.has(name)) return;
          seen.add(name);
          output.imports.forEach(visit);
          if (dynamic) output.dynamicImports.forEach(visit);
        };
        roots.forEach(visit);
        return seen;
      };
      const chunks = Object.values(bundle).flatMap(output => output.type === 'chunk' ? [output] : []);
      const entries = chunks.filter(chunk => chunk.isEntry).map(chunk => chunk.fileName);
      const counted = closure(entries, true);
      const entry = closure(entries);
      const first = closure([...entry, ...chunks.filter(chunk => limits.firstForecastModules && chunk.moduleIds.some(id => limits.firstForecastModules!.test(id.replaceAll('\\', '/')))).map(chunk => chunk.fileName)]);
      const featureList = limits.features ?? [];
      const featureRoots = featureList.map(({ entries, label }) => new Set(entries.flatMap(pattern => {
        const matches = chunks.filter(c => counted.has(c.fileName) && !first.has(c.fileName) && c.isDynamicEntry
          // Rollup clears the facade of an entry it merges with a small chunk.
          && (c.facadeModuleId ? [c.facadeModuleId] : c.moduleIds).some(id => pattern.test(id.replaceAll('\\', '/'))));
        if (!matches.length) this.error(`${label} missing dynamic entry ${pattern}`);
        return matches.map(c => c.fileName);
      })));
      featureList.forEach(({ holds = [], label }, i) => {
        const held = chunks.filter(c => featureRoots[i]!.has(c.fileName)).flatMap(c => c.moduleIds.map(id => id.replaceAll('\\', '/')));
        for (const pattern of holds) if (!held.some(id => pattern.test(id))) this.error(`${label} chunks miss ${pattern}`);
      });
      let entryBytes = 0, firstBytes = 0, lazyBytes = 0;
      const featureBytes = featureList.map(() => 0);
      const css = { entry: new Set<string>(), firstForecast: new Set<string>(), lazy: new Set<string>(), features: featureList.map(() => new Set<string>()) };
      for (const output of chunks) {
        // A chunk's file name hashes its code and its imports' names, so an app change would rename an importing MapLibre chunk.
        const ids = output.moduleIds.map(id => id.replaceAll('\\', '/'));
        if (ids.some(id => MAPLIBRE.test(id)) && (output.imports.length || output.dynamicImports.length || ids.some(id => !MAPLIBRE.test(id)))) {
          this.error(`MapLibre chunk ${output.fileName} must hold only MapLibre and import nothing, so deploys keep its name`);
        }
        for (const [id, module] of Object.entries(output.modules)) {
          if (!module.renderedLength) continue;
          const path = id.replaceAll('\\', '/');
          if (id.includes('browser-external') || serverModules.some(pattern => pattern.test(path))) {
            this.error(`Browser chunk ${output.fileName} emits server module ${id}`);
          }
          if (entry.has(output.fileName) && MAPLIBRE.test(path)) this.error(`Entry chunk ${output.fileName} includes ${id}`);
        }
        for (const id of [...output.imports, ...output.dynamicImports]) {
          if (isBuiltin(id)) this.error(`Browser chunk ${output.fileName} imports Node module ${id}`);
        }
        if (!measureBytes || !counted.has(output.fileName)) continue;
        const featureIdx = featureRoots.findIndex(roots => roots.has(output.fileName));
        const featureSpec = featureIdx >= 0 ? featureList[featureIdx] : undefined;
        for (const file of output.viteMetadata?.importedCss ?? []) {
          if (entry.has(output.fileName)) css.entry.add(file);
          (first.has(output.fileName) ? css.firstForecast : featureSpec?.css ? css.features[featureIdx]! : css.lazy).add(file);
        }
        const bytes = gzipSync(output.code).byteLength;
        if (entry.has(output.fileName)) entryBytes += bytes;
        if (first.has(output.fileName)) firstBytes += bytes;
        else if (featureIdx >= 0) featureBytes[featureIdx]! += bytes;
        else lazyBytes += bytes;
      }
      if (limits.firstForecastModules && first.size === entry.size) this.error('No first-forecast chunk matched; the entry must load the app dynamically');
      const worker = limits.worker && Object.values(bundle).find(output => output.type === 'asset' && limits.worker!.file.test(`/${output.fileName}`));
      const workerBytes = worker?.type === 'asset' ? gzipSync(worker.source).byteLength : 0;
      if (limits.worker && !workerBytes) this.error(`Browser worker budget exceeded or worker missing: ${workerBytes}/${limits.worker.limit} B gzip`);
      if (!measureBytes) return;
      const cssBytes = (files: Set<string>) => [...files].reduce((sum, file) => {
        const asset = bundle[file];
        return sum + (asset?.type === 'asset' ? gzipSync(asset.source).byteLength : 0);
      }, 0);
      const sizes = { entry: cssBytes(css.entry), firstForecast: cssBytes(css.firstForecast), lazy: cssBytes(css.lazy), features: css.features.map(cssBytes) };
      reportBundle([
        ['Entry JS', entryBytes, limits.entry], ['First-forecast JS', firstBytes, limits.firstForecast], ['Lazy JS', lazyBytes, limits.lazy],
        ...featureList.flatMap((f, i) => [
          [f.label, featureBytes[i]!, f.limit] as const,
          ...f.css ? [[`${f.label} CSS`, sizes.features[i]!, f.css] as const] : []
        ]),
        ...limits.css ? [['Entry CSS', sizes.entry, limits.css.entry], ['First-forecast CSS', sizes.firstForecast, limits.css.firstForecast], ['Lazy CSS', sizes.lazy, limits.css.lazy]] as const : [],
        ...limits.worker ? [['Worker', workerBytes, limits.worker.limit]] as const : []
      ]);
      if (limits.worker && workerBytes > limits.worker.limit) bundleOverrun(this, `Browser worker budget exceeded or worker missing: ${workerBytes}/${limits.worker.limit} B gzip`);
      const jsMessage = `Browser JS budget exceeded or lazy chunk missing: entry ${entryBytes}/${limits.entry}, first-forecast ${firstBytes}/${limits.firstForecast}, lazy ${lazyBytes}/${limits.lazy} B gzip`;
      if (limits.lazy > 0 && lazyBytes === 0) this.error(jsMessage);
      if (entryBytes > limits.entry || firstBytes > limits.firstForecast || lazyBytes > limits.lazy) bundleOverrun(this, jsMessage);
      for (let i = 0; i < featureList.length; i++) {
        const f = featureList[i]!, bytes = featureBytes[i]!, fCss = sizes.features[i]!;
        if (!bytes) this.error(`${f.label} missing or over budget: ${bytes}/${f.limit} B gzip`);
        if (bytes > f.limit) bundleOverrun(this, `${f.label} missing or over budget: ${bytes}/${f.limit} B gzip`);
        if (f.css && !fCss) this.error(`${f.label} CSS missing or over budget: ${fCss}/${f.css} B gzip`);
        if (f.css && fCss > f.css) bundleOverrun(this, `${f.label} CSS missing or over budget: ${fCss}/${f.css} B gzip`);
      }
      if (limits.css && (sizes.entry > limits.css.entry || sizes.firstForecast > limits.css.firstForecast || sizes.lazy > limits.css.lazy)) {
        bundleOverrun(this, `Browser CSS budget exceeded: entry ${sizes.entry}/${limits.css.entry}, first-forecast ${sizes.firstForecast}/${limits.css.firstForecast}, lazy ${sizes.lazy}/${limits.css.lazy} B gzip`);
      }
    }
  };
}

const SHADER_TEMPLATES = /\/(?:node_modules\/@takram\/three-[^/]+\/build\/[^/]+\.js|packages\/route3d\/src\/[^/]+\.ts)$/;
const THREE = /\/node_modules\/three\/build\/three\.module\.js$/;
const GLSL = /\b(?:uniform|vec[234]|float|#include|#define)\b/;
/** Drops the comments and indentation of the 3D view's shaders. Library licences are in the notices file. @public (Vite config) */
export function compactShaders(): Plugin {
  return {
    name: 'compact-shaders',
    apply: 'build',
    transform(code, id) {
      const path = id.replaceAll('\\', '/');
      const three = THREE.test(path);
      if (!three && !SHADER_TEMPLATES.test(path)) return null;
      const edits: [start: number, end: number, text: string][] = [];
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (!node || typeof node !== 'object') return;
        const { type, start, end } = node as { type?: string; start: number; end: number };
        // Three ships its shader chunks as string literals. Preserve every line and directive.
        if (three && type === 'Literal' && 'value' in node && typeof node.value === 'string') {
          const text = node.value;
          if (text.includes('\n\t') && GLSL.test(text)) edits.push([start, end, JSON.stringify(text.replace(/\n\t+/g, '\n'))]);
          return;
        }
        if (!three && type === 'TemplateElement') {
          const text = code.slice(start, end);
          if (GLSL.test(text)) edits.push([start, end, compactGlsl(text)]);
          return;
        }
        Object.values(node).forEach(walk);
      };
      walk(this.parse(code));
      let out = '', from = 0;
      for (const [start, end, text] of edits.sort((a, b) => a[0] - b[0])) { out += code.slice(from, start) + text; from = end; }
      return { code: out + code.slice(from), map: null };
    }
  };
}
/** @internal */
export const compactGlsl = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '').replace(/[ \t]*\n[ \t\n]*/g, '\n');
