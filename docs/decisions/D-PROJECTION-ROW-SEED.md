# D-PROJECTION-ROW-SEED — what a fresh projection row starts at

**Reference:** [ch 10 § Folded — `key:` + `on(e: Event)`](../language-reference/10-repositories-and-queries.md#folded--key--one-event)

**Status:** owner ruling, 2026-11-13.

**Decision.** When a fold allocates a row for a new key, each non-key column
starts at a value `foldRowSeeds` (`src/ir/plan/projection-fold.ts`) decides:

- a field with a declared default starts at it;
- a required field whose type has a neutral zero starts at it: `0` for an
  int, long, decimal or money, `false`, `""`, the empty list;
- an optional field starts null until a fold writes it.

A required field whose type has no neutral zero (a datetime, a date, an enum,
an id, a value object) and that declares no default is refused
(`loom.projection-field-no-start`, `foldRowUnseeded`): a required column never
starts null. Declare its default, or make it optional. A `+=` or `-=` on an
optional field without a default is refused
(`loom.projection-accumulate-optional`): it has no value to start from.

So a stored row holds a value in every required field, and the api answers it as
required and non-null. An optional field, and one a mask may hide, may be `null`.

**Why.** One backend started an unwritten int at `0` and the others at null,
so the same read answered differently. A running total also needs a defined
start. A datetime, enum or id has no value that means "nothing yet", so
inventing one (the current instant, the first member) would read as data, and
starting it null would break the field's own declaration: the model asks the
author to say which.

**Projections only.** The state of a workflow and the fields of an aggregate have no
neutral zero: the model says each first value, or the field is refused
([a server-owned field](../language-reference/03-domain-modeling.md#a-server-owned-field-must-have-a-value),
[a state field](../language-reference/13-workflows.md#a-state-field-must-have-a-first-value)).
A `create` starts those, and its body can assign the value. No statement starts a
projection row: the first event of its key does, whichever that is.

**Enforced by:** `test/fixtures/corpus/projection-fold-initial-values.ddd`, `test/ir/projection.test.ts`
