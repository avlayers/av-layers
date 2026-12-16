// Downloads OpenAIP's per-country airspace exports for `pnpm airspace:build`.
// Usage: pnpm airspace:fetch <dir>
// Writes <dir>/<cc>.geojson for every country OpenAIP exports. With OPENAIP_API_KEY set, checks each export holds at
// least 95% of the API's count for that country, so a stale or cut-off export fails here instead of shrinking the map.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pRetry from 'p-retry';

const EXPORT = (cc: string) => `https://storage.openaip.net/openaip-system-exports/${cc}_asp.geojson`;
const API = 'https://api.core.openaip.net/api/airspaces';

// ISO 3166-1 alpha-2 codes plus XK; OpenAIP answers 404 for countries it has no airspace for.
const COUNTRIES = `ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bl bm bn bo bq br bs bt bv bw by bz ca
cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg eh er es et fi fj fk fm fo fr ga gb gd ge gf gg gh gi
gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc
li lk lr ls lt lu lv ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa
pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sj sk sl sm sn so sr ss st sv sx sy sz tc td tf tg th
tj tk tl tm tn to tr tt tv tw tz ua ug um us uy uz va vc ve vg vi vn vu wf ws xk ye yt za zm zw`.split(/\s+/);

async function get(url: string, headers: Record<string, string> = {}): Promise<Response | null> {
  return pRetry(async () => {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
  }, { retries: 4 });
}

async function main(dir: string) {
  const key = process.env.OPENAIP_API_KEY?.trim();
  if (process.env.REQUIRE_OPENAIP_API_KEY === '1' && !key) {
    throw new Error('OPENAIP_API_KEY is required when REQUIRE_OPENAIP_API_KEY=1');
  }
  await mkdir(dir, { recursive: true });
  const short: string[] = [];
  let files = 0;
  for (const cc of COUNTRIES) {
    const response = await get(EXPORT(cc));
    if (!response) continue;
    const text = await response.text();
    const count = (JSON.parse(text) as { features: unknown[] }).features.length;
    await writeFile(join(dir, `${cc}.geojson`), text);
    files++;
    if (!key) continue;
    const api = await get(`${API}?country=${cc.toUpperCase()}&limit=1`, { 'x-openaip-api-key': key });
    const total = api ? (await api.json() as { totalCount: number }).totalCount : 0;
    if (count < 0.95 * total) short.push(`${cc} ${count} of ${total}`);
  }
  console.log(`${files} country exports`);
  if (short.length) throw new Error(`exports short of the API: ${short.join(', ')}`);
}

const [dir] = process.argv.slice(2);
if (!dir) { console.error('usage: pnpm airspace:fetch <dir>'); process.exit(2); }
await main(dir);
