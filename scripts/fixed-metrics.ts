import { readFileSync, realpathSync } from 'node:fs';
import { parse, type Declaration, type Plugin as PostCssPlugin } from 'postcss';
import valueParser from 'postcss-value-parser';
import type { Plugin } from 'vite';

/** v1 imports its root into the tokens layer. v2 declares the layer in the sheet itself. */
function rootMetric(decl: Declaration): boolean {
  const rule = decl.parent;
  if (rule?.type !== 'rule' || ![':root', ':root,#app'].includes(rule.selectors.join(','))) return false;
  const scope = rule.parent;
  return scope?.type === 'root' || (scope?.type === 'atrule' && scope.name === 'layer'
    && scope.params === 'tokens' && scope.parent?.type === 'root');
}

const NUMBER = /^-?(?:\d*\.)?\d+(?:px|rem|ms)?$/;
const COLOUR = /^#[\da-f]{3,8}$/i;
function metricsOf(file: string, colours: boolean): Map<string, string> {
  const metrics = new Map<string, string>();
  parse(readFileSync(file, 'utf8'), { from: file }).walkDecls(/^--(?:av|wm)-[\w-]+$/, decl => {
    if (!rootMetric(decl) || !(NUMBER.test(decl.value) || (colours && COLOUR.test(decl.value)))) return;
    if (metrics.has(decl.prop)) throw decl.error(`Duplicate fixed metric ${decl.prop}`);
    metrics.set(decl.prop, decl.value);
  });
  return metrics;
}

const literal = (node: valueParser.Node): boolean => node.type === 'string' || node.type === 'comment'
  || (node.type === 'function' && node.value.toLowerCase() === 'url');

/** The first argument always wins for a fixed metric, including inside another variable's fallback. */
function inline(value: string, metrics: ReadonlyMap<string, string>): string {
  return valueParser.stringify(valueParser(value).nodes, node => {
    if (literal(node)) return valueParser.stringify(node);
    if (node.type !== 'function' || node.value.toLowerCase() !== 'var') return;
    const [name, comma] = node.nodes;
    if (name?.type === 'word' && (!comma || comma.value === ',')) return metrics.get(name.value);
  });
}

/**
 * Resolve numeric design tokens across separately compiled sheets, and `colours` that every look shares. Any override or runtime use
 * breaks that contract. @public (Vite config)
 */
export function fixedMetrics(file: string, { colours = false } = {}): Plugin {
  const owner = realpathSync(file);
  const metrics = metricsOf(owner, colours);
  let seen = false;
  const css: PostCssPlugin = {
    postcssPlugin: 'fixed-metrics',
    Declaration(decl) {
      if (metrics.has(decl.prop)) {
        const path = decl.source?.input.file;
        if (!path || realpathSync(path) !== owner || !rootMetric(decl) || decl.value !== metrics.get(decl.prop))
          throw decl.error(`Override of fixed metric ${decl.prop}`);
        seen = true;
        decl.remove();
      } else if (decl.value.includes('--')) decl.value = inline(decl.value, metrics);
    }
  };
  return {
    name: css.postcssPlugin,
    apply: 'build',
    config: () => ({ css: { postcss: { plugins: [css] } } }),
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        if (!seen) this.error(`Missing fixed metrics from ${owner}`);
        for (const item of Object.values(bundle)) {
          if (!/\.(?:css|html|js)$/.test(item.fileName)) continue;
          const source = item.type === 'chunk' ? item.code : item.source;
          const text = typeof source === 'string' ? source : new TextDecoder().decode(source);
          const code = item.fileName.endsWith('.css')
            ? valueParser.stringify(valueParser(text).nodes, node => literal(node) ? '' : undefined) : text;
          const leaked = code.match(/--(?:av|wm)-[\w-]+/g)?.find(name => metrics.has(name));
          if (leaked) this.error(`Runtime use of fixed metric ${leaked} in ${item.fileName}`);
        }
      }
    }
  };
}
