**Status: a draft for the owner to correct.** It is distilled from the rulings log on #5438 (rows 1–701), using the ledger on #6853 for each row's status. Each principle cites the rows it comes from. Rows that rejected a recommendation or answered outside the offered options are marked ★, because they say the most about intent. Example code was checked with `node bin/cli.js parse` on `main` (`{ … }` marks an elided body); anything not on `main` is marked **ruled, not built**. After you correct this page, the area specs will cite it.

## Principles

### 1. Don't grow the surface
Before adding a keyword, clause or construct, use what already exists: an existing construct, an error, or a macro. A proposal that adds surface must show that nothing existing can express it. Stdlib verbs do not count as surface, though `version 1` freezes them too.
```ddd
api ShopApi with scaffoldApi(of: Sales) {
  httpStatus Register -> 201   // the existing error-status clause, reused for a create (row 615)
}
```
Rows: ★594 "Stop bloating the language surface" (587 withdrawn by it); 184 (no `reaction` keyword); 436, 454, 460, 495 (each "no new syntax"); 509 (`published` covers events only, "No new surface"); 595–598 (cross-tenant events completed "with NO new syntax"; 592 withdrawn); 642/698 (share rules, "No new syntax… No marker"); 646, 649 ("no new syntax", "No new constructs"); ★701 (built-ins use the existing default-deny rule); 673 (stdlib is not surface).

