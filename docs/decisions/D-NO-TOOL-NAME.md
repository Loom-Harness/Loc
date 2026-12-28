# D-NO-TOOL-NAME — generated output carries no tool name

**Reference:** none — naming rule for generated artefacts; nothing a model says or means

**Status:** PINNED — the rule, the reserved table namespace, the owner's rulings on root namespaces, CSS and the clean break, and the old→new mapping below (signed by the owner). A row marked *default* is the default the owner signed; the train that renames it may revise it. Each rename train repeats the exact old and new names it lands in its PR.

**Problem.** A generated project is code a team owns. The compiler's name in its tables, types, headers, environment variables, helpers, file names and comments marks it as tool output, leaks into wire contracts between deployables and into persisted data, and takes names a user's model can collide with.

**Rule.** No backend or frontend emits the tool's name (`loom`, any case) into generated source, SQL, configuration, compose / Helm / Kubernetes files, HTTP headers, routes, environment-variable names, broker topology, log and trace keys, browser storage keys, file or directory names, or comments.

- **Runtime-owned tables** take a reserved `_` prefix and no product or library name. On node they live in a schema named after the deployable, with a `__` prefix (`"<deployable>".__outbox`, `__inbox`, `__timer`, `__timer_runs`, `__seed`, `__idempotency_key`, the ledger `__migrations`), so several deployables share one database; a frozen backend keeps `_outbox`, `_inbox`, `_timer`, `_timer_runs`, `_migrations`, `_seed` unqualified in `public` ([system tables](../migrations.md#system-tables)). Table names starting with `_` belong to the runtime; a user declaration whose derived table, or a `tablePrefix:`, starts with `_` is refused as `loom.persisted-table-reserved`.
- **Generated types and UI components** take role names with no prefix (`Money`, `EventEnvelope`, `OutboxMessage`, `DataTable`, `AppForm`). The names are reserved through the symbol plan (`src/generator/_symbols/plan.ts`), which disambiguates or refuses a user type of the same name in one place per target.
- **Root namespaces derive from the system name.** Where a target needs a root namespace (a Java package, an Elixir module root, a Helm chart's helper prefix, a package name, a browser-storage key, a broker vhost), it is spelled from the model's system name, lower-cased or cased per the target, with no new language knob. The runtime names that carry it — the broker topology (exchanges, topics, dead-letter and retry names, the virtual host), the CloudEvents `source` and the browser storage keys — take the system's namespace: its name in lower snake case, `[a-z0-9_]` only, `app_` before a leading digit (`ShopFloor` → `shop_floor`), from `systemNamespace` (`src/util/system-namespace.ts`).
- **CSS classes, design tokens and data attributes** take the `app-` prefix: `app-btn`, `--app-primary`, `data-app-title`.
- **Headers, routes, environment variables and helpers** take neutral names, idiomatic per target language, checked for collisions with user-declared names (through the symbol plan), with well-known names that mean something else, and with each target's reserved words.
- **Clean break.** A rename lands without compatibility code: no read-both window, no alias. Every rename that resets durable state is listed under "Durable state a rename resets", and the step that lands it says so in its PR.
- **Out of scope:** `loom.*` diagnostic codes in the compiler's own reports, `LOOM_*` variables that gate this repository's test tiers, compiler-internal types, and names the user's own model spells (a system called `LoomLanding`).

**Enforcement.** `test/system/tool-name-census.test.ts` (the `corpus` project) generates every tracked `.ddd` — a `__PLATFORM__` fixture on all five backends — plus the `ddd new` starter on every backend × design pack, and holds every tool-named name in the output against the shrink-only allowlist `test/system/tool-name-census.allowlist.ts`: a name no row covers fails, and a row nothing reaches fails as stale. `tool-name-census-fast.test.ts` runs a fixed sample in `npm test` and checks new names only. `test/_helpers/tool-name-scan.ts` defines what a name is.

**Comments.** A comment in a generated project says what that app does and why, for the people who run it. It names no ticket or rule id, no file the project does not have, no other backend, and neither the compiler nor its playground. The two censuses read the comments of every Hono backend and every React app on the `shadcn` pack from the trees they already generate (`test/_helpers/comment-leak-scan.ts`); there is no allowlist. A comment the user wrote in the model is theirs and is skipped.

**Dependencies.**
- Runtime tables are renamed as a clean break: the new names apply, and an existing database gets them dropped and recreated under `--allow-destructive`. No rename path for them is built in `MigrationsIR`.
- Backend types and helpers move through the symbol plan's per-area lanes; until a lane covers an emitter, that emitter's names stay listed.
- The consumer inbox replaces `__loom_fold_inbox` with one inbox table; its name follows the outbox (`_inbox`) and the allowlist follows `main`.
- Cross-deployable names (headers, environment variables, CloudEvents attributes, broker topology) change on every backend in one change so a stack generated by one compiler version stays consistent.

## Durable state a rename resets

Each of these is a clean break: the step that renames it resets the state below on an existing deployment.

| name | state reset | step |
|---|---|---|
| `loom.<Context>.<Channel>.<deployable>` (kafka consumer group, rabbitmq durable queue) | committed offsets / queued messages: consumers restart from the configured start offset, unacked messages stay in the old queue | 3 |
| `loom.<Context>.<Channel>` (exchange / topic), `loom.dlx`, `loom.dlq.<queue>`, `loom.retry.<queue>`, vhost `/loom` | broker topology is re-declared under new names; parked dead letters stay in the old DLQ | 3 |
| `__loomOrigin` (key inside persisted outbox payloads) | outbox rows written before the rename lose their origin on relay | 3 |
| `__loomEventId` (node workflow event payloads) | in-flight workflow events get a fresh event id (dedupe misses once) | 3 |
| `loom.locale`, `loom_locale` (localStorage, cookie) | each user's saved locale choice | 3 |
| `loom.store.<Store>` (localStorage) | each user's persisted store drafts | 3 |
| `app.kubernetes.io/managed-by: loom`, Helm helper names | label selectors on an existing release; a Helm upgrade re-creates selector-bound objects | 3 |
| `loom.correlation_id`, `loom.scope_id`, `loom.actor_id`, tracer / logger `"loom"`, telemetry `[:loom, …]`, `loomCatalog` logger | dashboards, saved queries and alerts keyed on the old names | 3 |
| `loomDemoTenant` (seed dataset), `LOOM_SEED` | a deployment selecting the dataset by its old name seeds nothing | 3 |
| `__loom_migrations`, `__loom_seed`, `__loom_outbox`, `__loom_timer`, `loom_timer_runs`, the inbox | the tables are dropped and recreated under `--allow-destructive`: the ledgers and queued rows are lost | 2 |
| `"LOOM"` (Dapper boot advisory-lock key) | two instances on different versions do not exclude each other during one rolling deploy | 3 |
| Java package root `com.loom.<app>` | serialized Java class names (none persisted today) | 3 |

## Mapping

Steps refer to the rename lane: 2 tables, 3 wire names and deployment configuration, 4 backend types and helpers, 5 frontend components and design packs, 6 prose. `<system>` is the model's system name, cased per target (`shop`, `Shop`); `<app>` is the deployable's OTP app / project name.

### Tables and indexes — step 2

| old | proposed | sure? |
|---|---|---|
| `__loom_outbox` | `_outbox` | yes |
| `__loom_outbox_pending_idx` | `_outbox_pending_idx` | yes |
| `__loom_fold_inbox` / `__loom_inbox` | `_inbox` | yes |
| `__loom_timer` | `_timer` | yes |
| `loom_timer_runs` | `_timer_runs` | yes — today a user aggregate `LoomTimerRun` takes this name |
| `__loom_migrations` | `_migrations` | yes |
| `__loom_seed` | `_seed` | yes |
| `CreateLoomOutbox`, `CreateLoomFoldInbox` (Ecto migration modules) | `CreateOutboxTable`, `CreateInboxTable` | yes — the `Table` suffix keeps them apart from a user aggregate `Outbox`'s `CreateOutboxes` |
| `LoomMigration` (.NET migration-ledger entity) | `SchemaMigration` | yes |
| `<ts>_create___loom_outbox.exs` (file) | `<ts>_create__outbox.exs` | yes |

### Wire names — step 3

| old | where | proposed | sure? |
|---|---|---|---|
| `x-loom-test-reset` (header), `x_loom_test_reset` (FastAPI param) | test-reset route | `x-test-reset-token`, `x_test_reset_token` | yes |
| `/__loom/test-reset` | every backend | `/__test/reset` | yes |
| `x-loom-dev-claims` | dev-stub auth, every backend + frontends | `x-dev-claims` | yes |
| `x-loom-attempts` | rabbitmq retry header | `x-delivery-attempts` | default; the owner may revise it in the train that renames it — RabbitMQ owns `x-delivery-count` (quorum queues, a different counter); the names do not clash |
| `x-loom-cache` | by-id cache response header | `x-cache-status` | default; the owner may revise it in the train that renames it — not `x-cache`, which CDNs and Varnish overwrite |
| `loomchannel` (CloudEvents extension) | channel envelope, every backend | `channel` | yes |
| `loomkey` (CloudEvents extension) | kafka partition key | `partitionkey` | yes — the CloudEvents Partitioning extension's own attribute |
| `loomcausedby` (CloudEvents extension) | originating user id | `causedby` | default; the owner may revise it in the train that renames it |
| `/loom/<context>` (CloudEvents `source`) | channel envelope | `/<system>/<context>` | default; the owner may revise it in the train that renames it |
| `/loom` (rabbitmq vhost) | compose, Helm, k8s, broker-init | `/<system>` | default; the owner may revise it in the train that renames it |
| `loom.<Context>.<Channel>[.<deployable>]` | broker exchange / topic / durable group | `<system>.<Context>.<Channel>[.<deployable>]` | default; the owner may revise it in the train that renames it |
| `loom.dlx`, `loom.dlq.<queue>`, `loom.retry.<queue>` | rabbitmq topology | `<system>.dlx.<deployable>`, `<system>.dlq.<deployable>.<address>`, `<system>.retry.<queue>` | default; the owner may revise it in the train that renames it |
| `loom-kafka-<group>` | kafka client id | `<group>` | yes |
| `loom.correlation_id`, `loom.scope_id`, `loom.actor_id` | log / trace attributes, every backend | `app.correlation_id`, `app.scope_id`, `app.actor_id` | default; the owner may revise it in the train that renames it — OpenTelemetry asks for a namespace on custom attributes |
| `"loom"` (tracer / logger / .NET formatter name) | every backend | the deployable's service name; formatter `"json"` | yes |
| `:loom` (telemetry event prefix) | elixir | `:<app>` (the OTP app atom) | yes |
| `__loomOrigin` (key inside persisted outbox payloads) | dotnet, java | `__origin` | default; the owner may revise it in the train that renames it |
| `__loomEventId` | node workflows | `__eventId` | default; the owner may revise it in the train that renames it |
| `loom_outbox_event_id` (ContextVar) | python | `outbox_event_id` | yes |
| `loom.locale` (localStorage), `loom_locale` (cookie) | every frontend, backends that read it | `<system>.locale`, `<system>_locale` | default; the owner may revise it in the train that renames it — system-prefixed so two apps on one origin keep separate choices |
| `loom.store.<Store>` (localStorage) | react, vue, svelte | `<system>.store.<Store>` | default; the owner may revise it in the train that renames it |
| `Symbol("loom.session")` | svelte | `Symbol("auth.session")` | yes |
| `loomDemoTenant` (seed dataset name) | tenancy registry demo | `demoTenant` | yes |
| `loom-page`, `loom-sort` (LiveView `phx-click` events) | elixir | `__page`, `__sort`, reserved against a user `action` of that name by a diagnostic or the symbol plan | default; the owner may revise it in the train that renames it |
| `LoomEventEnvelope` (envelope type) | node | `EventEnvelope`, reserved as a declaration name | yes |
| `x-loom` (AsyncAPI extension key) | `contracts/asyncapi.yaml` | `x-messaging` | yes |
| `loom-std` (stdlib pseudo-source URI) | `debug/sourcemap.json` | `memory:///std/<name>.ddd` | yes |
| `loom:unrendered [loom.<code>]` (give-up marker) | every walker target | `codegen:unrendered [<code>]` | yes |

### Environment variables — step 3

| old | proposed | sure? |
|---|---|---|
| `LOOM_TEST_RESET` | `TEST_RESET` | yes |
| `LOOM_TEST_RESET_TOKEN` | `TEST_RESET_TOKEN` | yes |
| `LOOM_SECURE_TRANSPORT` | `SECURE_TRANSPORT` | default; the owner may revise it in the train that renames it |
| `LOOM_OPENAPI_UI` | `OPENAPI_UI` | yes |
| `LOOM_DEV_AUTH` | `DEV_AUTH` | yes |
| `LOOM_SEED` | `SEED_DATA` | yes |
| `LOOM_PG_URL` (generated Java integration tests) | `TEST_DATABASE_URL` | yes — not `DATABASE_URL`, which the generated apps already read as their runtime database |
| `LOOM_CHANNEL_<NAME>_URL` | `CHANNEL_<NAME>_URL` | yes — beside the existing `CHANNEL_MAX_ATTEMPTS`; the `_URL` suffix keeps a channel named `MaxAttempts` apart |
| `LOOM_OUTBOX_RETENTION_DAYS` | `OUTBOX_RETENTION_DAYS` | yes |

### Root namespaces and deployment configuration — step 3

Every root namespace spelled with the tool name today, and its system-derived replacement:

| old | proposed | sure? |
|---|---|---|
| Java base package `com.loom.<deployable>`, Gradle `group = "com.loom"`, `src/main/java/com/loom/…` | `<system>.<deployable>` (`shop.api`), Gradle `group = "<system>"` | yes — each segment goes through the existing `javaPackageSegment` (lower-case, `[a-z0-9_]` only, `_` before a leading digit, `_` after a reserved word: `Default` → `default_`), so every system name yields a valid package and no diagnostic is needed. `ddd new` spells the system name PascalCase from the project name and prefixes `App` before a leading digit. |
| Elixir runtime modules `Loom.Datetime`, `Loom.ValueObject` (`loom_datetime.ex`, `loom_value_object.ex`) | `<App>.Datetime`, `<App>.ValueObject` under the OTP app's own root | yes |
| Helm helpers `loom.name`, `loom.fullname`, `loom.labels` | `<chart>.name`, `<chart>.fullname`, `<chart>.labels` — the chart is already named from the system | yes |
| npm package names `loom-e2e`, `loom-<framework>-app`, `loom-<framework>-app-e2e` | `<system>-e2e`, `<system>-<deployable>`, `<system>-<deployable>-e2e` | yes |
| .NET namespaces, the Python package, the compose project | carry no tool name today (deployable-derived) | — |
| `app.kubernetes.io/managed-by: loom` (k8s label) | `managed-by: Helm` in the chart; dropped from raw manifests, which keep `part-of: <system>` | default; the owner may revise it in the train that renames it |
| `<deployable>-loom-channel-<name>-url` (Helm / k8s secret key) | `<deployable>-channel-<name>-url` | yes |
| `loom-dev-<kind>[-<deployable>]` (dev broker / cache credentials) | `dev-<kind>[-<deployable>]` | yes |
| `loom-claim-<claim>`, `loom-declared-audience` (Keycloak mappers) | `claim-<claim>`, `declared-audience` | yes |
| `loom-definitions.json`, `10-loom.conf` (rabbitmq) | `definitions.json`, `10-definitions.conf` | yes |
| `loom-db` (README container name) | `<system>-db` | yes |
| `/tmp/loom-certs`, keystore alias `loom-<cert>` (Java Dockerfile) | `/tmp/extra-certs`, `extra-<cert>` | yes |
| `__LOOM_API_BASE__`, `__LOOM_BASENAME__` (window globals an embedding host sets) | `__APP_API_BASE__`, `__APP_BASENAME__` — the playground changes in the same step | yes |
| `__loom_sandbox__` (playground mount path, in comments) | follows the playground | default; the owner may revise it in the train that renames it |
| `"loom_dev"` (Phoenix signing salt) | `"<app>_dev"` | yes |
| `"LOOM"` (Dapper boot advisory-lock key) | `"MIGRATE"` (the key is a 64-bit integer, so at most 8 ASCII bytes) | yes |

### Backend types — step 4 (through the symbol plan)

| old | target(s) | proposed | sure? |
|---|---|---|---|
| `LoomEventEnvelope` | node, dotnet, java | `EventEnvelope` | yes |
| `LoomOutbox`, `LoomOutboxRow`, `LoomOutboxMessage`, `LoomOutboxRepository`, `LoomEventOutbox` | elixir, dotnet, python, java | `Outbox`, `OutboxRow`, `OutboxMessage`, `OutboxRepository`, `EventOutbox` | yes — a user aggregate `Outbox` is the symbol plan's collision case |
| `LoomIssue`, `LoomFieldError`, `LoomIssueParams` | every backend, react | `ProblemIssue`, `CodedFieldError` (react-hook-form exports a `FieldError`), `IssueParams` | default; the owner may revise it in the train that renames it |
| `LoomErrorHandler` | dotnet, elixir, java, python, angular | `ErrorHandler`; `AppErrorHandler` on Angular (its own `ErrorHandler` class) and wherever the symbol plan finds a framework type of that name | default; the owner may revise it in the train that renames it |
| `LoomJsonFormatter`, `LoomJsonFormatMapperConfig` | dotnet, java | `JsonLineFormatter`, `JsonFormatMapperConfig` | yes |
| `LoomWaitForDbAsync` | dotnet | `WaitForDatabaseAsync` | yes |
| `LoomConsumed` | node | `Consumed` (symbol-plan fresh name against the event and value-object names the channels module imports) | yes |
| `LoomChannel`, `LoomKey` (envelope record members) | dotnet | `Channel`, `PartitionKey` | yes |

### Frontend components and design packs — step 5

| old | target(s) | proposed | sure? |
|---|---|---|---|
| `LoomRefLabel` (+ `LoomRefLabel.svelte/.vue`) | every frontend | `RefLabel` | yes |
| `LoomForm`, `useLoomForm` | svelte, vue | `AppForm`, `useAppForm` | yes |
| `LoomTable`, `LoomChart` (HEEx components, `loom_table.ex`, `loom_chart.ex`) | elixir | `DataTable`, `Chart` | yes |
| `LoomPage`, `LoomNavDrawer`, `LoomQuery`, `LoomMoney`, `_LoomLocaleClient` | flutter | `AppPage`, `AppNavDrawer`, `QueryView`, `Money`, `_LocaleClient` | yes |
| `LoomAura` (PrimeNG preset) | angular | `AppPreset` | yes |
| CSS classes `loom-<x>`, tokens `--loom-<x>` (128 names, below) | design packs | `app-<x>`, `--app-<x>` | yes (ruled) |
| `data-loom-title` | react, angular page shell (not a pack token) | `data-app-title` | yes (ruled) |

`app-` against the libraries the packs load: daisyUI and Tailwind (utility and component classes are unprefixed words — `btn`, `card` — none starts `app-`), Mantine (`mantine-*`, hashed `m_*`), PrimeNG (`p-*`), Angular Material (`mat-*`, `mdc-*`), Spartan (`hlm*`), Vuetify (`v-*`), Chakra (`chakra-*`), MUI (`Mui*`, `css-*`), shadcn and Flowbite (Tailwind) — no class collides. Angular's component selectors use `app-` as an element prefix (`app-home`), which a class selector does not match.

The CSS names: `loom-breadcrumbs`, `data-loom-title`, `loom-anchor`, `loom-skeleton`, `loom-skip-link`, `loom-stack`, `loom-input`, `loom-label`, `loom-btn`, `loom-nav-section`, `--loom-primary`, `loom-table-scroll`, `loom-ref-label`, `loom-locale-switcher`, `loom-field`, `loom-btn-primary`, `loom-alert`, `loom-table`, `loom-key-value-row`, `loom-kv-label`, `loom-kv-value`, `loom-alert-message`, `loom-alert-red`, `loom-skeleton-group`, `loom-error`, `loom-switch`, `--loom-radius`, `loom-icon`, `loom-btn-outline`, `loom-toolbar`, `loom-button`, `--loom-font-family`, `loom-active`, `loom-table-striped`, `loom-table-highlight`, `loom-modal-title`, `loom-paper`, `loom-empty`, `loom-table-sticky`, `loom-group`, `loom-alert-yellow`, `loom-btn-ghost`, `loom-code-block`, `--loom-font-family-mono`, `loom-icon-sm`, `loom-icon-lg`, `loom-skeleton-pulse`, `loom-divider-labelled`, `loom-brand`, `loom-shell`, `loom-nav-link`, `loom-button-primary`, `loom-modal`, `loom-toggle`, `loom-card`, `loom-card-content`, `loom-content`, `loom-main`, `loom-button-ghost`, `loom-badge`, `loom-code-block-title`, `loom-sidenav`, `--loom-neutral`, `--loom-error`, `--loom-accent`, `loom-container`, `loom-stat`, `loom-stat-label`, `loom-stat-value`, `loom-alert-title`, `loom-alert-green`, `loom-alert-blue`, `loom-inline-code`, `loom-avatar`, `loom-avatar-empty`, `loom-image`, `loom-icon-xs`, `loom-icon-xl`, `loom-grid`, `loom-divider-rule`, `loom-divider-label`, `loom-modal-backdrop`, `loom-modal-box`, `loom-sidebar`, `loom-nav`, `loom-button-secondary`, `loom-button-warn`, `loom-tab-trigger`, `loom-spin`, `loom-toast-host`, `loom-spinner`, `loom-icon-md`, `loom-provenance`, `loom-provenance-tree`, `loom-rabbitmq-reconnect`, `loom-field-label`, `loom-field-input`, `loom-loader-xs`, `loom-loader-sm`, `loom-loader-md`, `loom-loader-lg`, `loom-loader-xl`, `--loom-brand`, `loom-card-title`, `loom-divider`, `loom-tabs`, `loom-tabs-list`, `loom-spinner-xs`, `loom-spinner-sm`, `loom-spinner-lg`, `loom-spinner-xl`, `loom-toast-root`, `loom-toast`, `loom-channels`, `loom-select`, `loom-file-upload`, `loom-chart`, `loom-timeline`, `loom-timeline-entry`, `loom-timeline-action`, `loom-timeline-actor`, `loom-timeline-changes`, `loom-fieldset`, `loom-layout`, `loom-layout-header`, `loom-layout-body`, `loom-layout-main`, `loom-layout-footer`.

### Helpers and locals — step 4 (backend) / 5 (frontend)

A helper drops the tool name. A name that becomes a common word takes the target's reserved spelling: a leading `__` for Elixir functions and option keys that live beside user names, a symbol-plan fresh name for locals (Elixir: a trailing `_`, since a used variable with a leading `_` warns; Java: a plain fresh name, never a `$` identifier).

| old | target(s) | proposed | sure? |
|---|---|---|---|
| `__loom_int32_range` | elixir | `__int32_range` | yes |
| `loom_code` | elixir | `msg_code` | yes |
| `loom_params` | elixir | `rule_params` (changeset-error opts key) | yes |
| `__loom_filters__` | elixir | `__filters__` | yes |
| `loomTestResetToken` | dotnet | `testResetToken` | yes |
| `loomCatalog` | java | `eventCatalog` (SLF4J logger name) | yes |
| `loomParams` | python | `rule_params` (pydantic context key) | yes |
| `loomPort` | dotnet | `listenPort` | yes |
| `loom_path` | elixir | `field_path` (opts key) | yes |
| `loom_rule_code` | elixir | `rule_code` | yes |
| `loom_current_user` | elixir, python | `current_principal` (one word on every backend with this helper) | yes |
| `loom_principal` | elixir | `principal` (Repo option key) | yes |
| `loom_post_commit` | elixir, python | `post_commit` | yes |
| `loomEnv` | dotnet | `appEnv` | yes |
| `loomSecureTransport` | dotnet | `secureTransport` | yes |
| `loom_fields` | python | `log_fields` | yes |
| `__loom_int32_param` | elixir | `__int32_param` | yes |
| `__loom_decimal_ok` | elixir | `__decimal_ok` | yes |
| `__loom_filter__` | elixir | `__filter__` | yes |
| `__loom_dig` | elixir | `__dig` | yes |
| `loom_filter` | elixir | `scope_filter` | yes |
| `loom_<kind>_<n>` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loomStrictNumbers` | java | `strictNumbers` | yes |
| `loom_request_session` | python | `request_session` | yes |
| `loom_request_context` | python | `request_context` | yes |
| `__loom_decimal_ingress` | elixir | `__decimal_ingress` | yes |
| `__loom_uuid` | elixir | `__uuid` | yes |
| `__loom_param_error` | elixir | `__param_error` | yes |
| `loomOutbox` | node | `outbox` | yes |
| `loomCode`, `loomValues`, `loomReads`, `loomPointed` (zod issue `params` keys) | node, react, vue, svelte, angular | `code`, `values`, `reads`, `pointed` (zod puts none of its own keys in a custom issue's `params`); React's field-error copies are `messageCode` / `messageValues`, since an object field's error node is keyed by the user's field names | yes |
| `__loom_money_range` | elixir | `__money_range` | yes |
| `loom_invariant` | elixir | `invariant` (opts key) | yes |
| `__loom_decimal_param` | elixir | `__decimal_param` | yes |
| `loom_ignoring` | python | `ignoring` (execution option) | yes |
| `__loom_label_rows` | elixir | `__label_rows` | yes |
| `loom_error_code` | elixir | `error_code` | yes |
| `loom_l` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loom_r` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loom_body_value_object` | elixir | `body_value_object` | yes |
| `__loom_ref_labels` | elixir | `__ref_labels` | yes |
| `__loom_vo_param` | elixir | `__vo_param` | yes |
| `__loom_id_param` | elixir | `__id_param` | yes |
| `loom_e` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loom_domain_floor` | elixir | `domain_floor` | yes |
| `loom_date` | elixir | `format_date` | yes — not `__date`: `import` skips a function whose name starts with `_`, and the helper is imported into every `~H` template |
| `__loom_vo_param_errors` | elixir | `__vo_param_errors` | yes |
| `loom_pointer` | elixir | `pointer` (opts key) | yes |
| `loom_c` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `__loom_money_in_range` | elixir | `__money_in_range` | yes |
| `loomKey` | dotnet, java | `partitionKey` | yes |
| `loom_event_id` | elixir | `event_id` (process key) | yes |
| `loom_icu` | elixir | `icu` | yes |
| `loomL` | java | symbol-plan fresh name `left` (numeric suffix on collision) | yes |
| `loomR` | java | symbol-plan fresh name `right` | yes |
| `loomJsonFormatMapper` | java | `jsonFormatMapper` | yes |
| `__loom_list` | elixir | `__list` | yes |
| `loomChannel` | java | `channel` | yes |
| `__loom_validate_invariants` | elixir | `__validate_invariants` | yes |
| `loom_payload_refusal` | elixir | `payload_refusal` | yes |
| `loom_state` | elixir | symbol-plan fresh local `loaded_` | yes |
| `loom_prov_traces` | elixir, python | `prov_traces` | yes |
| `__loomPageTitle` | vue | `__pageTitle` | yes |
| `__loom_vo_rules` | elixir | `__vo_rules` | yes |
| `loom_s` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `__loom_tagged` | elixir | `__tagged` | yes |
| `loom_body_vo_codes` | elixir | `body_vo_codes` | yes |
| `loom_dir` | elixir | `html_dir` (root-layout assign) | yes |
| `loom_locale` | elixir | `__locale` (LiveView assign — a page `state locale` is an assign in the same map) | yes |
| `__loom_int_param` | elixir | `__int_param` | yes |
| `loom-cell-` | feliz | `cell-` (computed-column key on a grid's projected row — the hyphen keeps it apart from the field-named `accessorKey` keys) | yes |
| `loomHttp` | flutter | `httpClient` | yes |
| `loom_caller_credential` | python, elixir | `caller_credential` | yes |
| `loom_dt` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loom_d` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loom_other` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loom_skeleton_` | elixir | `__skeleton_` | yes |
| `loom_rich` | elixir | `rich_text` (HEEx helper) | yes |
| `__loom_date_param` | elixir | `__date_param` | yes |
| `loom_m` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `loomV` | java | symbol-plan fresh name `value` | yes |
| `loom_arm_result` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `__loomRow` | static | `__row` | yes |
| `loom_found` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `seed_loom_demo_tenant` | elixir | `seed_demo_tenant` | yes |
| `loom_el` | elixir | symbol-plan fresh local (trailing `_`, e.g. `l_`) | yes |
| `__loom_payload_money` | elixir | `__payload_money` | yes |
| `seedLoomDemoTenant` | node | `seedDemoTenant` | yes |
| `loomRefLabelProvider` | flutter | `refLabelProvider` | yes |
| `loomFmt$` | flutter | `fmt$` | yes |

| `loom:no-transaction` | node, python (SQL migrations + runner) | `-- migrate:no-transaction` | yes |


### Prose — step 6

`Loom`, `loom`, `Loom-generated`, `Loom-derived` in comments, READMEs, Helm `NOTES.txt` and chart descriptions: rewritten to describe the generated project without naming the tool — "generated", "the generator".

## Derived artifacts — no read-back, no tool-named folder

The generator reads nothing back from its own output, and the generated tree has no tool-named folder ([`D-NO-READ-BACK`](D-NO-READ-BACK.md)). Documents derived from the model live under `docs/` (diagrams under `docs/diagrams/`), machine-readable contracts under `contracts/`, and the opt-in source map at `debug/sourcemap.json`. The CLI's own records live beside the `.ddd`: `verification/` (`ddd verify`), `provenance/` (`ddd snapshot`) and `locales/.sync/` (`ddd i18n`). The Frontend Contract goes to stdout only. A hatch file (an `extern` implementation) is recognised from the model and carries no marker. Who writes and reads each one:

| artifact / marker | writer | read back by | could the reader take it from elsewhere? |
|---|---|---|---|
| `debug/sourcemap.json` | `generate system --sourcemap` (`src/system/sourcemap.ts`) | `ddd trace`, `ddd breakpoints`, the DAP server, the playground | no — a generation-time record; the generated tree carries no other `.ddd` spans |
| `contracts/<deployable>.openapi.json` | `generate system` (`src/system/openapi.ts`) | nothing in the toolchain (`ddd diff` rebuilds it from the models and the `migrations/` chain); external clients | yes — rebuilt from the model |
| `docs/traceability.json` | `generate system` | the playground's tests panel | yes — the same builder over the model |
| `docs/diagrams/*.mmd`, `docs/architecture.c4`, `docs/datasources.md`, `docs/traceability*.md`, `docs/coverage.md`, `docs/gaps.md`, `contracts/asyncapi.yaml` | `generate system` | humans, the playground's views | yes — recomputed from the model |
| `contracts/messages.<locale>.json` | `generate system`, `ddd i18n extract` | nothing (`ddd i18n` re-extracts in memory); translators | yes — recomputed |
| `verification/verification.{json,md,mmd}` | `ddd verify` | nothing; CI reads the exit code | yes — recomputed from the `.ddd` and a results file |
| `provenance/*.json` beside the `.ddd` | `ddd snapshot` | nothing | no — immutable records of the rules at capture time |
| Frontend Contract (stdout) | `ddd emit-frontend-contract` | nothing; frontends use the in-memory contract | yes — recomputed |
| `locales/.sync/source.lock.json`, `stale/` | `ddd i18n sync` | `ddd i18n sync / status / check` (the merge base) | no — the source at the last sync |
| `locales/.sync/exchange/` | `ddd i18n` export | translators | n/a — an export |
| `loom:sourcemap-begin` / `-end` (Java `build.gradle.kts`, `--sourcemap`) | `src/generator/java/emit/program.ts` | tests only | not read by the compiler |
| `loom:unrendered [loom.<code>]` (TSX / HEEx comment on a walker give-up) | `src/generator/_walker/give-up.ts` | `generate system` re-scans the tree for it (`give-up-report.ts`) | yes — the walker could return the list |
| `loomsnap` mentions (provenance comments) | python / hono provenance emitters | nobody | comments only |
| `x-loom` (AsyncAPI extension key), `loom-std` (stdlib pseudo-source URI) | `contracts/asyncapi.yaml`, `debug/sourcemap.json` | as their files | as their files |
| `migrations/<entry>.json` beside the `.ddd` | `ddd migrate add` | `generate system`, `ddd diff`, `ddd migrate …`, the playground | no — the authoritative input; carries no tool name in its path |

`.loomignore` is outside the rule: it is the user's own input, the way they pin a generated file, read by the compiler like `migrations/` — compiler vocabulary, not a name in generated code.

No generated app reads any of these files at runtime. The one marker the generated runtime reads, `-- loom:no-transaction` (the node and python migrate runners), is runtime vocabulary and is mapped above.

**Enforced by:** `test/system/tool-name-census.test.ts`, `test/system/tool-name-census-fast.test.ts`, `test/system/runtime-table-name-census.test.ts`, `test/system/runtime-wire-name-census.test.ts`, `test/system/broker-name-census.test.ts`, `test/emulation/broker-topology-parity.test.ts`, `test/system/obs-name-census.test.ts`, `test/system/deploy-config-name-census.test.ts`
