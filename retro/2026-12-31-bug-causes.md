# Where do the bugs come from? (31 December 2026)

I read all 343 issues of 26 to 31 December (labels `bug` or `found-in-flight`, without `frozen-target`). 43 are about tests, docs and tools, and 2 only collect other issues. **The numbers below are about the other 298.** Every issue is in `2026-12-31-bug-causes.csv`.

## Short answer

- **Most bugs are old gaps, not new damage.** By my reading, about 57 of the 343 (one in six) come from work of the last two weeks.
- **One feature alone mostly works.** The bug is a combination, a second place or a second name that nobody tried.
- **Our automatic checks found only 21 of the 298.** 139 were met by chance during other work, 55 in reviews, and 83 because somebody used a generated app on purpose.
- **The simplest kind is nearly dry:** "the model is accepted, but the app does not build". It fell from 40 issues on 26 December to 24 in the last three days together. Today I tried 844 new small models and found 2 new causes.
- **Three kinds still come in:** checks that see only one way to write something, combinations of features, and failures of a server, broker or database.

## The causes

| Cause | Issues | Since 29 Dec |
|---|---|---|
| The generator has no case for something, and no check says so (pages, handlers, projections) | 56 | 15 |
| Two names clash, or a name finds the wrong declaration | 29 | 12 |
| Two features together, never tried (two databases, membership, nobody signed in) | 28 | 14 |
| One rule is written in several places, and one forgot it (paged lists, contract, forms) | 27 | 6 |
| Failure, several servers, old and new version together (events, timers, cache) | 27 | 10 |
| A check looks at one spelling or one place only | 26 | 13 |
| React while a person uses it (double click, slow answer, old values) | 26 | 1 |
| The language offers or refuses the wrong thing | 21 | 9 |
| A generated file uses a name it does not import | 15 | 5 |
| Texts, translation, looks | 14 | 1 |
| Code from a macro is treated differently from the same code by hand | 13 | 10 |
| Drizzle and MikroORM differ | 9 | 4 |
| Misleading message | 7 | 3 |

These numbers also depend on how hard we looked. React has 1 issue since 29 December, but 20 of its 26 came from one day of clicking, the 27th.

## What we already have, and how far it goes

- **Compile sweep (#7872):** works, and its list of known failures is empty. It puts one *type* in one *place*. It does not try every *expression* in every place, or two parameters where one works.
- **Imports from use (#7873, #8689):** ends most import bugs. Five on node came after it.
- **Names of generated variables (#7733):** good for the names it tries. For two contexts with one name there is `scripts/namesake-sweep.mjs`, but no workflow runs it.
- **One list of bodies (#7875):** a check now sees every body. It does not follow a call out of it.
- **Rules at the store (#7878), attack sweep:** good against leaks, not made for the kinds above.
- **`unfold`:** the open #9235 brings a check over all models. I propose nothing more there.

## Five changes, best value first

Hours are estimates for one session, with tests.

**1. More rows in the compile sweep (3 hours, before v1).** Against: no case in the generator, missing imports (71 issues; 51 stop the build). Every kind of expression in every place, and two of each thing. New rule: who fixes a build bug adds a row. My quick version found #9215 and #9216 again, and two bugs for which I found no issue:

```ddd
action put(h: H id, by: int) { n := by }   // React: the second parameter is lost
expect(Peek.size(k.id)).toBe(1)            // `test` calling a service that reads: does not build
```

**2. Run our existing models under a second setting every night (3 hours, before v1).** Against: feature pairs, wrong declaration, adapters (66 issues; this reaches perhaps 25). Settings: each context in its own database (#8792, #8808, #8843, #9190, #9192), and a second context with the same names (#8976, #9026, #9040, #9106, #9123). I tried the databases today with 63 models: 54 gave the same answers as before, 3 need a broker I did not have, and 6 differed (see "Open points").

**3. One shared answer to "what does this body read and change?" (5 hours, before v1).** Against: checks that see one spelling (26 issues). It follows functions, derived fields and operations. A helper exists (`walkReachedExprs`), but only one check file uses it. Evidence: #8866, #9002, #9061, #9119, #9145, #9152.

```ddd
stamp onCreate { n := n + 1 }                         // was refused
derived up: int = n + 1    stamp onCreate { n := up } // the same mistake, was accepted (#9145)
```

**4. The language refuses a hidden change (4 hours, before v1).** Against: calls that change data inside a larger expression (#8833, #9065, #9148, #9181, #9233). Accepted today, and `q` decides whether `bump` runs:

```ddd
if q > 1 or bump(5) { n := n + 1 }
```

Instead, such a call stands alone or is the whole right side of a `let`:

```ddd
let ok = bump(5)
if q > 1 or ok { n := n + 1 }
```

**5. One outage test with one simple rule (8 hours, before v1).** Against: failure (27 issues). Two servers of the new version and one of the old; stop the database, the broker and a server, then start them again. Rule: every accepted order arrives exactly once, and no server ends. Today there is mostly one small test per old bug. Evidence: #8915, #8928, #8940, #9078, #9104. This is the node part of #3606. It costs most, but lost events hurt users most.

Changes 3 and 4 must come before v1: a stricter check later breaks models that work.

## What we should not do

- **No new large rework before v1.** Finish #7878 and `unfold`.
- **Do not forbid more names.** The generator can rename its own variables.
- **Do not remove two databases, membership or MikroORM.** Most models already work with them.
- **No large set of page pairs.** 544 React models with pairs of buttons, forms and links showed one bug, and one button alone already shows it.

After these changes, one evaluation app in a new subject and one more day of clicking show whether it worked.

## Open points

- **A decision:** with two databases, a row can be deleted while a row in the other database still refers to it. With one database the answer is 409. I found nothing about it in the language reference. Document it, or refuse the delete? It explains at least two of the six differences, probably three.
- **`per-tenant-job`** does not build with two databases. That is the known #9192. **`timer-each-tenant`** differs only because `ddd test` cannot run two databases.
- **`tenant-closed`** stops answering with two databases on Drizzle and the in-memory test database. On MikroORM with a real Postgres it passes. I did not find the cause.

## How sure is this?

I chose each cause from the issue text and compared about 20 with their fix; some fit two causes. A script read "how it was found" from the text. "One in six from the last two weeks" is my judgement. A measurement supports it: 46 % of the fixes touch mostly young code, and 37 % of the compiler is that young.
