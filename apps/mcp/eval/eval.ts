/**
 * The MCP question set: freeze a moment, answer each case with the real tools over it, grade the answers.
 * Commands and layout: README.md beside this file.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { catalogue } from '../src/resolve.ts';
import { distanceKm } from '../src/launches.ts';
import { askApi, systemPrompt, type Transcript } from './assistant.ts';
import { loadCases, resolveCase, type Case, type CaseSet } from './cases.ts';
import { createFreeze, openFreeze, type Freeze } from './freeze.ts';
import { JUDGE_BRIEF, judgeApi, judgePrompt, parseVerdict, score, truth, type Row, type Verdict } from './grade.ts';
import { harness, type Harness } from './harness.ts';

const OPEN = new URL('questions.json', import.meta.url).pathname;
const { positionals, values: opt } = parseArgs({ allowPositionals: true, options: {
  freeze: { type: 'string' }, out: { type: 'string' }, cases: { type: 'string', multiple: true }, model: { type: 'string', default: 'claude-opus-5-6' },
  reps: { type: 'string', default: '1' }, only: { type: 'string' }, judge: { type: 'string', default: 'api' }, baseline: { type: 'string' },
  api: { type: 'string', default: 'https://windy-av-api-production.jdorrance.workers.dev' }, app: { type: 'string', default: 'https://www.windmark.app' }, concurrency: { type: 'string', default: '4' }
} });
const [command, ...rest] = positionals;
const need = (value: string | undefined, name: string) => value ?? fail(`--${name} is required`);
function fail(message: string): never { console.error(message); process.exit(2); }

/** Every case file asked for, open set first; ids are unique across them. */
function sets(): { set: CaseSet; c: Case }[] {
  const all = [OPEN, ...(opt.cases ?? [])].map(loadCases).flatMap(set => set.cases.map(c => ({ set, c })));
  const only = opt.only?.split(',');
  return only ? all.filter(({ c }) => only.includes(c.id)) : all;
}
const commit = () => {
  const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  return execFileSync('git', ['status', '--porcelain', '--', '.'], { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname }).trim() ? `${head}+dirty` : head;
};
const pool = async <T>(items: readonly T[], width: number, work: (item: T) => Promise<void>) => {
  const queue = [...items];
  await Promise.all(Array.from({ length: width }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item); }));
};
const transcriptPath = (out: string, id: string, rep: number) => join(out, 'transcripts', `${id}.r${rep}.json`);
const readJsonl = <T>(path: string): T[] => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as T) : [];

