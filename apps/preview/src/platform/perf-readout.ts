/**
 * The `?perf=1` readout: first picture, the last pan or zoom, and main-thread stalls, read from the
 * `av:` marks ([trace](trace.ts)) and resource timings. A debug aid: it runs until the page unloads.
 */
export function installPerfReadout(root: HTMLElement): void {
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;margin:0;padding:6px 8px;font:11px/1.4 ui-monospace,monospace;background:rgba(0,0,0,.75);color:#fff;border-radius:6px;pointer-events:none;white-space:pre';
  root.append(box);
  let longTasks = 0, longMs = 0, last = performance.now();
  const frames: number[] = [];
  try { new PerformanceObserver(list => { for (const entry of list.getEntries()) { longTasks++; longMs += entry.duration; } }).observe({ type: 'longtask' }); } catch { /* Safari has no long-task entries. */ }
  const tick = (now: number) => { frames.push(now - last); if (frames.length > 300) frames.shift(); last = now; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  type Mark = PerformanceMark & { detail: { layer: string | null; launches?: { visible: number; fitFinal: number; pending?: number; unsupported?: number; msToFinal: number; demotions?: number } } | null };
  const render = () => {
    const marks = performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('av:')) as Mark[];
    /** Each layer's first `av:painted` at or after `from`, in ms after it. */
    const painted = (from: number) => {
      const first = new Map<string, number>();
      for (const mark of marks) if (mark.name === 'av:painted' && mark.startTime >= from && mark.detail?.layer && !first.has(mark.detail.layer)) first.set(mark.detail.layer, mark.startTime - from);
      return [...first].map(([layer, ms]) => `${layer} ${Math.round(ms)}`).join(' · ') || '–';
    };
    const settled = marks.findLast(mark => mark.name === 'av:settled')?.startTime;
    const lines = [`first picture (ms): ${painted(0)}`];
    if (settled !== undefined) {
      const requests = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(entry => entry.startTime >= settled);
      const cleared = marks.filter(mark => mark.name === 'av:cleared' && mark.startTime >= settled - 2000).map(mark => mark.detail?.layer);
      lines.push(`after last move (ms): ${painted(settled)}`,
        `  ${requests.length} requests · ${Math.round(requests.reduce((sum, entry) => sum + entry.transferSize, 0) / 1024)} kB · cleared: ${[...new Set(cleared)].join(', ') || 'none'}`);
    }
    const launches = marks.findLast(mark => mark.name === 'av:launches')?.detail?.launches;
    if (launches) lines.push(`launches: ${launches.fitFinal}/${launches.visible} final${launches.pending ? ` · ${launches.pending} pending` : ''}${launches.unsupported ? ` · ${launches.unsupported} unsupported` : ''} in ${Math.round(launches.msToFinal)} ms${launches.demotions === undefined ? '' : ` · demotions ${launches.demotions}`}`);
    const sorted = [...frames].sort((a, b) => a - b);
    lines.push(`long tasks: ${longTasks} (${Math.round(longMs)} ms) · frame p95 ${Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0)} ms`);
    box.textContent = lines.join('\n');
  };
  setInterval(render, 500);
}
