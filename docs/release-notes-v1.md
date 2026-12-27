# Loom 1.0 release notes

## What Loom is

Loom is a language for Domain-Driven Design. A `.ddd` model describes a system: its bounded
contexts, what each one stores and does, the APIs and pages that serve it, and the deployables that
run it. The compiler generates the backends, the frontend, the database migrations and a
`docker compose` stack from that one model. The generated code is yours (MIT); see the
[licence FAQ](license-faq.md).

Start with the [quickstart](../README.md#quickstart). The language is described in
[`language-reference/`](language-reference/README.md). A model written before 1.0 follows the
[upgrade page](upgrading-to-v1.md).

## What version 1 promises

The promise covers node with React and the `shadcn` pack. The experimental targets are left out of
it: a 1.x release may start refusing something there or change what it generates for them, and the
release notes say when it does.

- A model states its language version: `version 1`, the first line of the root file. Toolchain
  1.x.y compiles `version 1`.
- A 1.x release may refuse a model that an earlier 1.x accepted **only if that model's generated app
  never built**. Everything else that validates under `version 1` keeps validating.
- On the supported pair, a change that stops a model validating, or that `ddd diff` classes `breaking-for-clients` or
  `breaking-for-data`, takes a new major version. It is a clean break with a published change list:
  there is no deprecation period and no `ddd upgrade`.
- On node, a minor release does not change the signatures your hand-written code is compiled
  against.
- `loom.*` diagnostic codes are stable within a major; message text is not.

## Behaviour changes to check

A model written before 1.0 can parse and still behave differently. Check these (the full list is on
the [upgrade page](upgrading-to-v1.md#behaviour-that-changes-under-an-unchanged-model)):

- Comparing an absent number is false: `invariant n <= 10` on an `int?` now refuses a row without
  `n`; write `n == null || n <= 10` to let it stay empty.
- A precondition's public code names its operation
  (`Catalog.Product.reprice.rule.someQty`): run `ddd i18n sync`, and update a client that compares
  the codes.
- More page texts on React are translatable (conditionals, `error:`, `toast(…)`, displayed state):
  `ddd i18n check --strict` fails until the new keys are translated.
- A workflow route's `operationId` is the name a page or test calls (`startPlaceOrder`, not
  `placeOrderWorkflow`): regenerate clients built from the API document.
- Page sorting is `sortKey` / `sortDir` in a model and in hand-written code (`request.sortKey`);
  the HTTP query is still `?sort=…&dir=…`.
- An `ignoring tenantOwned` read sees only committed rows, not rows the same request has written and
  not yet committed.
- **Pending, not in a build yet:** the database schema of a tenant system changes. The tenant field
  is `tenant: <Registry> id`, every reference column is named `<name>_id`, and "no tenant" is `NULL`.
  See [an existing database](upgrading-to-v1.md#an-existing-database).

## What is supported

**Supported:** the node (Hono) backend with the React frontend and the `shadcn` design pack. Every
construct is rendered there.

**Experimental:** the .NET, Phoenix, Python and Java backends; the Vue, Svelte, Angular, Feliz and
Flutter frontends; and the Mantine, Chakra and MUI packs on React. They are frozen: they get no new
rendering and no bug fixes, and they refuse, with an error, what they do not render. Generating for
one gives one general warning that the target is experimental. Their open
problems are the
[`frozen-target`](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Afrozen-target)
issues.

## Known limits

- **No gateway.** `platform: gateway` is refused; a model has one front door per web deployable.
- **No data pages on experimental frontends.** The frozen UI targets and React packs render no data
  pages (lists, detail pages, forms).
- **No editing of a contained part in place.** `bill.city := t` is refused. Replacing the part gives
  it a new id.
- **No tenant switch without the registry.** A deployable that does not host the tenant registry
  cannot write `with currentTenant = x { … }`.
- **Not in 1.0:** workflow steps (`step`, `undo`, `final`), crypto-shredding, `decimal(p, s)`, time
  zones, self-service tenant sign-up and invitations, user-defined generics.

[`boundaries.md`](boundaries.md) lists what Loom leaves to other systems.
