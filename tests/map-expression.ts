/** Evaluates the subset of MapLibre expressions the map layers use, at `zoom` for a feature's `props` and feature `state`. */
export function evalExpr(expr: unknown, zoom: number, props: Record<string, unknown>, state: Record<string, unknown> = {}): unknown {
  if (!Array.isArray(expr)) return expr;
  const [op, ...rest] = expr;
  const ev = (e: unknown) => evalExpr(e, zoom, props, state);
  switch (op) {
    case 'zoom': return zoom;
    case 'geometry-type': return 'Polygon';
    case 'get': return props[rest[0] as string];
    case 'feature-state': return state[rest[0] as string] ?? null;
    case 'coalesce': for (const e of rest) { const value = ev(e); if (value !== null && value !== undefined) return value; } return null;
    case 'literal': return rest[0];
    case 'to-string': return String(ev(rest[0]) ?? '');
    case 'upcase': return String(ev(rest[0])).toUpperCase();
    case 'slice': return String(ev(rest[0])).slice(ev(rest[1]) as number, rest[2] === undefined ? undefined : ev(rest[2]) as number);
    case 'in': {
      const needle = ev(rest[0]), haystack = ev(rest[1]);
      return Array.isArray(haystack) ? haystack.includes(needle) : String(haystack).includes(String(needle));
    }
    case '==': return ev(rest[0]) === ev(rest[1]);
    case '<=': return (ev(rest[0]) as number) <= (ev(rest[1]) as number);
    case '>=': return (ev(rest[0]) as number) >= (ev(rest[1]) as number);
    case '!=': return ev(rest[0]) !== ev(rest[1]);
    case '!': return !ev(rest[0]);
    case 'all': return rest.every(e => Boolean(ev(e)));
    case 'any': return rest.some(e => Boolean(ev(e)));
    case '*': return (ev(rest[0]) as number) * (ev(rest[1]) as number);
    case 'min': return Math.min(...rest.map(e => ev(e) as number));
    case 'case': {
      for (let i = 0; i < rest.length - 1; i += 2) if (ev(rest[i])) return ev(rest[i + 1]);
      return ev(rest[rest.length - 1]);
    }
    case 'match': {
      const value = ev(rest[0]);
      for (let i = 1; i < rest.length - 1; i += 2) {
        const label = rest[i];
        if (Array.isArray(label) ? label.includes(value) : label === value) return ev(rest[i + 1]);
      }
      return ev(rest[rest.length - 1]);
    }
    case 'step': {
      const input = ev(rest[0]) as number;
      let out = rest[1];
      for (let i = 2; i < rest.length; i += 2) {
        if (input >= (rest[i] as number)) out = rest[i + 1];
        else break;
      }
      return ev(out);
    }
    case 'interpolate': {
      const [curve, inputExpr, ...stops] = rest;
      const input = ev(inputExpr) as number;
      const base = Array.isArray(curve) && curve[0] === 'exponential' ? (curve[1] as number) : 1;
      if (input <= (stops[0] as number)) return ev(stops[1]);
      for (let i = 0; i < stops.length - 2; i += 2) {
        const x0 = stops[i] as number, x1 = stops[i + 2] as number;
        if (input <= x1) {
          const y0 = ev(stops[i + 1]) as number, y1 = ev(stops[i + 3]) as number;
          const t = base === 1 ? (input - x0) / (x1 - x0) : (base ** (input - x0) - 1) / (base ** (x1 - x0) - 1);
          return y0 + t * (y1 - y0);
        }
      }
      return ev(stops[stops.length - 1]);
    }
    default: throw new Error(`Unsupported expression op: ${String(op)}`);
  }
}
