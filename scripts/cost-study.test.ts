import { expect, it } from 'vitest';

type Outcome = 'published' | 'failed' | 'unpublished';
interface Run {
  id: string;
  cycle: number;
  cents: number;
  attempts: Outcome[];
  shares?: number[];
}

const days = () => Array.from({ length: 28 }, (_, i) => ({ day: i + 1, estimated: false }));
const month = () => ({
  domains: {
    nova: [
      { id: 'a', cycle: 1, cents: 101, attempts: ['failed', 'published'], shares: [50, 50] },
      { id: 'b', cycle: 1, cents: 50, attempts: ['published'] },
      { id: 'c', cycle: 2, cents: 52, attempts: ['published'] }
    ] as Run[],
    alps: [{ id: 'd', cycle: 1, cents: 200, attempts: ['failed', 'published'] }] as Run[],
    caucasus: [{ id: 'e', cycle: 1, cents: 100, attempts: ['failed', 'unpublished'], shares: [60, 40] }] as Run[]
  },
  aws: {
    days: days(), currency: 'USD', usage: 1000, total: 1030,
    lines: { ci: 200, cache: 197, unmatched: 100 }, credit: -30, refund: -20, tax: 80
  },
  cloudflare: {
    days: days(), currency: 'USD', usage: 250, total: 260,
    lines: { workers: 150, r2: 100, unmatched: 0 }, credit: 0, refund: 0, tax: 10
  },
  fixed: { domain: 50, runsOn: 0 } as Record<string, number>
});

function usage(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0 || !Number.isSafeInteger(100 * cents)) throw Error('invalid usage');
  return cents;
}

// Give spare cents to the largest remainders, breaking ties in attempt order.
function allocate(cents: number, shares: number[]) {
  if (shares.some(p => !Number.isInteger(p) || p < 0) || shares.reduce((a, b) => a + b, 0) !== 100) throw Error('invalid shares');
  const parts = shares.map(p => cents * p);
  const amounts = parts.map(p => Math.floor(p / 100));
  const order = parts.map((_, i) => i).sort((a, b) => parts[b]! % 100 - parts[a]! % 100);
  const spare = cents - amounts.reduce((a, b) => a + b, 0);
  for (const index of order.slice(0, spare)) amounts[index]!++;
  return amounts;
}

function compute(runs: Run[], seen: Set<string>) {
  const cycles = new Set<number>();
  const amounts = { published: 0, failed: 0, unpublished: 0, unknown: 0 };
  let complete = true;
  for (const { id, cycle, cents, attempts, shares } of runs) {
    if (seen.has(id)) throw Error('duplicate run');
    seen.add(id);
    usage(cents);
    if (!attempts.length) complete = false;
    if (attempts.includes('published')) cycles.add(cycle);
    if (shares) {
      if (shares.length !== attempts.length) throw Error('invalid shares');
      allocate(cents, shares).forEach((amount, i) => amounts[attempts[i]!] += amount);
    } else {
      const outcome = new Set(attempts).size === 1 ? attempts[0]! : 'unknown';
      amounts[outcome] += cents;
    }
  }
  const cents = Object.values(amounts).reduce((a, b) => a + b, 0);
  return { ...amounts, cents, cycles: complete ? cycles.size : null, perCycle: complete && cycles.size ? Math.round(cents / cycles.size) : null };
}

type Month = ReturnType<typeof month>;

function reconcile(bill: Month['aws'] | Month['cloudflare'], computeCents = 0) {
  if (bill.currency !== 'USD') throw Error('invalid currency');
  const closed = new Set(bill.days.filter(d => !d.estimated).map(d => d.day));
  if (bill.days.length !== 28 || days().some(d => !closed.has(d.day))) throw Error('incomplete February');
  const gross = Object.values(bill.lines).reduce((sum, cents) => sum + usage(cents), computeCents);
  const { credit, refund, tax } = bill;
  if (![credit, refund, tax].every(Number.isSafeInteger) || credit > 0 || refund > 0 || tax < 0) throw Error('invalid adjustment');
  const pretax = gross + credit + refund;
  if (gross !== bill.usage || pretax + tax !== bill.total) throw Error('unreconciled bill');
  return { gross, credit, refund, tax, pretax, warn: bill.lines.unmatched * 10 > gross };
}