### 2. What runs is written in the model, by the author or by a macro
Behaviour is visible in `.ddd` source. A macro writes real source that `unfold` ejects. Nothing is derived out of sight from a handler body, a name, or a shorthand.
```ddd
context Orders with scaffoldHandlers { … }   // records + handlers, real source under `unfold`
api ShopApi with scaffoldApi(of: Sales) { }  // routes, real source under `unfold`
```
Rows: ★93 (replaced): "Loom is rather explicit + macros" — no shorthand `api X from S`; 90 (no implicit scaffolded API); 102, 181, 329, 393 (the scaffold writes the line and `unfold` shows it); 439 ("never as invisible generated chrome"); ★615 (proposal to derive 201 from the handler body: "It sounds a bit Magical, not stable"); ★688 ("think about minimal magic": sign-out is the author's own action, which the scaffold writes as visible source); 548, 578, 591.

### 3. Declare it; don't infer it
If the compiler would have to guess, the author says it instead. Required declarations beat defaults and positional guesses.
```ddd
deployable d { platform: node  contexts: [Orders]  dataSources: [st]  serves: ShopApi  port: 4000 }
page Detail(id: Customer id) { route: "/customers/:id" … }
// page parameters parse on main; making them required is ruled, not built (row 691)
```
Rows: 86, 90 (`serves:` required); 455 (a returning handler declares its result type); 628 ("Explicit: only what it serves"); 657 ("`design:` required, no default"); ★691 ("Pages must declare parameters", stricter than recommended); 510 (`Context.Name` for every foreign declaration); ★616 (the OpenAPI document comes from the compiler's own facts, not extracted from output).

### 4. No magic: refuse rather than invent
When the model collides with something the compiler needs, the compiler refuses. It does not rename, coerce or fall back. A reserved word is reserved everywhere.
```ddd
aggregate DeadLetter { … }   // refused, built-in names are reserved everywhere: ruled, not built (row 671; parses on main today)
```
Rows: 71: "It is normal that language has reserved keywords, so we can refuse and do not invent magic"; ★671 ("Reserved everywhere", wider than recommended); 568, 675 (reserved built-in names); 676 ("No coercion"); 33 ("keep it obvious, no magic"); 615, 688 (above).

### 5. Unsupported is an error, not a warning and not a silent switch
Where a rule can be checked deterministically, it is a hard gate. "Refused" means the same everywhere. An inert knob stops parsing rather than doing nothing.
```ddd
timerSource sweep { for: SweepTick, cron: "0 2 * * *", in: "Europe/Paris", overlap: allow }
// on main: parses, then refused with an error (loom.reserved-not-emitted, row 35)
// row 659: both clauses stop parsing; ruled, not built
```
Rows: 27 ("hard deterministic gates wherever possible"), 28; 35 (inert knobs refused); 443 ("Compile error where it is certain"); 458 ("Nothing switches silently"); 521 ("'Refused' means the same as everywhere else in Loom"); 494 ("unsupported shape is always unsupported"); 555, 560, 564, 570, 575, 601, 659, 672.

### 6. Fail closed; only an explicit share widens
Access is denied unless something grants it. An unknown claim grants nothing. Rules only narrow. Reaching rows outside your own scope takes an explicit share or the `crossTenant` word, and the compiler can prove the share from the rule itself.
```ddd
policy {
  allow on Category as c where exists CategoryShare as s where s.category == c.id && s.grantee == currentUser.tenantId
}
```
The rule form parses on `main`. The proof that `s` is a genuine share record (row 698) is ruled; I did not check whether it is built.

Rows: 233 ("The system principal fails closed"); 310 (split law: "every other rule can only narrow"); 314 (anchored cross-tenant rules); 397, 643 ("Nothing"); 522, 534, 539; 523 ("Fails closed for custom claims"); 693 ("The mask applies at the source"); 698, 699 (the share record is proven, and guards its own creation); ★701 ("Deny by default doesn't work?").

### 7. Failure is a value the caller must handle
Something that can fail says so in its type. The caller matches every arm. An error never leaves through `return`.
```ddd
let r = raw.toInt()                                    // int or ParseError
match r { int v => { qty := v }  ParseError e => { qty := 0 } }
```
`fail <Error>` in place of `return <Error>` is **ruled, not built** (rows 478, 485, 486).

Rows: ★175 (replaced): "parses that can't fail are those which return proper error-aware types"; ★478 ("`fail <Error>` only, everywhere", against the recommendation); 485, 486, 487 ("Keep today's refusal": a value-or-error result must be matched); 455.

### 8. One source of truth, rendered per target
A decision is made once, in the compiler's facts. Every target and every artefact (routes, OpenAPI document, briefs, probes) renders it, with no per-language rework. A target that cannot render a construct refuses it honestly.

Rows: 33 ("one language-neutral implementation, no per-language checkers"); ★616 ("unless the clever way is actually reuse the same source of truth"); 503 ("same source, compiled differently"); 661, 663 (the contract carries the rules from the same plan facts); 639 (freeze rule: changes flow from a shared seam or end in a refusal); 71 (reserved names refused alike on every target).

### 9. No compatibility debt while all Loom code is here
A removal or rename rewrites every model in the repo in the same change. There is no codemod, no deprecation step and no compatibility diagnostic.

Rows: 59 ("We don't need merge logic, 100% of Loom code is in this repo"); 63 ("None, for all of them"); 90, 93, 567; 630 ("we can make breaking changes as much as we want for now"); 658 ("no transition period"); 657, 676. This lasts until `version 1` (631: "Version 1 is stable language surface").

### 10. Built-ins are governed like aggregates but are not source
Built-in aggregates such as `DeadLetter` and types such as `ParseError` are ambient and opaque: an author cannot unfold them, and the stdlib reference documents them. Access to them goes through the same rules as any aggregate.

Rows: ★669 ("They should not be unfoldable and visible in Loom source"); 577 (dead letters as a built-in aggregate); 603 ("What about stdlib"); 671, 674 ("No built-in rule"); 700 (`write X requires`, which works for every aggregate); ★701.

## Tensions and how the owner has resolved them so far

- **No new surface (1) vs. making behaviour explicit (2, 7).** The owner has accepted new surface where it makes a behaviour visible or checkable, and refused it everywhere else:
  - accepted: `fail <Error>` (478, a new keyword, against the recommendation); checked page references `Area.Page(args)` (545); `Dropdown` (548); `write X requires` (700, "chosen by the owner over the no-surface option");
  - refused: the capability applies-to clause (587 → 594) and the authored cross-tenant send rule (592, withdrawn).
- **Visible source (2) vs. opaque built-ins (10).** Resolved by row 669, with 673 ("Stdlib is not kind of language surface") and 603: built-ins live in the stdlib, documented but not unfoldable.
- **Visible source (2) vs. generated runtime chrome.** Row 439 says "never as invisible generated chrome". Row 489 keeps the page crash boundary generated, with "visible and removable" given up, and 689 drops the `error:` region. Runtime safety nets stay generated so far.
- **Hard errors (5) vs. author friction.** The owner retreated twice:
  - an unlinked page went from a compile error (543) to "warning only, no mark" (549);
  - a repeated start event is "Skip it and log it" (495).

  So deterministic but merely suspicious shapes have been warnings.
- **Explicit qualification (3) vs. ambient names.** `Context.Name` is used for every foreign declaration (510). Against it:
  - root-level declarations stay ambient (★197, against the recommendation; 219 keeps a real shared kernel under research);
  - system-level references stay bare (610);
  - other contexts may use value objects, enums and records with no word (509).
- **The wide target matrix vs. the freeze.** Row 29 calls the matrix "a deliberate asset… narrowing or tiering the targets is not planned"; rows 556/609 refused a freeze. On 1 Dec, 621/639 froze every target but node + React/shadcn. Row 29 has not been withdrawn (listed under Conflicts on #6853).

## How rulings are made (process, for completeness)
- An answer outside the offered options is never mapped onto the nearest option (★682).
- Rulings end in gates or are tracked as "not built yet" (27, 28).
- Many of the most informative rows are the owner rejecting or widening a recommendation: 197, 478, 615, 660 ("Mock issuer only"), 656 ("Keep as ruled: separate `_inbox`"), 658 ("after the whole signature"), 671, 691, 701.

## Questions for the owner
1. **Row 29 under the freeze.** Is "every target is an independent check" retired, or suspended until the targets come back through the conformance gate?
2. **When does new surface earn its place?** Rows 478, 545 and 700 added surface after 594. Is the test "it makes a behaviour visible or checkable that no existing construct can"?
3. **Generated vs. visible.** Which runtime behaviour may stay generated and invisible (the crash boundary of 489, built-in operations of 669)? Is the line "runtime mechanism, not domain decision"?
4. **Error vs. warning.** Row 27 says hard gates wherever possible, yet 549 chose a warning for unlinked pages. Which kinds of finding should be warnings: only "suspicious but valid" shapes?
5. **Qualified vs. ambient names.** Is the rule "qualify across a context boundary, bare at root and system level" (197, 509, 510, 610) the intended principle, or a stop-gap until the shared-kernel research (219)?
6. **Stdlib growth.** Row 673 says stdlib verbs are not surface, but `version 1` freezes them. Should principle 1 also apply to new stdlib names?

---
_Generated by [Claude Code](https://claude.ai/code)_
