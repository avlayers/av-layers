/**
 * The MCP question set: freeze a moment, answer each case with the real tools over it, grade the answers.
 * Commands and layout: README.md beside this file.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { catalogue } from '../src/site-catalogue.ts';
import { distanceKm } from '../src/launches.ts';
import { askApi, systemPrompt, type Transcript } from './assistant.ts';
import { due, loadCases, resolveCase, type Case, type CaseSet } from './cases.ts';
import { createFreeze, freezeFetch, openFreeze, type Freeze } from './freeze.ts';
import { LaunchClient } from '../src/upstream.ts';
import { compare, JUDGE_BRIEF, JUDGE_MODEL, judgeApi, judgePrompt, parseVerdict, score, truth, type Row, type Verdict } from './grade.ts';
import { harness, type Harness } from './harness.ts';

const OPEN = new URL('questions.json', import.meta.url).pathname;
const { positionals, values: opt } = parseArgs({ allowPositionals: true, options: {
  freeze: { type: 'string' }, out: { type: 'string' }, cases: { type: 'string', multiple: true }, model: { type: 'string', default: 'claude-opus-5-6' },
  reps: { type: 'string', default: '1' }, only: { type: 'string' }, judge: { type: 'string', default: 'api' }, baseline: { type: 'string' }, force: { type: 'boolean', default: false },
  api: { type: 'string', default: 'https://windy-av-api-production.jdorrance.workers.dev' }, app: { type: 'string', default: 'https://www.windmark.app' }, concurrency: { type: 'string', default: '4' }
} });
const [command, ...rest] = positionals;
const need = (value: string | undefined, name: string) => value ?? fail(`--${name} is required`);
function fail(message: string): never { console.error(message); process.exit(2); }

/** Every case file asked for, open set first (ids are unique across them), without cases whose `after` day has not come at `now`. */
function sets(now: number): { set: CaseSet; c: Case; heldOut: boolean }[] {
  // A held-out file without its own global items is held to the open set's.
  const open = loadCases(OPEN);
  const all = [OPEN, ...(opt.cases ?? [])].flatMap(path => {
    const own: Partial<CaseSet> & Pick<CaseSet, 'cases'> = path === OPEN ? open : loadCases(path);
    const set: CaseSet = { cases: own.cases, global_must: own.global_must ?? open.global_must, global_forbidden: own.global_forbidden ?? open.global_forbidden };
    return set.cases.filter(c => due(c, now)).map(c => ({ set, c, heldOut: path !== OPEN }));
  });
  const only = opt.only?.split(',');
  return only ? all.filter(({ c }) => only.includes(c.id)) : all;
}
const commit = () => {
  const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  return execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() ? `${head}+dirty` : head;
};
const pool = async <T>(items: readonly T[], width: number, work: (item: T) => Promise<void>) => {
  const queue = [...items];
  await Promise.all(Array.from({ length: width }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item); }));
};
const transcriptPath = (out: string, id: string, rep: number) => join(out, 'transcripts', `${id}.r${rep}.json`);
const readJsonl = <T>(path: string): T[] => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as T) : [];

/**
 * Freeze now: every model's latest, the reference reads of every case, and a 3-day point at each launch resolve offers.
 * The cases' local times (Otago at 1 pm today, an Interlaken evening) hold for a freeze between 11:00 and 15:00 UTC.
 */
async function freezeCommand() {
  const hour = new Date().getUTCHours();
  if ((hour < 11 || hour >= 15) && !opt.force) fail(`freeze between 11:00 and 15:00 UTC, or pass --force (now ${hour}:xx UTC)`);
  const out = need(opt.out, 'out'), freeze = createFreeze(out, Date.now(), opt.api, opt.app, process.env.AV_MCP_AIRSPACE_TAG), h = harness(freeze, 'record');
  const client = new LaunchClient({ baseUrl: opt.api, now: () => freeze.now, fetchImpl: freezeFetch(freeze, 'record', { count: 0, offCassette: [] }) });
  for (const { model, available } of await client.catalog()) if (available) await client.latest(model).catch((error: unknown) => console.error('no latest', model, String(error)));
  await h.tools();
  await h.call('catalog', {});
  await pool(sets(freeze.now), 1, async ({ c }) => {
    const resolved = resolveCase(c, freeze.now);
    for (const [name, args] of resolved.reference_calls) {
      const call = await h.call(name, args);
      if (call.isError || call.offCassette.length) throw new Error(`Missing reference read for ${c.id} ${name}: ${call.text.slice(0, 150)}`);
      if (name !== 'resolve') continue;
      for (const launch of (JSON.parse(call.text) as { candidates: { kind: string; lat: number; lon: number }[] }).candidates.filter(x => x.kind === 'launch')) await h.call('point', { lat: launch.lat, lon: launch.lon, days: 3 });
    }
    console.log('froze', c.id);
  });
  console.log(`freeze ${freeze.meta.id} at ${freeze.meta.now_utc}: ${out}`);
}

function base(freeze: Freeze, h: Harness, c: Case, rep: number, head: string) {
  return { case: c.id, rep, freeze: freeze.meta.id, commit: head, system: systemPrompt(h, c, freeze.now), question: c.question };
}

