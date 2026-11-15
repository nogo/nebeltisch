# Nebeltisch — Architecture

> **Scope of this file:** stack, structure, data model, design decisions and the principles that govern new code.
> *Why the project exists* is in [project.md](project.md). *How the interface behaves* is in [design.md](design.md) and [interface.md](interface.md).
> When a decision here is reversed, edit the decision in place. State the new rule, and keep the old one only where it names a trap worth marking — not as a record that it changed. Do not leave two answers.

---

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Bun | Raw `Bun.serve()`, no HTTP framework |
| Database | `bun:sqlite` | WAL mode, foreign keys on |
| Realtime | Bun native WebSocket pub/sub | One topic per adventure: `adventure:${id}` |
| Frontend | Vanilla TypeScript + HTML5 Canvas | Bundled by `bun build --splitting` |
| Deployment | Docker | One container, one volume at `DATA_DIR` |

**Runtime dependencies: none.** `@types/bun` is the only entry in `package.json`, and it is a devDependency. Adding a runtime dependency is a decision that needs justifying against [Principles](#principles).

## Module map

Server — `src/`

| Path | Responsibility |
|---|---|
| `index.ts` | The composition root: builds `ServerDeps`, runs `Bun.serve()`, routes `/ws` to the upgrade handler and everything else to `routes.ts`, flushes fog on SIGINT/SIGTERM |
| `deps.ts` | `ServerDeps` — the database, uploads directory, fog registry, passkey challenge store and public origin, built once and passed down |
| `routes.ts` | HTTP routing by path segments, REST endpoints, the HTML pages, `/dist`, and each page's map file to whoever may see it |
| `images.ts` | Image dimensions from file headers (PNG/JPEG/WebP). Pure parsing plus a repair path; used by both `routes.ts` and `fog/` |
| `board.ts` | Where a page lands on the board when nobody has arranged it. Pure geometry; used by the upload route and the migration |
| `rules/` | Pure table rules with no I/O, which the client may import: `landing.ts` (where the party lands — arrival on the start point, return to a remembered walk), `audience.ts` (whether the players hear an edit), `declarations.ts` (who may attack whom, and who writes which half of a declaration) |
| `types.ts` | Shared domain types: `FogMask`, `FogStroke`, `Adventure`, `User`, `Passkey`, `ImageRecord`, `Token`, `WsData` |
| `auth/` | Accounts: `routes.ts` (sign-up, login, recovery under `/api/auth/`), `session.ts` (the cookie, the current user, the public origin and the cross-site check), `secrets.ts` (hashing, the recovery phrase), `webauthn.ts` (passkey verification on `crypto.subtle`), `challenges.ts` (passkey challenges between the two steps) |
| `db/database.ts` | Opens the database and applies the schema |
| `db/schema.ts` | DDL plus additive migrations |
| `db/adventures.ts`, `db/images.ts`, `db/tokens.ts`, `db/users.ts`, `db/passkeys.ts`, `db/sessions.ts` | Query functions, one file per table group |
| `fog/mask.ts` | Pure mask operations. No I/O, no database, no canvas |
| `fog/serialize.ts` | Mask binary format and persistence |
| `fog/session.ts` | Live fog state: mask cache, undo history, debounced saves, and their lifetime |
| `ws/handler.ts` | Connection lifecycle, message dispatch |
| `ws/messages.ts` | `ClientMessage` and `ServerMessage` unions — the wire contract |
| `ws/connections.ts` | In-memory registry of live sockets |

Client — `public/js/`

| Path | Responsibility |
|---|---|
| `home.ts` | The home page: log in or sign up while signed out; once signed in, the adventure dashboard at `/` and the account page at `/account` |
| `gm.ts`, `player.ts` | Entry points; own all UI state for their role |
| `board.ts` | The GM's board: page elements, live badge, selection, dragging. Board coordinates only |
| `canvas.ts` | Map, fog and brush-preview canvases; fog compositing and mask decoding |
| `viewport.ts` | Pan, zoom, and pointer gesture disambiguation. Bounded to its content for a player; unbounded for the GM's board |
| `tokens.ts` | A token layer; hit testing and dragging |
| `ping.ts` | Ping layer; owns its own animation loop |
| `veil.ts` | The waiting screen's fog. Bakes one seamless noise tile, then drifts it in layers; owns its loop and runs only while that screen is up |
| `anchored-menu.ts` | A menu hanging above a point in the transformed world. Owns the viewport opt-out and the counter-scale; the start marker's menu is its one caller today, and the token menu (#60) is the next |
| `api.ts` | REST client |
| `passkey.ts` | The browser half of a passkey ceremony: server options in, JSON-safe response out |
| `websocket.ts` | WebSocket client with reconnect and backoff; typed against the server's message unions |

`test/` mirrors `src/`.

## Data model

```
users ──< passkeys
users ──< sessions
users ──< adventure_gms >── adventures ──< removed_players
adventures ──< images ──< token_positions >── tokens
     └────────────────< tokens
              images ──< declarations >── tokens
```

| Table | Key columns | Notes |
|---|---|---|
| `users` | `name` (unique, case-insensitive), `password_hash` NULL, `recovery_hash` | A passkey-only account has no password hash. Every secret is a hash |
| `passkeys` | `id` (credential id), `user_id`, `public_key` (SPKI), `algorithm`, `sign_count` | A public key only: nothing here signs anyone in |
| `sessions` | `id_hash`, `user_id`, `expires_at` | SHA-256 of the cookie's id, so the table cannot be replayed |
| `adventures` | `player_link`, `active_image_id`, `token_size` | `active_image_id` is what players see. `gm_password` is dead: always empty, never read |
| `adventure_gms` | `(adventure_id, user_id)` PK | Who runs it. Every row is an equal GM. An adventure without one is given to the oldest account at startup and after each sign-up |
| `removed_players` | `(adventure_id, identity)` PK | Invite link plus name of a player the GM removed; that identity is told so and closed instead of getting a token again |
| `images` | `filename`, `width`, `height`, `fog_mask` BLOB, `sort_order`, `start_x`, `start_y`, `start_locked`, `board_x`, `board_y` | One fog mask per map. `start_*` null means "never moved"; the map centre is the fallback and every map therefore has a start point. `start_locked` freezes it against a stray drag. `board_*` is layout on the GM's board and means nothing else — no order, no adjacency, no geography |
| `tokens` | `token_type`, `player_link`, `image_id`, `x`, `y` | See token rules below |
| `token_positions` | `(token_id, image_id)` PK, `x`, `y` | Where each token last stood on each map |
| `declarations` | `image_id`, `source_id` NULL, `target_id`, `state`, `damage` | One thing somebody said out loud. All three foreign keys cascade, which is the whole of "a declaration dies with its tokens and with its page" — there is no handler code for it |

**The start point is deliberately not a token kind.** It would inherit dragging, locking and its menu for free — and it would put a GM-only secret in the table whose rows are broadcast to players. Monster and NPC tokens reach the player client through `joined`, `map:switched` and `token:added`; the start point reaches only the GM, by a single `ws.send`. Keeping it in `images` makes that structural instead of a filter five code paths must each remember, where the failure is silent and shows up as a marker on a player's screen at the worst moment.

### Token rules

| Kind | `token_type` | `image_id` | `player_link` |
|---|---|---|---|
| Player | `player` | NULL — exists on every map | `${playerLink}\|${playerName}` |
| Monster / NPC | `monster` / `npc` | Set — belongs to one map | NULL |

Player identity is the composite `playerLink|playerName`. Same link and same name reconnects to the same token; a different name creates a new one.

### Arrival and return

- **Start point governs arrival:** first entry to a map, and every late joiner.
- **`token_positions` governs return:** coming back restores where each player stood.

**`token:move` is the only writer of `token_positions`.** A remembered position therefore means a token *walked* there, and that is what makes the two rules separable. Arrival does not write one, and neither does a spawn — both are arrivals. Moving the start point does not clear them either: the flag governs first entry, so redeclaring it cannot retroactively un-visit the map.

**The trap:** recording arrival as if it were a return makes the very first visit consume a map's start point permanently — including a visit the GM made alone to paint fog. Every map in one production adventure once sat in that state. Two compensations for it have already been tried and removed, and neither should come back: writing a position at the join path, and clearing remembered positions when a start point is set.

**Every map has a start point.** `start_x`/`start_y` are nullable, and null means "never moved", not "none" — the server lands the party at the map centre either way. The GM's marker is drawn at that fallback rather than hidden, so a map nobody has set up looks like what it is.

## Design decisions

Each decision states what was chosen, why, and what it commits the code to.

### No framework

`Bun.serve()` handles HTTP and WebSocket directly. Under a dozen REST routes do not justify a router dependency.
**Implication:** routing is manual path-segment matching in `routes.ts`. Adding routes means extending that chain.

**Uploaded pages are the exception, and they are Bun's `dir` route.** A page is megabytes, and hand-written serving sends no `ETag` — so every reload refetched the whole map on the players' tablets. The route serves the validator, answers a conditional request with `304`, honours `Range`, and refuses a non-canonical path before it reaches the filesystem. `/dist` cannot join it: `Bun.serve` throws at startup when a `dir` points at a directory that does not exist, and `public/dist` is gitignored build output absent from a clean checkout.

### Fog mask is a `Uint8Array`

One byte per pixel: `255` fogged, `0` revealed. All reveal/re-fog logic is pure functions in `fog/mask.ts`.
**Implication:** fog is testable without a browser or a canvas, and `fog/mask.ts` must stay free of I/O.

### Fog persistence is a custom binary format, not PNG

8-byte header (width, height as `uint32` big-endian) followed by `Bun.deflateSync` of the mask, stored as a BLOB in `images.fog_mask`.
**Why:** a mostly-uniform mask deflates to a few kilobytes, and encoding a PNG server-side would need an image library — see the zero-dependency rule.
**Implication:** the client decodes with `DecompressionStream` in `canvas.ts`.

### Hybrid fog sync

Brush strokes stream over WebSocket for immediate feedback on every client. The authoritative mask lives in a server-side cache and is written to SQLite on a debounce.
**Implication:** late joiners and restarts read the persisted mask, not a replay of strokes.

### Fog state is keyed by map; its lifetime is scoped to the adventure

`fog/session.ts` holds one `FogSession` per image — mask, undo history, pending save — grouped under an `AdventureFog` per adventure, in a registry built once in `index.ts` and passed as `ServerDeps`.

**Why the two levels.** The mask belongs to a map. The *lifetime* cannot: nobody connects to a map, connections carry an `adventureId`, and traversal between a village, its mill and the cellar is the normal case, so a map the party may walk back into must stay resident.

Disposal is idle-triggered. When the last connection to an adventure leaves, a timer starts; a reconnect cancels it; expiry flushes every mask to SQLite and frees them. It is delayed rather than immediate because zero-connection moments happen constantly during play — page reload, tablet sleep, router blip — and undo history is memory-only, so instant disposal would silently empty the GM's undo stack on every refresh. `IDLE_DISPOSE_MS` is ten minutes; it is a comfort setting, not a correctness one, since disposal always persists first.

**The resident count is capped as well** (`MAX_RESIDENT_MASKS`, eight). Idle disposal bounds a *finished* session and does nothing during one, which was enough while the GM touched one or two maps an evening; preparing pages the party is not looking at invites touching a whole board in a single sitting, so what grows is the size of the board rather than the number of rooms walked through. Eviction is least-recently-opened and flushes first, so the only cost is that page's undo history. **"Flushes first" is a promise about the blob, not about the call**: the session leaves `ready` before its flush lands, and a re-open inside that gap is held on the pending flush rather than reading `images.fog_mask` behind it (#69). Nothing reached that gap — the flush settles within microtasks and every caller arrives a macrotask later — which is exactly why the wait is written down rather than left to that timing. Eight covers a typical adventure whole and puts a ceiling on the case that hurts — a 4K page is 12 MB of mask before snapshots.

**Implication:** nothing about fog lives at module scope. New per-map state belongs on `FogSession` and inherits both evictions for free. Mutating a mask outside `applyStrokes` skips the debounced save, and no caller may hold a `FogSession` across an `await` and assume it is still resident.

### The server owns fog undo history

Undo history is a per-image stack of deflated mask snapshots in `ws/handler.ts`, not a stroke list in the browser.
**Why:** a client-held history is empty after a page reload, so undoing from it rebuilt the mask from nothing and erased the whole map. This was a real data-loss bug.
**Implication:** the client sends `fog:action:end`, `fog:undo` and `fog:redo`, and takes button state from `fog:history`. It holds no history of its own. Trimming the oldest snapshot limits how far undo reaches and never alters the mask.

### Canvas compositing for fog

`destination-out` to reveal, `source-over` to re-fog. The GM's fog canvas is made semi-transparent with CSS opacity so the stored alpha stays absolute.
**Implication:** never lower the fog canvas alpha in drawing operations — re-fogging would stack unevenly.

### Layered canvases

Map → GM tokens → fog → player tokens → pings, stacked in an image-sized wrapper that a CSS transform pans and zooms.
**Why:** GM tokens below the fog are hidden until the area is revealed, for free.
**Implication:** the wrapper is sized in image pixels, so layer contents are drawn in image coordinates.

### The client imports the wire contract; it does not restate it

`public/js/websocket.ts` imports `ClientMessage` and `ServerMessage` from `src/ws/messages.ts` with `import type`, and `on()` is generic over the union: `ws.on('map:switched', msg => …)` gives `msg` the exact `MapSwitchedMessage` shape.
**Why:** the client used to re-declare each payload inline at the call site — roughly thirty hand-written casts — and they drifted from the server without anything failing. `import type` is erased at build, so no server code enters the bundle.

**Runtime imports cross the boundary from `src/rules/` only.** A rule both sides need is written once there: the GM's start marker draws the ring the server lands the party on, and it used to carry its own copy of the formula, kept equal by a comment. It is safe because a rule imports nothing at run time except another rule — types are erased — so no server code can ride along into the bundle. `test/rules/purity.test.ts` enforces that, and it is the folder's whole admission test: a rule takes values and returns values, and anything that reads the database stays in its caller.
**Implication:** a field the server does not send, and a `send()` of a message outside `ClientMessage`, are both compile errors. New wire messages must be added to the union before either side can use them, which is principle 4 extended across the boundary.

### REST DTOs are deliberately not shared

`Adventure` and `ImageRecord` in `public/js/api.ts` stay separate from the same-named row types in `src/types.ts`.
**Why:** those are database rows. Whole rows sent a map's `filename` and `fog_mask` to every player until #5, and `fog_mask: Buffer` has no meaning in a browser.
**Implication:** the client types describe what a client is entitled to, and the server narrows its answer to meet them (`pageForGm` in `routes.ts`) rather than the client widening to match the table.

### No CRDT

The GM is the only writer of fog. Each player writes only their own token, and the declarations they are party to. The server rejects anything else.
**Implication:** no conflict resolution anywhere. Preserve this invariant — shared write access to one object would invalidate the whole synchronisation model.

**A declaration is the one object two people write, and it survives this rule because the halves are disjoint.** The attacker's owner opens it, retracts it and puts the number on it; the target's owner answers it. Neither can write the other's field and neither can write it twice — an answered declaration is immutable, and a number is written once. There is no field two writers can reach, so there is still nothing to resolve.

Both halves are checked on the server against the connection, never against the message. A player's declarations come from their own token because that is the token their socket holds; the GM's come from no token at all.

### Declarations record; they never compute

A declaration is a source token, a target token, and how far the exchange has got. Nothing is derived from one and nothing reads two of them together — the scope rule this serves is in [project.md](project.md), and this is what the code owes it.

**Nothing limits how many are open.** Two monsters swinging at one player is two attacks, two answers and two numbers; a fighter with two weapons says so twice. A round is the table's to count, and the database enforcing one open declaration per attacker was collapsing real exchanges into one.

**An attacker's next declaration clears what they have settled.** That is what keeps a token from accumulating a fight's worth of pips, and it is deliberately not a timer: a round takes as long as the people on the call take, so any expiry is wrong at both ends. **Open declarations are never swept** — nothing waiting on an answer may disappear before it gets one, which is also what leaves a second attack standing while the first is unanswered.

**Answered is immutable.** Parried, or not parried and possibly carrying a number, a declaration is the record of what happened. Only the GM's `Clear resolved` removes one, and it can never reach an open one, so no control in the product can destroy an exchange nobody has seen.

**The GM's declarations carry no source token.** A player owns one token, so their source names itself and is worth drawing in the pip's colour. The GM owns every monster, and which one swings is narration. `source_id IS NULL` *is* the GM, and it is what makes the ownership rules above expressible without a second gesture for the GM to make.

### Only the presented page reaches the players

An adventure is a board of pages the GM pans and zooms; the players see one page, `adventures.active_image_id`, and nothing else. The GM's board is a separate editing context and preparing a page the party is not looking at is the point of it.
**Why:** the hazard this guards against is the GM painting fog onto a map nobody is watching, unnoticed. The guard is a **server rule** — what broadcasts is decided by `active_image_id` — plus a badge on the live page, which binds harder than the previous version of this decision, which relied on the absence of a second screen.
**Implication:** the board itself is REST only. Players never see it, the GM is the only writer, and nothing on it outlives a tab that is not already in SQLite, so `ClientMessage`/`ServerMessage` are untouched by it. **There is no GM-side phase for the server to ask about, deliberately:** `active_image_id` alone decides what the players see, and a mode in the browser could only agree or disagree with it — making the players' view depend on a browser's opinion. See principle 6 in [design.md](design.md).

**How the guard is written.** Every message that writes to a page carries an `imageId`, which the handler checks against the connection's adventure before it applies the edit. Who hears it is decided in one place in `ws/handler.ts`: `tell` sends the edit to its sender and publishes it only when its page is the presented one, and `publishIfLive` is the same rule for an edit the sender has already drawn. A message needs no `imageId` where the target is already unambiguous — a monster's own `image_id` says which page it belongs to, and a player token has none because it stands on whatever is presented.

**Implication:** a new GM edit belongs to a page, and reaches the table through `tell` or `publishIfLive`, never through `ws.publish`. Reading `active_image_id` to decide *what to write* is the bug this decision exists to prevent; it may only decide *who hears*.

Two consequences worth stating. `GET /api/adventures/:id/images/:imageId/fog` reads through `deps.fog.peek` rather than `images.fog_mask`, because a resident mask can now be a debounce ahead of the blob. And a page in preparation reaches the GM's *own* socket only, not every GM socket the way a start point does — a second GM device preparing simultaneously is out of scope under `No CRDT`, and it sees the page's stored state when it next selects it.

**The board is an infinite canvas; a player's map is not.** `viewport.ts` takes a `bounded` flag. Bounded derives its zoom floor and pan limits from the content — correct for one page, where there is nothing beyond it. Unbounded uses an absolute 2%–400% and does not clamp panning at all, so what happens to be on the board never decides how far the GM can pull back, and pages may hold negative coordinates. The content bounds survive only to answer "what frames everything", for the initial view and the Fit control.
**The trap:** reusing the bounded viewport for the board makes the page bounding box the world. Zooming out then stops exactly where the outermost pages touch the screen edges, name labels hang outside that box and clip, and there is no visible empty space to drag a page into. The larger the maps, the worse it gets — labels counter-scale, so their world height is `13px / scale`.

**Rendering.** Only the selected page gets the canvas stack; every other page is a plain `<img>` of the original upload. A six-page board measures around 41 MB of decoded bitmap, which is why no thumbnail is stored. Past ten pages, or at 4K, the escape hatch is `createImageBitmap(blob, { resizeWidth })` — no schema change, no stored files.

### Deleting a page: rows before files, in one transaction

The delete route removes the page's monsters and the page itself inside a single `db.transaction`, and unlinks the image **only after that commits**.
**Why:** it used to unlink first and delete second, and the delete could throw — `PRAGMA foreign_keys = ON` with two references into `images(id)` that carry no `ON DELETE` clause. `adventures.active_image_id` is one; `tokens.image_id` is the other, so *any* page with a monster on it hit this, not only the presented one. Either way the file was already gone and the row survived, addressing nothing (#3).
**Implication:** a failed delete now changes nothing at all. `token_positions` cascades on its own, so remembered positions need no handling. Deleting the presented page is refused with `409` rather than cascaded — the GM takes it off the table first, and the server owns that rule because a second GM tab with a stale board must not be able to delete what the party is looking at.
**Not broadcast.** A second GM device keeps a stale board until it reloads, exactly as it already does for page positions. Publishing from the HTTP layer would mean putting the Bun server into `ServerDeps` for one message, and a stale tab that paints a deleted page already gets a clean `No such page` error.

### The waiting screen's fog is bounded by construction

`veil.ts` bakes the noise once into a seamless tile; every frame is three tiled fills of it, capped at 30fps and rendered at pixel ratio 1 — fog is soft gradients, so device resolution buys nothing visible.
**Why:** this runs on the players' tablet, alongside a voice call, and an animation loop is the one thing on that screen that can cost anything at all.
**Implication:** the loop exists only while that screen does, and is dropped while the tab is hidden. Players switch apps constantly, and a veil still running behind a presented map would cost exactly what one being looked at costs. Motion stops entirely under `prefers-reduced-motion`.

### Accounts: the session is the GM credential

A GM signs in once and the server sets an `HttpOnly`, `SameSite=Strict` session cookie, `Secure` over HTTPS. Every GM path — REST and the WebSocket upgrade — authorises from that cookie and from `adventure_gms`. Players are untouched: they still authenticate with the invite link and a name.
**Why:** the per-adventure password lived in a URL fragment and a WebSocket query string, so it sat in browser history, proxy logs and every screen share (#11), and a lost URL lost the campaign (#26).
**Implication:** nothing that authenticates travels in a URL. A cookie is sent automatically, so every write under `/api/` and the GM upgrade check `Origin` against the public origin — `SameSite` alone lets a sibling subdomain through. The public origin is `PUBLIC_ORIGIN`, or the request's own `Host` with the proxy's `X-Forwarded-Proto`; passkeys are bound to its host name.

**GM is a relation, not a role.** The identity table is `users`, never `gm_users`: you are a GM of an adventure because `adventure_gms` says so. Additive migrations may not rename a table, so a role baked into the name could never be taken out again.

**Every GM of an adventure is equal.** Any of them may open, rename, delete and share it, and remove any GM, themselves included, so a friend can carry a campaign on alone. Only the last GM may not leave: an adventure always has one, and the last deletes it instead.
**Rejected:** an owner with co-GMs below them — it would make handing a campaign over impossible (decided 2026-10-21).

**A passkey first, a password second, a recovery phrase always.** An account holds any of passkeys and a password. Every account has a recovery phrase — 120 bits as six groups of four Crockford base32 characters — shown once, working once, replaced on use. `scripts/accounts.ts reset` is the last resort, from the server's shell.

**What a stolen database gives:** nothing that signs anyone in. Passwords and phrases are argon2id (`Bun.password` defaults, `m=65536,t=2,p=1`), session ids SHA-256, passkeys public keys. A wrong name and a wrong password get the same answer after the same work.

**Passkeys without a library.** The browser's `getPublicKey()` gives SubjectPublicKeyInfo, which `crypto.subtle` imports directly, so there is no CBOR to parse. ES256 and RS256 only, user verification required, attestation not checked. `@simplewebauthn/server` was rejected for the zero-dependency rule.

**Registration is open, and the deployment stays behind HTTP basic auth** until Nebeltisch is opened publicly. That gate decides who reaches the form; it does not isolate accounts from each other. No rate limit exists for that reason.

### Additive, idempotent migrations

Schema changes are `ALTER TABLE`/`CREATE TABLE IF NOT EXISTS` statements wrapped in try/catch in `db/schema.ts`, run on every start.
**Why:** no migration tool, no version table, no deploy step.
**Implication:** columns may be added and tables created; they may not be renamed, dropped or retyped. Never write a destructive migration.
**One exception, decided with the owner on 2026-10-21:** every start overwrites `adventures.gm_password` with an empty string. The values were plaintext credentials nothing reads any more, and keeping a secret is not the same as keeping data. Backups from before that start still hold them.

---

## Principles

Rules for new code. Where a change conflicts with one of these, the conflict is the thing to discuss.

**A principle is a rule, not a claim about the code.** Most were written the day something violated
them, and one that is still violated says so and names the issue. A principle marked
**[violated]** binds new code exactly as hard as the others; it just means the existing breach is
tracked rather than forgotten. When the issue closes, remove the marker.

### 1. The server is authoritative for anything that outlives a browser tab

Fog, tokens, positions, history. If state must survive a reload, the browser may cache it but must never be its source.
*This principle exists because undo violated it and destroyed a session's fog.*

### 2. Client optimism is for feedback, never for truth

Render the drag immediately, then reconcile with the server broadcast. Never let the optimistic value become the stored one.
*The GM saw monster tokens move for a month while no one else did, because the local render was mistaken for a working feature.*

### 3. Anything testable without a DOM is a pure function

`fog/mask.ts` and `scatterPositions` take values and return values. Keep new logic of that shape out of handlers and event listeners.

### 4. Every wire message belongs to the union

`ClientMessage` and `ServerMessage` in `ws/messages.ts` are the contract. A handler case whose type is absent from the union narrows to `never` and silently loses all type checking.
*Two message types shipped this way and their entire handler ran unchecked.*

**This is the one principle that enforces itself, on both sides.** `bun test` runs `tsc --noEmit` first over `src`, `test` and `public/js`, and the client imports the unions rather than restating them. A handler case with no union member, a client reading a field the server does not send, and a `send()` outside `ClientMessage` all fail the suite before a single test executes. The rule went unenforced for months precisely because nothing typechecked (#6, #7); do not remove that gate.

### 5. Touch targets have a screen-space floor

Hit tests computed in image coordinates shrink as the map zooms out. Any interactive target needs a minimum measured in screen pixels — 22px radius, per the 44pt floor in [interface.md](interface.md).
*A 20px token was an 8px tap target at fit zoom, which made the tablet unusable.*

### 6. Broadcast derived state; do not recompute it per client

If two clients could compute a value differently — a phase, a position, a mask — the server computes it once and sends the result.

### 7. Prefer the smallest change that fully solves the problem

No dependency without a strong reason. No abstraction before a second use. No refactor bundled into a fix.

### 8. Bound anything that grows

Caches keyed by id accumulate for the process lifetime unless evicted. New per-entity state needs an eviction path from the start — decided when the state is introduced, not bolted on later.

Fog was the case that proved it: masks, histories and save timers sat at module scope in `ws/handler.ts` with no eviction at all, so one 4000×3000 map was 12 MB resident forever. They now live on `FogSession`, whose lifetime is the adventure's — see the decision above.

Fog also proved the second half of the rule: **a feature can change what "grows" means.** preparing unpresented pages did not add per-entity state, it changed how much of the existing state one sitting touches, and the per-adventure eviction that had been sufficient never fires during a sitting. When a change alters the access pattern of a bounded cache, the bound is part of that change.

### 9. Never trust a client-supplied array to be small

`fog:stroke:batch` and similar messages carry unbounded arrays that are replayed server-side. Validate shape and cap length.

`parseMessage` holds the shape of every client message in one table, `SHAPES` in `ws/messages.ts`, and a message type or field missing from it is a compile error. A field of the wrong type is refused there, before a handler or SQLite sees it — one such field from a player used to exit the process. Which role may send each message is a second table beside it, `SENDERS`, checked once before any handler runs. Handlers keep the rules that need state: whether this sender owns the token or declaration it names, and whether a number makes sense for the table.

### 10. Verify against reality before building on an assumption

Measure the actual data, read the actual file, run the actual query. Several hours have been spent on hypotheses that a single measurement falsified.

### 11. The code is the truth; a comment earns its place or goes

Behaviour is read from the code. A comment cannot make wrong code right, and none is owed to a line that already says what it does — a comment on every line is noise that trains people to skim past the two that mattered. Comment only what the code cannot say: why it is this way, what was tried and rejected, which trap the next reader walks into otherwise.

**This is principle 7 applied to prose.** The simplest solution usually needs the least explaining, so reach for a clearer name, a smaller function or a deleted branch before reaching for a comment. One written to excuse the code is a sign the code should be simpler instead.

**A comment is part of the code it sits on.** Changing the code means updating the comment in the same edit, or deleting it — there is no third option, and "nearly right" is not one either. A stale comment is worse than none, because it is read as current and believed: the `map:switched` handler carried one describing a conditional focus that was never built and had been decided against in #52, and a reviewer took it for intent and filed the working code as the bug.

### 12. A write means something changed

Only the client knows whether a gesture did anything. The server takes every message at face
value, so a write emitted by a press that changed nothing is stored as though it were real.

*`handlePointerUp` sent `token:move` for every press, a tap included, and `token:move` is the only
writer of `token_positions`. Tapping a player token to see who it was therefore recorded a walk and
consumed that map's start point — #46 again, arriving from the client side this time (#60). Send on
a gesture's effect, never on its end.*
