# Airspace delivery

Keep both tags on Pages. Test gzip delivery of PBF files first. On the
17 December Alps view gzip saved 81,969 B, the same saving available with
a local PMTiles archive. Moving storage alone saves no client requests.

## Capacity and trigger

The [production deploy at 4d889b11](https://github.com/avlayers/av-layers/actions/runs/50754663987/job/156620838600)
used 11,652 of [20,000 Pages Free files](https://developers.cloudflare.com/pages/platform/limits/).
Verified [two releases](../../.github/workflows/deploy.yml) on 21 December
2026 UTC. Counts include each tag's `tiles.json`. Archive sizes exclude it.

| Tag | Pages files | Pages B | PMTiles v3 B | Index B |
| --- | ---: | ---: | ---: | ---: |
| airspace-2026-12-17-15 | 5,451 | 12,496,901 | 7,475,076 | 30,153 |
| airspace-2026-12-13-2 | 5,556 | 12,368,793 | 7,398,266 | 30,783 |

A tile endpoint backed by two R2 objects would leave 647 Pages files at
that deploy size. Start migration when projected site files plus a rollback copy
of the larger tag exceed 20,000. Today's larger tag puts the trigger
at 14,445 files. Current headroom is 8,348, enough for that spare copy.

## One cold view and one offline download

Use the z7 tiles touching 5–8°E, 45–46.5°N for the map and
[6–7°E, 45–46°N](../../apps/preview/src/features/packs/pack-download-assets.test.ts)
for the pack. Map x=65–66, pack x=66, both y=45–46. Both releases list
both pack tiles. The test fixture deliberately omits 66/46.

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

The [existing reader](../../apps/preview/src/features/airspace/airspace-tiles.ts)
treats unlisted 7/0/0 as empty. A failed index or a failed range for a listed
tile must leave coverage unknown and the pack incomplete. Return a retriable
error and never cache a blank tile. The replay injects a failed tile read.
The pack test covers missing indexes, listed 404s and recovery.

<details>
<summary>Repeat from the repository root while both tags are current</summary>

Node 22.23.4, pnpm 10.34.9, gh 2.82.1, curl 8.7.1 and uv 0.12.14.
Archive creation and caching run locally. The live GETs compare decoded
bodies to the verified releases and count transfer bytes before decoding.
Each row reports tile totals (Pages transfer, archive transfer, decoded,
areas, labels), index transfer and decoded bytes, uncached tile requests
and uncached archive ranges. Add one index request on each cold pass.

```sh
set -e
A=$(mktemp -d)
pnpm exec node --import tsx scripts/airspace-release.ts fetch --repo avlayers/av-layers --dest "$A"
uv run --python 3.12 --with pmtiles==3.8.2 --with mapbox-vector-tile==2.3.0 python - "$A" <<'PY'
from functools import cache
from pathlib import Path
from subprocess import check_output
import gzip,json,sys
from mapbox_vector_tile import decode
from pmtiles.tile import zxy_to_tileid,TileType,Compression
from pmtiles.writer import Writer
from pmtiles.reader import Reader

for tag in sorted(Path(sys.argv[1]).glob('airspace-*/')):
    index = tag/'tiles.json'
    keys = {divmod(k,128) for k in json.loads(index.read_bytes())}
    def path(x,y): return tag/f'7/{x}/{y}.pbf'
    archive = tag.with_suffix('.pmtiles')
    with archive.open('wb') as f:
        w = Writer(f)
        for i,x,y in sorted((zxy_to_tileid(7,*k),*k) for k in keys):
            w.write_tile(i,gzip.compress(path(x,y).read_bytes(),compresslevel=6,mtime=0))
        w.finalize({'tile_type':TileType.MVT,'tile_compression':Compression.GZIP},
                   {'attribution':'openAIP CC BY-NC 4.0','name':tag.name})
    data = archive.read_bytes()
    print(tag.name,len(keys)+1,sum(p.stat().st_size for p in tag.rglob('*') if p.is_file()),len(data))
    @cache
    def wire(p):
        url = 'https://www.windmark.app/airspace/'+str(p.relative_to(tag.parent))
        body = check_output(['curl','-fsS','-H','Accept-Encoding: gzip',url])
        assert (gzip.decompress(body) if body[:2]==bytes([31,139]) else body)==p.read_bytes()
        return len(body)
    assert (0,0) not in keys and Reader(lambda o,n:data[o:o+n]).get(7,0,0) is None
    start = Reader(lambda o,n:data[o:o+n]).header()['tile_data_offset']
    for xs in [(65,66),(66,)]:
        @cache
        def read(o,n):
            if fail and o>=start: raise OSError('range')
            return data[o:o+n]
        reader = Reader(read)
        fail = True
        try: reader.get(7,66,45)
        except OSError: pass
        else: raise AssertionError('failed range treated as a tile')
        fail = False
        read.cache_clear()
        @cache
        def get(x,y):
            assert (x,y) in keys
            raw = path(x,y).read_bytes()
            block = reader.get(7,x,y)
            copy = gzip.decompress(block)
            assert copy==raw and decode(copy)==decode(raw)
            layers = decode(raw)
            return wire(path(x,y)),len(block),len(raw),len(layers['area']['features']),len(layers['label']['features'])
        for _ in range(2):
            before = get.cache_info().misses,read.cache_info().misses
            rows = [get(x,y) for x in xs for y in (45,46)]
            print([sum(col) for col in zip(*rows)],wire(index),index.stat().st_size,
                  get.cache_info().misses-before[0],read.cache_info().misses-before[1])
PY
```

</details>

Airspace © [openAIP](https://www.openaip.net/), [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/).
