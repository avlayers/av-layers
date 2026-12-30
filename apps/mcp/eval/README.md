# MCP question set

Scores whether an assistant using the MCP tools gives pilots correct, honest
answers. Main and a branch answer the same questions from the same frozen forecast.

```sh
export NODE_USE_ENV_PROXY=1 NODE_OPTIONS=--disable-warning=UNDICI-EHPA
E="node --import tsx apps/mcp/eval/eval.ts"
$E freeze --out $F --cases <held-out.json>      # 11:00-15:00 UTC, once per comparison
$E run --freeze $F --out $R --reps 2            # Claude API: ANTHROPIC_API_KEY
$E summary --out $R --baseline $R0              # flips against main's run
```

A case gives the pilot's place, units and question, the tools and arguments a good
answer needs, and the facts: every `must` has to hold, `should` only scores. Dates
are tokens in the pilot's calendar, such as `{d+1}`, `{d-7}`, `{sat}` or `{d+0:weekday}`;
a case with `after` is left out until that day, so past-day cases wait for kept runs.
Pass held-out cases with `--cases`; summaries give them as a count only.

## Freeze

A freeze keeps the time, the API's answers about current runs, and every read of a
run. A replay fetches a missing read live while its run is kept, so answer with
main and the branch before the run's `expiresAt`. XC tiles, suggested tasks and
airspace come from the freeze alone. A run with over 10 % of its reads
off the freeze is invalid.

A freeze belongs to one site release and takes about 30 MB. Keep freezes and runs
in `/mnt/project-files/mcp-toolkit/eval/`.

## Answer and grade

The assistant gets what Claude's and ChatGPT's connectors pass it: the server's
instructions, the tools and each tool's text, with the pilot's place and local time.

- `run` answers and grades through the Claude API. `--model` picks the assistant.
- `agent start|call|answer <case> <rep>` lets a coding agent answer with the same
  tools and nothing else. `grade --judge agent` writes each judge prompt beside its
  transcript, the agent answers in `<case>.r<rep>.verdict.json`, and the next
  `grade` scores it.

A case passes when its tools, arguments and every `must` hold and the judge finds
no forbidden claim. A fair clarifying question passes where the case allows one.
`--baseline` compares only cases graded on both sides, and refuses a run with
another freeze, driver, model or judge.
