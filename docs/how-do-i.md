# How do I…

An index that starts from what you need and points to the construct that
does it and the page that explains it. Every row describes what the
toolchain does today.

## Rules and consistency

| I need to… | Use | Read |
| --- | --- | --- |
| Keep a rule true for one record | An `invariant` on the aggregate, checked after every operation | [Invariants](language-reference/07-invariants-derived-functions.md#invariant--a-checked-predicate) |
| Validate a value wherever it appears | A `valueObject` with its own `invariant` | [`valueObject`](language-reference/03-domain-modeling.md#valueobject) |
| Refuse an action in the wrong state | A `when` gate on the operation; a `precondition` for a check that reads the arguments | [Guards](language-reference/06-behavior-and-statements.md#guards--requires-403-vs-when-409-vs-precondition-422) |
| Forbid two rows with the same key | `unique (a, b)` on the aggregate | [`unique`](language-reference/03-domain-modeling.md#unique---the-set-level-invariant) |
| Allow one open row per key, such as one running loan per tool | `unique (tool, open)` with `open: bool? internal = true`, set to `null` when the row closes: an empty value never collides. A gate `requires not (exists Loan as o where …)` does not hold this rule: it sees only the rows the caller may read | [`unique`](language-reference/03-domain-modeling.md#unique---the-set-level-invariant) |
| Keep a rule true across rows that share a key, such as no two bookings of one room on one day | Make the key an aggregate and hold the entries as its parts, so the rule is an `invariant` inside one aggregate; or check and write in a `transactional(serializable)` workflow | [`capabilities.md`](capabilities.md), [`workflow.md`](workflow.md) |
| Stop two people overwriting each other | `is optimisticallyConcurrent`: a write checks the version it read, and a stale write is refused | [`capabilities.md`](capabilities.md) |
| Change two aggregates together or not at all | A `transactional` workflow | [`workflow.md`](workflow.md) |
| Return an expected failure without an exception | An `error` record and a result of `T or E` | [`payloads.md`](payloads.md) |

## Behaviour over time

| I need to… | Use | Read |
| --- | --- | --- |
| React when something happens | An `event`, and a workflow entry that listens to it | [`workflow.md`](workflow.md) |
| Tell another deployable that something happened | A `channel` over a broker | [`channels.md`](channels.md) |
| Do something at a time (a reminder, an expiry, a nightly job) | A date field on the row, a timer that ticks, and a workflow that picks up the rows that are due | [`timerSource`](language-reference/13-workflows.md#timersource--time-as-an-event-source), [`workflow.md`](workflow.md) |
| Run a process of several stages | A `workflow` with state: one block to start it and a reaction per later stage, with compensation as a reaction to the failure event | [`workflow.md`](workflow.md#sequences-and-compensation) |

## Reading data

| I need to… | Use | Read |
| --- | --- | --- |
| Name a filter and reuse it | A `criterion`, or a `retrieval` with a sort | [`criterion.md`](criterion.md) |
| Show a joined or aggregated view | A `projection` | [`projection`](language-reference/10-repositories-and-queries.md#projection--the-read-model) |
| Put counts and sums on a home page | `dashboard` | [`scaffold-macros.md`](scaffold-macros.md) |
| Return a list in pages | The `paged` carrier | [`payloads.md`](payloads.md) |
| Read one type through its base | An abstract aggregate and `find all <Base>` | [`inheritance.md`](inheritance.md) |

## Who may do what

| I need to… | Use | Read |
| --- | --- | --- |
| Sign users in | An OIDC provider; the generated app runs the code flow | [`auth.md`](auth.md) |
| Gate an action by permission | `permissions { }` and `requires` | [`auth.md`](auth.md) |
| Limit how often a caller may do something | `rateLimited(5, per: hours(1), by: currentUser.id)` after the gates of an operation, a handler or a workflow `create` | [`13-workflows.md`](language-reference/13-workflows.md#rate-limits) |
| Let users see only some rows | Row rules in `policy { }` | [`auth.md`](auth.md) |
| Share one row with a person of its organisation, or with a partner organisation | `has sharing`, `has sharing(partners: P)` | [`auth.md`](auth.md), [`tenancy.md`](tenancy.md) |
| Hide a field from some roles | `mask unless` | [`auth.md`](auth.md) |
| Keep each customer's data apart | `tenancy using …` and `tenantOwned` | [`tenancy.md`](tenancy.md) |
| Model organisations and switch between them | The flat tenant registry and `currentTenant` | [`tenancy.md`](tenancy.md) |
| Record who changed what | `attributed` | [`audit.md`](audit.md) |
| Delete without losing the row | `softDeletable` | [`capabilities.md`](capabilities.md) |

## The outside world

| I need to… | Use | Read |
| --- | --- | --- |
| Store and serve files | A `File` field on an `objectStore` resource, and `FileUpload` on the page | [`resources.md`](resources.md) |
| Call another system's API, send mail, enqueue a job | A `resource` of kind `api`, `email` or `queue` | [`resources.md`](resources.md) |
| Write logic the language cannot express | An `extern` operation or handler, filled in by hand | [`extern.md`](extern.md) |
| Keep a hand-edited generated file | Pin it in `.loomignore` | [`tools.md`](tools.md) |

## The user interface

| I need to… | Use | Read |
| --- | --- | --- |
| Get working pages | `has pages(of: [Api]), home` on the ui | [`scaffold-macros.md`](scaffold-macros.md) |
| Change one generated page, then more | Override by name, then `unfold` | [`customization-gradient.md`](customization-gradient.md) |
| Write a page by hand | The page primitives | [`page-metamodel.md`](page-metamodel.md) |
| Keep client state across a reload | A `store` with `persist: local` | [`page-metamodel.md`](page-metamodel.md) |
| Run code on a button and handle its errors | A page `action` and `match await` | [`actions.md`](actions.md) |
| Translate the app | The string catalog and `ddd i18n` | [`i18n.md`](i18n.md) |
| Change how everything looks | A design pack | [`design-packs.md`](design-packs.md) |

## Change and operation

| I need to… | Use | Read |
| --- | --- | --- |
| Change the schema | Edit the model, then `ddd migrate add` | [`migrations.md`](migrations.md) |
| Know whether a change breaks clients or data | `ddd diff` | [`tools.md`](tools.md) |
| Find the model line behind a stack trace | `--sourcemap` and `ddd trace` | [`debugging.md`](debugging.md) |
| See logs, traces and metrics | The generated observability layer | [`observability.md`](observability.md) |
| Deploy to a cluster | `generate system --k8s` | [`kubernetes.md`](kubernetes.md) |
| Show which requirement a test proves | `verifies` and `ddd verify` | [`verify.md`](verify.md) |

What Loom leaves to other systems is on [`boundaries.md`](boundaries.md).

## In `version 1`

| I need to… | Use | Read |
| --- | --- | --- |
| Let an anonymous visitor see part of a tenant's data (a shop page, free slots, a status page) | Publish it into a tenant-less context: a listener on the tenant's `ProductPublished` event writes or removes the `PublicProduct` row, and the route that serves it is `requires true` | [`target-language.md`](target-language.md#8-authorization-identity-and-tenancy) |
| Take an anonymous request into a tenant (a booking request) | A tenant-less `BookingRequest` row; a listener takes it in with `with currentTenant = r.business { send CreateBooking { … } }` | [`target-language.md`](target-language.md#8-authorization-identity-and-tenancy) |
| Run a job for every tenant | A timer listener that loops `for o in Org.all()` and enters each tenant with `with currentTenant = o.id { … }` | [`target-language.md`](target-language.md#8-authorization-identity-and-tenancy) |

```text
context Storefront {                      // no multitenancy: anyone may read it
  aggregate PublicProduct has crud { shop: string  name: string  price: Money }
}
workflow Publish { on(e: ProductPublished) by e.product { send UpsertPublicProduct { … } } }
```