function replay({ domains, aws, cloudflare, fixed }: Month) {
  const seen = new Set<string>();
  const costs = Object.fromEntries(Object.entries(domains).map(([key, runs]) => [key, compute(runs, seen)] as const));
  const a = reconcile(aws, Object.values(costs).reduce((sum, d) => sum + d.cents, 0));
  const c = reconcile(cloudflare);
  let pretax = a.pretax + c.pretax;
  for (const [item, cents] of Object.entries(fixed)) {
    if (Object.hasOwn(costs, item) || Object.hasOwn(aws.lines, item) || Object.hasOwn(cloudflare.lines, item)) throw Error('double billing');
    pretax += usage(cents);
  }
  return { costs, aws: a, cloudflare: c, pretax, total: pretax + a.tax + c.tax };
}

it('reconciles February 2026, counting every attempt and each published domain cycle once', () => {
  expect(replay(month())).toEqual({
    costs: {
      nova: { published: 152, failed: 51, unpublished: 0, unknown: 0, cents: 203, cycles: 2, perCycle: 102 },
      alps: { published: 0, failed: 0, unpublished: 0, unknown: 200, cents: 200, cycles: 1, perCycle: 200 },
      caucasus: { published: 0, failed: 60, unpublished: 40, unknown: 0, cents: 100, cycles: 0, perCycle: null }
    },
    aws: { gross: 1000, credit: -30, refund: -20, tax: 80, pretax: 950, warn: false },
    cloudflare: { gross: 250, credit: 0, refund: 0, tax: 10, pretax: 250, warn: false },
    pretax: 1250, total: 1340
  });
  expect(allocate(7, [20, 30, 50])).toEqual([1, 2, 4]);
  expect(allocate(101, [50, 50])).toEqual([51, 50]);
});

it('keeps missing attempt evidence distinct from zero published cycles', () => {
  const m = month();
  m.domains.alps[0]!.attempts = [];
  expect(replay(m).costs.alps).toMatchObject({ unknown: 200, cycles: null, perCycle: null });
});

it('warns strictly above 10% of gross usage and accepts a zero-use month', () => {
  const m = month();
  m.aws.lines.unmatched++;
  m.aws.lines.cache--;
  expect(replay(m).aws.warn).toBe(true);
  const empty = { ...m.cloudflare, lines: { workers: 0, r2: 0, unmatched: 0 }, usage: 0, tax: 0, total: 0 };
  expect(reconcile(empty)).toMatchObject({ gross: 0, warn: false });
});

it.each<[string, (m: Month) => void]>([
  ['unreconciled bill', m => m.aws.usage++],
  ['unreconciled bill', m => m.cloudflare.total--],
  ['invalid currency', m => m.cloudflare.currency = 'EUR'],
  ['incomplete February', m => m.aws.days.pop()],
  ['incomplete February', m => m.aws.days[0]!.estimated = true],
  ['incomplete February', m => m.cloudflare.days[0]!.day = 2],
  ['invalid usage', m => m.aws.lines.ci = -1],
  ['invalid adjustment', m => m.aws.credit = 30],
  ['invalid adjustment', m => m.aws.tax = 0.1],
  ['invalid shares', m => m.domains.nova[0]!.shares = [60, 50]],
  ['invalid shares', m => m.domains.nova[0]!.shares = [-1, 101]],
  ['invalid shares', m => m.domains.nova[0]!.shares = [100]],
  ['duplicate run', m => m.domains.alps.push(m.domains.nova[0]!)],
  ['double billing', m => m.fixed.nova = 203],
  ['double billing', m => m.fixed.workers = 150]
])('rejects %s', (error, corrupt) => {
  const m = month();
  corrupt(m);
  expect(() => replay(m)).toThrow(error);
});
