/** A readiness mark bound to a selection of one layer and view. */
export interface ScrubMark { name: string; at: number; layer: string | null; frame: string | null; buildId: string | null; view?: string; generation?: number }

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
