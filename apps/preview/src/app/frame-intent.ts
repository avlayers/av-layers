/** Frames to prepare, most urgent first, and how many lead the list at full detail. */
interface FrameIntent { readonly frames: readonly string[]; readonly near: number }

/** Off Wi-Fi, the hours either side of the selected one that background preparation reaches: about the Clock's visible tape. */
const BOUNDED_RADIUS = 6;
/** On Wi-Fi, the hours either side of the selected one that background preparation reaches. */
const WIFI_RADIUS = 12;
/** Upper bound on the Wi-Fi warming window so 72–104 h builds keep wind detail in the 32 MiB cache across pans. */
const WIFI_MAX_FRAMES = 32;

/**
 * Selected, scrub neighbours, day targets, then the rest outward. `near` counts the selected frame,
 * its neighbours and the day targets; a constrained network keeps only the selected frame and the next.
 * `bounded` (off Wi-Fi) keeps the next day's target and `BOUNDED_RADIUS` hours either side; Wi-Fi keeps
 * all day targets and up to `WIFI_RADIUS` hours either side, capped at `WIFI_MAX_FRAMES`.
 */
export function frameIntent(frames: readonly string[], selected: string, direction: -1 | 1, dayTargets: readonly string[], constrained = false, bounded = false): FrameIntent {
  const index = frames.indexOf(selected);
  if (index < 0) return { frames: [], near: 0 };
  const known = new Set(frames), out: string[] = [], seen = new Set<string>();
  const push = (frame: string | undefined) => { if (frame !== undefined && known.has(frame) && !seen.has(frame)) { seen.add(frame); out.push(frame); } };
  push(selected);
  for (const step of [direction, -direction, 2 * direction]) push(frames[index + step]);
  for (const frame of bounded ? dayTargets.filter(target => frames.indexOf(target) > index).slice(0, 1) : dayTargets) {
    if (!bounded && out.length >= WIFI_MAX_FRAMES) break;
    push(frame);
  }
  const near = constrained ? Math.min(2, out.length) : out.length;
  const radius = bounded ? BOUNDED_RADIUS : WIFI_RADIUS;
  for (let r = 1; r <= radius; r++) {
    if (!bounded && out.length >= WIFI_MAX_FRAMES) break;
    push(frames[index + r * direction]);
    if (!bounded && out.length >= WIFI_MAX_FRAMES) break;
    push(frames[index - r * direction]);
  }
  return { frames: out, near };
}
