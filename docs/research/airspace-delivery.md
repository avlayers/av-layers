# Airspace delivery

Keep both tags on Pages. Test gzip delivery of PBF files first. On the
17 December Alps view gzip saved 81,969 B, the same saving available with
a local PMTiles archive. Moving storage alone saves no client requests.

## Capacity and trigger

The [production deploy at
4d889b11](https://github.com/avlayers/av-layers/actions/runs/50754663987/job/156620838600)
used 11,652 of [20,000 Pages Free
files](https://developers.cloudflare.com/pages/platform/limits/). Verified two
releases on 21 December 2026 UTC. Counts include each tag's `tiles.json`.
Archive sizes exclude it.

| Tag | Pages files | Pages B | PMTiles v3 B | Index B |
| --- | ---: | ---: | ---: | ---: |
| airspace-2026-12-17-15 | 5,451 | 12,496,901 | 7,475,076 | 30,153 |
| airspace-2026-12-13-2 | 5,556 | 12,368,793 | 7,398,266 | 30,783 |

A tile endpoint backed by two R2 objects would leave 647 Pages files at
that deploy size. Start migration when projected site files plus a rollback copy
of the larger tag exceed 20,000. Today's larger tag puts the trigger
at 14,445 files. Current headroom is 8,348, enough for that spare copy.

## One cold view and one offline download

Use the z7 tiles touching 5–8°E, 45–46.5°N for the map and 6–7°E, 45–46°N for
the pack. Map x=65–66, pack x=66, both y=45–46. Both releases list both pack
tiles. The test fixture deliberately omits 66/46.

| Tag date | Case | Client GETs | Pages wire B | Archive route B | Decoded B | R2 reads |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Dec 17 | map | 5 | 209,516 | 127,547 | 226,442 | 6 |
| Dec 17 | pack | 3 | 137,811 | 85,774 | 154,737 | 4 |
| Dec 13 | map | 5 | 201,063 | 123,345 | 218,332 | 6 |
| Dec 13 | pack | 3 | 132,032 | 82,953 | 149,301 | 4 |

- Pages body bytes measured with gzip accepted. Only the index arrived
  compressed. The local route returns that index plus gzip tile bodies
  extracted from PMTiles. Decoded bytes include the index and exclude cache
  overhead. A second pass over the same immutable keys made zero reads
  and transferred zero bytes in the local cache replay. The table reports
  cold GETs including one index request each.
- Pages uses zero R2 reads. For the archive estimate, a single cold reader
  issued a header range, a root directory range and one range per tile.
  No leaf directories. With only directories warm, budget four reads for the
  map or two for the pack. Independent cold readers can each cost three.
  [Standard R2](https://developers.cloudflare.com/r2/pricing/) includes
  10 million Class B operations per month across the account, then $0.36 per
  million. Worker execution and latency need a deployed trial.
- Dec 17 had 808 area and 732 label features in the view, Dec 13 had 748
  and 732. All eight payloads and decoded geometries and attributes matched,
  including floor, ceiling, datum, conservative floor and equipment codes.

## Reversible cutover

Stage both verified archives under immutable tag keys. Keep indexes on Pages.
Canary the existing same-origin `/airspace/<tag>/7/<x>/<y>.pbf` URLs with
a range reader and retain [the caching policy](../../apps/preview/public/_headers).
Verify responses, pack refresh and offline restart with an installed client
before removing any Pages tiles. Route back to the staged static copies on
failure. After removal, restore the previous Pages deployment before reverting
routing. Keep both tags available through the transition.

The existing reader treats unlisted 7/0/0 as empty. A failed index or a failed
range for a listed tile must leave coverage unknown and the pack incomplete.
Return a retriable error and never cache a blank tile. The replay injected a
failed tile read. The pack test covers missing indexes, listed 404s and
recovery.

Airspace © [openAIP](https://www.openaip.net/), [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/).
