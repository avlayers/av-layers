# Monthly cost allocation

Replay [#1032](https://github.com/avlayers/av-layers/issues/1032) on a synthetic February 2026 in USD.

```sh
pnpm test scripts/cost-study.test.ts
```

The [fixture](../../scripts/cost-study.test.ts) reconciles 28 final days per
provider against independent usage and total controls. Raising the AWS usage
control by one cent rejects the month.

| Source | Usage or fixed | Credit | Refund | Tax | Total |
|---|---:|---:|---:|---:|---:|
| AWS | 10.00 | −0.30 | −0.20 | 0.80 | 10.30 |
| Cloudflare | 2.50 | 0 | 0 | 0.10 | 2.60 |
| Fixed | 0.50 | 0 | 0 | 0 | 0.50 |

The total is $12.50 before tax and $13.40 including tax. Cloudflare covers
Workers and R2. AWS includes $2.00 for CI, $1.97 for shared cache and $1.00
for unmatched volumes. Unmatched usage warns above 10% of provider usage.
Exactly 10% passes.

| WRF compute | All attempts | Failed | Unpublished | Unknown split | Published cycles | Per cycle |
|---|---:|---:|---:|---:|---:|---:|
| NOVA | 2.03 | 0.51 | 0 | 0 | 2 | 1.02 |
| NZ Alps | 2.00 | unknown | unknown | 2.00 | 1 | 2.00 |
| Caucasus | 1.00 | 0.60 | 0.40 | 0 | 0 | — |

Count each run charge once. Split integer cents by evidenced attempt shares,
giving spare cents to the largest remainders in attempt order for ties.
Keep mixed outcomes without shares in the domain total with the split unknown.
Divide by distinct published cycles per domain, rounding half cents up.
Withhold the rate when publication evidence is missing or no cycle published.

## Provider checks

The fixture starts with grouped charges and whole-cent controls. Before
collection, check source precision and month boundaries. Trace one instance
and one attached volume to the same workflow run and WRF product. Check whether
billing distinguishes retries. Keep an unlinked volume unmatched until a
reviewed allocation rule can account for it.
