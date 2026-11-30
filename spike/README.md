# SPIKE S18 — frontend shell (`frame:`), menus, typed page refs

Scratch only. Not for merge. Base: `origin/main` @ `f51343a1`.
RAN = executed in this session; READ = from code or issues.

## Layout

| Path | What |
|---|---|
| `models/shell-today.ddd` | RUN model in today's syntax: scaffold + 2 hand-written pages (one in `area Reports`), ui `menu {}` with an external link, page `menu { section: }` meta, a named `layout Backoffice` on one page, `navigate(Home)`, a string `Anchor to:`. `__FRONTEND__`/`__FRAMEWORK__` placeholders like the parity showcase. |
| `models/shell-today-heex.ddd` | Same model reshaped for LiveView, the way `heexShowcase()` reshapes the parity showcase. |
| `models/shell-frame-react.ddd` | Prototype model in NEW syntax: `frame: Frame { banner: { start, end }, nav }` + `Nav`/`NavSection`/`NavLink`. |
| `models/probe-base.ddd`, `probes.json`, `probe.mjs` | Parse/validate probe: 24 snippets of the ruled spellings substituted into one model, run through `ddd parse` on main. Output `out/probe/results.json`. |
| `runners/.spike-*.mjs` | Copies of `test/behavioral/{shell-parity,run-shell-parity,run-heex-ui}.mjs` that take the showcase from `LOOM_SPIKE_SHOWCASE` / `LOOM_SPIKE_HEEX_SHOWCASE`. They must sit in `test/behavioral/` to run (relative imports). |
| `count-sites.sh`, `classify-links.py` | Window-2 rewrite census over `.ddd` files; `out/count-sites.txt`, `out/links.json`. |
| `fill.mjs` | Fills the placeholders for one frontend (same helper the parity gate uses). |
| `out/run-*` | Raw `ariaSnapshot()` YAML + normalised landmark tree per target. |

## Repro

```bash
git checkout spike/s18-frontend-shell   # prototype src/ edits included
npm install && npx tsc -b
scripts/sandbox-bootstrap.sh dotnet elixir flutter && source /opt/loom-tc/env.sh
cp spike/runners/.spike-*.mjs test/behavioral/

# 1. parse probe (RAN, prototype grammar adds `frame:` so run it on a main checkout
#    for the "today" verdicts: git worktree add ../Loc-main origin/main)
node spike/probe.mjs

# 2. today's shell, seven targets (RAN on an origin/main worktree for vue/flutter/heex;
#    react/svelte/angular/feliz ran on this checkout before any src/ edit)
LOOM_SPIKE_SHOWCASE=$PWD/spike/models/shell-today.ddd LOOM_SHELL_PARITY_OUT=$PWD/spike/out/run-today \
  node test/behavioral/.spike-run-shell-parity.mjs react vue svelte angular feliz flutter
LOOM_SPIKE_SHOWCASE=$PWD/spike/models/shell-today.ddd \
LOOM_SPIKE_HEEX_SHOWCASE=$PWD/spike/models/shell-today-heex.ddd LOOM_SHELL_PARITY_OUT=$PWD/spike/out/run-heex \
  node test/behavioral/.spike-run-shell-parity.mjs heex

# 3. prototype (React, mantine) — RAN on this branch
LOOM_SPIKE_SHOWCASE=$PWD/spike/models/shell-frame-react.ddd LOOM_SHELL_PARITY_OUT=$PWD/spike/out/run-frame-react \
  node test/behavioral/.spike-run-shell-parity.mjs react

# 4. rewrite census (RAN)
spike/count-sites.sh && python3 spike/classify-links.py
```

## Prototype (React only) — what it is

- Grammar: `UiMember += UiFrame` (`'frame' ':' value=Expression`), ui level only.
- IR: `UiIR.frame?: ExprIR`, lowered in `lower-ui.ts`, carried by the Frontend Contract (`ui-spec.ts`).
- Shared walker: `src/generator/_walker/primitives/frame.ts` (`Frame`, `Nav`, `NavSection`, `NavLink`), registry + name/arg sets, an optional `renderOutlet` seam.
- Validator: `loom.unresolved-page-ref` skips `NavLink`'s positional (stand-in for a typed page-ref kind).
- React target: `from-contract.ts` walks `ui.frame` and splices it in place of the scaffolded `AppShellLayout` body.
- Pack (mantine v9 only): `primitive-{frame,nav,nav-section,nav-link}.hbs`, a `NavItem` runtime helper in `format-helpers.hbs`, two import rows in `pack.json`.
- NOT done: area `frame:`/`subframe:`/`none`/`extern`, `loading`/`error`/`notFound` regions, burger/collapse, i18n of labels, typed `Area.Page(args)`, `loom.frame-local-state`, `loom.page-unlinked`, the 11 completeness gates it trips (`out/gates.txt`).