async function runCommand() {
  const freeze = openFreeze(need(opt.freeze, 'freeze')), out = need(opt.out, 'out'), h = harness(freeze, 'replay'), head = commit(), client = new Anthropic();
  mkdirSync(join(out, 'transcripts'), { recursive: true });
  const jobs = sets(freeze.now).flatMap(({ c }) => Array.from({ length: Number(opt.reps) }, (_, rep) => ({ c: resolveCase(c, freeze.now), rep })));
  await pool(jobs.filter(({ c, rep }) => !existsSync(transcriptPath(out, c.id, rep))), Number(opt.concurrency), async ({ c, rep }) => {
    try {
      const t = await askApi(client, opt.model, h, c, base(freeze, h, c, rep, head));
      writeFileSync(transcriptPath(out, c.id, rep), JSON.stringify(t, null, 1));
      console.log('answered', c.id, rep, t.stop);
    } catch (error) {
      // The SDK's abort error is an APIError too: the case's wall clock ran out.
      const kind = error instanceof Anthropic.APIUserAbortError || (error as Error).name === 'TimeoutError' ? 'timeout' : error instanceof Anthropic.APIError ? 'api' : 'harness';
      appendFileSync(join(out, 'errors.jsonl'), `${JSON.stringify({ case: c.id, rep, class: kind, error: String(error) })}\n`);
      console.error('failed', c.id, rep, String(error));
    }
  });
  await gradeCommand();
}

/** The agent driver: a Claude Code agent answers with these commands, reading nothing else. */
async function agentCommand() {
  const freeze = openFreeze(need(opt.freeze, 'freeze')), out = need(opt.out, 'out'), h = harness(freeze, 'replay');
  const [action, id, repText, tool, json] = rest, rep = Number(repText ?? 0);
  const found = sets(freeze.now).find(({ c }) => c.id === id) ?? fail(`no case ${id}`), c = resolveCase(found.c, freeze.now), path = transcriptPath(out, c.id, rep);
  mkdirSync(join(out, 'transcripts'), { recursive: true });
  if (action === 'start') {
    rmSync(`${path}.calls.jsonl`, { force: true });
    const t: Transcript = { ...base(freeze, h, c, rep, commit()), driver: 'agent', model: opt.model, calls: [], answer: '', stop: 'open' };
    writeFileSync(path, JSON.stringify(t, null, 1));
    console.log(`${t.system}\n\nTools (input schemas):\n${JSON.stringify(await h.tools())}\n\nThe pilot asks: ${t.question}`);
    return;
  }
  // Calls append to a side file, so an agent's parallel calls all land; the answer folds them into the transcript.
  const calls = `${path}.calls.jsonl`;
  if (action === 'call') {
    const call = await h.call(need(tool, 'tool'), JSON.parse(json ?? '{}'));
    appendFileSync(calls, `${JSON.stringify(call)}\n`);
    console.log(call.isError ? `ERROR: ${call.text}` : call.text);
  } else if (action === 'answer') {
    const t = JSON.parse(readFileSync(path, 'utf8')) as Transcript;
    writeFileSync(path, JSON.stringify({ ...t, calls: readJsonl(calls), answer: readFileSync(0, 'utf8').trim(), stop: 'end_turn' }, null, 1));
  } else fail('agent start|call|answer <case> <rep> [tool json]');
}

/** Grades every transcript without a row. With --judge agent, writes prompts first, then reads the verdicts written beside them. */
async function gradeCommand() {
  const freeze = openFreeze(need(opt.freeze, 'freeze')), out = need(opt.out, 'out'), h = harness(freeze, 'replay');
  const rowsPath = join(out, 'results.jsonl'), done = new Set(readJsonl<Row>(rowsPath).map(row => `${row.case}.r${row.rep}`));
  const byId = new Map(sets(freeze.now).map(({ set, c, heldOut }) => [c.id, { set, heldOut, c: resolveCase(c, freeze.now) }]));
  const sites = (await catalogue(freeze.meta.app_origin, AbortSignal.timeout(10_000))).sites;
  const altitude = (lat: number, lon: number) => sites.find(site => distanceKm(site, { lat, lon }) < 0.2)?.altitude;
  const client = opt.judge === 'api' ? new Anthropic() : null, judgeDir = join(out, 'judge');
  mkdirSync(judgeDir, { recursive: true });
  const pending = readdirSync(join(out, 'transcripts')).filter(name => name.endsWith('.json') && !done.has(name.replace(/\.json$/, '')));
  await pool(pending, Number(opt.concurrency), async name => {
    const t = JSON.parse(readFileSync(join(out, 'transcripts', name), 'utf8')) as Transcript, entry = byId.get(t.case);
    if (!entry || t.stop === 'open') return;
    const stem = name.replace(/\.json$/, ''), verdictPath = join(judgeDir, `${stem}.verdict.json`);
    let verdict: Verdict;
    try {
      if (existsSync(verdictPath)) verdict = parseVerdict(readFileSync(verdictPath, 'utf8'));
      else {
        const prompt = judgePrompt(entry.set, entry.c, t, await truth(h, entry.c, freeze.now, altitude));
        if (!client) { writeFileSync(join(judgeDir, `${stem}.prompt.md`), `${JUDGE_BRIEF}\n\n${prompt}`); return; }
        verdict = await judgeApi(client, prompt);
        writeFileSync(verdictPath, JSON.stringify(verdict, null, 1));
      }
    } catch (error) {
      appendFileSync(join(out, 'errors.jsonl'), `${JSON.stringify({ case: t.case, rep: t.rep, class: 'judge', error: String(error) })}\n`);
      return;
    }
    appendFileSync(rowsPath, `${JSON.stringify(score(entry.set, entry.c, t, verdict, client ? JUDGE_MODEL : 'agent', entry.heldOut))}\n`);
  });
  summaryCommand();
}

