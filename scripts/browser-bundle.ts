import { isBuiltin } from 'node:module';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

const serverModules = [
  /\/apps\/(?:api|batch)\//,
  /\/packages\/contracts\/config\/models\.json/,
  /\/packages\/contracts\/src\/(?:products|regional-publication|refinement)\.ts/,
  /\/packages\/forecast\/src\/(?:frame|refinement|terrain-column|science)\.ts/
];

interface BundleLimits {
  /** Entry chunk and its static imports. */
  entry: number;
  /** Entry plus the dynamically imported app modules a first forecast needs. */
  firstForecast: number;
  /** Every other chunk. */
  lazy: number;
  /**
   * Module ids of the dynamically imported app modules counted in `firstForecast`; when set,
   * the build must load them dynamically. Without it the first forecast is the entry closure.
   */
  firstForecastModules?: RegExp;
}

/** gzip budgets for the preview bundle; the entry may not reach MapLibre GL. */
export function browserBundleBudget(limits: BundleLimits): Plugin {
  return {
    name: 'browser-bundle-budget',
    apply: 'build',
    generateBundle(_options, bundle) {
      const closure = (roots: string[]) => {
        const seen = new Set<string>();
        const visit = (name: string): void => {
          const output = bundle[name];
          if (output?.type !== 'chunk' || seen.has(name)) return;
          seen.add(name);
          output.imports.forEach(visit);
        };
        roots.forEach(visit);
        return seen;
      };
      const chunks = Object.values(bundle).flatMap(output => output.type === 'chunk' ? [output] : []);
      const entry = closure(chunks.filter(chunk => chunk.isEntry).map(chunk => chunk.fileName));
      const first = closure([...entry, ...chunks.filter(chunk => limits.firstForecastModules && chunk.moduleIds.some(id => limits.firstForecastModules!.test(id.replaceAll('\\', '/')))).map(chunk => chunk.fileName)]);
      let entryBytes = 0, firstBytes = 0, lazyBytes = 0;
      for (const output of chunks) {
        for (const [id, module] of Object.entries(output.modules)) {
          if (!module.renderedLength) continue;
          const path = id.replaceAll('\\', '/');
          if (id.includes('browser-external') || serverModules.some(pattern => pattern.test(path))) {
            this.error(`Browser chunk ${output.fileName} emits server module ${id}`);
          }
          if (entry.has(output.fileName) && path.includes('/maplibre-gl/')) this.error(`Entry chunk ${output.fileName} includes ${id}`);
        }
        for (const id of [...output.imports, ...output.dynamicImports]) {
          if (isBuiltin(id)) this.error(`Browser chunk ${output.fileName} imports Node module ${id}`);
        }
        const bytes = gzipSync(output.code).byteLength;
        if (entry.has(output.fileName)) entryBytes += bytes;
        if (first.has(output.fileName)) firstBytes += bytes;
        else lazyBytes += bytes;
      }
      if (limits.firstForecastModules && first.size === entry.size) this.error('No first-forecast chunk matched; the entry must load the app dynamically');
      if (entryBytes > limits.entry || firstBytes > limits.firstForecast || lazyBytes > limits.lazy || (limits.lazy > 0 && lazyBytes === 0)) {
        this.error(`Browser JS budget exceeded or lazy chunk missing: entry ${entryBytes}/${limits.entry}, first-forecast ${firstBytes}/${limits.firstForecast}, lazy ${lazyBytes}/${limits.lazy} B gzip`);
      }
    }
  };
}
