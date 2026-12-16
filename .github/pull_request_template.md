## Change

What changes for users, operators or contributors. Link tracked issues with `Closes #<n>` (or `Part of #<n>`).

## Intent

The intent lines from [review lenses](https://github.com/avlayers/av-layers/blob/main/docs/review.md#stages): need served, problem with evidence, observable result, what this removes or replaces, `Extends:` or `New:`, and `Direction:`. Small: one line.

## Review

`Depth: <depth>, lenses: <list>, because <one line>` ([depth](https://github.com/avlayers/av-layers/blob/main/docs/review.md#depth)), findings with their resolution, and the riskiest point (`self-run` where no subagent tool exists). Small: `Depth: Small, because <one line>` and the balance line.

Balance: pass | pass, trade-off: … | stop, …

## Checks

- [ ] `pnpm verify`
- [ ] Batch output, API responses or map pixels: unchanged, or the change is described above
- [ ] Docs and decision records updated for anything a later contributor needs
