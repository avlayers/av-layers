## Change

What changes for pilots, operators or contributors. State any forecast value changes and method versions. Link tracked issues with `Closes #<n>` (or `Part of #<n>`).

If dependent, link the parent PR and revision or state what must be live before [queueing](https://github.com/avlayers/av-layers/blob/main/docs/development.md#merge-queue) or activation.

## Intent

The intent lines from [review lenses](https://github.com/avlayers/av-layers/blob/main/docs/review.md#stages): need served, problem with evidence, observable result, what this removes or replaces, `Extends:` or `New:`, and `Direction:`. Small: one line.

## Review

`Depth: <depth>, lenses: <list>, because <one line>` ([depth](https://github.com/avlayers/av-layers/blob/main/docs/review.md#depth)), checks and riskiest point per lens, findings and resolutions (`self-run` where no subagent tool exists). Small: `Depth: Small, because <one line>` and the balance line.

Balance: pass | pass, trade-off: … | stop, …

For every depth, include the [ownership check](https://github.com/avlayers/av-layers/blob/main/docs/review.md#stages) in the verdict. Name the owner and callers checked or explain why the change is local. Link any remaining gap.

## Checks

- [ ] `pnpm verify`
- [ ] Review evidence attached where applicable (renders, measurements or parity checks)
- [ ] Batch output, API responses or map pixels: unchanged, or the change is described above
- [ ] Docs and decision records updated for anything a later contributor needs
