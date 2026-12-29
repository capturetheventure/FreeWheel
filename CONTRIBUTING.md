# Contributing

Thank you for looking. FreeWheel is small and early, so the most useful thing right now
may be a [report from your trainer](https://github.com/capturetheventure/FreeWheel/issues/new/choose),
also when everything worked. For a larger change, open an issue first, so that nobody works
for nothing.

## Set-up

[uv](https://docs.astral.sh/uv/) and [Node](https://nodejs.org) 22.12 or newer.

```bash
uv sync --extra dev
npm --prefix web install
uv run pre-commit install
```

You need no trainer. In two terminals:

```bash
uv run freewheel-bridge --simulate
```

```bash
npm --prefix web run dev
```

Then open <http://localhost:5173/>, or <http://localhost:5173/?mock=1> to do without the
bridge. [bridge/README.md](bridge/README.md) and [web/README.md](web/README.md) explain how
the two sides are built and where to plug something in.

## Checks

These run for every pull request, on Linux, Windows and macOS:

```bash
uv run ruff check
uv run ruff format --check
uv run pytest
npm --prefix web run typecheck
npm --prefix web test
npm --prefix web run build
```

If the web tests run into their time limit on a busy computer:
`npm --prefix web test -- --testTimeout=30000`. The tests of the sound need an installed
Chrome and are skipped without one.

A change of behaviour comes with a test. Anything that depends on Bluetooth is tested
against the stand-ins in `tests/fake_*.py`. If you have also tried it on a real device, say
on which one.

## The protocol

Bridge and page talk in the messages of [docs/MESSAGE_PROTOCOL.md](docs/MESSAGE_PROTOCOL.md).
A change to one goes through three places, in the same pull request:

1. [docs/MESSAGE_PROTOCOL.md](docs/MESSAGE_PROTOCOL.md), which defines it;
2. [bridge/messages.py](bridge/messages.py), which validates what arrives;
3. [web/src/net/protocol.ts](web/src/net/protocol.ts), the only file of the page that knows
   the format.

Changes are additive: a new optional field, or a new message. Renaming, removing or
changing the type of a field raises that message's `v`. The document has
[the rules](docs/MESSAGE_PROTOCOL.md#versioning-rules).

## Style

- Python is formatted by ruff. TypeScript follows the code around it.
- Comments say why, not what.
- Text on screen and in documents is plain and short, and says what isn't tried.
- **Pictures, models, sounds and fonts:** the world, the rider and the sound are made in
  code, and nothing is copied from elsewhere but the outline of a road sign's kangaroo. Please
  keep it that way. A new package in the
  page's `dependencies` needs a permissive licence and an entry in
  [THIRD_PARTY_NOTICES.txt](web/public/THIRD_PARTY_NOTICES.txt).

## Commits

One change per commit. The subject starts with the part it touches, in lower case, and then
says what is different now, without a full stop:

```
camera: a drag ends when the pointer comes back without its button
bridge, web: auto-pause and trainer difficulty belong to the rider
docs: where a landscape's plants come from
```

If the reason isn't obvious, it goes into the body. Something a rider would notice also gets
a line in [CHANGELOG.md](CHANGELOG.md), under *Unreleased*.

By contributing you agree that your work is published under the project's
[MIT licence](LICENSE). Be kind to each other; the maintainer may remove what isn't.