/** Freeze now: the reference reads of every case, and a 3-day point at each launch resolve offers, so the usual paths are cached. */
async function freezeCommand() {
  const out = need(opt.out, 'out'), freeze = createFreeze(out, Date.now(), opt.api, opt.app), h = harness(freeze, 'record');
  await h.tools();
  await h.call('catalog', {});
  await pool(sets(), Number(opt.concurrency), async ({ c }) => {
    const resolved = resolveCase(c, freeze.now);
    for (const [name, args] of resolved.reference_calls) {
      const call = await h.call(name, args);
      if (name !== 'resolve' || call.isError) continue;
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
  const jobs = sets().flatMap(({ c }) => Array.from({ length: Number(opt.reps) }, (_, rep) => ({ c: resolveCase(c, freeze.now), rep })));
  await pool(jobs.filter(({ c, rep }) => !existsSync(transcriptPath(out, c.id, rep))), Number(opt.concurrency), async ({ c, rep }) => {
    try {
      const t = await askApi(client, opt.model, h, c, base(freeze, h, c, rep, head));
      writeFileSync(transcriptPath(out, c.id, rep), JSON.stringify(t, null, 1));
      console.log('answered', c.id, rep, t.stop);
    } catch (error) {
      appendFileSync(join(out, 'errors.jsonl'), `${JSON.stringify({ case: c.id, rep, class: error instanceof Anthropic.APIError ? 'api' : (error as Error).name === 'TimeoutError' ? 'timeout' : 'harness', error: String(error) })}\n`);
      console.error('failed', c.id, rep, String(error));
    }
  });
  await gradeCommand();
}

/** The agent driver: a Claude Code agent answers with these commands, reading nothing else. */
async function agentCommand() {
  const freeze = openFreeze(need(opt.freeze, 'freeze')), out = need(opt.out, 'out'), h = harness(freeze, 'replay');
  const [action, id, repText, tool, json] = rest, rep = Number(repText ?? 0);
  const found = sets().find(({ c }) => c.id === id) ?? fail(`no case ${id}`), c = resolveCase(found.c, freeze.now), path = transcriptPath(out, c.id, rep);
  mkdirSync(join(out, 'transcripts'), { recursive: true });
  if (action === 'start') {
    const t: Transcript = { ...base(freeze, h, c, rep, commit()), driver: 'agent', model: opt.model, calls: [], answer: '', stop: 'open' };
    writeFileSync(path, JSON.stringify(t, null, 1));
    console.log(`${t.system}\n\nTools (input schemas):\n${JSON.stringify(await h.tools())}\n\nThe pilot asks: ${t.question}`);
    return;
  }
  const t = JSON.parse(readFileSync(path, 'utf8')) as Transcript;
  if (action === 'call') {
    const call = await h.call(need(tool, 'tool'), JSON.parse(json ?? '{}'));
    t.calls.push(call);
    console.log(call.isError ? `ERROR: ${call.text}` : call.text);
  } else if (action === 'answer') {
    t.answer = readFileSync(0, 'utf8').trim();
    t.stop = 'end_turn';
  } else fail('agent start|call|answer <case> <rep> [tool json]');
  writeFileSync(path, JSON.stringify(t, null, 1));
}

/** Grades every transcript without a row. With --judge agent, writes prompts first, then reads the verdicts written beside them. */
async function gradeCommand() {
  const freeze = openFreeze(need(opt.freeze, 'freeze')), out = need(opt.out, 'out'), h = harness(freeze, 'replay');
  const rowsPath = join(out, 'results.jsonl'), done = new Set(readJsonl<Row>(rowsPath).map(row => `${row.case}.r${row.rep}`));
  const byId = new Map(sets().map(({ set, c }) => [c.id, { set, c: resolveCase(c, freeze.now) }]));
  const sites = (await catalogue(freeze.meta.app_origin, AbortSignal.timeout(10_000))).sites;
  const altitude = (lat: number, lon: number) => sites.find(site => distanceKm(site, { lat, lon }) < 0.2)?.altitude;
  const client = opt.judge === 'api' ? new Anthropic() : null, judgeDir = join(out, 'judge');
  mkdirSync(judgeDir, { recursive: true });
  const pending = readdirSync(join(out, 'transcripts')).filter(name => !done.has(name.replace(/\.json$/, '')));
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
    appendFileSync(rowsPath, `${JSON.stringify(score(entry.c, t, verdict))}\n`);
  });
  summaryCommand();
}

/** Pass rates by `from`, per-case outcomes, flips against a baseline run, and cost. */
function summaryCommand() {
  const out = need(opt.out, 'out'), rows = readJsonl<Row>(join(out, 'results.jsonl')), errors = readJsonl<object>(join(out, 'errors.jsonl'));
  if (!rows.length) return console.log('no graded rows yet');
  const rate = (list: Row[], pick: (row: Row) => boolean) => `${list.filter(pick).length}/${list.length}`;
  const offShare = rows.reduce((s, r) => s + r.off_cassette, 0) / Math.max(1, rows.reduce((s, r) => s + r.reads, 0));
  const baseline = opt.baseline ? new Map(readJsonl<Row>(join(opt.baseline, 'results.jsonl')).map(row => [`${row.case}.r${row.rep}`, row])) : null;
  const groups = new Map<string, Row[]>();
  for (const row of rows) { const from = row.from.startsWith('now') ? 'now' : row.from; groups.set(from, [...groups.get(from) ?? [], row]); }
  const lines = [
    `# ${out}: ${rows[0]!.model} (${rows[0]!.driver}), judge ${rows[0]!.judge}, freeze ${rows[0]!.freeze}, commit ${[...new Set(rows.map(r => r.commit))].join(' ')}`,
    `pass ${rate(rows, r => r.pass)}  tools ${rate(rows, r => r.tools_ok)}  args ${rate(rows, r => r.args_ok)}  must ${rows.reduce((s, r) => s + r.must_met, 0)}/${rows.reduce((s, r) => s + r.must_total, 0)}  forbidden ${rate(rows, r => r.forbidden.length > 0)}  errors ${errors.length}`,
    `by from: ${[...groups].map(([from, list]) => `${from} ${rate(list, r => r.pass)}`).join(', ')}`,
    `per case: calls ${(rows.reduce((s, r) => s + r.calls, 0) / rows.length).toFixed(1)}, tool answer ${Math.round(rows.reduce((s, r) => s + r.tool_bytes, 0) / rows.length / 1000)} kB, reads ${Math.round(rows.reduce((s, r) => s + r.reads, 0) / rows.length)}, ${Math.round(rows.reduce((s, r) => s + (r.ms ?? 0), 0) / rows.length / 1000)} s; tokens in ${rows.reduce((s, r) => s + (r.usage?.input ?? 0) + (r.usage?.cache_read ?? 0) + (r.usage?.cache_write ?? 0), 0)} out ${rows.reduce((s, r) => s + (r.usage?.output ?? 0), 0)}`,
    offShare > 0.1 ? `INVALID: ${Math.round(offShare * 100)}% of reads were off the freeze; make a new freeze and run base and branch on it` : `off freeze ${Math.round(offShare * 100)}%`,
    '', '| case | rep | pass | failures | forbidden |', '|---|---|---|---|---|',
    ...rows.sort((a, b) => a.case.localeCompare(b.case) || a.rep - b.rep).map(r => {
      const before = baseline?.get(`${r.case}.r${r.rep}`), flip = before && before.pass !== r.pass ? (r.pass ? ' (now passes)' : ' (now fails)') : '';
      return `| ${r.case} | ${r.rep} | ${r.pass ? 'yes' : 'no'}${flip} | ${r.failures.join('; ').replaceAll('|', '/')} | ${r.forbidden.map(f => f.claim).join('; ')} |`;
    })
  ];
  writeFileSync(join(out, 'summary.md'), `${lines.join('\n')}\n`);
  console.log(lines.slice(0, 5).join('\n'));
}

const commands: Record<string, () => unknown> = { freeze: freezeCommand, run: runCommand, agent: agentCommand, grade: gradeCommand, summary: summaryCommand };
await (commands[command ?? ''] ?? (() => fail(`usage: eval.ts ${Object.keys(commands).join('|')} (see README.md)`)))();
