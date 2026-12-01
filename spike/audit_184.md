# Audit: how each relayed row was ruled

This covers every rulings-log row that was logged as "made in the … design session; relayed by that session". Each row is checked against the design session's own transcript, every page read back to the start of the session.

**Classes**
- (i) asked as a question of its own
- (ii) one of several questions answered in the same dialog
- (iii) part of a bulk approval
- (iv) cannot tell

**Marks**
- **rec**: the session marked the option "(Recommended)".
- **NOT-REC**: the owner picked another option.
- Unless a row says otherwise, the owner picked the recommended option.

## B-1. Boundaries (session_01EvP37Ge46N1G46FeaKQrTt; 378 events, 23:48 on 16 Nov to 00:37 on 17 Nov, UTC)

The owner answered seven dialogs between 00:06 and 00:34. The first took about ten minutes; each later one took one to three. Nowhere did the owner answer "continue with recommended" or anything like it. The one bulk approval is row 218.

| row | class | question → owner's literal answer |
|---|---|---|
| 187 | ii (four questions, A1–A4) | 00:06 "A1 — Default visibility of a declaration inside a context?" → "Internal; `published` (Recommended)". Option text: "`published` on any kind opens it to other contexts — same word as events. 14 models get the word." |
| 188 | ii, **qualified answer, never asked again** | "A2 — Which kinds can be published (behaviour is never)?" (rec "VO, enum, records, events, aggregate") → **"Recommended would look good, but Published aggregate? What?"** Only the aggregate part was asked again. The list of value objects, enums and records went into the row as if picked. |
| 189 | ii | "A4 — How is a foreign declaration written outside its context?" → "Always `Context.Name` (Recommended)". |
| 192 | i (asked again) | First answer: "Maybe we need at the end concept of a shared kernel…? Sounds like „yes” but published aggregates sounds weird. So maybe always referable (like now?)". At 00:15:47: "A3 — May another context hold an aggregate's `X id` … without any word on the aggregate?" → "Yes, always referable (Recommended)". |
| 197 | i (asked again) | First answer: "We just decided that we can refer to anything I guess?". Then "A5 — Types that no context owns…" → **"Root level stays ambient"** (NOT-REC; rec was "None: put them in a context"). |
| 219 | owner text | 00:20:51: "I still consider shared kernel but that would require research how to cope with libraries etc". |
| 201 | ii (B1, B2) | "B1 — Where is each context's published surface listed?" (rec "Contract + derived map") → **"Why it needs to be „listed”? Compiler will cope"** (the owner's own words). |
| 202 | ii | "B2 — What does a change to a published declaration cost?" (rec "`ddd diff` classifies it") → **"Compiler only"** (NOT-REC). |
| 203 | ii (C1–C3) | "C1 — May a projection `join`/`from` another context's aggregate (read its tables directly)?" → "No, refused (Recommended)". The other options were "Via a published DB view: … per-language on five ORMs + view migrations" and "Via a published batch query". **Nothing said the database-view option was the agreed 11 Nov design (#5249).** |
| 204 | ii | "C2 — Who may send a query to another context in the same deployable?" → "Any body (Recommended)". |
| 205 | ii | "C3 — Whose access rules apply inside a sent query?" → "The caller's (Recommended)". The row's "which must be published or built-in (row 188)" was not in the question. |
| 206 | ii (D1, E1) | "D1 — Translating another context's published type into your own?" → "Convention, no construct (Recommended)". |
| 207 | ii | "E1 — Is a subdomain a visibility level?" → "Grouping only (Recommended)". The option text read "sibling-only views plan dropped". The chat described #5249 and #5377 only as "The plan … where siblings in one subdomain may join each other's views, goes". **Neither said it was the owner's own earlier decision.** |
| 208 | ii (F1, F2) | "F1 — Shape of each generated backend project?" → "Folders by context + import census (Recommended)". The chat listed the #5219 override and the removal of `directoryLayout:` as consequences. **Not asked:** that #5377's agreed layering inside a context was being dropped. |
| 209 | ii | "F2 — Migrations?" → "Chain + owner per context (Recommended)". The option text said "History stays one table per deployable". It did not say that #5380 had agreed one history per context. |
| 210 | i | "G — What is fixed now, ahead of the build order?" (rec "C1 refusal + Java bug now") → **"Nothing now"** (NOT-REC). The owner added: "(Of course file the bug if not yet done)". |
| 218 | **iii (bulk)** | "Do these four rewrites (plus the C1 fixture move) look right as the shape every shipped model takes?" → "Yes, final". The row also records "Superseded: #5249's read port / matrix / `readers: own\|module`; decision-queue items T2/T3 of #6117". **No question contained that list.** |

Rows whose only source is the note's own text, with no owner message beside them:
- the "Superseded:" sentence in 218;
- 205's "must be published or built-in";
- 188's list of kinds;
- 208's consequences for #5219, #5377 and #5378;
- 209's history-table choice.

## B-2. Other design sessions

**Headline.** There was almost no bulk approval. Owner free text was usually followed by a second dialog before the row was logged. The real gaps are two:
- rows that carry text no question contained;
- options that did not say they would reverse one of the owner's own earlier rulings. Each such option described the old behaviour as "today".

**Eventing** (session_01EvP37KV6Rin9GcquotSJTG; 491 events)
- (ii), rec: 158–164, 166–168, 176, 177, 180–183, 185, 186, 190, 191, 193–196, 199, 200, 211–217.
- (iv): 165 and 178 were not in this session.
- 179 (i), after objections from the owner:
  - "Why event to one channel? Present me more rationale";
  - "I don't get it why new keyword. And „channels" that I removed - maybe too fast?";
  - "Keep asking".
  - Then the owner picked "K1 lists back (Recommended)".
- 184 (i), after the owner wrote: "These are stateless reactors? Is that new language surface? Let's not add language features randomly. Sounds like sugar for stateless workflow?".
- 198: NOT-REC, "I1b nothing now".
- 215: "Hand over (Recommended)", the design-closed approval.
- Earlier rulings that the options did not show:
  - 200: "I2d skip missed" was the cron extension #6117 J2 had recommended (the 9 Nov owner ruling D-TIMER-SINGLE-FIRE covers `every:` only).
  - 211: "From the broker: As today" (the delivery-uniformity reason was not given).
  - 214: "From the beginning" (D-KAFKA-START-OFFSET, owner 28 Sep).
  - 190: the #4073 upcasters.
- Text that went beyond the option: 160 ("removes the `retention` knob"), 164, and 179 (the four compile errors).

**Transactions and the command model** (session_01EvP37EoDTQmtdzg7kuxa8Q; 369 events)
- (i): 114, 139, 149. All other rows are (ii).
- NOT-REC: 123 "Nothing extra", 126 "Keep `transactional`", 131 "Yes, one way to issue a command", 139 "J1: allow when same storage", 143 "Compiler picks".
- **Row 136**, the largest change:
  - The question: "May a workflow body still change aggregates directly (load + operation call, written at its end), or must every change go through a sent command?"
  - The options: "Both (Recommended): … No rewrite of the 71 writing workflows." and "Only through commands: … all 71 writing workflows rewritten".
  - The answer: **"Only through commands"** (NOT-REC). No reason was typed.
  - The owner later added: "Btw workflows can update their state, call apis, compute expressions and have ifs. So there is much more happening inside than sends."
- Owner text that shaped rows:
  - 125: "Maybe step that can be named + transaction VS Atomic Keyboard"
  - 128: "How routes call commands? Why we would call commandhandlers? We issue commands, handlers will catch them (mediator)"
  - 137: "Recommended. By only one context sends only? If all contexts would be single DB, then it still possible to make a transaction"
  - 139: "that's a great gift … It is Awesome."
  - 143: "Can't we we use outbox or something use any context"
  - 146: "Why new verbs? Can't it reuse „send”?"
  - 148: "Not sure. Think more what would be natural here."
- 127: the same dialog carried "We will keep thinking, seems D2".
- Text in no question:
  - 128: "zero or two handlers refused"
  - 148: its list of rows it supersedes
  - 123: "`«tx»` label stays"

**Compensation** (session_01EvP37JnME3vVJVf3Vb1wMh; 928 events)
- (i): 232. (ii), rec: 223, 224, 226–229, 231.
- 230: picked after the owner said "I don't know yet. Need more input. Research maturę systems".
- **225: NOT-REC, "H2 always 202"** (rec "H3 model decides"). The H2 option said "Every caller and scaffolded page must poll." The row's "run route shows …" text comes from the H3 option.

**Identity** (session_01EvP37FAvuv2cAjDL1sXfyW; 363 events)
- All rows (ii), rec, except **257 NOT-REC "None now"**.
- Rows picked only after the owner's own text:
  - 234: "I do not know yet. Do not extend language surface in such random way for sure"
  - 235: "System but no new surface i would say"
  - 236: "Think what really fits Loom and Looms philosophy"
  - 237: "Data about a person lives in a tenantOwned - no necessary and not always, right?"
  - 238: "How I would be able to still get more data just in case?"
  - 243: "I need more context, i don't remember for what those memberships were"
- **Row 238's "Supersedes #4085" was never asked.** It was dropped from the version of the question the owner answered.

**Hand-written code** (session_01EvP37JFSrk8qBgJ5zN1hGq; 403 events)
- All rows (ii). NOT-REC: 259 "Drop the function hatch", **277 "Also run mypy in the Python build"**, 283 "Nothing now".
- **Row 287:** the owner wrote "Edit the manifest OR Sidecar. Can we make it work?", then picked "Both, sidecar where native (Recommended)". The owner's 10 Nov Renovate and sidecar ruling appears in the session's own tool output but **never in a question or in the chat**.
- 286's "Settles decision-queue item O3" was never asked.

**Authorization narrowing** (session_01EvP37Era7TWFGWMqWicTDu; 502 events)
- **310:** the first answer was "Respelled? Examples". On the second asking: "A: split law (Recommended)". Option B read "keep today's OR law". It never said this was D-SHARING, pinned by owner ruling on 2026-11-09.
- 311, 313, 314, 320, 321, 325–328: (ii). 312: (i); the row adds "Departs from row 172".
- **315 (i):** "(a) Unchecked foreign id (Recommended)". The question did not mention the owner's 13 Nov ruling that made `loom.tenancy-ref-unresolvable` an error.
- **335 (iii):** "Accept all; design complete". It covered five points that the session itself called "not asked":
  1. the write law mirrors the read law;
  2. reference admission includes the caller's reach;
  3. deny wins over shares and `crossTenant`;
  4. per-part filters on every backend;
  5. one census.

## B-3. Frontends and promise testing

**Frontends** (session_01EvP37J8oWbtQKbv5B2PnGQ; 931 events)
- The owner's guidance at 08:08: "Remember that you can question meaning and reasonablity of the whole design (if something doesn't fit złom philosophy especially)".
- (ii), rec: 329, 330, 342–344, 347–350, 354, 381–384, 387, 389–392. Text that went beyond the options:
  - 349: lifts the org-read refusal;
  - 383: "Flutter's warning goes";
  - 387: lifts `loom.gateway-targets-mixed`, without naming row 80's refusal;
  - 391: never names row 108's "separate feature" (#6208);
  - "P-UI-n" ids.
- Rows asked again after the owner's own text:
  - 338: "Isn't really backend api shaped? Commands / queries are internal impl" → "Yes, API-shaped".
  - 339: "Shouldn't it be more hook like?" → "Handles, inline also allowed" (NOT-REC).
  - 345: "Step names are command names? Why?" → "Full step list for everyone" (NOT-REC).
  - 355: "Why recommended was recommended?" → rec.
  - 356: "One UI would know about other UI? … think about it deeper" → rec. Then the owner wrote: "Wait. Front door apps generated it? Maybe it should be some macro then".
  - 380: "This is no how looms macros look like ?", then "Full example plx" → "Hand-written `apps {}` block". The row adds rules that no option contained.
  - 388: "Think about whole. But probably at first (1)". Only an open point was kept.
- 393 (i): NOT-REC, "All fields, defaulted ones optional".
- 395 (i): rec.
- **394 (iii):** "Complete — hand over". It also records "hand-written UI needed no new ruling" and the P-UI promises, which no question covered.

**Promise testing** (session_01EvP37J1g8Qf8xdc3GU3HNf; 1,275 events)
- (ii), rec: 303–305, 316–319, 322–324, 331–334.
- In the 303–305 dialog the owner asked: "What…? Like no runs at all? So from where the green checks in merge queue and merges came from?". No row reflects this.
- **336, a mix of (ii) and (iii):**
  - P-1 to P-8 and P-10 were each answered "Enter now (Recommended)", in three quick dialogs.
  - **P-9 was never asked as a promise.**
  - The P-ids and the "BROKEN" wording come from the session.
- **337 (iii): "Complete, hand off".** The row says timers "settle elsewhere". The owner then kept going on timers in the same session ("Rethink the whole thing"), and that discussion became rows 357–360.

## Summary for the re-review

- **Bulk approvals:** 215, 218, 335, 337, 394.
- **Rows carrying the most text no question contained:** 188, 218, 238, 136, 380, 394, 336, 128, 148, 286.
- **Rows where the old idea was an earlier ruling or agreed plan that the question did not show:** 200, 203, 207, 209, 211, 214, 238, 287, 310, 315, 387, 391.

The question-and-answer extracts behind these tables are kept in the audit session's scratchpad (`sess/*.md`).

---
_Generated by [Claude Code](https://claude.ai/code)_