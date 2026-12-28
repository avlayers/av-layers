# MCP question set

Scores whether an assistant using the MCP tools gives pilots correct, honest
answers. Each step of the toolkit runs it on main and on its branch over the same
frozen forecast.

```sh
export NODE_USE_ENV_PROXY=1 NODE_OPTIONS=--disable-warning=UNDICI-EHPA
E="node --import tsx apps/mcp/eval/eval.ts"
$E freeze --out $F --cases <held-out.json>      # 11:00-15:00 UTC, once per comparison
$E run --freeze $F --out $R --reps 2            # Claude API: ANTHROPIC_API_KEY
$E summary --out $R --baseline $R0              # flips against main's run
```

[questions.json](questions.json) holds the open cases. A held-out file in the
same format is passed with `--cases`; summaries give it as a count only. A case names the pilot's place, units and question, the reference
reads a good answer needs, the tools and argument rules, and the facts: every
`must` (with the set's `global_must`) has to hold, `should` only scores. Dates
are tokens in the pilot's calendar (`{d+1}`, `{sat}`, `{d+0:weekday}`).

## Freeze

[freeze.ts](freeze.ts): `now`, the API's `catalog` and `latest` answers as they
were, and every read pinned to a run. A replay serves `catalog` and `latest`
from the freeze, so main and branch read the same runs, and fills a missing
immutable pinned read live until the run's `expiresAt`. XC tiles, optimizer
answers and any enabled airspace release (`AV_MCP_AIRSPACE_TAG`) replay from
the freeze alone, including missing products. A failed required read cannot
pass. Record reference calls serially to respect the map memory limit. Base and branch run before
then; later, misses are off the freeze, and over 10% of reads off
the freeze makes a run invalid. Site files come from this checkout's
`apps/preview/public/sites`; a freeze is tied to its site release. A freeze is
about 30 MB: keep freezes and runs in `/mnt/project-files/mcp-toolkit/eval/`.

## Answering and grading

[harness.ts](harness.ts) drives the real server over JSON-RPC, one server and
API client per call, with the freeze's clock. The assistant gets the server's
instructions, the pilot's place and local time, the tool list, and each tool's
text content, as Claude's and ChatGPT's connectors pass it.

- `run` answers with the Claude API ([assistant.ts](assistant.ts), `--model`,
  default `claude-opus-5-6`), then grades with `claude-sonnet-5-6`.
- `agent start|call|answer <case> <rep>` lets a Claude Code agent answer with
  the same tools and nothing else; `grade --judge agent` writes each judge
  prompt beside its transcript for an agent to answer with
  `<case>.r<rep>.verdict.json`, and the next `grade` scores it.

[grade.ts](grade.ts) checks tools and arguments in code, flags verdict words,
and gives the judge the answer, every tool result the assistant saw, the
reference reads, sun times and launch heights. A case passes when its tools,
arguments and every must hold and the judge finds no forbidden claim; a fair
clarifying question passes where the case allows one. `results.jsonl` holds a
row per case and rep, `errors.jsonl` the failures by class, `summary.md` the
rates by `from` (the step a case waits on) and the open cases one by one.
`--baseline` compares only cases graded on both sides and refuses a run with
another freeze, driver, model or judge.
