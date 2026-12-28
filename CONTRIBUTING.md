# Contributing

AV Layers is licensed under [AGPL-3.0-only](LICENSE). Contributions are accepted
under the [Contributor License Agreement](CLA.md), which lets the maintainer
offer the project under other licences as well. Opening a pull request means you
accept it.

## Setup

Follow [development setup](docs/development.md#setup).

| You are working on | You need | Commands |
|---|---|---|
| Map, Windgram, client packages | Node, pnpm | `pnpm install`, `pnpm dev` |
| Redesigned app (v2) and its packages | the above | see [apps/web](apps/web/README.md); `pnpm verify:web` |
| API Worker | the above | `pnpm test:integration` runs local workerd |
| Batch builds, masks, terrain | the above plus `uv` (Python 3.12) | see [development](docs/development.md) |

## Issues

Use the [issue forms](https://github.com/avlayers/av-layers/issues/new/choose)
for bugs, forecast reports or engineering work. Follow the [issue convention](docs/issues.md)
for triage and claims. Report vulnerabilities [privately](SECURITY.md).

## Before you open a pull request

- Record intent, review depth, lenses and findings in the
  [PR template](.github/pull_request_template.md). Follow the [review stages](docs/review.md#stages).
- Run `pnpm verify` ([what it runs](docs/development.md#tests-and-builds)).
- Keep one concern per pull request and write a title that says what changed.
- Say whether the change alters forecast values and, if so, which method version
  it bumps (see [science](docs/science.md)).
- New infrastructure (caching, HTTP, queues, storage access, map drawing) needs a
  [decision record](docs/decisions/README.md) naming the library or platform feature it
  was weighed against.
