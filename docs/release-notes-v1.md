# Loom 1.0 release notes

## What Loom is

Loom is a language for Domain-Driven Design. A `.ddd` model describes a system: its bounded
contexts, what each one stores and does, the APIs and pages that serve it, and the deployables that
run it. The compiler generates the backends, the frontend, the database migrations and a
`docker compose` stack from that one model. The generated code is yours (MIT); see the
[licence FAQ](license-faq.md).

Start with the [quickstart](../README.md#quickstart). The language is described in
[`language-reference/`](language-reference/README.md).

## What version 1 promises

The promise covers node with React and the `shadcn` pack. The experimental targets are left out of
it: a 1.x release may start refusing something there or change what it generates for them, and the
release notes say when it does.

- A model states its language version: `version 1`, the first line of the root file. Toolchain
  1.x.y compiles `version 1`.
- A 1.x release may refuse a model that an earlier 1.x accepted **only if that model's generated app
  never built**. Everything else that validates under `version 1` keeps validating.
- On the supported pair, a change that stops a model validating, or that `ddd diff` classes
  `breaking-for-clients` or `breaking-for-data`, takes a new major version. It is a clean break with a
  published change list: there is no deprecation period and no `ddd upgrade`.
- On node, a minor release does not change the signatures your hand-written code is compiled
  against.
- `loom.*` diagnostic codes are stable within a major; message text is not.

## What is supported

**Supported:** the node (Hono) backend with the React frontend and the `shadcn` design pack. Every
construct is rendered there.

**Experimental:** the .NET, Phoenix, Python and Java backends; the Vue, Svelte, Angular, Feliz and
Flutter frontends; and the Mantine, Chakra and MUI packs on React. They are frozen: they get no new
rendering and no bug fixes, and they refuse, with an error, what they do not render. Generating for
one gives one general warning that the target is experimental. Their open problems are the
[`frozen-target`](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Afrozen-target)
issues.

## Known limits

- **No gateway.** `platform: gateway` is refused; a model has one front door per web deployable.
- **No data pages on experimental frontends.** The frozen UI targets and React packs render no data
  pages (lists, detail pages, forms).
- **No tenant switch without the registry.** A deployable that does not host the tenant registry
  cannot write `with currentTenant = x { … }`.
- **Not in 1.0:** workflow steps (`step`, `undo`, `final`), crypto-shredding, `decimal(p, s)`, time
  zones, self-service tenant sign-up, invitation links, user-defined generics.

[`boundaries.md`](boundaries.md) lists what Loom leaves to other systems.
