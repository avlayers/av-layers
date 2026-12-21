# WRF age and lead in Auto

Compare a **12 h age gap or 48 h lead** with current Auto in a paired observation
study ([#1078](https://github.com/avlayers/av-layers/issues/1078)). That pair
keeps the regional grid at both ties and switches on the next forecast hour or
older forcing. The replay measures selections and probes. Only matched
observations can tell which model served the drive decision better.

## Rule under test

Start with [Auto](../../packages/client/src/client-auto.ts) at a point, asking
for rain at an exact rendered hour. When WRF answers, try its newer
[configured parent](../../packages/contracts/src/model-options.ts) if either
limit is **exceeded**. Switch only on a valid Field at the same point and hour.
Keep WRF on missing forcing or unreadable offline samples.

- Age gap = parent cycle − WRF forcing cycle. This compares the runs a pilot
  sees via [runCycle](../../packages/client/src/client-time.ts). The existing
  late limit still uses the WRF **model** cycle.
- Lead = valid hour − WRF forcing cycle, including spin-up.
- Publication is four hours after each model cycle in this synthetic replay.
  It determines availability. All listed runs have arrived.

## Decisions

Hours from 31 October 2026 00 UTC. W and P identify WRF and parent builds by
model cycle, H a held WRF. F is the forcing hour. Every winner serves V.
Current Auto makes one point probe and skips P unless marked below. Each
**P** in the last three columns switches to the named parent for **one extra**
point probe. Each **·** keeps the current winner at no extra probes.
Each triplet tests lead caps **24 / 48 / 72 h** at the heading's age gap.

| Pair | Now | W / F | Parent | V | Current | 6 h | 12 h | 18 h |
| --- | ---: | --- | --- | ---: | --- | --- | --- | --- |
| NZ, 28 h vs 10 h | 34 | W12 / 6 | P24 | 36 | W12 | PPP | PPP | P·· |
| NZ, day three | 34 | W12 / 0 | P24 | 82 | W12 | PPP | PPP | PPP |
| Virginia, day three | 34 | W12 / 6 | P24 | 82 | W12 | PPP | PPP | PPP |
| Armenia | 22 | W0 / −6 | P12 | 48 | W0 | PPP | PPP | PP· |
| Virginia, ties | 24 | W12 / 12 | P18 | 36 | W12 | ··· | ··· | ··· |
| NZ, ties | 34 | W12 / 12 | P24 | 36 | W12 | PPP | ··· | ··· |
| NZ | 34 | W12 / 12 | P24 | 37, 60 | W12 | PPP | P·· | P·· |
| NZ | 34 | W12 / 12 | P24 | 61, 84 | W12 | PPP | PP· | PP· |
| NZ, beyond WRF | 34 | W12 / 12 | P24 | 85 | P24 | ··· | ··· | ··· |
| NZ, H12 / 0 held | 44 | W36 / 24 | P36 | 60 | W36 | PPP | P·· | P·· |
| Same, W36 unavailable | 44 | W36 / 24 | P36 | 60 | H12 | PPP | PPP | PPP |

NZ uses ICON, Virginia RRFS and Armenia ICON-EU.
The first row isolates the reported ages. Its 06 UTC ICON forcing is synthetic.
ICON NZ publishes 00/12 UTC cycles, so that 18 h gap falls between scheduled
gaps. A 6 h limit already switches at one missed 12 h cycle. Both 12 and 18 h
wait until the next cycle. At H12 the selector needed three probes (W36 Field
and Lift, H12 Field). The alternative used the held build's forcing.

All three WRF map horizons end at cycle +72 h. The day-three sample is 48 h
from now, leaving two further WRF hours in NZ and Virginia. From V85 through
V96 in NZ or V108 in Virginia only the parent covers the requested hour
within the pair (one P24 probe). At V97 or V109 respectively neither covers it
(zero probes). The
[configured windows](../../packages/contracts/config/models.json) are upper
bounds. Actual runs can end earlier.

### When WRF must stay

Repeat NZ W12 / F0, P24, now 34, V60. **All nine pairs retain W12**.
Counts cover sample attempts, including failures. An extra parent lookup also
requires its latest build unless already available. This isolates the pair
without GFS, viewport clamping or retries.

| Variation | Current probes | Added probes | Reason |
| --- | ---: | ---: | --- |
| Missing F | 1 | 0 | Age gap and lead unknown |
| P expires at 34 or ends at 59 | 1 | 0 | Catalogue rejects P |
| P sample fails | 1 | 1 | Unconfirmed |
| P lacks rain | 1 | 1 | Lift alone answers |
| P rain unavailable or point outside | 1 | 2 | Field then Lift |
| Both offline samples fail | 2 | 0 | Device fallback |

## Evidence needed

Replay confirmed builds available at decision time. Compare paired wind,
gust and precipitation errors at the same station, valid hour and averaging
window. Stratify by terrain, spin-up and lead. Include missed cycles and
count hours lost to domain or Field gaps. Measure latency for extra probes
before choosing defaults. A 24 h cap would switch even early on the second
day. A 72 h cap can leave most of day three unchanged.

<details>
<summary>Local replay using the client-auto fixtures at 6a6aed6d</summary>

After `pnpm install`, run from the repository root. Each row prints the
site, variation, valid hour, current build, current probes and nine results
in table order. The suffix counts extra probes. The comparison reuses the
selector on the parent alone, with local catalogue, build and sample stubs.

```sh
(
set -e
F=$(mktemp -d packages/client/src/replay.XXXXXX)
trap 'rm -f "$F/age-replay.test.ts" && rmdir "$F"' EXIT
cat > "$F/age-replay.test.ts" <<'TS'
import {it} from 'vitest'
import {autoBuild,autoCatalogRow,autoTime} from '~tests/auto-forecast-fixtures'
import {MODEL_OPTIONS} from '@av/contracts/model-options'
import {resolveAutoBuild} from '../client-auto'
it('replay',async()=>{
 const sites={NZ:['wrf-nz-alps-1p5km',-45.03,168.66],VA:['wrf-va-1km',38.7,-78.5],AM:['av-wrf',40.18,44.5]}
 const field='precip-rate', lift='usable-lift-agl', ms=h=>Date.parse(autoTime(h))
 for(const [site,c,f,p,n,v,mode] of [
   ['NZ',12,6,24,34,36],['NZ',12,0,24,34,82],['VA',12,6,24,34,82],
   ['VA',12,6,24,34,85],['VA',12,6,24,34,108],['VA',12,6,24,34,109],
   ['NZ',12,0,24,34,96],['NZ',12,0,24,34,97],
   ['AM',0,-6,12,22,48],['VA',12,12,18,24,36],
   ...[36,37,60,61,84,85].map(v=>['NZ',12,12,24,34,v]),
   ...['current','held'].map(m=>['NZ',36,24,36,44,60,m]),
   ...['unknown','failed','expired','missing','hole','outside','short','offline'].map(m=>['NZ',12,0,24,34,60,m])
 ]) {
  const [w,lat,lon]=sites[site], cfg=id=>MODEL_OPTIONS.find(o=>o.modelId===id), parent=cfg(w).forcingModel
  const build=(id,t,k,force)=>{
   const end=id===parent && mode==='short'?35:id==='rrfs'?84:72
   const layers=id===parent && mode==='missing'?[lift]:[lift,field]
   const b=autoBuild(id,cfg(id).bounds,Array.from({length:end},(_,i)=>t+i+1),end,layers)
   Object.assign(b.manifest,{cycle:autoTime(t),createdAt:autoTime(t+4),buildId:k+t})
   if(force!=null && mode!=='unknown') b.manifest.source.forcingCycle=autoTime(force)
   if(id===parent && mode==='expired') { b.manifest.expiresAt=autoTime(n); b.expiresAtMs=ms(n) }
   if(mode==='offline') b.fromDevice=true
   return b
  }
  const W=build(w,c,'W',f), P=build(parent,p,'P'), H=c===36?build(w,12,'H',0):null
  const run=async (list,held=null)=>{
   let probes=0, answered=false
   const api={
    catalog:async()=>list.map(({manifest:m})=>({...autoCatalogRow(m,cfg(m.model).nominalDxMeters),
      latestBuildId:m.buildId,...mode==='offline'?{freshness:undefined}:{}})),
    latest:async id=>list.find(b=>b.manifest.model===id),
    sample:async (b,{layers:[id]})=>{
     probes++
     if(mode==='offline'||b===P && mode==='failed') throw Error()
     const status=b===W && mode==='held'||b===P && mode==='hole' && id===field?'unavailable':
       b===P && mode==='outside'?'outside-domain':'valid'
     if(status==='valid' && id===field) answered=true
     return {frames:[{layers:{[id]:{status}}}]}
    }
   }
   const win=await resolveAutoBuild(api,{lat,lon,layers:[lift],field,currentBuild:held,now:()=>ms(n),
     validTimeMs:ms(v),signal:new AbortController().signal})
   return {b:win?.build,exact:Date.parse(win?.frame.validTime)===ms(v),probes,answered}
  }
  const base=await run([W,P],H), m=base.b?.manifest, t=Date.parse(m?.source.forcingCycle)/3600000-ms(0)/3600000
  let line=[site,mode??'-',v,m?.buildId??'none',base.probes]
  for(const age of [6,12,18]) for(const lead of [24,48,72]){
   const check=base.answered && m.model===w && p>t && (p-t>age||v-t>lead)
   const alt=check?await run([P]):null
   line.push((alt?.answered && alt.exact?'P':'-')+(alt?.probes??0))
  }
  process.stdout.write(line.join(' ')+String.fromCharCode(10))
 }
},30000)
TS
pnpm test "$F/age-replay.test.ts"
)
```

</details>
