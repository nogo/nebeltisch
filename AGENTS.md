# AGENTS.md

Nebeltisch is a self-hosted, shared map with fog of war for remote pen & paper sessions. One GM, about three players, tablets and desktops, a phone call for voice.

This file routes you. It does not restate the docs; read the one that owns your question.

## Where the truth lives

| Question | File |
|---|---|
| Why it exists, what is in and out of scope | [docs/project.md](docs/project.md) |
| Stack, module map, data model, design decisions | [docs/architecture.md](docs/architecture.md) |
| Design principles | [docs/design.md](docs/design.md) |
| How the interface behaves | [docs/interface.md](docs/interface.md) |
| Trust model, who may reach what | [docs/security.md](docs/security.md) |
| Code structure, naming, errors, tests, measuring | [CODING_STANDARDS.md](CODING_STANDARDS.md) |
| What is next | GitHub Issues, through the `issues` skill in `.claude/skills/` |

`docs/` holds what is true. Issues hold what is next. Do not write plans or status into `docs/`.

## Commands

```sh
bun install
bun run dev          # build the client, serve with hot reload on 0.0.0.0:3000
bun run test         # typecheck + bun test, 120 s limit — must pass before a change is done
bun run mutate <file> --tests <path>
bun scripts/accounts.ts list|assign|reset   # account admin from the shell
```

Data lives in `./data` (git-ignored). `public/dist/` is build output.

## Rules that break the product if ignored

Each one is argued in full in the file it links to. Read it before you change anything near it.

- **Only the presented page reaches the players.** The server enforces it, not the UI. — architecture.md
- **Record adjudications, never compute them.** Numbers may be transmitted, never accumulated. No hit, miss, total or order. — project.md, Scope
- **The map test.** A feature that belongs to the rules of a game is out. A feature that belongs to the map is a candidate. — project.md
- **No modes**, and no second kind of page. Both were tried and rejected. — design.md, principles 3 and 6
- **Touch is primary.** Targets have a screen-space floor. — design.md, principle 7
- **The server is authoritative.** Client optimism is feedback, never truth. — architecture.md, principles 1–2
- **Every wire message is in the union** in `src/ws/messages.ts`. The client imports its types; it never restates a payload. — CODING_STANDARDS.md
- **No runtime dependencies.** Adding one is a decision for architecture.md.
- **Bound anything that grows**, and never trust a client array to be small. — architecture.md, principles 8–9

## Working here

- Smallest change that fully solves the problem. A bug fix comes with a test that failed before it.
- Tests run against real SQLite and real servers. No database mocks.
- Commit subjects are `area: imperative summary` (`fog: …`, `gm: …`, `images: …`). No `feat:`/`fix:`.
- If a decision in architecture.md changes, edit it in place. Do not leave two answers.
