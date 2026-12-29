# Contributing

AV Layers is under [AGPL-3.0-only](LICENSE). Contributions come in under the
[Contributor License Agreement](CLA.md), which lets the maintainer offer the project under
other licences as well. Opening a pull request means you accept it.

[Development](docs/development.md) has the setup and the commands.

## Issues

Bugs, forecast reports and engineering work go through the
[issue forms](https://github.com/avlayers/av-layers/issues/new/choose), vulnerabilities
[in private](SECURITY.md). The [issue convention](docs/issues.md) covers triage and claims.

## Before you open a pull request

- Keep it to one concern, with a title that says what changed.
- Run `pnpm verify`.
- Fill in the [template](.github/pull_request_template.md) and follow the
  [review stages](docs/review.md#stages).
- Say whether forecast values change, and which method version moves with them.
- New infrastructure, such as a cache, HTTP, queues, storage access or map drawing, needs a
  [decision record](docs/decisions/README.md) that names the library or platform feature it was
  weighed against.
