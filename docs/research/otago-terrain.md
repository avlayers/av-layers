# Otago launch terrain

Keep GLO-30 in the sampled gaps. On 21 December 2026 UTC, none of the 29
uncovered launches had a valid 1 m cell in the national mosaic or a matching
regional survey. An upstream refresh of those sources would leave the seams.

The [NZ launch replay](launch-terrain.md) checks full slope windows and pin shifts.

## Coverage

[Mapterhorn z14 polygons](https://mapterhorn.com/coverage/) over
[catalogue 29e9e0ade4be](../../apps/preview/public/sites/720f36c91a89/index.json)
matched the [16 December baseline](https://github.com/avlayers/av-layers/issues/530#issuecomment-7755445084).
Of 38 ParaglidingEarth points strictly inside 44–45.4°S and 168–169.8°E,
nine had NZ and GLO-30, including Coronet Peak and Skyline Gondola. The
remaining 29 had GLO-30 alone, including Treble Cone. In Australia, Red Bluff
had au5h and GLO-30. Donna Buang and Mt Dandenong had GLO-30 alone.

Each pair straddles a source boundary inside one tile
([Queenstown](https://single-archive-tiles.mapterhorn.com/coverage/14/15865/10493.mvt),
[Lake Hāwea](https://single-archive-tiles.mapterhorn.com/coverage/14/15896/10465.mvt)).
Counts are valid cells out of 25 around the containing pixel. Heights are
centre samples in metres. All 42 coverage tiles and requested windows loaded.

| Point | Lat, lon | NZ polygon | National 1 m | Regional 1 m | 8 m | GLO-30 |
| --- | --- | --- | ---: | --- | ---: | ---: |
| Queenstown west | −45.0493, 168.611 | no | 0 | 2016 0, 2021 0 | 608 | 622 |
| Queenstown east | −45.0493, 168.612 | yes | 25 | 2016 25, 2021 0 | 630 | 647 |
| Hāwea launch | −44.6092, 169.283 | no | 0 | 2022–23 0 | 351 | 350 |
| 95 m west | −44.60929, 169.281807 | yes | 25 | 2022–23 25 | 350 | 347 |
| SnowPark | −44.8871, 169.084 | no | 0 | no sheet | 1469 | 1471 |
| Mt Maude | −44.6202, 169.218 | no | 0 | 2022–23 0 | 848 | 846 |

At 25 of the 29 launches the [national LiDAR](https://nz-elevation.s3.ap-southeast-2.amazonaws.com/new-zealand/new-zealand/dem_1m/2193/collection.json)
window was entirely −9999. Four launches fell on absent sheet CB10.
Only five regional subtiles matched. Southland and West Coast (2020–24)
returned zero valid cells at Barrier Knob, Rob Roy and Mt Awful. Wānaka
(2022–23) did the same at Hāwea and Mt Maude. The
[March 2025 Cardrona survey](https://nz-elevation.s3.ap-southeast-2.amazonaws.com/otago/cardrona_2025/dem_1m/2193/collection.json)
stops short of SnowPark's CB12_10000_0404 subtile.

The [2012 Geographx DEM](https://data.linz.govt.nz/layer/51768-nz-8m-digital-elevation-model-2012/)
and GLO-30 both returned 25 cells at all 29 points. Absolute centre
differences had a median of 5.8 m and peaked at 43.7 m at Rob Roy.
These compare different footprints and surfaces without ground truth.
LINZ describes the 8 m product as cartographic interpolation from 20 m
contours. Treat the finer spacing as insufficient evidence of slope detail.

<details>
<summary>Repeat the point checks from the repository root</summary>

Collection JSON SHA-256 prefixes were `e05634a054ad7cd4` (national),
`228bb47ff11ffb05` (contours), `f24ef88335f7e4d9` and `4e04d7f849d91e7f`
(Queenstown 2016 and 2021), `54b5f926a2f46f3f` (Wānaka). Each STAC link
provides the item's checksum. The script prints valid counts and centre
heights, skipping absent sheets. Read errors stop the run.

```sh
uv run --python 3.12 --with rasterio==1.4.3 --with mapbox-vector-tile==2.3.0 --with shapely==2.2.0 python - <<'PY'
import functools, gzip, itertools, json, math, subprocess
import mapbox_vector_tile, rasterio
from rasterio.warp import transform
from rasterio.windows import Window
from shapely.geometry import Point, shape

@functools.cache
def get(url):
    return subprocess.check_output(['curl','-fsS','--max-time','20','--max-filesize','10000000',url])

def coverage(x,y):
    a = (x+180)/360*16384
    b = (1-math.asinh(math.tan(math.radians(y)))/math.pi)*8192
    raw = get(f'https://single-archive-tiles.mapterhorn.com/coverage/14/{int(a)}/{int(b)}.mvt')
    layer = mapbox_vector_tile.decode(gzip.decompress(raw) if raw[0]==31 else raw)['coverage']
    p = Point((a%1)*layer['extent'],(1-b%1)*layer['extent'])
    return sorted({f['properties']['source'] for f in layer['features'] if shape(f['geometry']).covers(p)})

root = 'https://nz-elevation.s3.ap-southeast-2.amazonaws.com/'
surveys = ['otago/'+s for s in ['cardrona_2025','central-otago_2021','central-otago_2022-2023',
    'kingston_2025','otago_2016','queenstown_2016','queenstown_2021','wanaka_2022-2023']]
surveys += ['southland/southland_2020-2023','west-coast/west-coast_2020-2022','canterbury/canterbury_2020-2023']
paths = [root+s+'/dem_1m/2193/' for s in surveys+['new-zealand/new-zealand']]
paths += [root+'new-zealand/new-zealand-contour/dem_8m/2193/']
items = {p:{l['href'] for l in json.loads(get(p+'collection.json'))['links'] if l['rel']=='item'} for p in paths}

@functools.cache
def dataset(url):
    return rasterio.open(url)

def window(url,x,y):
    ds = dataset(url)
    i,j = ds.index(x,y)
    a = ds.read(1,window=Window(j-2,i-2,5,5),masked=True)
    assert a.shape==(5,5)
    return int(a.count()),float(a.filled(-9999)[2,2])

def heights(x,y):
    [e],[n] = transform(4326,2193,[x],[y])
    dx,dy = e-1252000,5010000-n
    sheet = ['BZ','CA','CB','CC'][3+int(dy//36000)] + '%02d'%(11+dx//24000)
    sub = sheet+'_10000_%02d%02d'%(1+dy%36000//7200,1+dx%24000//4800)
    for p,keys in items.items():
        key = sheet if 'new-zealand/' in p else sub
        if './'+key+'.json' in keys:
            print(p.split('/')[-4],key,window(p+key+'.tiff',e,n))
    tile = f'Copernicus_DSM_COG_10_S{math.ceil(-y)}_00_E{int(x)}_00_DEM'
    print('GLO-30',window(f'https://copernicus-dem-30m.s3.amazonaws.com/{tile}/{tile}.tif',x,y))

d = json.load(open('apps/preview/public/sites/720f36c91a89/index.json'))['pge']
points = [(s,y/1e5,x/1e5) for s,y,x in zip(d['name'],itertools.accumulate(d['lat']),itertools.accumulate(d['lon']))
    if -4540000<y<-4400000 and 16800000<x<16980000 or s in ('Red Bluff','Mt Dandenong','Donna Buang')]
points += [('west',-45.0493,168.611),('east',-45.0493,168.612),('HW',-44.60929,169.281807)]
with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR'):
    for site,y,x in points:
        sources = coverage(x,y)
        print(site,y,x,sources)
        if x>168 and ('nz' not in sources or site in ('east','HW')):
            heights(x,y)
PY
```

</details>

[Mapterhorn and contributors](https://mapterhorn.com/attribution),
[Copernicus](../../THIRD_PARTY_NOTICES.txt), [Toitū Te Whenua LINZ](https://github.com/linz/elevation),
Geographx, Otago Regional Council, Queenstown-Lakes District Council, Environment
Southland and West Coast Regional Council ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
Launches © [ParaglidingEarth](https://www.paragliding.earth/),
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
