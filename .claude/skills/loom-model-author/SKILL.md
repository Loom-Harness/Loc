---
name: loom-model-author
description: How to WRITE a Loom model (`.ddd`), as opposed to developing the compiler. Use this whenever the task is to author, port or translate a system into Loom — "model X in Loom", "port eShop / RealWorld / this codebase to Loom", a porting spike or mission, "write the .ddd for …", "is X expressible in Loom?", "why does my model not parse", or judging whether something is a language gap. Reach for it even when the user only says "try Loom on this system" or "how would this look in Loom". It gives the authoring loop (sketch → `ddd parse` → classify each refusal → idiom table → only then call it a gap), a "coming from X" idiom table, the list of known open gaps so they are not rediscovered, and the findings template. NOT for changing the compiler, grammar, emitters or validators — that is `language-feature-developer`.
---

# Loom model author

The repo's `CLAUDE.md` and the other skills are written for people who change the
compiler. This one is for an agent who writes Loom: a port, a spike, a sample, a
customer model. Most of what you need is not in `CLAUDE.md`.

Four porting spikes (Meetings, eShop, RealWorld, IDDD; `spikes/*/FINDINGS.md`)
showed the same pattern: every spike that followed the loop below found that its
refusals were real; every wrong "gap" came from skipping it. The compiler is the
best teacher you have (IDDD learned the whole authorization model from one pass
of default-deny errors), so compile early and often.

## The loop

1. **Sketch the domain, not the source code.** Aggregates are consistency
   boundaries; parts (`contains x: Part[]` + `entity Part { … }`) live inside one.
   Rules become `invariant` (always true), `when` (state gate), `precondition`
   (argument check), `requires` (who may). Do not port the source's repositories,
   DTOs, controllers or handlers one-to-one: Loom derives them.
2. **Parse after every few lines.** `node bin/cli.js parse model.ddd` (run
   `npx tsc -b` once first in a fresh checkout). Fix errors before adding more.
3. **Classify every refusal** before you work around it:
   - **Knowledge** — the construct exists under another name. Check
     `references/idioms.md` first, then `docs/how-do-i.md`, `docs/stdlib.md`,
     `docs/capabilities.md`. Most misses are here.
   - **Decision** — the compiler asks you to choose (default-deny auth, a
     tenancy stance, an index). Answer it; do not silence it.
   - **Known gap** — listed in `references/before-a-gap.md`. Use the workaround
     there and cite the issue; do not re-file it.
   - **New gap** — only after the checklist in `references/before-a-gap.md`.
     Record the exact diagnostic and the two spellings you tried.
   - **Misleading** — the message sent you the wrong way. Note it; that is a
     finding too.
4. **Generate and typecheck.** `node bin/cli.js generate system model.ddd -o out`,
   then in `out/<deployable>`: `npm install && npx tsc --noEmit`. Target node
   (`platform: node`); other backends are frozen.
5. **Idiomatic pass.** Re-read the model against the idiom table: named policies
   instead of inline role checks, criteria instead of ad-hoc filters, derived
   values instead of stored copies, one `when` per transition.
6. **Write findings** with `references/findings-template.md`.

## Where to look, in order

| Question | Read |
| --- | --- |
| "How do I …" | `docs/how-do-i.md` |
| A function on a string, date, list, money | `docs/stdlib.md` (authoritative for what exists today) |
| `with …` capabilities (versioned, auditable, softDeletable, tenantOwned) | `docs/capabilities.md` |
| Who may call what; row visibility; masks | `docs/auth.md` |
| Workflows, sagas, timers | `docs/workflow.md`, `examples/timers.ddd` |
| Records, `T or E`, paging | `docs/payloads.md` |
| Tenancy | `docs/tenancy.md` |
| Complete working models | `examples/*.ddd`, `test/fixtures/corpus/*.ddd` (grep them for a keyword) |
| Where the language is going | `docs/target-language.md` — **direction only**. A row marked "coming" does not parse today; do not write it. |

`docs/language.md` is long and partly stale (its `repository … { find … }` form
no longer exists). Prefer the topic docs and the corpus.

MCP tools (`src/tools/`): `loom_validate`, `loom_hover` and `loom_quickfix` on the
refused line often name the construct you were looking for.

## The worked example

`references/worked-example.md` is one model that uses the core idioms (policies,
permissions, `when`/`requires`, parts, derived values, an event, a criterion and
query handler, a document aggregate, the OIDC block and the wiring). It parses,
generates and typechecks on node. Copy its shape rather than starting blank.

## Rules that bite on the first compile

- `requires` and `when` go in the operation **header**:
  `operation submit() requires buyer == currentUser.id when status == Draft { … }`.
- A `create` takes field-named parameters and its body holds only
  `requires` / `precondition` / `emit` / `let` (no assignments, no list
  parameters, no named creates on state aggregates — #5809).
- Declare `repository Orders for Order { }` for every aggregate: reads need it, and without it the api serves no routes for that aggregate (a warning, not an error).
- `auth { enforcement: denyByDefault }` needs an `oidc { issuer: …, clientId: …, audience: … }` block.
  Under default-deny every route needs a `requires` or a `policy { read X requires … }` line;
  the errors list each one — answer them, they are the authorization design.
- Value objects and `function`s go at file top level or in a context, not directly in `system { }`.
- String interpolation uses backticks: `` `{x}` ``. `"${x}"` is a literal string.
- A `shape: document` (or event-sourced) aggregate cannot hold an `X id` into **another
  context** unless the field says `unchecked` (`product: Catalog.Product id unchecked`): the
  save-time "may the caller read it" probe exists only on relational saves (#5565). The same
  marker is the legal spelling for an `X id` into a context another deployable or storage hosts.
  An `unchecked` id is stored as given (no probe, no FK, may dangle) and following it types as
  `X?`. Don't use it on a same-context id (warning); there the default `X id` is the guarantee.

## When to stop

Stop and report when the remaining refusals are all known or new gaps with
recorded diagnostics, the model generates, and the generated deployable
typechecks. Do not paper over a gap with an `extern` unless the task asks for a
running system; say in findings which `extern`s stand in for which gap.