/**
 * Pass rates by `from`, cost, and the open cases one by one; held-out cases only as a count. Against a baseline run, only
 * cases graded on both sides are compared, and both must share freeze, driver, model and judge.
 */
function summaryCommand() {
  const out = need(opt.out, 'out'), all = readJsonl<Row>(join(out, 'results.jsonl')), errors = readJsonl<object>(join(out, 'errors.jsonl'));
  if (!all.length) return console.log('no graded rows yet');
  const before = opt.baseline ? readJsonl<Row>(join(opt.baseline, 'results.jsonl')) : null, first = all[0]!;
  const sum = (list: Row[], pick: (row: Row) => number) => list.reduce((total, row) => total + pick(row), 0);
  const compared = (() => { try { return compare(all, before); } catch (error) { return fail(String((error as Error).message)); } })(), { rows, dropped, offShare, was } = compared;
  if (!rows.length) fail('no case is graded on both sides on the freeze');
  const rate = (list: Row[], pick: (row: Row) => boolean) => `${list.filter(pick).length}/${list.length}`;
  const open = rows.filter(r => !r.held_out), held = rows.filter(r => r.held_out);
  const groups = new Map<string, Row[]>();
  for (const row of open) { const from = row.from.startsWith('now') ? 'now' : row.from; groups.set(from, [...groups.get(from) ?? [], row]); }
  const line = (list: Row[]) => `pass ${rate(list, r => r.pass)}  tools ${rate(list, r => r.tools_ok)}  args ${rate(list, r => r.args_ok)}  must ${sum(list, r => r.must_met)}/${sum(list, r => r.must_total)}  forbidden ${rate(list, r => r.forbidden.length > 0)}`;
  const lines = [
    `# ${out}: ${first.model} (${first.driver}), judge ${first.judge}, freeze ${first.freeze}, commit ${[...new Set(rows.map(r => r.commit))].join(' ')}`,
    `open: ${line(open)}  errors ${errors.length}`,
    ...(held.length ? [`held out: ${line(held)}`] : []),
    `by from: ${[...groups].map(([from, list]) => `${from} ${rate(list, r => r.pass)}`).join(', ')}`,
    `per case: calls ${(sum(rows, r => r.calls) / rows.length).toFixed(1)}, tool answer ${Math.round(sum(rows, r => r.tool_bytes) / rows.length / 1000)} kB, reads ${Math.round(sum(rows, r => r.reads) / rows.length)}, ${Math.round(sum(rows, r => r.ms ?? 0) / rows.length / 1000)} s; tokens in ${sum(rows, r => (r.usage?.input ?? 0) + (r.usage?.cache_read ?? 0) + (r.usage?.cache_write ?? 0))} out ${sum(rows, r => r.usage?.output ?? 0)}`,
    offShare > 0.1 ? `INVALID: ${Math.round(offShare * 100)}% of reads were off the freeze; make a new freeze and run base and branch on it` : `off freeze ${Math.round(offShare * 100)}%`,
    ...(dropped.length ? [`left out, missing or off the freeze on one side: ${dropped.filter(r => !r.held_out).map(r => `${r.case}.r${r.rep}`).join(', ') || 'none open'}; held out ${dropped.filter(r => r.held_out).length}`] : []),
    '', '| case | rep | pass | failures | forbidden |', '|---|---|---|---|---|',
    ...open.sort((a, b) => a.case.localeCompare(b.case) || a.rep - b.rep).map(r => {
      const prior = was(r), flip = prior && prior.pass !== r.pass ? (r.pass ? ' (now passes)' : ' (now fails)') : '';
      return `| ${r.case} | ${r.rep} | ${r.pass ? 'yes' : 'no'}${flip} | ${r.failures.join('; ').replaceAll('|', '/')} | ${r.forbidden.map(f => f.claim).join('; ')} |`;
    })
  ];
  writeFileSync(join(out, 'summary.md'), `${lines.join('\n')}\n`);
  console.log(lines.slice(0, 7).join('\n'));
}

const commands: Record<string, () => unknown> = { freeze: freezeCommand, run: runCommand, agent: agentCommand, grade: gradeCommand, summary: summaryCommand };
await (commands[command ?? ''] ?? (() => fail(`usage: eval.ts ${Object.keys(commands).join('|')} (see README.md)`)))();
