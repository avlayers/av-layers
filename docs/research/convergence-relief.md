# Convergence and grid alignment

Shifting a synthetic grid one cell moved 0.494 m/s from convergence to wave at a fixed point.
A centred relief window removed the shift across all nine alignments ([#1417](https://github.com/avlayers/av-layers/issues/1417)).

## Replay

The [deep fixture](../../packages/forecast/src/convergence.test.ts) supplied 0.5 m/s ascent, calm surface wind,
a 20 m/s westerly aloft and a 1,500 m boundary layer at 12 UTC on 21 June 2026.
A north–south ridge at 700 m MSL stood 14 cells (30.0 km) west of the target over a 100 m plain.
Each step moved the grid origin west one column, keeping the target at 0° N, 0° E on row 40 of 81.

The [wave screen](../../packages/forecast/src/convergence.ts) uses three blocks of nine cells per side here.
At 0.01927° (2.143 km) spacing, this covers 57.86 × 57.86 km.
At step 0 the westernmost column is 27 and the ridge is at 26. At step 1 the ridge enters column 27.
The nearest grid edge stays at least 32 cells away, beyond the longest block reach (17 cells),
one cell of wave search and the smoothing kernel. All cells were acquired.

Every target had valid status. `bl-w` was 0.49373 m/s throughout. Each pair below gives
`bl-convergence` and `bl-terrain-w` in m/s. Their sum agreed with `bl-w` within 0.000001 m/s before rounding.

| Step | Block window | Centred 27 × 27 |
| ---: | ---: | ---: |
| 0 | 0.49373 / 0 | 0.14835 / 0.34538 |
| 1 | 0 / 0.49373 | 0.14835 / 0.34538 |
| 2 | 0 / 0.49373 | 0.14835 / 0.34538 |
| 3 | 0.00219 / 0.49154 | 0.14835 / 0.34538 |
| 4 | 0.02885 / 0.46488 | 0.14835 / 0.34538 |
| 5 | 0.14835 / 0.34538 | 0.14835 / 0.34538 |
| 6 | 0.34538 / 0.14835 | 0.14835 / 0.34538 |
| 7 | 0.46488 / 0.02885 | 0.14835 / 0.34538 |
| 8 | 0.49154 / 0.00219 | 0.14835 / 0.34538 |
| Flat, all steps | 0.49373 / 0 | 0.49373 / 0 |

The centred window reaches 13 cells west. Its western neighbour sees the ridge,
so the strongest same-sign motion within one cell still removes ascent at the target.
Smoothing mixes in retained ascent to the east. The small reduction from 0.5 m/s
in both controls comes from the calm lower boundary.

## Next check

Test a centred window on observed wave and convergence cases before changing the method.
The synthetic replay isolates alignment. It cannot tell which attribution is closer to the observed flow.
At this spacing the direct scan below visits 729 heights per interior cell. The current pass
builds extrema once per active cell and reads nine pairs per evaluation. The scan saves two
9 × 9 Float32 arrays (648 bytes) on this grid. Benchmark a sliding min/max on sparse domains
before committing that extra work to every frame.

<details>
<summary>Rerun from the repository root at e39b8771 after pnpm install</summary>

The diagnostic edits a temporary copy. The centred scan assumes this dense grid.

```sh
python3 - <<'PY'
from pathlib import Path
from tempfile import TemporaryDirectory
from shutil import copytree
from subprocess import run

source = Path('packages/forecast/src')
with TemporaryDirectory(dir=source.parent) as tmp:
    root = copytree(source, Path(tmp), dirs_exist_ok=True)
    code = (source/'convergence.test.ts').read_text().split("describe('boundary-layer")[0]
    code = code.split('\n', 1)[1].replace('~tests/', '../../../tests/').replace('size = 15', 'size = 81')
    replay = root/'replay.ts'
    replay.write_text(code + """
for (const ridge of [true, false]) for (let i = 0; i < 9; i++) {
  const x = 40 + i, step = 0.01927, target = 40 * size + x;
  const grid = {...LATLON, lat0: 40*step, lon0: -x*step, dx: step, dy: -step};
  const inputs = fixture(() => 0.5, (x,y,z) => [z === undefined ? 0 : 20, 0], 12, DEEP, grid);
  if (ridge) for (let y=0; y<size; y++) inputs.frame.terrainM[y*size + x-14] = 700;
  const fields = derive(inputs);
  const [lift, terrain, w] = ['bl-convergence','bl-terrain-w','bl-w'].map(k => {
    if (fields[k].flags[target] !== STATUS_VALID) throw Error(k);
    return fields[k].values[target];
  });
  if (Math.abs(lift + terrain - w) > 1e-6) throw Error('sum');
  console.log(ridge, i, lift, terrain, w);
}
""")
    def measure():
        run(['pnpm','exec','tsx',replay],check=True)
    measure()
    f = root/'convergence.ts'
    s = f.read_text()
    f.write_text(s[:s.index('  // Terrain\'s lowest')] + """
  const relief = (x,y) => {
    let lo = Infinity, hi = -Infinity;
    for (let j=Math.max(0,y-13); j<=Math.min(height-1,y+13); j++)
      for (let i=Math.max(0,x-13); i<=Math.min(width-1,x+13); i++) {
        const z = terrain[j*width+i];
        lo = Math.min(lo,z); hi = Math.max(hi,z);
      }
    return hi-lo;
  };
""" + s[s.index('  /** Active ordinal of grid cell'):])
    measure()
PY
```

</details>
