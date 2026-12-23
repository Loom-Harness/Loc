## Step 9: the four gaps closed for the chosen shape, and what the real change costs (ARCHB9)

**The chosen shape holds for all four gaps.** On two booted apps every answer matches today's app, except where today's app is wrong or refuses the model. 70 of the 78 corpus models that have a gate convert and type-check. No gate with `exists` is checked early in the booted apps, so the second query accepted in decision 6 is mostly avoided. Nothing here is wired into `generate system`; the call sites are still rewritten by a script.

### What each gap looks like

**Generic update.** The function takes only the fields to change, merges them with the stored row, and judges the gate on the result.

```ts
updateNote(caller, note, { size: 3 });
await notes.save(note);
```

- Order of answers, unchanged: a malformed body is 422, then 403, then 404, then 409.
- **A field with `mask unless`:** a caller who cannot read `secret` still gets 403 for sending it, and can leave it out. This is one of the update's own gates, inherited from the field's `mask unless`, and it is today's documented behaviour. Decision 4 refused a new per-field concept, not this.
- Open PR #8001 adds `n.patch(cmd)` and `n.update(cmd)`, which are not on `main`. The same function fits both, but I could not test them.

**Remove.** The store takes only what `destroyNote` returned.

```ts
await notes.remove(destroyNote(caller, note));
```

A workflow deletes only when it commits. It keeps the returned value and removes it then, so the gate is still judged at the statement.

**Gates that query the database** (`requires exists …`). The function is async and takes the database handle.

```ts
await relabelNote(tx, note, "x");
await notes.save(note);
```

- **Known limit, a forgotten `await`:** on an operation the compiler does not catch it. `save` then throws when it runs ("relabelNote was not awaited before the row was saved"), and nothing is stored. On create and remove the compiler does catch it. This is a risk for hand-written code only: for generated calls, one and the same test decides that the function is async and that the call gets `await`.
- **Second query:** not needed on operations and removes whose gate reads the row. The route hands its version check to the function, which runs it after the gate, so 403 still comes before 409.

**Event-sourced create.** `newLedger(caller, { owner })` checks the gate before the first event. Node refuses such a gate today (`loom.target-unsupported`); this would lift the refusal. The booted app answers 403 and 201.

### Also closed

- **Lists.** Today `order.tags.push("x")` followed by `save` changes a row without any operation. The read-only row now has read-only lists.
- **Reactors.** Booted: the operation is judged as the system user, and the create is not gated, as decided.
- **Import refusal.** A check refuses a module that imports an aggregate's class or makes a caller, unless it is a gates, repository or entry module. It reads hand-written files too. It is a function with tests, not part of the generator.

### What the method does not show

From the independent review, checked one by one:

| Point | Result |
|---|---|
| No reactor in the model | Right for the first model. Now booted |
| Every body makes its own caller; tenant is always null | **Still true.** The entry and its body share one file, so "a body cannot make a caller" is not shown. The import refusal cannot help inside one file. What would prove it: the body in its own module, which receives `caller` as a parameter and may not import the makers |
| Only whole-statement calls were rewritten | `const r = o.settle(…)` and `return o.x(…)` are now covered. An operation inside a larger expression is not |
| Own-operation calls, `requires` in the middle of a body | The corpus has none of either |
| Abstract aggregates | **Not covered** (16 in the corpus): the shared base reader still returns the domain class |
| Parts reachable from a read-only row | Not a hole: a part has only getters. `note.lines[0].text = "x"` does not compile |
| MikroORM writes a change without `save` | **Not so.** Its repository builds a separate domain object, and `save` writes it explicitly. The adapter itself was not converted |
| `can_<op>` probes (7 in the corpus) | **Not converted.** They only answer a question, but they keep a second copy of the gate |

The 8 corpus models that do not convert:

| Model | Why | Kind |
|---|---|---|
| `exists-cross-context` | a gate asks another context's store | **needs a design answer** |
| `exists-quantifier` | a `when` rule queries the database, between the gate and the call | **needs a design answer** |
| `tenant-links` | one repository writes another aggregate's new rows, so no create gate is named for them | **needs a design answer** |
| `observe-write` | the observer hook still takes the domain class | prototype limit |
| `inheritance-read-gates` | the shared base reader still returns the domain class | prototype limit |
| `policy-document` | the document repository was not converted | prototype limit |
| `tenancy-hierarchy` | an operation on a loop variable was not rewritten | prototype limit |
| `domain-services` | a missing type import | prototype limit |

### Size

- The 78 gated corpus models: 278,936 generated code lines today, 290,862 converted, **+4.3%**. The 1.2% in the earlier comment counted only the gates modules, over all 320 models.
- Prototype emitter: 825 lines, most of it the script that rewrites call sites and would not be kept.

### The real change, file by file

Site counts are from the code. The size column is my judgement, not a measurement.

| File | What changes | Size |
|---|---|---|
| new gates builder | the generated functions, one module per aggregate | about 300 new lines |
| `workflow-builder.ts` | call gates, creates, 2 delete sites, 5 save sites, staged deletes; the row check by class | large, riskiest: 4,883 lines, other lanes in it |
| `routes-builder.ts` | gates of create, operation and destroy; 1 create, 2 delete, 3 save sites; `can_<op>` | large, mostly removal |
| `explicit-handlers-builder.ts` | 2 save sites, the merged arguments of an update; most calls come from the workflow builder | medium |
| `hatch-wrapper.ts` | hand over `caller` instead of the user; new types in the stub | small |
| `workflow-eventsourced-builder.ts` | 1 create | small |
| Five Drizzle repository builders (save, document, embedded, event-sourced, find) and the port builder | `insert`, `remove`, marked rows | medium |
| Four MikroORM repository builders | the same again | medium |
| `base-reader-builder.ts`, `emit/observe.ts` | read-only rows | small each, not prototyped |
| `emit/aggregate.ts` | drop the event-sourced create gate from the fold | small |
| `aggregate-wire.ts` | takes the read-only row | small |
| `emit/seed.ts`, `emit/tests.ts`, `emit/integration-tests.ts` | seeds use `newX`; model unit tests stay on the domain class | small to medium |
| `ts-output.ts` | the import refusal for generated modules | small |
| `src/cli` | the import refusal for hand-written files, which the output map never sees | small, new |

**Order I suggest:** gates builder and repositories first, with the old methods still there; then routes, handlers, workflows, one PR each; then remove the old methods and turn on the import refusal. Until that last PR a missed call site still compiles, so the last PR is the one that proves this class of bug closed.

### Issues filed

- #8101: a hand-written handler can skip a gate.
- #8109: two role gates on one update do not compile on node. The generated functions avoid it.

---
_Generated by [Claude Code](https://claude.ai/code)_
