// Run with node --import tsx output/barb-review/bench.mjs and a Vite dev server on :5281
import {writeFileSync} from 'node:fs';
import {openBrowser, BROWSER_DEVICES} from '../../scripts/built-site.ts';
const demo = 'http://127.0.0.1:5281/demo.html';

const rounds = [false,true,true,false,true,false,false,true,false,true,true,false,true,false,false,true];
const steps = 32;
const idleMs = 1500;
const benchmark = {
  fixture: 'Vite v2 sample week, noon, surface barbs over Top, no trails, 1.8125 px/unit. Data Saver to avoid unrelated module preloads. Native host CPU. Browser device profiles affect viewport and DPR only.',
  timings: 'One 32-step pan per block (16 x 4 CSS px left and back, one step per animation frame). ABBA BAAB twice, after one 32-step warmup per mode. Draw is synchronous Stage.draw(all) wall time excluding deferred browser paint/GPU. Interval is consecutive rAF timestamps. Nearest-rank p50/p95, ms.',
  probes: 'Separate untimed full draw at rest counts numeric canvas fillText operations, sample feed wind calls and vector samples. No other numeric overlays. Idle counts Stage.draw calls and new rAF registrations after settle. HTTP counts from warmed fixture, including toggles, pans and idle.',
  idleMs, devices:{}
};
function stats(samples){
  const ordered = samples.toSorted((a,b)=>a-b);
  const p = q => +ordered[Math.ceil(ordered.length*q)-1].toFixed(2);
  return {n:samples.length, p50:p(.5), p95:p(.95)};
}
async function run(browser,name) {
  const screen = BROWSER_DEVICES[name].screen;
  const page = await browser.newPage(screen);
  const errors = [], requests = [];
  page.on('pageerror',err=>errors.push(String(err)));
  page.on('request',req=>requests.push(new URL(req.url()).pathname));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'connection',{value:{saveData:true}});
  });
  await page.goto(demo);
  await page.waitForSelector('[data-shell=ready] :is(.timebar,.weekline)');
  const ua = await page.evaluate(async ()=>{
    const {reset,render,S} = windmark;
    reset({showsNames:false,map:{k:1.8125,y:129100,flow:false,marks:true}});
    if (typeof S.map.speeds !== 'boolean') throw Error('Speeds flag missing');
    render();
    await document.fonts.ready;
    const path = performance.getEntriesByType('resource').find(e=>e.name.includes('MapView.tsx'))?.name;
    const stage = (await import(path ?? '/src/map/MapView.tsx')).mapStage();
    if (stage?.view !== S.map) throw Error('Map module not active');
    const waitFrame = () => new Promise(requestAnimationFrame);
    const setMode = async enabled=>{
      S.map.speeds = enabled;
      render();
      for(let i=0;i<5;i++) await waitFrame();
    };
    const pan = async ({enabled,n})=>{
      await setMode(enabled);
      const draws = [], intervals = [];
      const draw = stage.draw;
      stage.draw = function(parts) {
        const start = performance.now();
        draw.call(this,parts);
        if(parts === 'all') draws.push(performance.now()-start);
      };
      const startX = stage.view.x;
      let moved = 0;
      let prev = await waitFrame();
      try {
        for(let i=0;i<n;i++){
          stage.drag(i%32<16 ? -4 : 4, 0);
          const now = await waitFrame();
          intervals.push(now-prev);
          prev=now;
          moved = Math.max(moved,Math.abs(startX-stage.view.x)*stage.view.k);
        }
        if(draws.length !== n || moved < 63.9) throw Error(JSON.stringify({draws:draws.length,n,moved}));
        return {draws,intervals};
      } finally {stage.draw=draw;}
    };
    const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
    const probe = async({enabled,idleMs})=>{
      await setMode(enabled);
      await pause(300);
      const {feed} = windmark;
      const wind = feed.wind;
      const fill = CanvasRenderingContext2D.prototype.fillText;
      const counts = {numericFills:0,windCalls:0,vectorSamples:0,idleDraws:0,idleRafRequests:0};
      feed.wind = function(...args) {
        counts.windCalls++;
        const result = wind.apply(this,args);
        if(result.state !== 'ready') throw Error('missing sample wind');
        const source = result.value;
        return {...result,value:{...source,at(...xy){ counts.vectorSamples++; return source.at(...xy); }}};
      };
      // A fresh app draw clears per-frame field caches. Count the map pass only.
      render();
      await waitFrame();
      counts.vectorSamples=0;
      CanvasRenderingContext2D.prototype.fillText = function(text,...args){
        if (this.canvas.dataset.sheet && /^\d+(?:[.,]\d+)?$/.test(text)) counts.numericFills++;
        return fill.call(this,text,...args);
      };
      await waitFrame();
      CanvasRenderingContext2D.prototype.fillText=fill;
      feed.wind=wind;
      if(enabled !== (counts.numericFills>0) || !counts.vectorSamples) throw Error(JSON.stringify({enabled,...counts}));
      await pause(300);
      const draw = stage.draw;
      const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = cb=>{ counts.idleRafRequests++; return raf(cb); };
      stage.draw = function(parts) { counts.idleDraws++; draw.call(this,parts); };
      await pause(idleMs);
      stage.draw=draw;
      window.requestAnimationFrame=raf;
      return counts;
    };
    Object.assign(window,{barbBench:{pan,probe}});
    return navigator.userAgent;
  });
  await page.waitForSelector('[data-sheet=lines]:not([hidden])');
  await page.waitForTimeout(1000);
  const pan = (enabled,n)=>page.evaluate(args=>barbBench.pan(args),{enabled,n});
  for (const mode of [false,true]) await pan(mode,32);
  await page.waitForTimeout(400);
  requests.length = 0;
  const blocks=[];
  for (const enabled of rounds) {
    const data = await pan(enabled,steps);
    blocks.push({enabled,...data});
  }
  const results = {screen,ua};
  for (const enabled of [false,true]) {
    const counts = await page.evaluate(args=>barbBench.probe(args),{enabled,idleMs});
    const rows = blocks.filter(b=>b.enabled===enabled);
    results[enabled?'on':'off'] = {...counts,drawMs:stats(rows.flatMap(b=>b.draws)),intervalMs:stats(rows.flatMap(b=>b.intervals))};
  }
  if (errors.length) throw Error(JSON.stringify(errors));
  await page.close();
  console.log(name,JSON.stringify({...results,requests}));
  return {...results,requests};
}
const browser = await openBrowser();
try {
  for(const name of ['desktop']) benchmark.devices[name] = await run(browser,name);
} finally {await browser.close();}
writeFileSync(new URL('./bench-repeat.json',import.meta.url),JSON.stringify(benchmark,null,2)+'\n');
