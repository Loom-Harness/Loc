grammar Ddd

// One loop over the file-level statements.  `version N` belongs first in the
// root file and an import before every declaration; the rule accepts either
// anywhere at file level, so a misplaced or repeated one is a coded diagnostic
// (`validators/file-statements.ts`), not a bare parse error.  `version` is a
// soft keyword: `x.version` and a `version: int` field still parse.
entry Model:
    (versions+=VersionDecl | imports+=ImportStmt | members+=ModelMember)*;

VersionDecl:
    'version' number=INT ';'?;

// Multi-file source — import another .ddd file relative to the file
// containing this statement.  The CLI's project loader walks the
// import graph transitively from the entry file (main.ddd) and
// registers every reachable document with Langium's workspace; the
// rest of the pipeline sees the merged model.  Imports are about
// file loading, not visibility: every reachable document's symbols
// share the same global scope.
ImportStmt:
    'import' path=STRING ';'?;

ModelMember:
    System | Subdomain | BoundedContext | ValueObject | EnumDecl | PayloadDecl | Requirement | Solution | TestCase | Component | LanguageDecl
    // Top-level (ambient) helper `function`: a pure, expression-form function
    // visible workspace-wide, like a root `valueobject` / `enum`.  It inlines
    // at every call site during lowering (no emitted function), so it needs no
    // owning aggregate.
    | FunctionDecl
    // The deployment-shape members are also admissible at file top level and
    // compose into the project's single `system`, so deployment can live in
    // its own file.
    | Deployable | Storage | Resource | ChannelSource | Ui | ThemeBlock | UserBlock | AuthBlock | Api | Layout | TestE2E
    // A unit `test` hoisted all the way to the file root (or a dedicated
    // `tests/*.ddd`).  Requires a `for <Aggregate>` head naming its home.
    | TestBlock
    // A `capability` pure-mixin is top-level declarable (and a `SystemMember`
    // inside `system { }`).
    | Capability
    // A dedicated `migration { rename ... }` block, isolated from the domain
    // model, that disambiguates the derived snapshot→model migration diff.
    | Migration;

// ---------------------------------------------------------------------------
// System / Module / Deployable — the deployment shape.
//
// A `system` is the top-level grouping for a deployment plan.  Inside it,
// `module`s collect related bounded contexts; `deployable`s pick a
// platform and a subset of modules to ship as a runnable artefact.
// Bare `context` declarations at the top of the file are still valid
// (legacy single-deployable mode) and are treated as living in an
// implicit anonymous system.
// ---------------------------------------------------------------------------

System:
    'system' name=ID '{'
        members+=SystemMember*
    '}';

// A dedicated, domain-model-isolated migration surface.  A
// `migration "<name>" { … }` block is a permanent, ledger-style record whose
// `rename` steps disambiguate the derived snapshot→model diff: an explicit
// `rename Agg.old -> new` maps the old snapshot column to the new model
// column BEFORE the diff classifies drops/adds, so the engine emits a
// `renameColumn` (+ `alterColumnType` on a type change) instead of the
// data-losing drop+add the one-drop-one-add heuristic can't collapse.  The
// block is naturally inert once its rename is baked into the baseline
// snapshot (the next diff finds no old column to rename), so no separate
// applied-history file is needed.  The step is keyword-free (`Agg.old ->
// new`) — `rename` is NOT introduced as a keyword because it is used
// pervasively as a domain identifier (operation/workflow/function names)
// across the corpus; the `->` carries the intent.  A `RenameStep` is either a
// COLUMN rename (`Agg.old -> new`) or a TABLE/aggregate rename
// (`OldName -> NewName`, or a cross-context move `A.Name -> B.Name`).
Migration:
    'migration' name=STRING '{'
        (steps+=MigrationStepDecl (','? steps+=MigrationStepDecl)* ','?)?
    '}';

// A migration step: a raw `sql "…"` escape hatch, a column step (rename or
// backfill — shares the `Agg.field` prefix, left-factored so the parser
// stays LL(k)), or a table step (`OldName -> NewName`, `A.Name -> B.Name`).
// Disambiguation: `sql` keyword ⇒ raw step; `ID '->'` ⇒ table rename;
// `ID '.' ID '->' ID '.'` ⇒ table move; any other `ID '.'` ⇒ column step.  A
// column step's `owner` is a cross-reference to the still-present aggregate
// — or enum, for an enum VALUE rename (`Status.Draft -> Pending`), which has
// the column-rename shape exactly and so cannot be told apart by the parser:
// the linker resolves the owner and the validator and lowering branch on its
// kind.  The dead side (`field` as an old column name or old enum value /
// `fromTable` / `fromContext`) is a bare identifier the model may no longer
// declare — a ledger block legitimately names things that have since moved
// on.
MigrationStepDecl:
    SqlStep | ColumnStep | TableRename | ProjectionFill;

// The initial contents of a folded projection added to a running system: the
// events already stored are not replayed into it.
//   - `OrderBoard := from Order as o select order = o.id, total = o.total`
//     — one row per source row, over the rows stored when the migration runs.
//   - `OrderBoard empty` — it starts with no rows, on purpose.
// The clause is the query-time projection's own (`from … where … select`)
// over one aggregate.
// `emptyWord` is a bare ID, not an `'empty'` keyword, which would reserve the
// word everywhere; the validator accepts only `empty`.  Names resolve on the
// merged IR, like a table step's.
ProjectionFill:
    projection=ID (
          ':=' 'from' source=[Aggregate:ID] 'as' sourceAlias=ID
          ('where' filter=Expression)?
          'select' selects+=ProjectionSelect (',' selects+=ProjectionSelect)*
        | emptyWord=ID
    );

// One raw one-shot SQL statement (M-T2.3), applied through the migration
// chain exactly once (the builder records `<block>#<index>` in the snapshot's
// `appliedDataMigrations` ledger).  Postgres-flavoured — every backend
// applies Postgres (Ecto wraps it in `execute/1`).  By default the step runs
// AFTER the generation's structural DDL; the opt-in `before` placement
// (`sql before "…"`) emits it AHEAD of them — the dedupe that must precede a
// new `unique (…)` index, or any fix-up the new DDL would otherwise reject.
// `placement` is a bare ID, NOT a `'before'` keyword: Langium keywords are
// lexed globally, so a keyword would reserve `before` in every name position
// that is not soft-keyword-aware (workflow / let / param names — the corpus
// uses all of them).  The validator admits only `before`
// (`loom.migration-sql-placement`).
SqlStep:
    'sql' (placement=ID)? sql=STRING;

// A column step, left-factored on the shared `Owner.member` prefix:
//   - rename:   `Order.qty -> quantity`   (`renamedTo` set; `field` is the
//     OLD, now-absent column — the M-T2.1 ledger semantics)
//   - backfill: `Order.status := <expr>`  (`value` set; `field` is a LIVE
//     field — it names the newly-added / newly-required column, and the
//     expression is lowered in the aggregate's scope so sibling fields
//     resolve as columns)
//   - enum value rename: `Status.Draft -> Pending` (owner an enum; `field`
//     is the OLD value stored rows hold, `renamedTo` a LIVE value).  Only
//     the `->` form is admitted on an enum (`loom.enum-value-rename-form`).
// `:=` carries the backfill intent exactly as `->` carries rename — no new
// keyword, and the assignment spelling every other writing position uses.
type MigrationStepOwner = Aggregate | EnumDecl;

ColumnStep:
    owner=[MigrationStepOwner:ID] '.' field=PropertyName ('->' renamedTo=PropertyName | (legacyEquals?='=' | ':=') value=Expression);

// A table step renames and/or moves the table(s) of an aggregate, workflow or
// projection, keeping their rows:
//   - `OldName -> NewName`           — rename in place (same context).
//   - `OldCtx.OldName -> NewCtx.NewName` — move to another bounded context
//     (`SET SCHEMA`), renaming too when the names differ.
// Both sides are bare names, never cross-references: the old side names
// something the model no longer declares, and the new side may be an
// aggregate, a workflow or a projection declared in any file of the project,
// so it is resolved on the merged IR (phase ⑦, `resolveTableStepTarget`), which
// reports an unknown, missing or ambiguous target.  The qualified form must
// qualify BOTH sides: `Ctx.Name -> Name` would read as a column rename.  Each
// qualifier is a `LooseName`, so a soft-keyword name (a deployable named
// `api`) qualifies a side too.
TableRename:
    (fromContext=LooseName '.' fromTable=ID '->' toContext=LooseName '.' to=ID)
    | (fromTable=ID '->' to=ID);

SystemMember:
    Subdomain | Deployable | BoundedContext | TestE2E | UserBlock | ServicePrincipal | RolesBlock | AuthBlock | TenancyDecl | ThemeBlock | Ui | Api | Storage | Resource | ChannelSource | TimerSource | Layout | Capability | FunctionDecl | I18nBlock | Adapter;

// System-level i18n settings.  `source` names the language the `.ddd` text is
// written in (a BCP-47 tag); it defaults to `en` when the block is absent.  At
// most one per system (validator enforces).
I18nBlock:
    'i18n' '{'
        ('source' ':' source=STRING ','?)?
    '}';

// System-level visual identity — design tokens consumed by every
// ui in this system.  Tokens are intentionally
// framework-agnostic ("primary"/"neutral"/"radius"/"fontFamily")
// so the Mantine emitter today and a future shadcn/ui emitter
// translate the same source declaration.  The validator enforces
// known property names, valid hex colours, the radius enum, and
// no duplicates.  At most one `theme { ... }` per system.
ThemeBlock:
    'theme' '{'
        (props+=ThemeProp ','?)*
    '}';

ThemeProp:
    name=LooseName ':' value=STRING;

// System-level user shape — declares the strongly-typed claim record
// that backends decode JWT tokens into.  At most one per system
// (validator enforces).  Fields use the standard `name: TypeRef`
// vocabulary.  Backends with `auth: required` deployables emit a User
// type + verifier hook + middleware; the `currentUser` magic
// identifier in expression bodies is typed against this shape.
//
// We use `UserField` rather than `Property` so the canonical JWT
// claim name `id` (which is otherwise a reserved keyword for the
// implicit aggregate identity) is admissible here.
UserBlock:
    'user' '{'
        (fields+=UserField (','? fields+=UserField)* ','?)?
    '}';

UserField:
    name=UserFieldName ':' type=TypeRef;

// `user Janitor { role: janitor }` — a declared service principal: a named
// non-human actor a workflow or handler body runs as through
// `with currentUser = Janitor { … }`.  It is a member of every tenant with the
// declared catalogue role, implied by the declaration (no membership row).
// The settings are key/value pairs checked by the validator (only `role`).
ServicePrincipal:
    'user' name=ID '{'
        (settings+=PrincipalSetting (','? settings+=PrincipalSetting)* ','?)?
    '}';

PrincipalSetting:
    key=ID ':' value=NameRefIdent;

// Every spelling a DECLARED FIELD name can take.  Shared by `Property` (the
// declaration site) and the migration `ColumnStep` (which ADDRESSES a declared
// field), so the two cannot drift: a field you are allowed to declare is a
// field you are allowed to rename or backfill.  They did drift — `ColumnStep`
// reused the deliberately narrow `UserFieldName` below, so 81 legal field
// names (`description`, `key`, `kind`, `message`, `title`, …) could be
// declared and then never renamed through the supported surface, leaving only
// `--allow-destructive` (data loss) or a raw `sql "…"` step.  Pinned by the
// `migrationField` position in `keyword-identifier-completeness.test.ts`.
PropertyName returns string:
    ID | CommonSoftKeywords
    // Property-only (soft here but not in every value position):
    | 'await' | 'ignoring' | 'page';

// The `user { }` claim-shape field name.  DELIBERATELY NARROW and NOT
// `PropertyName`: this is a JWT claim surface, not a domain aggregate, and
// widening it is not free — `CommonSoftKeywords` does not carry `id`, so a
// naive "just reuse PropertyName here too" drops `user { id: guid }` and
// breaks every model that declares one.
UserFieldName returns string:
    ID | 'id' | 'permissions'
    // `migration` is hard only at the top-level `Migration` block head;
    // soft in field-name position so a domain field named `migration` parses.
    | 'migration'
    // The model-text intrinsics' words: a claim may still be called `label`.
    | 'label' | 'plural'
    // The catalogue words: a claim may still be called `roles`.
    | 'roles' | 'grants';

// System-level OIDC authentication config.  Sibling to `user { … }`: the
// user block declares the claim SHAPE, this block declares WHO issues the
// token and how its claims map onto that shape.  `provider:` names a preset
// (resolved to issuer/endpoints during lowering); `keycloak` / `custom` are
// the self-hosted path and require an explicit `oidc { issuer: … }`.  At most
// one per system, admissible only alongside a `user { … }` block (validator
// enforces).  Loom owns no auth runtime — declaring this generates a token
// verifier (filling the existing per-backend verifier seam) plus the /auth/*
// redirect handshake, nothing more.
AuthBlock:
    'auth' '{'
        (
            ('provider' ':' provider=ID ','?)
          | ('oidc' oidc=OidcConfig ','?)
          | ('sessions' ':' sessions=SessionMode ','?)
          | ('claims' ':' claims=ClaimsMap ','?)
          | ('enforcement' ':' enforcement=Enforcement ','?)
        )*
    '}';

OidcConfig:
    '{'
        (
            ('issuer' ':' issuer=AuthConfigValue ','?)
          | ('clientId' ':' clientId=AuthConfigValue ','?)
          | ('clientSecret' ':' clientSecret=AuthConfigValue ','?)
          | ('audience' ':' audience=AuthConfigValue ','?)
          | ('scopes' ':' '[' scopes+=STRING (',' scopes+=STRING)* ','? ']' ','?)
        )*
    '}';

// A config value is either a string literal or an `env("VAR")` reference
// resolved at runtime — mirrors the storage connection-source pattern so
// issuer URLs and client secrets never land in source.
AuthConfigValue:
      {infer LiteralAuthValue} value=STRING
    | {infer EnvAuthValue} 'env' '(' env=STRING ')';

ClaimsMap:
    '{'
        (entries+=ClaimEntry (','? entries+=ClaimEntry)* ','?)?
    '}';

// Maps an IdP claim path (`realm_access.roles`) onto a `user { … }`
// field.  The target reuses UserFieldName so `id` / `permissions` are
// admissible.
ClaimEntry:
    field=UserFieldName ':' path=STRING;

SessionMode returns string:
    'cookie' | 'jwt';

Enforcement returns string:
    'denyByDefault' | 'opt';

// System-level tenancy declaration.  Sibling to `user { … }` and
// `auth { … }`: names WHICH user claim partitions the data
// (`user.tenantId`) and WHICH aggregate is the tenant registry
// (`of Organization`).  The `user.` prefix is fixed surface syntax; both
// bindings are real cross-references — `claim` resolves against the
// system's `user { … }` fields (a targeted `ddd-scope.ts` arm exposes
// them in this position only) and `registry` against the globally
// exported aggregates, so a bad name is a linking error, not a themed
// validator code.  At most one per system (validator enforces).
//
//   tenancy by user.tenantId of Organization
TenancyDecl:
    'tenancy' 'by' 'user' '.' claim=[UserField:UserFieldName] 'of' registry=[Aggregate:ID];

// E2E test against a running deployable.  The body reuses the per-
// aggregate TestStatement vocabulary (let / expect / bare-call), but
// expressions can additionally reference the magic
// `api` identifier rooted at the named deployable's HTTP surface
// (e.g., `api.orders.create({...})`).  Renders to a vitest test file
// at the system output root.
TestE2E:
    'test' 'e2e' name=STRING 'against' deployable=[Deployable:LooseName]
        ('verifies' verifies=[TestCase:TraceId])? principal=TestPrincipal? '{'
        body+=TestStatement*
    '}';

Subdomain:
    'subdomain' name=ID '{'
        (contexts+=BoundedContext | permissions+=PermissionsBlock | sensitivity+=SensitivityCatalogue | tenancies+=TenancyBlock)*
    '}';

// A subdomain's tenancy: the registry aggregate, and one `using` entry per
// tenancy-wide binding.  An entry binds an author's aggregate to the runtime
// concept it plays; its arguments are the binding's own (docs/tenancy.md →
// "The tenancy block").  It lives in the subdomain that declares the registry.
//
//   tenancy using Org {
//     membership using Member(profileReaders: MemberProfileReader)
//     partnership using Partner(manage: orgsLink)
//   }
TenancyBlock:
    'tenancy' 'using' registry=[Aggregate:ID] ('{' entries+=TenancyEntry* '}')?;

// `kind` is checked by the validator (`membership` / `partnership`), so the
// two words stay ordinary identifiers everywhere else.
TenancyEntry:
    kind=ID 'using' binding=MacroCall;

// The subdomain's sensitivity catalogue: the data categories a field of its
// contexts may be tagged with (`sensitive(pii)`).  A tag no catalogue
// declares is `loom.sensitive-tag-unknown`.  Multiple blocks in one subdomain
// merge.
SensitivityCatalogue:
    'sensitivity' '{'
        (tags+=ID (','? tags+=ID)* ','?)?
    '}';

// The system's role catalogue: every role a principal's `role` claim may hold,
// each with the permissions it carries.  A role is named bare
// (`currentUser.role == clerk`); a string role is `loom.removed-string-role`.
// `grants` names permissions of any subdomain's catalogue — bare when the name
// is unique across the system, `Sub.permissions.name` otherwise.  One block per
// system (`loom.roles-duplicate-block`).
RolesBlock:
    'roles' '{'
        (decls+=RoleDecl (','? decls+=RoleDecl)* ','?)?
    '}';

RoleDecl:
    name=NameRefIdent ('grants' '[' (grants+=RoleGrant (',' grants+=RoleGrant)* ','?)? ']')?;

RoleGrant returns string:
    ID ('.' 'permissions' '.' ID)?;

// Per-subdomain permission catalogue.  Each declaration becomes a typed
// identifier (`permissions.<name>`) usable in operation / workflow /
// view-bind expressions; lowering rewrites the reference to its
// runtime string `<lowercase-subdomain>.<name>` so handlers can compare
// against `currentUser.permissions: string[]` claims without
// hand-spelling the strings.  Multiple `permissions { ... }` blocks
// in one subdomain merge their declarations.
PermissionsBlock:
    'permissions' '{'
        (decls+=PermissionDecl (','? decls+=PermissionDecl)* ','?)?
    '}';

// `edit implies read` / `admin implies [read, write]` — a permission may
// declare that holding it transitively grants one or more OTHER permissions.
// The implied targets are bare `ID`s resolved by name against the sibling
// catalogue in IR validation (`loom.permission-implies-*`), like the `policy`
// target precedent — no Langium cross-reference / scope-provider change.  The
// single form omits the brackets (`implies read`); the multi form requires
// them (`implies [read, write]`) so the optional-comma outer separator stays
// unambiguous.  The transitive closure is precomputed at lowering; the runtime
// authorization check stays a flat membership test (an OR of the closure).
PermissionDecl:
    name=ID ('implies' ('[' implies+=ID (',' implies+=ID)* ','? ']' | implies+=ID))?;

Deployable:
    'deployable' name=LooseName '{'
        // The optional `{ … }` block holds the one realization axis,
        // `persistence:`.  `platform` stays a direct string property (every
        // AST/IR consumer reads `d.platform` as a string); the block is
        // optional, so bare `platform: dotnet` parses unchanged.  The axis
        // value is a `LooseName` — the menu is enforced by the validator,
        // not the parser (the `design:` precedent).
        // The remaining clauses are ORDER-INDEPENDENT: each is introduced by
        // a distinct keyword, so an interleaving `(...)*` group parses them in
        // any order.  The value of a ref clause is a single token consumed
        // before the loop re-checks the next clause keyword, so reordering
        // introduces no ambiguity.  `platform:` is one clause among them; the validator
        // reports a missing or repeated one.
        (
            ('platform' ':' platform=Platform
                ('{' ('persistence' ':' persistence=LooseName ','?)? '}')?
                ','?)
          |
            // Contexts the deployable hosts (refs are BoundedContext, not the
            // subdomain wrappers).
            ('contexts' ':' '[' contextRefs+=[BoundedContext:ID] (',' contextRefs+=[BoundedContext:ID])* ','? ']' ','?)
            // The deployable's dataSource ↔ context bindings.  Each ref points
            // at a system-level `dataSource { for: …, kind: …, use: … }`
            // declaration. Validator enforces (a) every listed dataSource's
            // `for:` is one of `contexts:`; (b) per (context, kind) uniqueness;
            // (c) every aggregate's required kind has a matching dataSource for
            // its hosting context.
          | ('dataSources' ':' '[' dataSourceRefs+=[Resource:LooseName] (',' dataSourceRefs+=[Resource:LooseName])* ','? ']' ','?)
            // The hand-written adapter bound to each port of the hosted
            // contexts, one per port (target-language.md §10).
          | ('adapters' ':' '[' adapters+=[Adapter:ID] (',' adapters+=[Adapter:ID])* ','? ']' ','?)
            // The deployable's channelSource bindings — the messaging twin of
            // `dataSources:` (channels.md §"Surface — transport binding",
            // M-T4.4).  Each ref points at a system-level `channelSource`
            // declaration; listing one wires this deployable onto that
            // channel's broker transport (producer and/or consumer side —
            // derived from hosted contexts, not declared).
          | ('channels' ':' '[' channelRefs+=[ChannelSource:LooseName] (',' channelRefs+=[ChannelSource:LooseName])* ','? ']' ','?)
            // The origins a route's redirect may point at beyond the
            // deployable's own, which is always allowed: `"https://host[:port]"`.
          | ('origins' ':' '[' (origins+=STRING (',' origins+=STRING)* ','?)? ']' ','?)
            // The web deployables a `gateway` serves behind one front door, each
            // under its base path.
          | ('gathers' ':' '[' gathers+=GatheredPart (',' gathers+=GatheredPart)* ','? ']' ','?)
            // The gateway's hand-written list of apps it offers, in order, each
            // a gathered part with its label.  A part may be gathered and not
            // listed; no block means the gateway offers no list.
          | ('apps' '{' apps+=GatewayApp* '}' ','?)
          | ('targets' ':' targets=[Deployable:LooseName] ','?)
            // Explicit api composition. Backend deployables declare which
            // contracts they serve via `serves:`; `serves: none` says the
            // deployable serves no api (a consumer or listener).
          | ('serves' ':' (servesNone?='none' | '[' serves+=[Api:ID] (',' serves+=[Api:ID])* ','? ']' | serves+=[Api:ID]) ','?)
            // UI binding — references a `ui { ... }` block at system scope:
            //   ui: WebApp                            // sugar — no params
            //   ui: WebApp { Sales: salesApi, ... }   // compose-block
            // (The legacy colon-less `ui WebApp { framework: react }` block
            // form was removed — set `framework:` on the `ui` declaration.)
          | (uiSugar=UiSugarBinding | uiCompose=UiComposeBinding)
            // `hosts:` is the host↔ui relation. Bracketed multi form mirrors
            // `contexts:`/`dataSources:`; the bare single form takes one ref.
            // (The bracketed form avoids the unbracketed-comma swallow where
            // `hosts: A, design` would read `design` as another ref.)
          | ('hosts' ':' (
                '[' hosts+=[Ui:UiName] (',' hosts+=[Ui:UiName])* ','? ']'
              | hosts+=[Ui:UiName]
            ) ','?)
          | ('port' ':' port=INT ','?)
          | ('auth' ':' auth=AuthMode ','?)
            // How a request names its org: `tenant: user.tenantId` (claim),
            // `tenant: header "x-tenant"`, `tenant: path "org"`.
          | ('tenant' ':' tenant=TenantSource ','?)
          | ('design' ':' design=DesignPack ','?)
            // Optional favicon path — relative to the .ddd source file. The
            // React generator copies it into `public/favicon.<ext>` and the
            // index.html shell emits a `<link rel="icon">`.
          | ('favicon' ':' favicon=STRING ','?)
        )*
    '}';

// The per-deployable org source.  `user.<claim>` names a claim of the
// system's `user { … }` block; `header "<name>"` / `path "<param>"` name a
// request header / path parameter (the validator checks the word).
TenantSource:
    'user' '.' claim=[UserField:UserFieldName]
  | via=TenantViaWord name=STRING;

TenantViaWord returns string:
    'header' | 'path' | ID;

// One web deployable a gateway gathers, served under `path`.
GatheredPart:
    deployable=[Deployable:LooseName] 'at' path=STRING;

// One entry of a gateway's `apps { … }` list: a gathered part and its label.
GatewayApp:
    'app' part=[Deployable:LooseName] 'label' label=STRING ','?;

// Frontend composition.  `ui: WebApp { Sales: salesApi }` binds each UI api
// parameter (the `Sales` declared as `api Sales: SalesApi` in the ui block)
// to the backend deployable that supplies that contract.  Validator enforces
// that `salesApi.serves: SalesApi`.
// The trailing `','?` matches every other deployable member (`port:`,
// `targets:`, `serves:`, and `UiSugarBinding`).  Without it, `ui: WebApp {
// Sales: api }, port: 3001` was a PARSE ERROR — Langium error-recovered into a
// usable AST, so any caller that doesn't inspect diagnostics (the test helper
// `generateSystemFiles`, the playground) silently accepted it while `ddd parse`
// and `parseValid` rejected it.  ~30 fixtures were parsing with that hidden
// error.
UiComposeBinding:
    'ui' ':' ref=[Ui:UiName] '{'
        (bindings+=UiParamBinding (','? bindings+=UiParamBinding)* ','?)?
    '}' ','?;

UiParamBinding:
    name=LooseName ':' source=[Deployable:LooseName];

// What a `resource` may bind to.  A `storage` is infrastructure Loom does NOT
// own — its address and vendor parameters are facts only the author knows.  An
// `api` is infrastructure Loom DOES own: a sibling deployable in the same
// system `serves:` it, so both the address and the operation set are derivable
// from the model, and binding one emits a TYPED client instead of the untyped
// `get`/`post` verbs (M-T4.8).  Only `kind: api` accepts an `Api` target; the
// IR validator pins the pairing.
type ResourceTarget = Storage | Api;

// The per-(context, kind) binding from a context's aggregates to a physical
// `storage` — the configured realization of a logical need.  All `for:` /
// `kind:` / `use:` are required by the validator; declared as optional in the
// grammar so missing-field diagnostics are friendlier than a hard parse
// error.  Per-kind config keys (schema, ttl, …) are validated against the
// resolved storage's `type`.  `ttl` is a duration; a unitless `ttl`, `every`
// and `retain` (the dropped snapshot-policy knobs) still parse as `legacy…` so
// the error lands on the keyword the author wrote.
Resource:
    'resource' name=LooseName '{'
        (
          ('for'  ':' context=[BoundedContext:ID] ','?)
          | ('kind' ':' (kind=DataSourceKind | legacyKind=RemovedDataSourceKind) ','?)
          | ('use'  ':' use=[ResourceTarget:LooseName] ','?)
          | ('schema'         ':' schema=STRING ','?)
          | ('tablePrefix'    ':' tablePrefix=STRING ','?)
          | ('keyPrefix'      ':' keyPrefix=STRING ','?)
          | ('ttl'            ':' (ttl=DURATION | legacyTtl=INT) ','?)
          | ('every'          ':' legacyEvery=INT ','?)
          | ('retain'         ':' legacyRetain=INT ','?)
          | ('isolationLevel' ':' isolationLevel=IsolationLevel ','?)
          | ('readonly'       ':' readonly?='true' ','?)
          | ('shape'          ':' ('{' (shapes+=ShapeEntry (',' shapes+=ShapeEntry)* ','?)? '}' | legacyShape=SavingShape) ','?)
          | ('inheritanceUsing' ':' '{' (layouts+=LayoutEntry (',' layouts+=LayoutEntry)* ','?)? '}' ','?)
          | ('index' ':' '[' indexes+=IndexSpec (',' indexes+=IndexSpec)* ','? ']' ','?)
          | ('config' ':' '{' (config+=ConfigEntry (',' config+=ConfigEntry)* ','?)? '}' ','?)
        )*
    '}';

// One entry of a binding's `shape: { Cart: document }` map — the physical
// saving shape of one aggregate of the bound context.  The aggregate is named
// by plain identifier: the validator resolves it against the bound context, so
// an unknown or event-sourced name is refused with the binding as the target.
ShapeEntry:
    aggregate=ID ':' shape=SavingShape;

// One entry of a binding's `inheritanceUsing: { PaymentMethod: sharedTable }`
// map — the table layout of an inheritance hierarchy's `abstract` base or one
// `extends` subtype of the bound context.
LayoutEntry:
    aggregate=ID ':' layout=InheritanceLayout;

// A manual performance index on the storage binding — pure infrastructure,
// never on the aggregate.  The target entity is named EXPLICITLY
// (`Project.name`), never inferred from which table happens to own the
// column — the binding knows the context's shape, so the index says which
// entity it is on.  `Entity.col` is a single-column index; `Entity.(a, b)` a
// composite.  The entity may be an aggregate OR one of its contained parts
// (an inner entity's own table).  Always non-unique (uniqueness is the domain
// `unique (...)` invariant).
IndexSpec:
    entity=ID '.' ('(' columns+=LooseName (',' columns+=LooseName)* ','? ')' | columns+=LooseName);

DataSourceKind returns string:
    'state' | 'eventLog' | 'cache'
    | 'objectStore' | 'queue' | 'api' | 'mailer';

// The dropped kinds: they still parse so the error names the kind the author
// wrote (`loom.removed-resource-kind`).
RemovedDataSourceKind returns string:
    'snapshot' | 'replica';

UiSugarBinding:
    'ui' ':' ref=[Ui:UiName] ','?;

// Frameworks the `ui:` mount lowers against.  `react` renders TSX against a
// design pack (`mantine`/`shadcn`); `phoenixLiveView` renders HEEx against
// the `coreComponents` pack as part of a fullstack Elixir deployable (plain
// Ecto/Phoenix).  `svelte` renders Svelte 5 (SvelteKit static SPA) against a
// svelte-format design pack (`shadcnSvelte`/`flowbite`); `vue` renders Vue 3
// (Vite SPA + vue-router) against a vue-format design pack
// (`vuetify`/`shadcnVue`).
Framework returns string:
    'react' | 'svelte' | 'vue' | 'angular' | 'feliz' | 'flutter' | 'phoenixLiveView';

// Backend platforms accept a quoted `family@version` pin
// (`platform: "node@v4"`) via the STRING alternative — symmetric with
// `DesignPack` below; the validator + lowering (`parseBuiltinPlatformRef`)
// are the resolution authority.  `web` is the static-bundle frontend host:
// the bound `ui`'s `framework:` (react / vue / svelte / angular) decides what
// it renders (D-WEB-PLATFORM).  `node` is the
// canonical name for the JS runtime backend (Hono web framework); `elixir`
// for the plain Ecto/Phoenix backend; `python` for the FastAPI + SQLAlchemy
// backend; `mock` for the contract-class target that answers the api's
// routes with no database and no domain logic.
Platform returns string:
    'dotnet' | 'node' | 'web' | 'feliz' | 'flutter' | 'elixir' | 'python' | 'java' | 'gateway' | 'mock' | STRING;

// Design-system pack selector — picks the template pack the UI
// generator renders pages against.  A bare name is a built-in pack family,
// checked against pack discovery (`BUILTIN_PACK_LATEST`, mirroring
// `designs/`) by the validator, so adding a pack needs no grammar edit
// (D-REGISTRY-NAMES).  STRING is a pinned built-in (`"mantine@v9"`) or a
// custom pack: a directory with `pack.json` resolved relative to the .ddd
// file.
// Only meaningful when the deployable mounts a UI; ignored
// otherwise.  Named `design` (not `ui`) to avoid colliding with
// the test-DSL's `ui.workflows.X(...)` accessor.
DesignPack returns string:
    ID | STRING;
// Per-deployable auth opt-in.  `required` enables JWT-decode middleware
// and the user-supplied verifier hook on a backend; `ui` mounts the
// login redirect + route guard on a frontend (react / LiveView) under a
// system `auth { … }` block.  Absence keeps the deployable open
// (existing behaviour).  Future modes (`optional`, `forbidden`) can
// extend the union without touching consumers.
AuthMode returns string:
    'required' | 'ui';

// ---------------------------------------------------------------------------
// Page metamodel
//
// `ui` is a SystemMember peer to `module` / `deployable` / `theme` /
// `user`.  It owns pages, components, scaffold directives and the frame.
// Five declaration keywords are introduced:
//   ui, page, component, scaffold, state
// Plus two expression-level reserved tokens (later in the grammar):
//   match, else
//
// `framework` inside the `ui` declaration is a soft keyword scoped to its
// parent block — it remains free as an ordinary identifier elsewhere.
// ---------------------------------------------------------------------------

Ui:
    'ui' name=UiName header=DeclHeader? '{'
        // The UI's framework is part of its own technical identity, not
        // derived from the host.  Absent, the ui renders in its host
        // platform's default framework (`react` on `web` and on the
        // backends that embed an SPA).
        ('framework' ':' framework=Framework ','?)?
        members+=UiMember*
    '}';

// A ui's name: an identifier, or `web` — the frontend platform keyword is
// also the most natural name for a web frontend's ui.
UiName returns string:
    ID | 'web';

UiMember:
    UiApiParam | UiChannelParam | UiNotification | UiReadModelUpdate | UiFunction | Page | Component | Store | Area | MenuBlock | FrameClause | SubframeClause;

// The frame around every routed page below its scope: on a ui, the frame of
// all its pages; on an area, the frame of the pages inside it, replacing the
// inherited one.  The value is markup (`Frame { banner: …, nav: … }`) or the
// bare name `none`, which removes the inherited frame; or `extern from "<path>"`,
// which hands the frame to a hand-written module (the same hatch a component
// has).  The routed page fills the frame's main region; pages never name a frame.
FrameClause:
    'frame' ':' (extern?='extern' 'from' externPath=STRING | value=Expression);

// A sub-frame inside the frame an area's pages inherit: `Subframe { side?, top?,
// loading? }`.  Area-only — a ui has its frame; the member is also accepted on
// a ui so the validator can say so.
SubframeClause:
    'subframe' ':' value=Expression;

// Shared client-side state container — a top-level `ui` member, sibling to
// `page` / `component`.  Holds named `state {}` + named `action`s, reused
// VERBATIM from the page/component surface; the body interleaves both
// (`StoreDecl: StateBlock | ActionDecl`).  There is NO `use` clause — a store
// is referenced purely by DOTTED qualified name from a page/component body
// (`Cart.lines` read, `Cart.clear()` call); the per-page store dependency is
// DERIVED from the page's resolved refs at emit time, never bound per-surface.
//
// An optional `persist: memory|local|session|url` modifier picks where the
// store's state lives (default = in-memory).  ONE new keyword `persist:`; the
// value is a validated *identifier* (`StorePersist.value`), NOT a keyword, so
// `url` / `local` / `session` / `memory` stay usable as ordinary
// field/aggregate names everywhere — sidestepping the reserved-word breakage
// that literal value keywords would cause.  The value ∈
// {memory,local,session,url} is checked in the AST validator
// (`loom.store-lifetime-invalid`); lowering maps it onto the
// `StoreIR.lifetime` enum.
Store:
    'store' name=ID ('persist' ':' lifetime=LooseName)? '{'
        decls+=StoreDecl*
    '}';

StoreDecl:
    StateBlock | ActionDecl;

// Page grouping — an `area` clusters pages (and sub-areas) into a named
// functional division.  Grouping is by containment: a contained page's file
// lands at `src/pages/<area-path>/<page>.tsx`, the path joining down the
// nesting.  Optional + additive — area-less pages stay flat.  Carries
// name + members only; a base `route:` prefix and cascading
// layout/requires/label are the documented growth path.
Area:
    'area' name=ID '{'
        members+=AreaMember*
    '}';

AreaMember:
    Page | Area | FrameClause | SubframeClause;

// ---- api declaration (system-level) ----------------------------
//
// First-class API contract.  Its surface comes from a `has` macro such as
// `routes(of: <Subdomain>)`, or from explicit `route` lines; an api with
// neither is refused (`loom.api-no-surface`).  `from <Subdomain>` still parses
// so the validator can refuse it with the rewrite (`loom.api-from-removed`).
//
//   api SalesApi has routes(of: Sales)
//
// Peer to subdomain / ui / deployable.  Consumers (ui, deployable) reference
// it by name; a deployable that `serves:` it must host the contexts it serves
// (`loom.serves-context-unhosted`).
Api:
    'api' name=ID header=DeclHeader? ('from' source=[Subdomain:ID])?
        ('{'
            (
                ('urlStyle' ':' urlStyle=('literal' | 'resource') ','?)
              | (statuses+=ApiStatus ','?)
              | (routes+=Route ','?)
            )*
        '}')?;

// Per-error HTTP status override for the exception-less ProblemDetails
// translator.  `httpStatus <Error> -> <Code>` overrides the stdlib default for
// an `error` payload this api can return.  `httpStatus` (not `status`) is the
// clause head so the very common `status: OrderStatus` field name keeps
// parsing without a soft keyword; the `->` ("maps to") separator matches house
// style (`route`/`link`/`migration`).
ApiStatus:
    'httpStatus' error=ID '->' code=INT;

// Explicit transport binding:
//
//   route POST "/orders" -> Ordering.PlaceOrder
//
// A single line binding an HTTP method + path to a named handler in a
// bounded context.  `target` is a `HandlerRef` (`Context.Handler`); the
// `context` segment is a real cross-ref (existing global scope for
// `BoundedContext`), while the `handler` segment is a plain name resolved
// by the IR validator (it spans commandHandler | queryHandler | workflow
// handle — three kinds one Langium cross-ref can't span cleanly).  Every
// backend mounts the routes of each api a deployable serves, under `/api`.
//
//   route POST "/orders/{id}/ship" send Ordering.ShipOrder
//
// The `send` form names the `command` / `query` record the request carries;
// the record's one handler catches it (`handlerFor`).  Path placeholders,
// the query string (GET) and the JSON body bind to record fields by name.
// An optional binding block takes named fields from elsewhere in the request
// (`{ payload: raw body, signature: header "X-Signature" }`), keeping the
// record free of HTTP.
Route:
    'route' method=HttpMethod path=STRING
    ( '->' target=HandlerRef
    | 'send' sends=RecordRef ('{' (binds+=RouteBind (','? binds+=RouteBind)* ','?)? '}')?
        ('reply' '{' (replies+=ReplyBind (','? replies+=ReplyBind)* ','?)? '}')? );

RecordRef:
    context=[BoundedContext:ID] '.' record=ID;

// A request source: `raw body`, or a named one — `header "…"`, `query "…"`,
// `path "…"` (a placeholder of the route path), `form "…"` (a field of a
// urlencoded or multipart body) or `part "…"` (a part of a multipart body).
// The name is the wire name, which may differ from the field's.
RouteBind:
    field=PropertyName ':' (rawBody?='raw' 'body' | source=RouteBindSource wire=STRING);

RouteBindSource returns string:
    'header' | 'query' | 'path' | 'form' | 'part';

// The words the route binding and reply blocks add: still an enum value, an
// operation or a named create, where a domain often uses them.
RouteWord returns string:
    'path' | 'form' | 'part' | 'reply' | 'attachment' | 'origins';

// The wire form of a route's answer, mirroring the request block: a field of
// the handler's result record is the whole body (`raw body "<media type>"`),
// a response header (`header "…"`), or the attachment's file name
// (`attachment`).  The fields it does not bind ride a JSON body, unless a
// field is the raw body.
ReplyBind:
    field=PropertyName ':' (rawBody?='raw' 'body' mediaType=STRING | 'header' header=STRING | attachment?='attachment');

HttpMethod returns string:
    'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

HandlerRef:
    context=[BoundedContext:ID] '.' handler=ID;

// ---- storage declaration (system-level) ------------------------
//
// First-class declaration of a storage instance — a typed slot the deployable
// composition picks up via the `dataSources:` clause (a deployable lists the
// system-level `dataSource { for:, kind:, use: }` bindings it hosts).
// Reusable across deployables (one Postgres serves the api server + worker
// service).
//
//   storage primarySql   { type: postgres }
//   storage hotCache     { type: redis }
//   storage uploads      { type: s3 }
//
// `type:` is a name checked against the sourceType registry
// (`src/util/source-types.ts`, plus out-of-tree plugins) by the validator,
// so adding a sourceType needs no grammar edit (D-REGISTRY-NAMES).
Storage:
    'storage' name=LooseName '{'
        (
            ('type' ':' type=StorageType ','?)
          | ('instance' ':' instance=ID ','?)
          | ('connection' ':' connection=ConnectionSource ','?)
          | ('config' ':' '{' (config+=ConfigEntry (',' config+=ConfigEntry)* ','?)? '}' ','?)
        )*
    '}';

// A hand-written adapter for a port (target-language.md §10).  Its settings
// are header parameters read from environment variables with derived names
// (`STRIPE_GATEWAY_API_KEY`), and `use:` optionally hands it a storage's
// client and base URL.  Always hand-written, so it carries no `extern`.
//
//   adapter StripeGateway(apiKey: string secret, region: string?) for Billing.PaymentGateway { use: stripeApi }
Adapter:
    'adapter' name=ID ('(' (params+=AdapterParam (',' params+=AdapterParam)* ','?)? ')')?
    'for' port=[PortDecl:ContextQualifiedName]
    ('{' ('use' ':' use=[Storage:LooseName] ','?)? '}')?;

AdapterParam:
    name=LooseName ':' type=TypeRef (secret?='secret')?;

// Generic vendor-parameter map.  Keys are validated per sourceType against
// the registry's config schema in IR validation; no per-vendor clause
// keywords are introduced.  Every value is a string: no sourceType declares
// a numeric or boolean key, so an int / bool value would have nowhere to go.
ConfigEntry:
    key=LooseName ':' value=ConfigValue;

ConfigValue:
    {infer StringConfigValue} value=STRING;

StorageType returns string:
    ID;

ConnectionSource:
      {infer ServiceConnectionSource} 'service' '(' service=ID ')'
    | {infer EnvConnectionSource}     'env'     '(' env=STRING ')'
    | {infer SecretConnectionSource}  'secret'  '(' secret=ID ')'
    | {infer LiteralConnectionSource} 'literal' '(' literal=STRING ')';

// ---- ui api parameter ------------------------------------------
//
// UI-scope api dependency declaration with a local handle.  The
// local name (e.g. `Sales`) is what page bodies use to reference
// operations: `Sales.Customer.all.data`, `Sales.Customer.create.mutate(...)`.
// The deployable composition supplies the binding (which backend
// deployable serves the api).
//
//   api Sales: SalesApi
UiApiParam:
    'api' name=ID ':' apiRef=[Api:ID];

// ---- removed: the ui channel parameter --------------------------------
//
// A ui listens to published events directly (`on Sales.OrderPlaced(e)`).
// The old `channel Orders: Sales.Lifecycle` member still parses, so
// `loom.removed-ui-channel` can name the replacement.
UiChannelParam:
    'channel' name=ID ':' context=LooseName '.' channel=LooseName;

// Frontend logic escape hatch:
//
//   function initials(name: string): string extern from "./helpers/initials"
//
// A typed pure function implemented by a hand-written module.  Loom emits
// a typed signature (`src/lib/extern/<name>.signature.ts`) + a conformance
// shim (`src/lib/<name>.ts`, `export const <name>: <Name>Fn = _impl`) so a
// missing module or mismatched signature fails `tsc` — the fail-fast.
// Page bodies call it through the shim.  Extern-only (a bodied ui-level
// function has no walker consumer); the keyword reuses the aggregate-member
// `function` — ui-member position disambiguates.
UiFunction:
    'function' name=ID '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')' ':' returnType=TypeRef
        'extern' 'from' externPath=STRING;

// ---- live-event handler --------------------------------------------
//
//   on Orders.OrderShipped(e) { toast("Order " + e.order + " shipped") }
//
// `Orders` is a bounded context and `OrderShipped` one of its `published`
// events.  The handler renders the event as it arrives on the realtime
// wire.  Restricts the body to
// `toast(<expr>)` calls (validator rule `loom.ui-handler-statement-unknown`).
// A live READ needs no marker — an ordinary cached query auto-freshens.
UiNotification:
    'on' context=[BoundedContext:ID] '.' event=[EventDecl:ID]
        '(' bind=ID ')' '{' body+=AssignOrCallStmt* '}';

// ---- read-model notice -----------------------------------------------
//
//   on OrderBoard.updated(k) { refetch(OrderBoard) }
//
// A read model finished an event — a folded projection its row, a workflow its
// instance: the browser receives the key and nothing else, and reads through the
// authorised read.
type ReadModel = Projection | Workflow;

UiReadModelUpdate:
    'on' source=[ReadModel:ID] '.' 'updated'
        '(' bind=ID ')' '{' body+=AssignOrCallStmt* '}';

// ---- page ---------------------------------------------------------------

Page:
    'page' name=ID ('(' (params+=Parameter (',' params+=Parameter)* ','?)? ')')? '{'
        (props+=PageProp ','?)*
    '}';

PageProp:
      RouteProp | TitleProp | RequiresProp | StateBlock | DerivedProp | UseProp | ActionDecl | BodyProp | PageMenuMeta
    | LayoutProp | DescriptionProp | OgImageProp | CanonicalProp;

// Named, typed page/component event handler — `action next() { … }`.
// Names today's anonymous handler lambda: a declared identity + a typed
// payload param list + a statement block (reusing the existing `Parameter`
// and `Statement` rules — NO new statement semantics).  Positionally
// distinct from the `ActionType` param-slot type (`action(Order)`,
// a handler-typed component PARAM) and the `Action {}` render
// primitive (PascalCase builder-call in body position) — `action`
// here leads a member declaration in a page/component body.  A
// call site references it by bare name (`onSubmit: next`); the
// reference resolves + carries the action's param type during
// lowering so backends never re-resolve.
ActionDecl:
    CallableLeadModifiers 'action' name=(ID | 'write') '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        CallableSigModifiers CallableGates
        '{' stmts+=Statement* '}';

// A handle on an api operation, named once and read through its parts:
// `use order = SalesApi.getOrderById(id: key)` gives `order.data`,
// `order.isLoading` and `order.error`; `use ship = SalesApi.shipOrderOrder`
// gives a call with a pending flag.
UseProp:
    'use' name=ID '=' value=Expression;

RouteProp:
    'route' ':' value=STRING;

TitleProp:
    'title' ':' value=Expression;

RequiresProp:
    'requires' expr=Expression;

BodyProp:
    'body' ':' expr=Expression;

// Page metadata props — projected into the generated `index.html`
// shell as standard SEO / social-graph meta tags.  All three are
// plain string literals (not Expression) — static metadata, no
// state interpolation.  Validator enforces uniqueness; lowering
// stores them under `PageIR.metadata`.
DescriptionProp:
    'description' ':' value=STRING;

OgImageProp:
    'ogImage' ':' value=STRING;

CanonicalProp:
    'canonical' ':' value=STRING;

// The removed `layout:` page property.  It still parses so the validator can
// refuse it with the replacement (`loom.removed-layout`); `frame:` is the one
// shell mechanism.
LayoutProp:
    legacySpelling?='layout' ':' value=LooseName;

// The removed system-level `layout <Name> { … }` declaration — parsed only so
// the validator can refuse it (`loom.removed-layout`).
Layout:
    legacySpelling?='layout' name=ID '{'
        slots+=LayoutSlot+
    '}';

LayoutSlot:
    LayoutNamedSlot | LayoutMainSlot;

LayoutNamedSlot:
    name=LayoutSlotName '{' body=Expression '}';

LayoutMainSlot:
    {infer LayoutMainSlot} 'main';

LayoutSlotName returns string:
    'header' | 'sidebar' | 'footer';

// Per-page sidebar metadata for the generated default shell: `section`
// (string), `label` (string), `order` (int), `hidden` (bool).  The scaffold
// macros synthesise it without `legacySpelling`; the written `menu { … }`
// spelling is removed and refused (`loom.removed-menu`), `frame:` carries a
// ui's navigation.
PageMenuMeta:
    legacySpelling?='menu' '{'
        (entries+=MenuMetaEntry (','? entries+=MenuMetaEntry)* ','?)?
    '}';

MenuMetaEntry:
    name=LooseName ':' value=Expression;

// ---- component ----------------------------------------------------------

// A `component` is normally a typed function from params to a walked
// body.  An `extern` component instead hands rendering to a
// hand-written file: `component X(...) extern from "<src-relative
// path>"` declares the typed param contract but no `body:` — the
// generator imports the user's module at call sites and emits a
// `<Name>.props.ts` typed-props interface (the UI escape hatch).  The
// `extern` keyword always carries its `from` path; the body is omitted
// (the validator pins both halves of this exclusivity).
Component:
    'component' name=ID '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        (extern?='extern' 'from' externPath=STRING)?
        ('{'
            (decls+=ComponentDecl ','?)*
            ('body' ':' body=Expression ','?)?
        '}')?;

ComponentDecl:
    StateBlock | DerivedProp | ActionDecl;

// ---- state --------------------------------------------------------------

// Reactive local fields, inside a `page` or `component`.  Same
// shape as `theme { … }` and `user { … }`.  Multiple blocks merge
// at lowering time (matches `permissions`).  StateField extends
// the property pattern with an optional initializer expression
// (Loom's `Property` rule does not allow defaults; carrying the
// init inline avoids touching aggregate/entity/VO/event field
// parses).
StateBlock:
    'state' '{'
        (fields+=StateField ','?)*
    '}';

StateField:
    name=StateFieldName ':' type=TypeRef ('=' init=Expression)?;

// State-field names accept the soft keywords introduced by the
// capability source surface (`filter`, `stamp`, `implements`) so
// existing pages with state fields named `filter`/`stamp`/etc.
// still parse.  The keywords only have structural meaning inside
// aggregate / context member positions; everywhere else they remain
// admissible identifiers.
StateFieldName returns string:
    ID | CommonSoftKeywords
    // StateFieldName-only extras (structural keywords not in the shared
    // value core; page/component `state {}` field name).  Composing CommonSoftKeywords here also closes the
    // "declarable-but-unreadable" class (M-T5.18 Track C, BUG-004: `e.resource`).
    // `page` is admissible here but NOT in `CommonSoftKeywords`: a `state {}`
    // body holds only field declarations, so it can't collide with the `page`
    // declaration keyword the way a `ui` body member could.
    | 'page';

// ---- menu ---------------------------------------------------------------

// The removed `ui`-level `menu { … }` sidebar block — parsed only so the
// validator can refuse it (`loom.removed-menu`).
MenuBlock:
    legacySpelling?='menu' '{'
        sections+=MenuSection*
    '}';

MenuSection:
    'section' label=STRING '{'
        (links+=MenuLink (','? links+=MenuLink)* ','?)?
    '}';

// Page links use a real Langium cross-reference now that scaffold
// expansion runs at the AST level.  Synthesised pages are real `Page` AST
// nodes by the time the linker runs, so `[Page:ID]` resolves through
// Langium's standard machinery — IDE affordances (autocomplete, go-to-def,
// find-refs, rename) follow.
MenuLink:
      'link' page=[Page:QualifiedPageName] ('{' (props+=MenuLinkProp (','? props+=MenuLinkProp)* ','?)? '}')?
    | 'link' externalLabel=STRING '->' externalUrl=STRING;

// Same approach as MenuMetaEntry — `LooseName` + validator-side
// check of the allowed key names (`label`, `order`).
MenuLinkProp:
    name=LooseName ':' value=Expression;

// ---------------------------------------------------------------------------
// Traceability — Requirement / Solution / TestCase.
//
// Three analytical artefacts that sit *above* the domain model and
// reference it one-directionally: the generated code stays clean (no
// `implements` back-links).  `Requirement` is one generalised box with
// a `type` discriminator (UserStory / UseCase / AcceptanceCriteria /
// BusinessReq) and an optional `parent` for hierarchy.  `Solution`
// records the design rationale ("talkback") for a requirement and
// `entitles` the concrete code symbols it legitimises.  `TestCase`
// `verifies` a requirement and `covers` the code symbols it exercises.
//
// Code references are qualified cross-references (`Identity.Auth.
// LoginSession.start`) resolved via the qualified-name index in
// ddd-scope.ts — full IDE navigation, no magic strings.  Executable
// tests (`test` / `test e2e`) back-link to a TestCase via `verifies`,
// completing the chain Requirement -> Solution -> TestCase -> test ->
// code.
// ---------------------------------------------------------------------------

// Ubiquitous-language dictionary: `language Sales { term Person { plural: People
// description: "…" } }`.  Terms carry the declared plural every generated
// identifier and route path uses (no rule-based inflection).  Property keys
// ride the permissive `RequirementProp` bag; the validator owns the key set.
LanguageDecl:
    'language' name=ID '{' (terms+=LanguageTerm)* '}';

LanguageTerm:
    'term' name=ID '{' (props+=RequirementProp ','?)* '}';

Requirement:
    'requirement' name=TraceId ('parent' parent=[Requirement:TraceId])? '{'
        (props+=RequirementProp ','?)*
    '}';

// Permissive key/value prop-bag — the same pattern `ThemeProp` and
// `PageMenuMeta` use.  We deliberately do NOT promote the keys
// (`type`, `status`, `rationale`, …) or the enum-like values
// (`UserStory`, `Draft`, …) to grammar keywords: doing so would steal
// extremely common domain identifiers (`status` alone appears in scores
// of example aggregates).  The validator enforces the allowed key set
// (`type`, `title`, `status`, `priority`, `description`, `rationale`,
// `source`, `owner`, `tags`), that `type` + `title` are present, the
// value shape of each key, and the RequirementType / RequirementStatus
// value enums.
RequirementProp:
    name=RequirementPropKey ':' value=Expression;

// `type`, `title`, `description` and `source` are global keywords
// elsewhere (Storage `type:`, page `title:`, …), so they are admitted
// explicitly; every other key flows through the ordinary ID alternative
// and never becomes a keyword.
RequirementPropKey returns string:
    ID | 'type' | 'title' | 'description' | 'source' | 'plural';

// Ticket-style identifier for traceability artefacts — `US-001`,
// `AC-001`, `SOL-001`, `TC-001`.  Backed by the `TRACE_ID` terminal
// (below) so the literal text — including leading zeros — is preserved
// (a parser-level `ID ('-' INT)*` rule would reassemble `US-001` as
// `US-1`, collapsing `US-001` and `US-01`).  A plain `ID` is also
// admitted for hyphen-free names.
TraceId returns string:
    TRACE_ID | ID;

Solution:
    'solution' name=TraceId 'for' requirement=[Requirement:TraceId] '{'
        (
            ('title' ':' title=STRING ','?)
          | ('entitles' '[' (entitles+=[Targetable:QualifiedName]
                         (',' entitles+=[Targetable:QualifiedName])* ','?)? ']' ','?)
        )*
    '}';

TestCase:
    'testCase' name=TraceId 'verifies' requirement=[Requirement:TraceId] '{'
        (
            ('title' ':' title=STRING ','?)
          | ('covers' '[' (covers+=[Targetable:QualifiedName]
                       (',' covers+=[Targetable:QualifiedName])* ','?)? ']' ','?)
        )*
    '}';

// Dotted-path datatype rule backing every code cross-reference.  The
// qualified-name provider in ddd-scope.ts exports each `Targetable`
// node under the same dotted form (Module.Context.Aggregate.operation).
// Segments use `LooseName` (not bare `ID`) so a symbol whose name is a
// reserved word — most commonly a `deployable api { ... }` — is still
// addressable from `entitles` / `covers`.
QualifiedName returns string:
    LooseName ('.' LooseName)*;

// A declaration named from outside its context: `Context.Name`
// (`customer: Customers.Customer id`, `join Customers.Customer as c …`,
// `on(e: Orders.OrderPlaced)`).  A bare `Name` names a declaration of the
// enclosing context or the root-level shared kernel.  The scope provider
// resolves the qualifier against the declaring context (ddd-scope.ts).
ContextQualifiedName returns string:
    ID ('.' ID)?;

// The code symbols a Solution may `entitle` or a TestCase may `cover`:
// every named declaration of the model, from a whole subdomain down to a
// field, a named invariant or a page.  A node without its own name (an
// unnamed invariant, a mask, a `requires` gate, a row rule) is not a
// target; a reference names its owner instead.  Bindings and syntax that
// carry a name (`let`, parameters, call and macro arguments, prop-bag keys)
// and declarations named by a string (`test "…"`, `migration "…"`) are not
// declarations of the model.  `test/language/targetable-census.test.ts`
// pins this union against every AST type that carries a `name`.
type Targetable =
    Subdomain | BoundedContext | Aggregate | EntityPart | ValueObject | EnumDecl | EnumValue
  | EventDecl | PayloadDecl | Repository | Retrieval | Create | Destroy | Operation
  | Property | Containment | DerivedProp | Invariant | PreconditionStmt | FunctionDecl
  | PolicyDecl | PermissionDecl | CommandHandler | QueryHandler | Projection | Criterion
  | DomainService | DomainServiceOperation | PortDecl | PortOperation | Adapter | Channel | ChannelSource | Storage | Resource
  | Store | StateField | TimerSource | Workflow | WorkflowCreateDecl
  | Deployable | Api | Ui | Area | Page | Component | ActionDecl | UiFunction | Layout
  | LayoutNamedSlot | Capability | UserField;

// ---------------------------------------------------------------------------
// Top-level
// ---------------------------------------------------------------------------

BoundedContext:
    'context' name=ContextName header=DeclHeader? '{'
        members+=ContextMember*
    '}';

// A context name is an `ID`; `permissions` parses too so the validator can
// refuse it with its reason (`loom.reserved-type-name`): `<Ctx>.permissions.x`
// is the qualified permission spelling, so a context of that name is ambiguous.
ContextName returns string:
    ID | 'permissions';

ContextMember:
    EnumDecl | ValueObject | Aggregate | EventDecl | PayloadDecl | Repository | Workflow
    | Seed | Criterion | Retrieval | FilterDecl | StampDecl | SavePrecondition | ObserveDecl | ImplementsDecl | Channel | DomainService | PortDecl
    | Projection | PolicyDecl | CommandHandler | QueryHandler
    // A unit `test` hoisted out of its aggregate, sitting beside it in the
    // context.  Requires a `for <Aggregate>` head naming its home.
    | TestBlock;

// Application-layer handlers — top-level context members; the named command
// entry point of a context (a workflow has no `handle` member).
// Function-signature form mirrors `Operation`; the body reuses
// the same `Statement*` grammar (load → mutate → save → return).
//
//   commandHandler PlaceOrder(cmd: PlaceOrderCommand): OrderResponse { … }
//   queryHandler   GetOrderById(q: OrdersByIdQuery): OrderResponse { … }
//
// `queryHandler` ALWAYS carries a return type (it produces a response);
// `commandHandler` MAY omit it (a `: void`-equivalent destroy-style
// handler).  Layering contracts (queryHandler must not save; a
// commandHandler may touch only one aggregate) are enforced by the IR
// validator, not the grammar.
// An `extern` handler (`commandHandler H(c: C): R requires g extern;`) declares
// the signature (params, header gates, return contract) but hands the implementation to a
// scaffold-once, user-owned impl file the generated dispatch calls (one
// external-service call around one aggregate).  `'{' … '}' | ';'` is the discriminator (distinct tokens — the
// AST stays non-recursive, mirroring FunctionDecl's `'=' | '{'`); the
// extern-vs-body pairing is enforced by the AST validator
// (`loom.extern-handler-has-body` / `loom.handler-missing-body`), not the
// grammar.
CommandHandler:
    CallableLeadModifiers 'commandHandler' name=ID '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        (':' returnType=TypeRef)? ('isolation' '(' isolation=IsolationLevel ')')?
        CallableGates CallableSigModifiers
        ( '{' body+=Statement* '}' | ';' );

QueryHandler:
    CallableLeadModifiers 'queryHandler' name=ID '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        ':' returnType=TypeRef CallableGates CallableSigModifiers
        ( '{' body+=Statement* '}' | ';' );

EnumDecl:
    (published?='published')? 'enum' name=ID '{'
        values+=EnumValue (','? values+=EnumValue)* ','?
    '}';

// `step` / `undo` / `final` are soft keywords (the workflow step syntax), and
// a target's reserved words are legal enum values here (`final` is one on Java
// and Dart), so they stay admissible as value names; so is `published`, the
// declaration prefix, which is a common status value.
EnumValue:
    name=(ID | 'step' | 'undo' | 'final' | 'published' | 'bytes' | 'unchecked' | 'using' | 'is' | 'has' | RouteWord);

ValueObject:
    (published?='published')? (legacySpelling?='valueobject' | 'valueObject') name=ID '{'
        (members+=ValueObjectMember (','? members+=ValueObjectMember)* ','?)?
    '}';

ValueObjectMember:
    Property | DerivedProp | Invariant | FunctionDecl
    // A unit `test` nested in the value object, exercising its invariants /
    // normalizers / functions (test-placement.md, Phase 2).
    | TestBlock;

// `abstract` base + `extends` subtype are the aggregate-inheritance surface.
// An `abstract` base can never be instantiated, has no repository, and emits no
// table of its own; `extends <Base>` may only target an `abstract` aggregate.
// The table layout (`inheritanceUsing:`) and the saving shape (`shape:`) are
// storage facts: they are written on the `resource` binding, never on the
// header, which keeps only `persistedAs:` and the participation flags.
Aggregate:
    // The aggregate id is always a `guid` — Loom mints it.
    //
    // M-T5.17 (finding #1) — Phase 2 cutover: the enum-axis modifiers are COLON
    // clauses (`persistedAs: eventLog`), matching every other enum-value pick in
    // Loom (`type:`, `kind:`, `platform:`).  The legacy paren form was removed
    // (corpus codemodded).  They are ORDER-INDEPENDENT (a distinct keyword leads
    // each, so the interleaving `(…)*` group is unambiguous), which also kills
    // the old silent reorder-is-a-parse-error papercut.
    //
    // M-T5.17 AMENDMENT — header modifiers sort by MEANING, not by value type.
    // The original cutover split them on whether the value was a boolean or an
    // enum, which put `crossTenant` in the prefix slot.  That slot reads as
    // access/nature territory (`private operation`, `abstract`), and
    // `crossTenant` is neither: it is per-aggregate participation in a
    // compiler-owned facility (the `tenancy by` policy) — the same category as
    // `persistedAs:`.  The three regions are now:
    //
    //   prefix          what the declaration IS, at the type level  → `abstract`
    //   header region   how it PARTICIPATES                         → `crossTenant`,
    //                   (after the name, order-independent)           `audited`,
    //                                                                 `persistedAs:`
    //   `is` / `has`    what is MIXED IN                            → capabilities, macros
    //
    // `abstract` stays prefix — it is what the aggregate is, and `abstract
    // aggregate` reads the way every OO language spells it.  `crossTenant` is a
    // bare boolean inside the interleaved group, so it inherits that group's
    // order-independence:
    //
    //   aggregate Plan crossTenant { … }
    //   aggregate Invoice crossTenant is stamped { … }
    //   aggregate Invoice persistedAs: eventLog crossTenant { … }
    //
    // `crossTenant` itself declares shared-reference data that opts out of the
    // tenant filter under a `tenancy by` system (multi-tenancy Phase 1a); it is
    // a stance MARKER — it attaches no field, filter, or stamp.
    //
    // `audited` is the aggregate-wide form of the per-command `audited` flag:
    // every PUBLIC command action (operation, canonical create, canonical
    // destroy) records an `audit_records` row.  Private operations are never
    // audited — they are not part of the API surface, so an internal/high-churn
    // command opts out by being `private`, not by a negation keyword.  It is the
    // same category as `crossTenant`: per-aggregate participation in a
    // compiler-owned facility, attaching nothing to the aggregate's own row.
    //
    // Default-ON matters here: an audit trail's only value is completeness, and
    // opt-in-per-command means forgetting is SILENT — a history view showing 3
    // of 7 changes reads as authoritative while lying by omission.  The
    // aggregate form makes coverage a single declared fact.  It is fully
    // RESOLVED during lowering (the member flags are set), so no downstream
    // consumer needs to know the aggregate-level form exists.
    (isAbstract?='abstract')? 'aggregate' name=ID ('extends' superType=[Aggregate:ID])?
        (
            ('persistedAs' ':' persistedAs=TruthKind ','?)
          | ('shape' ':' legacyShape=SavingShape ','?)
          | ('inheritanceUsing' ':' legacyInheritanceUsing=InheritanceLayout ','?)
          | (crossTenant?='crossTenant' ','?)
          | (audited?='audited' ','?)
        )*
        header=DeclHeader? '{'
        (members+=AggregateMember (','? members+=AggregateMember)* ','?)?
    '}';

// Inheritance table layout — the value of a binding's `inheritanceUsing: { … }`
// entry for an aggregate participating in inheritance.
//   - `sharedTable` — TPH: one table for the whole hierarchy + a `kind`
//     discriminator column.  `Party id` refs target the single base table.
//   - `ownTable`    — TPC: one table per concrete; no base table.  Bare
//     `Party id` refs to such a base are forbidden (FK target ambiguous).
// Only valid on an `abstract` base or an `extends` subtype.  A
// `persistedAs: eventLog` or `shape: document` concrete of a `sharedTable`
// base is forced to `ownTable` — a validator error, so the author writes the
// forced layout explicitly.
InheritanceLayout returns string:
    'sharedTable' | 'ownTable';

// The aggregate's primary truth kind, a header colon modifier (replaces the
// former body `persistenceStrategy:` clause).  Values align to the
// `dataSource` `kind` set so the IR→binding mapping is an identity.  Default
// (absent) is `state`.
TruthKind returns string:
    'eventLog' | 'state';

// Saving shape of an aggregate's read model — how its hierarchy is physically
// laid out.  Written per aggregate on the `resource` binding
// (`shape: { Cart: document }`).  Three points on the relational↔document spectrum
// (default absent = `relational`):
//   - `relational` — table-per-entity (root columns + child tables + join tables)
//   - `embedded`   — queryable root row + contained parts folded into JSONB columns
//   - `document`   — the whole aggregate serialised as one opaque JSONB blob (Marten-style)
SavingShape returns string:
    'relational' | 'embedded' | 'document';

// ---- declaration header: `is` capabilities, `has` macros ------------------
//
// One header after the declaration name lists what the declaration is made of.
// `is` names capabilities (pure mixins: fields + filter + stamp); `has` names
// macros, with their arguments.  Items come in any order, either word may
// repeat, and a bare name after a comma continues the previous word:
//
//   aggregate Note is tenantOwned, auditable has crud(requires: P), softDelete(requires: P) { … }
//   aggregate Note is tenantOwned, is auditable, has crud(requires: P) { … }
//
// Macro names resolve against a TS-side registry loaded from the toolchain
// stdlib and from project-local `.loom/macros/*.ts` modules; capability names
// against the document-wide capability inventory.  Expansion runs at the AST
// level (see the macro expander) before linking, so synthesised members
// participate in scope resolution and validation as if user-written.
//
// An `event` header takes `is` items only.  The old `with` word still parses
// (`legacyWith`) so the error lands on the keyword the author wrote.
DeclHeader:
    items+=WordedItem ((',' items+=BareItem) | (','? items+=WordedItem))*;

interface HeaderItem {
    word?: 'is' | 'has'
    legacyWith: boolean
    call: MacroCall
}

// One header item, written under its own word.
WordedItem returns HeaderItem:
    (word='is' | word='has' | legacyWith?='with') call=MacroCall;

// A bare name after a comma: it continues the word of the item before it.
BareItem returns HeaderItem:
    call=MacroCall;

// A call takes named args, or one positional registry name —
// `has multitenancy(Lab)`, `has multitenancy(Directory.Lab)`.  Only
// `multitenancy` reads it (`loom.macro-positional-arg`).
MacroCall:
    name=ID ('(' (registry=MacroRegistryName | (args+=MacroArg (',' args+=MacroArg)* ','?))? ')')?;

MacroRegistryName returns string:
    ID ('.' ID)?;

// Arg names accept the same soft-keyword set as LooseName so
// macros may use `modules:`, `aggregates:`, etc. as parameter
// names — the same identifier surface the legacy `scaffold` directive
// uses, which scaffold-replacement macros need to mirror.
MacroArg:
    name=MacroArgName ':' value=MacroArgValue;

// Macro-arg names, and ONLY macro-arg names, additionally admit
// `requires` — so `has crud(requires: CatalogManager)` names the
// authorization gate with the same word the gate itself uses.  It is
// deliberately NOT folded into `LooseName`: that rule also backs
// `Parameter.name`, `Property.name`, `CallArg.name` and friends, and
// `requires` has to stay a hard keyword everywhere a statement or a
// header gate clause can start.  Inside a macro call's parentheses
// nothing else can begin with it, so the widening is ambiguity-free.
MacroArgName returns string:
    LooseName | 'requires';

// Macro arg ref-list elements are bare IDs, not Langium cross-
// references.  We don't use the [Target:ID] form because:
//   - Macros accept refs to declaration kinds outside the global
//     scope (Workflow, View, Module), which the default scope
//     provider doesn't expose;
//   - The macro expander does its own name lookup against a
//     per-document inventory, with diagnostics that point at the
//     macro call rather than the linker's generic "could not
//     resolve" message.
// IDE go-to-definition on macro args is served by a custom
// DefinitionProvider rather than by routing through Langium's linker.
MacroArgValue:
    {infer MacroArgString} string=STRING
    | {infer MacroArgBool} bool=('true' | 'false')
    | {infer MacroArgInt} int=INT
    | {infer MacroArgRef} ref=ID
    | {infer MacroArgRefList} '[' (refs+=ID (',' refs+=ID)* ','?)? ']';

AggregateMember:
    Containment | DerivedProp | Invariant | Unique | FunctionDecl | Operation | Create | Destroy | EntityPart | TestBlock | Property
    | FilterDecl | StampDecl | SavePrecondition | ObserveDecl | ImplementsDecl | Apply;

// ---- capability source surface ----------------------------------
//
// `filter` / `stamp` are first-class aggregate/context members lowering to
// `AggregateIR.contextFilters` / `.contextStamps`; `implements <Cap>` is the
// typed capability application.  A `capability` declaration's body is built
// from these same node types, and the expander splices them into a host's
// members[] — anything a capability contributes, a user can hand-write.
//
// At ContextMember position `filter` / `stamp` propagate to every aggregate
// inside the context at lowering time (see `lowerContext`).

// `filter <expr>` declares a query-filter predicate.  At aggregate
// scope it applies to that aggregate only.  At context scope it
// applies to every aggregate inside (propagated at lowering time).
FilterDecl:
    'filter' expr=Expression;

// `stamp <event>, … { ... }` declares lifecycle-stamping assignments, run on
// each listed join point.  At aggregate scope applies to that aggregate; at
// context scope propagates to every aggregate.
StampDecl:
    'stamp' events+=StampEvent (',' events+=StampEvent)* '{'
        assignments+=AssignOrCallStmt*
    '}';

StampEvent returns string:
    'onCreate' | 'onUpdate';

// `precondition <event>, … <expr> [else <Error>]` declares a save-time
// precondition: a predicate the store checks atomically with the UPDATE /
// DELETE it guards.  Inside `expr`, `persisted` is the row as stored at save
// time (`persisted.<field>`); a bare field (or `this.<field>`) is the writer's
// value.  `else` names the error a failed check answers; omitted, it is the
// stdlib `ConcurrencyConflict`.  The member-position `precondition` is told apart from
// the in-body `PreconditionStmt` by its lifecycle-event word.  At context
// scope it propagates to every aggregate, like `filter` / `stamp`.
SavePrecondition:
    'precondition' events+=SavePreconditionEvent (',' events+=SavePreconditionEvent)* expr=Expression ('else' error=ID)?;

SavePreconditionEvent returns string:
    'onUpdate' | 'onDelete';

// `observe <event>, … [when <expr>] { ... }` — the third lifecycle verb: a
// body run after the write of each listed join point, in the save's
// transaction.  It may `emit`, `let`, `if` and `match`; it never assigns the
// host, reads a repository or sends (`loom.observe-body-*`).  Inside it
// `this` is the row after the write and `persisted` the row before it.
ObserveDecl:
    'observe' events+=ObserveEvent (',' events+=ObserveEvent)* ('when' guard=Expression)? '{'
        body+=Statement*
    '}';

ObserveEvent returns string:
    'onCreate' | 'onUpdate' | 'onDelete';

// ---- policy block ------------------------------------------------
//
// A `policy {}` context member declares record-level read rules for
// aggregates.  `allow [write] local on <Aggregate>` names the tenant floor (the
// only level — data visibility is flat); `deny [write] on <Aggregate>` is the
// carve-out.
//
// Beside the ladder, `read <Aggregate> requires <expr>` gates who may read the
// aggregate at all (see `PolicyReadRule`).  The rest of the policy DSL
// (operation/view/workflow gates, field masking, `function`/`let` helpers)
// is later work and is deliberately NOT in this grammar.
//
// `target` is a bare `ID` resolved by NAME against the enclosing context's
// aggregates in IR validation (`loom.policy-*` diagnostics) — NOT a Langium
// cross-reference, so an unknown aggregate surfaces a controlled `loom.*`
// error rather than a generic linker message, and the scope provider needs no
// change.  `name` is optional (a context may hold one anonymous policy).
//
// FUNCTION FORM: `policy <Name>(<params>): bool ( = <expr> | { <expr> } )` is
// a named, ambient, parameterised boolean AUTHORIZATION predicate — the
// reusable twin of an inline `requires` gate, referenced from a
// `requires PolicyName(args)` clause and INLINED at that gate (like a
// `criterion … of bool`).  It shares the `policy` head with the read-ladder
// block; the two are disambiguated after the name by the next token — `(`
// opens a function, `{` opens a read-ladder block.  The parentheses are
// therefore REQUIRED (even for zero params).  `returnType` present ⇒ function
// form; a block form leaves it undefined.
PolicyDecl:
    'policy' (
        '{' (rules+=PolicyReadRule ','?)* '}'
      | name=ID (
            '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')' ':' returnType=TypeRef
                ( '=' body=Expression | '{' body=Expression '}' )
          | '{' (rules+=PolicyReadRule ','?)* '}'
        )
    );

// `allow [write] <level> on <Aggregate> [when <caller-only expr>]` — a level
// rule; `when` gates it on the CALLER (`currentUser` claims), never the row.
// `allow [write] <level> on <Aggregate> as <row> [when …] where <row predicate>`
// — the same level, narrowed to the rows the predicate admits.
// `allow [write] on <Registry> when <caller-only expr>` — the REGISTRY RUNG:
// the callers its `when` admits read (or write) every org's registry row, and
// so may switch into any org.  It is valid on the `is tenantRegistry`
// aggregate only (`loom.policy-rung-not-registry`).  `when` is required
// (`loom.cross-tenant-rung-ungated`); the grammar leaves it optional so the
// missing gate reads as that error, not a parse error.
// `crossTenant` after `allow` is not part of the language; it still parses so
// it reads as `loom.removed-cross-tenant`, not a parse error.
// `allow [read|write] on <Aggregate> as <row> where <row predicate>` — a SHARE
// RULE (`read`, the default, is an identifier the validator pins, as on the
// gate rule below): it shows the rows its predicate admits whatever the
// caller's level, so the predicate must go through a share record
// (D-SHARING); it is compiled into the query, so it must be queryable.
//
// The optional `write` verb selects
// the ladder: bare = reads; `write` = INSTANCE mutations (update-style ops,
// destroy, applier dispatch).  There is deliberately NO `read` verb synonym on
// the ladder: bare
// already means read, and `read` heads the gate rule below (as an identifier,
// not a keyword).  The rule name stays
// `PolicyReadRule` (every form is a policy rule structurally); the IR splits
// them by effect and verb.
//
// `deny [write] on <Aggregate>` — the DENY-WINS carve-out.  `effect`
// discriminates the two forms: `allow` carries a `level`; `deny` is
// ALL-OR-NOTHING at the aggregate — no level
// word (a partial deny is field-mask / `data {}` row-clause territory of a
// later slice).  Deny reuses the same optional `write` verb: bare `deny on X`
// denies READ (the aggregate becomes invisible; the write command load —
// which reuses the read filter — fails too), `deny write on X` denies only
// WRITE (reads stay, mutations 404).  Deny wins over allow, resolved in
// enrichment.  Only new keyword is `deny` (`read` is still not one).
//
// `write <Aggregate> requires <expr>` — WHO MAY WRITE the aggregate at all:
// the gate twin of the read gate below, evaluated before the load of every
// mutation of the aggregate.
//
// `read <Aggregate> requires <expr>` — WHO MAY READ the aggregate at all.  The
// gate covers every read of it the compiler derives or the author declares:
// the list `GET /<aggs>`, the by-id `GET /<aggs>/{id}`, each repository find's
// route, the audit history read, and the scaffolded List page.  It is evaluated
// BEFORE the load (403, no existence oracle), so it may reference only
// `currentUser` and constants.  An exposure-level gate (`pagedHandler(requires:)`,
// a route / handler `requires`) still ANDs on top.  `read` is NOT a keyword —
// it is far too common an identifier (a permission, an operation, `let read`)
// to reserve — so the rule head is an `ID` the validator pins to `read`
// (`loom.policy-unknown-rule`); the third alternative is the only one that
// starts with an identifier, so it never competes with `allow` / `deny`.
// `effect` stays the discriminator — this rule is a gate, not a ladder rung,
// so it takes no level.
PolicyReadRule:
      effect='allow' (verb=PolicyVerb)? level=ReadLevel 'on' target=PolicyTargetName
        ( 'as' binding=ID ('when' when=Expression)? 'where' row=Expression
        | ('when' when=Expression)? )
    | effect='allow' verb=PolicyShareVerb 'on' target=PolicyTargetName ('when' when=Expression)?
    | effect='allow' (crossTenant?='crossTenant')? (verb=PolicyVerb | verb=PolicyGateVerb)? 'on' target=PolicyTargetName
        ( 'as' binding=ID 'where' row=Expression
        | ('when' when=Expression)? )
    | effect='deny' (verb=PolicyVerb)? 'on' target=PolicyTargetName
    | effect=(PolicyGateVerb | PolicyVerb) target=PolicyTargetName 'requires' gate=Expression;

// The aggregate a policy rule names: an identifier, or `AuditEntry` — the
// keyword of the history record type, and the name of the built-in audit-store
// aggregate (`read AuditEntry requires …`).
PolicyTargetName returns string:
    ID | 'AuditEntry';

// The head of a gate rule: `read` (pinned by the validator, see above).
PolicyGateVerb returns string:
    ID;

// `allow share on X [when <caller-only expr>]` — WHO MAY SHARE a `shareable`
// aggregate's rows: creating or revoking a row of its share aggregate needs
// this gate AND write access to the shared row (D-SHARING).  No rule, no
// sharing.  `share` is a soft keyword (a field may still be named `share`).
PolicyShareVerb returns string:
    'share';

// The optional policy verb.  Absent = read.  `write` is the only new keyword —
// see the note above on why `read` is not one.
PolicyVerb returns string:
    'write';

// The level of an `allow` rule.  `local` — the caller's own org, the
// `tenantId ==` floor; `own` — the rows of the operating org the caller created
// (the floor AND `createdBy == currentUser.id`).
ReadLevel returns string:
    'local' | 'own';

// `implements <Cap>` is a removed spelling of `is <Cap>` (`legacy` parse only,
// refused by `loom.removed-implements`).  A macro that needs a capability on its
// host emits the same member without source text.  The expander splices the
// referenced capability's fields + filter + stamp into the host aggregate (or,
// at context scope, every aggregate in the context), resolved by its
// document-wide capability inventory like an `is` item (see `Capability`
// below), not a Langium cross-reference.
ImplementsDecl:
    'implements' cap=ID;

// ---- typed capability declaration -------------------------------
//
// A `capability` is a PURE MIXIN: a named bundle of fields + `filter` +
// `stamp`, everything in its body PROVIDED to implementors.  No
// ownership keywords (`requires`/`provides`) — declaring a member IS the
// capability providing it; no operations / structure (those stay
// macros).  A `capability` is the declared, in-language successor to the
// field/filter/stamp macros (`audit`/`softDelete`): its body holds the
// same AST member nodes a macro emits (`Property`/`FilterDecl`/
// `StampDecl`).
//
// Aggregates opt in via the `is` header clause.  References are
// resolved by the macro expander's document-wide inventory (like macro
// names + macro-arg refs — see `DeclHeader` / `MacroArgValue` above and
// the rationale at `MacroArgValue`), NOT a Langium cross-reference: macro
// expansion runs before linking, so the expander splices a referenced
// capability's members into the host aggregate's `members[]`,
// indistinguishable from user-written ones.  Everything downstream
// (scope, lower, enrich, validate, codegen) is unchanged.
//
// Top-level declarable (a `SystemMember`); globally visible because the
// expander resolves by name, not by Langium scope.
Capability:
    'capability' name=ID '{'
        (members+=CapabilityMember ','?)*
    '}';

CapabilityMember:
    Property | FilterDecl | StampDecl | SavePrecondition | ObserveDecl;

// A per-subject unit test.  Historically an aggregate member only, with its
// subject INFERRED from containment.  It now also carries an optional `for
// <Aggregate>` head that NAMES its subject explicitly — the in-process twin of
// `test e2e … against <deployable>` — so the block can be HOISTED out of the
// aggregate to a `context` sibling (ContextMember) or the file root
// (ModelMember) and still resolve to its home aggregate.  `target` is a bare
// `[Aggregate:ID]` cross-reference; aggregates export workspace-wide (see
// `ddd-scope.ts`), so `for Order` resolves across contexts/files.  Placement
// rules (`for` required when hoisted, forbidden when nested) are enforced by
// the validator (`loom.test-needs-target` / `loom.test-redundant-for`), not the
// grammar, so a misplaced test surfaces a themed diagnostic rather than a parse
// error.  See `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/test-placement.md`.
// The subjects a unit `test` may anchor to via `for` (test-placement.md).  A
// declared union so one `[TestSubject:ID]` cross-reference resolves an aggregate
// (Phase 1), a value object / domain service (Phase 2), or a bounded context
// (Phase 3 — the in-process integration rung) — all export their names
// workspace-wide (`ddd-scope.ts`), so a bare `for <Name>` resolves across
// contexts and files.
type TestSubject = Aggregate | ValueObject | DomainService | BoundedContext;

TestBlock:
    'test' name=STRING ('for' target=[TestSubject:ID])? ('verifies' verifies=[TestCase:TraceId])?
        principal=TestPrincipal? '{'
        body+=TestStatement*
    '}';

// The principal a test runs as: `as { tenantId: "acme", roles: ["agent"] }`.
// Shared by a context integration `test` and a `test e2e` block — as the head
// clause (the whole test) and as a body line (the statements after it).  Each claim
// names a field of the system's `user { … }` block (a bare name, checked in IR
// validation against the declared fields — the user block may live in another
// file); the value is an `Expression` so the printer and lowering reuse the
// literal vocabulary, and the AST validator narrows it to a string literal or a
// list of string literals.  Absent, the test runs as the dev-stub principal.
TestPrincipal:
    'as' '{'
        (claims+=TestPrincipalClaim (','? claims+=TestPrincipalClaim)* ','?)?
    '}';

TestPrincipalClaim:
    name=UserFieldName ':' value=Expression;

// A bare `as { … }` line inside a test body switches the principal the
// following statements run as (until the next `as { … }` line) — how one test
// shows that a second principal cannot read what the first wrote.
TestStatement:
    ExpectStmt | PreconditionStmt | LetStmt | EmitStmt | TestPrincipal | TestOrgContext | TestAdvance | TestFailSend | AssignOrCallStmt;

// `advance 31d` — move the generated runtime's clock forward (e2e only).  The
// word is an ordinary identifier checked by the validator, not a keyword, so
// `advance` stays usable as any name.  A name followed by a duration literal is
// no other statement, so the pair is unambiguous.
TestAdvance:
    verb=ID amount=DURATION;

// `fail send ReserveStock` — the workflow sends of that record fail for the rest
// of the block (e2e only).  Any other leading word parses too, so the validator
// can name the mistake; `settle` needs no rule, being a bare name statement.
TestFailSend:
    verb=('fail' | ID) 'send' target=SendTarget;

// `in { org: acme, reason: "ticket 4711" }` — a bare line sets the operating
// context of the requests after it: `org` names a row of the registry's `seed`
// block (by its `name`), `reason` is the access reason sent with the request.
TestOrgContext:
    'in' '{' entries+=TestInEntry (','? entries+=TestInEntry)* ','? '}';

TestInEntry:
    key=ID ':' (orgName=ID | text=STRING);

// Assertions are method-based: `expect(<actual>).<matcher>(…)`.  The matcher
// is an intrinsic (`toBe` / `toThrow` / `toHaveText` / …) recognised by the
// lowering + validator — a bare-boolean `expect <x>` is rejected
// (`checkExpectMatcher`).  The throw assertion is `expect(<call>).toThrow()`
// (optionally `.toThrow(<status>)` in an e2e api body).
ExpectStmt:
    'expect' expr=Expression;

EntityPart:
    'entity' name=ID '{'
        (members+=EntityPartMember (','? members+=EntityPartMember)* ','?)?
    '}';

EntityPartMember:
    Containment | DerivedProp | Invariant | FunctionDecl | Property;

// `published` opens a context's event, enum, value object or record to other
// contexts; without it the declaration is internal to its context.
//
// `event X crossTenant { … }` — a cross-tenant event: it carries no tenant,
// and a reaction to it is a tenant-less body.  An event without the word is a
// tenant event (tenancy.md).
EventDecl:
    (published?='published')? 'event' name=ID (crossTenant?='crossTenant')? header=DeclHeader? '{'
        (fields+=Property (','? fields+=Property)* ','?)?
    '}';

// Channel — the publisher-side contract for how a context's events are
// transported.  A context member, declared beside its events; `carries:`
// selects a subset of the context's events, and the orthogonal `delivery` x
// `retention` knobs express pub/sub vs work-queue vs durable stream.  The
// contract names no transport — `channelSource` (system scope) binds it to a
// physical `storage`.  `key:` is the partition/ordering field (validated to
// exist on the carried events).
Channel:
    'channel' name=ID '{'
        (
            ('carries'   ':' ('[' carries+=[EventDecl:ID] (',' carries+=[EventDecl:ID])* ','? ']' | carries+=[EventDecl:ID]) ','?)
          | ('delivery'  ':' delivery=ChannelDelivery ','?)
          | ('retention' ':' retention=ChannelRetention ','?)
          | ('key'       ':' key=PropertyName ','?)
        )*
    '}';

ChannelDelivery  returns string: 'broadcast' | 'queue';
ChannelRetention returns string: 'ephemeral' | 'log' | 'work';

// ChannelSource — the physical binding for a channel, system-scope, the
// messaging twin of `dataSource`/`Resource`.  `for:` names the channel
// (bare name), `use:` the `storage` that realises it.  The channel<->storage
// compatibility matrix is enforced by the validator.
ChannelSource:
    'channelSource' name=LooseName '{'
        (
            ('for' ':' channel=[Channel:ID] ','?)
          | ('use' ':' use=[Storage:LooseName] ','?)
        )*
    '}';

// TimerSource — time as an event source (scheduling.md).  System-scope, the
// clock twin of `channelSource`: `for:` names a plain event (a real cross-ref,
// unlike channelSource's validator-resolved bare name) that the timer fires on a
// wall-clock cadence; workflows react with the EXISTING `on(e)` / `create(e) by`
// triggers — zero new workflow grammar.  EXACTLY ONE of `cron:` / `every:` sets
// the cadence (`loom.timer-cadence`).  `in:` (timezone) and `overlap: allow`
// parse in Phase 1 but are inert (deferred).
TimerSource:
    'timerSource' name=LooseName '{'
        (
            ('for'     ':' event=[EventDecl:ID] ','?)
          | ('cron'    ':' cron=STRING ','?)
          | ('every'   ':' every=DURATION ','?)
          | ('in'      ':' timezone=STRING ','?)
          | ('overlap' ':' overlap?='allow' ','?)
        )*
    '}';

// Payload — a structured-data carrier crossing a boundary.  `payload` is the
// umbrella; the four sugar keywords carry intent (command / query / response
// / error) but the same structural-record wire contract.  `event` keeps its
// own legacy `EventDecl` surface and is unified at the IR layer, so it is not
// a `PayloadKind` here.
//
// Two forms:
//   1. Record:  `payload X { a: int  b: string }` — the flat-field shape.
//   2. Named union:  `payload Foo = A or B or C` — a discriminated union whose
//      variants are type references (each an atom, no inline `or` needed —
//      `|` is the separator).  Identity is by name; the anonymous `A or B`
//      form (in any type position) lowers to the same union IR shape.
PayloadDecl:
    (published?='published')? kind=PayloadKind name=ID (
        '=' variants+=TypeAtom ((legacyBar?='|' | 'or') variants+=TypeAtom)*
      | '{' (fields+=RecordField (','? fields+=RecordField)* ','?)? '}'
    );

PayloadKind returns string:
    'payload' | 'command' | 'query' | 'response' | 'error';

// A repository declares no reads of its own: every read is the repository
// contract (`all`, `findById` / `getById`, `findBy` / `getBy` over a declared
// `unique (…)` key, `find` / `findAll` / `run` over a `criterion`).  The body
// is optional and, when written, empty.  A leftover `find` inside it is a
// parse error naming those replacements (`parse-errors.ts`).
Repository:
    'repository' name=ID 'for' aggregate=[Aggregate:ID] ('{' '}')?;

// Selective capability-filter bypass.  A trailing clause on a read (view /
// inline `Repo.findAll` / `Repo.find`) that lets it skip a capability's contributed
// query-filter(s), keyed on the CAPABILITY name.  `ignoring *` bypasses every
// capability filter on the aggregate; `ignoring A, B` bypasses exactly those
// capabilities' filters.  Capability names are bare IDs resolved by name
// (like `is` / `has` items), NOT Langium cross-references — the expander
// resolves capabilities by its document-wide inventory, so there is no
// Langium scope for them.  `ignoring` is a SOFT keyword (it stays admissible
// as a NameRef / member name elsewhere), so existing identifiers named
// `ignoring` keep parsing.
fragment IgnoringClause:
    'ignoring' (bypassAll?='*' | bypass+=ID (',' bypass+=ID)*);

// Workflow — context-level orchestration of multiple aggregates.  The
// body reuses operation-body Statement rules (precondition, let, emit,
// call) but the validator restricts mutation forms (`:=`, `+=`, `-=`)
// to operation bodies only.
Workflow:
    'workflow' name=ID (legacyEventSourced?='eventSourced' | 'persistedAs' ':' eventSourced?='eventLog')?
        (transactional?='transactional' ('(' isolation=IsolationLevel ')')?)?
    // The instance-READ gate, on the declaration header like every other gate
    // in the language (`operation … requires`, `projection … requires`).  It guards `GET /workflows/<wf>/instances` and
    // `.../instances/{id}` — the compiler-derived reads that publish every
    // instance's correlation id and state, and which had no author surface to
    // gate until this clause existed.
    //
    // It does NOT gate the command entries: a `create` carries its own
    // `requires` in its body, and "who may start this workflow" is a different
    // question from "who may read its state" — which is the entire reason the
    // read needs a gate of its own.
    ('requires' gate=Expression)?
    '{'
        members+=WorkflowMember*
    '}';

// The workflow body is MEMBERS-ONLY — no free statements, no header params.
// A workflow is a state-bearing entity like an aggregate: state (`Property`),
// starters (`create`), event reactors (`on`), and event folds (`apply`).
//
// `function` — a private pure helper, the aggregate-parity member (workflows
// are state-bearing entities like aggregates, so they get the same
// helper-factoring surface).  BOTH forms are accepted: the expression form
// (`function f(...): T = expr`) and the block form (`{ let … return … }`).
// This comment used to claim the block form was rejected by a validator named
// `loom.workflow-function-block-body`; that code has never existed and nothing
// rejects the block form — verified by generating a block-bodied workflow
// helper onto all five backends, each of which emits it as a real
// workflow-scoped helper (`opsSlaDays` / `SlaDays` / `ops_sla_days` /
// `sla_days`), never inlined.  Recursive helpers remain rejected, by
// `loom.function-recursive`.
WorkflowMember:
    WorkflowCreateDecl | Apply | OnDecl | Property | FunctionDecl;

// A workflow starter.  The body is optional — a bodyless starter is the
// same AST as one with `{ }`.  Param-shape discriminates the trigger
// (resolved at lowering, not parse time):
//   create(event: E) by <expr>  → event-triggered (allocate-if-correlation-misses)
//   create(c: Command)          → explicit command-triggered
//   create(p1: T1, p2: T2, …)   → implicit command sugar (legacy paren-body lands here)
// `by` reuses CorrelationExpr (the restricted name/postfix grammar `on` uses, so a
// BuilderCall can't swallow the body block).
// `: T` — the optional RESULT of a command-triggered starter (mirrors
// `commandHandler name(params): T`): the body ends in `return <expr>` and the
// command route answers 200 with that value instead of 204.  An
// event-triggered starter has no caller to answer, so it may not declare one
// (`loom.workflow-return-no-caller`).
WorkflowCreateDecl:
    CallableLeadModifiers 'create' (name=(ID | RouteWord))?
        '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        (':' returnType=TypeRef)? CallableSigModifiers
        ('by' correlation=CorrelationExpr)?
        CallableGates
    ('{'
        body+=Statement*
    '}')?;

// There is no workflow `handle name(…) { … }` member: a named command entry is
// a context-level `commandHandler` (D-HANDLE-REMOVAL).  A leftover `handle`
// fails to parse with a message naming `commandHandler` and the codemod
// (`workflowHandleRemoved` in `parse-errors.ts`).

// Extrinsic event subscription / continuation: `on(paid: PaymentReceived)
// { … }` reacts to a fact from outside the workflow's own scope.  Mirrors the
// aggregate `Apply` rule.  The `by <expr>` routing clause is deferred to the
// correlation slice (it carries no surface meaning without workflow
// correlation fields, and `by` collides with existing identifier usage until
// handled as a soft keyword there).
OnDecl:
    CallableLeadModifiers 'on' '(' param=LooseName ':' event=[EventDecl:ContextQualifiedName] ')'
        CallableSigModifiers
        ('by' correlation=CorrelationExpr)?
        CallableGates
    '{'
        body+=Statement*
    '}';

// The `by <expr>` routing/correlation expression.  Restricted to a name or
// postfix chain (`paid.orderId`, `event.order`, bare `p`) — NOT the full
// `Expression` — for the same reason `ForIterable` is restricted: a
// `BuilderCall` (`Name { … }`) would otherwise swallow the reactor's own
// `{ body }` block.  These are the only forms a `by` clause ever takes.
CorrelationExpr infers Expression:
    NameRef ({infer PostfixChain.head=current} suffixes+=PostfixSuffix+)?;

// SQL-92 isolation levels, for `transactional(<level>)` on a workflow and
// `isolation(<level>)` on a command handler.  The default (when omitted) is
// the state dataSource's `isolationLevel:`, else the connection's level
// (Postgres = read committed; SQL Server = read committed).
IsolationLevel returns string:
    'readUncommitted' | 'readCommitted' | 'repeatableRead' | 'serializable';

// Projection — a read model folded from FOREIGN events.  The passive
// read-half of an event-sourced workflow: declared state fields (`Property`)
// + pure `on(e: Event)` folds, keyed by a correlation column.  No command
// side (no create/emit, no operations) — a projection originates
// nothing, it only reflects.  `keyed by` is REQUIRED (no inference, unlike a
// workflow's derived correlation field): a read-model schema routinely
// carries several foreign ids, so a single-id rule would be ambiguous.  `key`
// is a plain name (like `Channel`'s `key:`), resolved to a declared state
// field by the validator (`loom.projection-key-*`).
Projection:
    'projection' name=ID ('(' (params+=Parameter (',' params+=Parameter)* ','?)? ')')?
    ('keyed' 'by' key=LooseName)?
    // The authorization gate rides the DECLARATION HEADER, like every other
    // gate in the language (`operation … requires`, `create … requires`,
    // `commandHandler … requires`) — not inside the body among the
    // query clauses.  It used to sit in `ProjectionQueryClauses`, which made it
    // unspellable on a FOLDED projection (no `from`, so no query-clause tail to
    // hold it); a validator then rejected the folded case as if that were a
    // semantic law rather than an artifact of which production held the keyword.
    // Both kinds carry it now, and both ENFORCE it.
    ('requires' gate=Expression)? '{'
        (members+=ProjectionMember ','?)*
        ProjectionQueryClauses
    '}';

ProjectionMember:
    ProjectionOn | Property;

// The query-time comprehension tail (read-path-architecture.md rev.13,
// § "projection generalises").  All clauses are optional and fixed-order —
// `from … as` pulls a query source (candidate `this`, or aliased), `where`
// is a CRITERION position (composes named criteria over the source), each
// `join <Aggregate> as <c> on <idRef>` is a by-id follow (the `auxiliaries`
// machinery relocated from `lower-view`), and `select` fills the declared row
// fields from the source (`this`/alias) and join aliases.  A projection with
// NO query clause is today's folded read model (Property + `on(e)` folds
// only).  `from`/`join`/`select` lead each clause; `join`/`select` stay SOFT
// keywords (CommonSoftKeywords) so a field / value named `join` / `select`
// keeps parsing.  `ignoring */A, …` (the shared `IgnoringClause`) bypasses the
// SOURCE aggregate's capability query-filters for this read — the same
// filter-bypass a repository `find … ignoring` carries (named-filter-bypass.md
// §11), sits in the `where` position so it reads `where … ignoring …`.
//
// NOTE: the `order by` ordering clause (and its `loom.projection-paged-sort-
// not-columnar` gate) lands WITH the per-backend query-time emit (PR-C):
// reserving the pervasive domain word `order` needs a wider soft-keyword sweep
// than this surface-only slice warrants, and ordering is only observable once
// the read is actually emitted (paged reads).
//
// `group by <col>, …` (M-T4.2) makes the projection a GROUPED read model: one
// row per distinct value of the grouping columns, aggregate `select`s computed
// per group in SQL, per-row `select`s restricted to the grouping columns
// (`loom.projection-groupby-*` gates).  `group` stays a SOFT keyword
// (CommonSoftKeywords) so a field / value named `group` keeps parsing; rows
// come back ordered by the grouping columns, ASCENDING, by their STORED
// COLUMN VALUE — so the read is deterministic across backends.
//
// "By their stored column value" is the load-bearing half, and it is what the
// clause used to leave unsaid.  It matters for an ENUM key, where two readings
// are available and they disagree: an enum column is stored as TEXT on every
// backend (`mapTypeToColumn` in `src/system/migrations-builder.ts`), so the
// order is the LEXICOGRAPHIC order of the member NAME — not the order the
// members are declared in.  `enum OrderStatus { Draft Confirmed Cancelled }`
// grouped on therefore comes back `Cancelled`, `Confirmed`, `Draft`.  (A read
// that wants declaration order has to select an explicit rank column; there is
// no `order by` clause on a projection yet — see the NOTE above.)
// A query-time projection's `from` source — an AGGREGATE (read through its
// repository), a WORKFLOW (read through its persisted instance / saga-state
// rows, `instanceWireShape`), or another materialized PROJECTION (read through
// its persisted `<Proj>Row` read-model table).  The validator restricts the
// workflow / projection cases (`select`-projection only, no `join`s; a
// projection source must be materialized — a folded read model with a table).
type ProjectionSource = Aggregate | Workflow | Projection;

fragment ProjectionQueryClauses:
    ('from' source=[ProjectionSource:ContextQualifiedName] ('as' sourceAlias=ID)?)?
    ('where' filter=Expression)?
    IgnoringClause?
    (joins+=ProjectionJoin)*
    ('group' 'by' groupBys+=Expression (',' groupBys+=Expression)*)?
    ('select' selects+=ProjectionSelect (',' selects+=ProjectionSelect)*)?;

// A by-id follow: resolve `<idRef>` (types to `<Aggregate> id`) to a loaded
// aggregate bound under `<alias>`.  `on` is the referenced aggregate's
// identity (`c.id == <idRef>`) — arbitrary join keys are rejected (by-id
// only, boundary-respecting).
ProjectionJoin:
    'join' aggregate=[Aggregate:ContextQualifiedName] 'as' alias=ID 'on' idRef=Expression;

// One `select` projection — fills a declared row field from an expression in
// the source's candidate-rooted language (field access, aggregations, join-
// alias reads).  `field` is a LooseName so a row field named `select` etc.
// keeps parsing.
ProjectionSelect:
    field=LooseName '=' expr=Expression;

// A pure fold over one foreign event.  Mirrors the workflow `OnDecl` reactor
// spelling; the body is an apply-style pure fold (`:=` + field-derivation only,
// enforced by loom.projection-fold-impure — no emit / repo / op calls).  The
// optional `by <expr>` extracts the routing key from the event; omitted, it
// defaults to `e.<key>` (the key field is required present on every event).
ProjectionOn:
    'on' '(' param=LooseName ':' event=[EventDecl:ContextQualifiedName] ')'
        ('by' correlation=CorrelationExpr)?
    '{'
        body+=Statement*
    '}';

// Seed — first-boot data for a context's aggregates.  Declarative form: a
// named dataset of typed records, each lowering through the aggregate's
// canonical create, so invariants hold.  `raw` opts a block into table-level
// inserts.  The imperative (workflow-shaped) body, `@handle` cross-row refs,
// and the deferred `key` clause are later slices.  Each row's value is an
// ObjectLit shaped like the aggregate's create parameters — no `id` field;
// the framework mints ids.
Seed:
    'seed' (dataset=ID)? (raw?='raw')? '{'
        (rows+=SeedRow ','?)*
    '}';

// An optional row label names the row: `Org acme { id: …, name: "Acme" }`.  A
// `test e2e` names a seeded org by it (`in { org: acme }`).
SeedRow:
    aggregate=[Aggregate:ID] label=ID? value=ObjectLit;

// Criterion — a named, parameterised, pure boolean predicate over a
// candidate type `T` (the Specification Pattern, Evans / Spring-Data
// style).
//
//   criterion ActiveCustomer of Customer = active
//   criterion InRegion(region: string) of Customer = region == region
//   criterion HasManagerRole of bool = currentUser.role == manager
//   criterion CanForceClose of Order = status != Closed
//
// `of <T>` names the candidate type.  Inside the body, bare names and
// `this` resolve against the candidate aggregate's fields (the same
// convention as `invariant` / `derived` / `function` bodies); criteria
// over `bool` are pure ambient predicates with no candidate.
//
// A criterion reference in any boolean-expression position (`view ...
// where`, repository `find ... where`, an `invariant`, an operation
// guard) is inlined at lowering time into the host expression — so
// composition (`ActiveCustomer && InRegion("EU")`) falls out of the
// ordinary boolean operators with no extra machinery and no per-backend
// query-engine change.  The lowered predicate flows through the same
// where→SQL path the inline filter does today.
Criterion:
    'criterion' name=ID ('(' (params+=Parameter (',' params+=Parameter)* ','?)? ')')? 'of' target=TypeRef
    ('as' alias=ID)?
    (
        '=' body=Expression
    );

// Retrieval — a named query *bundle*: a composed predicate (`where`,
// the same expression position as `criterion`/`find … where`, so it
// references criteria and `this.<field>` candidate refs) plus the
// shaping a real query carries — `sort` ordering and a `loads` fetch
// shape.  Pagination is NOT a slot here: `page` is a call-site argument
// on `Repo.run(R(args), page?)`, never part of the declaration.
//
//   retrieval AllActive of Customer = ActiveCustomer
//   retrieval HighValueInRegion(region: string) of Order {
//     where InRegion(region) && OrderTotalAtLeast(1000)
//     sort:  [total desc, createdAt asc]
//     loads: [this.lines[].product]
//   }
//
// `sort` / `loads` admit the `sort`/`loads`/`asc`/`desc` keywords as
// soft keywords (LooseName / NameRefIdent) so user code naming a field
// `sort` / `loads` / `asc` / `desc` keeps parsing.
Retrieval:
    'retrieval' name=ID ('(' (params+=Parameter (',' params+=Parameter)* ','?)? ')')? 'of' target=TypeRef
    (
        '=' where=Expression
      | '{' (
            ('where' (legacyColon?=':')? where=Expression ','?)
          | ('sort'  ':' '[' (sort+=SortItem (',' sort+=SortItem)* ','?)? ']' ','?)
          | ('loads' ':' '[' (loads+=LoadPath (',' loads+=LoadPath)* ','?)? ']' ','?)
        )* '}'
    );

// A single sort term — a candidate path and a direction.  `direction`
// is a discriminator field (not an `{infer}` action) per the grammar
// convention; defaults to ascending when omitted.
SortItem:
    path=LoadPath (direction=SortDirection)?;

SortDirection returns string:
    'asc' | 'desc';

// A structural path through the candidate aggregate for `sort` / `loads`
// — flat-list rule (head + dotted tail), with an optional `[]` marker on
// any segment meaning "across the collection" (mirrors `contains`
// syntax).  Not an Expression: restricted to structural paths (no filters /
// lambdas).  A leading `this` is admitted and stripped at lowering so
// `this.lines[].product` and `lines[].product` are equivalent.
LoadPath:
    ('this' '.')? segments+=LoadSegment ('.' segments+=LoadSegment)*;

LoadSegment:
    name=LooseName (collection?='[]')?;

// Domain service — a stateless, named, context-level container of
// NON-mutating `operation`s (the pure-calculator floor).
// Operations take aggregates / value objects / primitives by value,
// return a value or an `or`-union error, and may `throw` for the
// bug regime.  Strict no-infra: an IR validator rejects repo /
// extern / api / workflow-start / emit / this-write inside a body.
// Callable from operation / workflow / api bodies via a member call
// (`Pricing.quote(cart, customer)`), lowered to a Call with
// `callKind: "domain-service"`.
//
//   domainService Pricing {
//     operation quote(cart: Cart, customer: Customer): Money {
//       return cart.subtotal - customer.tier.discount(cart.subtotal)
//     }
//     operation applyCoupon(price: Money, coupon: Coupon): Money or CouponExpired {
//       if (coupon.isExpired) return CouponExpired { code: coupon.code }
//       return price - coupon.discount
//     }
//   }
DomainService:
    'domainService' name=ID '{'
        // Operations and unit `test`s interleave freely (test-placement.md,
        // Phase 2); each keeps its own typed list.
        (operations+=DomainServiceOperation | tests+=TestBlock)*
    '}';

// A port: an outside system a context reaches through a hand-written adapter
// (target-language.md §10).  Each operation is a `read` (no outside effect)
// or an `effect`; it has no body.  A body calls it with the port as receiver
// (`PaymentGateway.charge(token: t, amount: a)`), lowered to a Call with
// `callKind: "port-op"`.  `port: 3000` on a deployable is a different
// position: `port` opens a context member only here.
//
//   port PaymentGateway {
//     effect charge(token: string, amount: money): ChargeRef or CardDeclined
//     read   verify(payload: string, signature: string): bool
//   }
PortDecl:
    'port' name=ID '{' operations+=PortOperation* '}';

// The kind is a plain identifier, not a keyword, so `read` and `effect` stay
// free as names everywhere else; a kind other than `read` or `effect` is
// `loom.port-op-kind`.
PortOperation:
    kind=ID name=(ID | 'write' | 'exists' | 'bytes' | 'unchecked') '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
    (':' returnType=TypeRef)?;

// Statement body ONLY (no `= Expression` shorthand — deferred).
// Reuses the existing `Parameter` / `TypeRef` / `Statement` rules; the
// `TypeRef` already parses `or`-unions (`Money or CouponExpired`).  Does
// NOT carry `private` / `extern` / `audited` / `when` — those are
// aggregate-operation-only.
DomainServiceOperation:
    CallableLeadModifiers 'operation' name=(ID | 'write' | 'exists' | 'bytes' | 'unchecked' | 'using' | 'is' | 'has') '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
    (':' returnType=TypeRef)? CallableSigModifiers CallableGates '{'
        stmts+=Statement*
    '}';

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

// Field access modifier — single optional keyword controlling the
// field's role in input DTOs, update wire shape, and view/API read
// exposure.  See `src/ir/enrich/enrichments.ts` for resolution rules and
// `FieldIR.access` in `src/ir/types/loom-ir.ts` for downstream semantics.
//
//   editable (default) — client read+write
//   immutable          — client write on create only
//   managed            — server-managed; client read-only
//   token              — server-managed; echoed by client on update (id, version)
//   internal           — views may read; not exposed via API; no client input
//   secret             — client write-only; never disclosed in any read
//
// All five names are also admitted as identifiers in property/parameter
// /name-ref positions via `Property.name`, `LooseName`, `NameRefIdent`
// (same soft-keyword treatment as `money`) so this addition does not
// break user code that already uses `secret` etc. as a field name.
//
// That parser-side admission is NOT sufficient on its own, because these are
// TRAILING keywords: `Property` is `name ':' type (modifier)*` and the grammar
// is newline-insensitive, so `title: string` followed by a property NAMED
// `secret` parsed as `title: string secret` and reported the syntax error on
// the wrong line (pairwise finding F4).  Chevrotain cannot decide that
// repetition-exit at any lookahead — the "exit" continuation inside `Property`
// is all-optional — and Langium has no syntactic predicate, so the rule
// "a guarded soft keyword immediately followed by `:` is an ID, never a
// keyword" is enforced in the LEXER by `soft-keyword-colon-guard.ts` (wired
// into `DddTokenBuilder`).  The same guard covers the other trailing clauses
// with the same shape: the `TypeRef` union/carrier words (`or` / `paged`).
//
// CONSEQUENCE FOR GRAMMAR AUTHORS: do not write a guarded keyword immediately
// before a `':'` in any rule — it would no longer lex as that keyword.  The
// guarded list is in `soft-keyword-colon-guard.ts` and the constraint is
// re-derived from this grammar by `soft-keyword-colon-guard.test.ts`.
FieldAccess returns string:
    'immutable' | 'managed' | 'token' | 'internal' | 'secret';

// `money` and the five field-access keywords are admitted as property
// names so pre-existing files that named a field `money` / `secret` /
// etc. keep parsing.  Hard-keyword positions for `money` remain
// `PrimitiveType` and `PrimitiveConversion`; for the access modifiers they remain
// the `FieldAccess` slot below.  See `LooseName` and `NameRefIdent`
// for the same admission in parameter / expression positions.
Property:
    name=PropertyName PropertyTail;

// A `command` / `query` record names the row it acts on by a field called
// `id` (the one name a request carries for its target).  The other record
// kinds and every aggregate member keep `id` reserved: there it is the
// implicit identity, and `loom.record-id-field` refuses it on a `payload`,
// `response` or `error` record.
RecordField infers Property:
    name=RecordFieldName PropertyTail;

RecordFieldName returns string:
    PropertyName | 'id';

fragment PropertyTail:
    ':' type=TypeRef
    // `provenanced` / `sensitive(...)` / the access modifier are pure
    // flag-like keywords carrying no expression content, so they parse in
    // ANY order relative to each other — e.g. `sensitive(pii) provenanced`
    // and `provenanced sensitive(pii)` both parse.  Marking an *existing*
    // sensitive/access field `provenanced` by appending the keyword used to
    // be a parse error; it no longer is.  (A true Langium unordered group —
    // `&` — can't express this: it rejects optional-cardinality elements
    // ["Optional elements in Unordered groups are currently not
    // supported"], and every element here is individually optional. A
    // repeating alternation is the standard workaround: each iteration picks
    // whichever of the three is next, distinguishable by its leading token,
    // so order falls out for free. Repeating the same modifier twice is a
    // nonsensical (last-write-wins) input the grammar doesn't need to
    // forbid.)
    // `unchecked` (on an `X id` / `X id?` / `X id[]` field) opts the reference
    // out of the save-time existence check and the database foreign key.
    ( provenanced?='provenanced'
      | unchecked?='unchecked'
      | sensitivity=SensitivityClause
      | access=FieldAccess
    )*
    // Default value — `field: T = <expr>`.  Stays AFTER the flag group above
    // (not folded into the unordered set) rather than being freely
    // reorderable too: `Expression` can end in a bare identifier, and the
    // access-modifier names double as valid identifiers (NameRefIdent) —
    // e.g. `secret` — so an unconsumed access/provenanced keyword after an
    // in-progress default risks the expression greedily swallowing it.
    // Enables synthesising a create when no explicit one is declared; for
    // now it lowers onto the FieldIR and downstream phases may consume it.
    ('=' default=Expression)?
    // `check [name:] <expr>` is a per-field validation predicate.  The optional
    // `name:` names the rule — its i18n identity key is
    // `<Ctx>.<Agg>.rule.<name>`, sharing the aggregate's rule namespace with
    // invariants and preconditions.
    ('check' (checkName=ID ':')? check=Expression)?
    // `mask unless <expr>` — the aggregate-field baseline read mask
    // (authorization.md §5).  The field is REDACTED (null on the wire) UNLESS
    // the `currentUser`-only bool predicate holds — "sensitive everywhere, shown
    // only to the authorised".  Stays after the flag group + default + check for
    // the same greedy-expression reason those do.  `mask`/`unless` are keywords
    // (like the sibling `requires` / `implies` gate words, they are not
    // re-admitted as identifiers — pinned by keyword-identifier-completeness).
    ('mask' 'unless' maskUnless=Expression)?;

// Information-flow sensitivity tag(s) on a property.  Tags are bare
// identifiers, opaque to the compiler — `pii`, `phi`, `cred` are
// conventional choices but any identifier is accepted.  Multiple tags
// (`sensitive(pii, audited)`) declare the value carries every listed
// classification simultaneously.
SensitivityClause:
    'sensitive' '(' tags+=ID (',' tags+=ID)* ','? ')';

// The name takes the soft keywords a field name does (`contains label: Label`).
Containment:
    'contains' name=PropertyName ':' partType=[EntityPart:ID] (collection?='[]')? (optional?='?')?;

// The name takes the soft keywords a field name does — `derived label: string`
// must keep parsing now that `label` is the model-text intrinsic's keyword.
DerivedProp:
    'derived' name=PropertyName ':' type=TypeRef '=' expr=Expression;

// Invariants default to "every layer the classifier can translate
// the predicate to" (frontend Zod, Hono routes, FluentValidation).
// `private invariant ...` opts out of the wire layers — the rule
// only runs in the domain `AssertInvariants()` floor.  Useful for
// rules the user doesn't want disclosed via OpenAPI (sensitive
// uniqueness checks, internal-only consistency rules).
// `invariant [name:] <expr>` — an optional `name:` names the rule.  A named
// rule's user-facing text is keyed by identity (`<Ctx>.<Owner>.rule.<name>`,
// English default `humanize(name)`, overridable in `locales/en/<Ctx>.json`);
// an unnamed one answers a generic message.  An expression never starts with
// `ID ':'` (record literals start with `{`, named arguments live inside call
// parens), so the LL(*) lookahead disambiguates the name from the predicate.
Invariant:
    (serverOnly?='private')? 'invariant' (name=ID ':')? expr=Expression ('when' guard=Expression)?;

// A uniqueness invariant.  `unique (a, b)` declares a natural-key / identity
// rule — no two rows may share the listed tuple.  It is a set-level invariant
// (it structurally cannot run in the per-instance `AssertInvariants()` floor),
// so the compiler DERIVES its enforcement: a DB unique index (partial under
// `softDeletable`) plus a per-backend 23505 → 409 conflict mapping.  Columns
// are bare aggregate field names (flat list, not cross-refs — the validator
// resolves them against the aggregate's fields with a did-you-mean hint).  On a
// `tenantOwned` aggregate the key is unique per org (its index leads with
// `tenant_id`); `ignoring tenantOwned` keeps it unique across every org.
Unique:
    'unique' '(' columns+=LooseName (',' columns+=LooseName)* ','? ')' ('ignoring' ignoring=ID)?;

// ---------------------------------------------------------------------------
// The callable surface (M-T5.21)
// ---------------------------------------------------------------------------
//
// Fifteen grammar rules mean "a named body of statements runs here", and each
// one used to pick its OWN arbitrary subset of the modifier/clause surface —
// so `audited` was legal on an aggregate `operation` and a PARSE ERROR on a
// `domainService` operation, with nothing to tell the author why.  The three
// fragments below are that surface, stated ONCE; every callable site includes
// them, so the grammar ACCEPTS the whole set everywhere.
//
// What is legal WHERE is declared data, not grammar: `CALLABLE_SITES`
// (`src/language/callable-sites.ts`) is the legality table, and ONE validator
// (`src/language/validators/callable-sites.ts`, code
// `loom.callable-modifier-not-allowed-here`) reads it and reports the REASON.
// A capability is neither added nor removed by this: every combination the
// grammar newly accepts is rejected by that validator, so emission is
// unchanged (byte-identical across all eleven targets).
//
// Position follows the aggregate `Operation` spelling, which is the one every
// other site is a fork of: `private` leads; the modifiers `extern` / `audited`
// sit after the whole signature (parameter list, then return type); the gates
// `requires` / `when` follow, before the body.  `extern` is written in that one
// place at every callable, as it sits before `from` on a ui `function` /
// `component`.

fragment CallableLeadModifiers:
    (private?='private')?;

fragment CallableSigModifiers:
    (extern?='extern')? (audited?='audited')?;

// A callable's gates live in its header (D-HEADER-GATES): one `requires` clause
// per gate, in the order they run, then the `when` state gate.  Each clause
// lowers to its own leading `requires`, so `requires a requires b` keeps two
// separate 403 checks.  A `requires` statement in an operation body, or before
// the first binding of a handler / workflow body, is an error
// (`loom.requires-in-body`).  A gate is a `CondExpr`, as an `if` condition is:
// the declaration's body block follows it, and a full `Expression` would read
// `requires currentUser.role == admin { … }` as a builder call `admin { … }`.
// A `??` or ternary gate is parenthesised.
fragment CallableGates:
    ('requires' gates+=CondExpr)* ('when' when=Expression)?;

// A pure helper over its parameters.  Two body forms:
//   `= Expression`        — expression form; SQL-inlinable like a `criterion`.
//   `{ Statement* }`      — block form; `let` + branch + bug-regime
//                           `throw`/`require`, still PURE (no repo, no
//                           mutation, no `emit`/`extern`).  The block form is
//                           NOT queryable.  `'='` vs `'{'` is the discriminator
//                           (distinct tokens — the AST stays non-recursive).
FunctionDecl:
    CallableLeadModifiers 'function' name=ID '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        ':' returnType=TypeRef CallableSigModifiers CallableGates
        ( '=' body=Expression
        | '{' block+=Statement* '}'
        );

// `when Expr` — the canCommand state gate: the route evaluates the predicate
// against the loaded aggregate before the body runs (false → 409 Disallowed)
// and auto-exposes a side-effect-free `GET /{id}/can_<op>` returning
// `{ allowed }`.  Distinct from `requires` (auth, 403) and `precondition`
// (argument validation inside the body, 400).
Operation:
    CallableLeadModifiers 'operation' name=(ID | 'write' | 'exists' | 'send' | 'step' | 'undo' | 'final' | 'bytes' | 'unchecked' | 'using' | 'is' | 'has' | RouteWord) '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        (':' returnType=TypeRef)? CallableSigModifiers CallableGates '{'
        body+=Statement*
    '}';

// Lifecycle factory action — `create [name](params) { body }`.  The
// body populates a pre-bound fresh `this`; the framework owns
// persistence (allocate id → persist → return the populated
// instance).  Parens are required — a factory almost always takes
// arguments.  The body is optional: params that name fields populate
// them without one, so a bodyless `create(title: string)` is the same
// AST as `create(title: string) { }`.  An unnamed `create(...)` is the aggregate's canonical
// creator.  Lowers to an `OperationIR` with `kind: "create"`; never
// joins `agg.operations` (which stays mutate-only).
Create:
    CallableLeadModifiers 'create' (name=(ID | RouteWord))? '(' (params+=Parameter (',' params+=Parameter)* ','?)? ')'
        CallableSigModifiers CallableGates ('{'
        body+=Statement*
    '}')?;

// Lifecycle terminator — `destroy [name][(params)] { body }`.  The
// instance is loaded by id; the body runs (cleanup / soft-delete
// state) and the framework removes it.  A body that throws aborts
// removal — the precondition mechanism.  Parens are optional so the
// canonical hard delete reads `destroy { }`.  Lowers to an
// `OperationIR` with `kind: "destroy"`.
Destroy:
    CallableLeadModifiers 'destroy' (name=ID)? ('(' (params+=Parameter (',' params+=Parameter)* ','?)? ')')?
        CallableSigModifiers CallableGates '{'
        body+=Statement*
    '}';

// Applier — the event-fold body of an event-sourced aggregate
// (`persistedAs: eventLog`).  `apply(e: OrderPlaced) { … }` binds the
// emitted event instance to `param` and mutates `this` to fold it into
// state.  Under the event-log discipline the command bodies
// (`operation`/`create`) may only `emit`; the actual state transition
// lives here.  Applier bodies are pure folds — assignments (`:=`/`+=`/
// `-=`) and derivations only, no `emit` and no side-effecting calls.
// Lowers to `ApplyIR`; never joins `agg.operations`.
Apply:
    CallableLeadModifiers 'apply' '(' param=LooseName ':' event=[EventDecl:ID] ')'
        CallableSigModifiers CallableGates '{'
        body+=Statement*
    '}';

Parameter:
    name=LooseName ':' type=TypeRef ('=' default=Expression)?;

// The soft keywords admitted as ordinary identifiers in EVERY "value"
// position: a field name (`Property.name`), a parameter / object-field /
// call-arg name (`LooseName`), and a bare name-ref in expression position
// (`NameRefIdent`).  These are the purely-defensive keywords (payload family,
// storage / dataSource keys, page-metadata, tenancy, retrieval, capability,
// generic carriers, …) that carry structural meaning ONLY at their own
// declaration site and must never steal a domain identifier.  Factored here
// (M-T5.18 Track A) so a new such keyword is admitted ONCE instead of threaded
// into three rules by hand; `keyword-identifier-completeness.test.ts` proves
// the factoring is byte-identical, and a keyword with a HARD position in one of
// the three rules stays a per-rule extra, NOT here.
//
// SOFT BY DEFAULT.  Hand-picked batches (D4, `slot`, `route`/`type`/…) kept
// losing the race against agents naming domain fields `event`, `theme`,
// `layout`, `channel`, `document`, `node`, … so the reserved-keyword sweep
// turned the rule around: every word keyword joins this set unless it is on the
// short list of words that must stay hard — and a NEW keyword belongs here too
// unless it is one of those.  The hard list, and why:
//
//   * types / literals / expression + statement words — `int` `string` `bool`
//     `decimal` `long` `guid` `datetime` `json` `File` `Self` `id` `true`
//     `false` `null` `this` `now` `if` `else` `match` `find` `in` `as` `with`
//     `where` `when` `unless` `from` `let` `return` `fail` `emit` `persist` `expect`
//     `for` `requires` `precondition`, and the HTTP verbs.  Admitting them as
//     a name makes an expression or statement ambiguous — and, for a
//     statement head, silently so: with `requires` soft, a gate line missing
//     its subject (`requires .permissions.contains(x)`) parsed as a CALL
//     statement on a name `requires` instead of failing (review of the sweep).
//     `precondition` (and `invariant`, below) are also the `ThrowKind` slot
//     words: soft, `toThrow(precondition)` is ambiguous (see `ThrowKind`).
//   * the heads of members that share a body with `Property` — `contains`
//     `derived` `invariant` `private` `unique` `function` `operation` `create`
//     `destroy` `entity` `test` `apply` `on`.  Both alternatives start with the
//     same token, so a MALFORMED member (`create { }`) stops reporting its real
//     error and reports a no-viable-alternative on the head instead.
//
// `enum` `import` `extends` `static` `system` `repository` `aggregate` were
// held hard until every backend escaped / renamed a field, param or local
// spelled that way (the target-reserved-name fleet, D-TARGET-RESERVED-NAMES);
// they are soft now, like the rest.
//
// A field named after a hard word gets `loom.parse-error#reserved-name`
// ("'event' is a Loom keyword … rename it") from
// `reservedDeclarationName` in `parse-errors.ts`, not a stray `Expecting '}'`.
// Words that also trail a `Property` (`check`, `mask`, `provenanced`,
// `sensitive`, the access modifiers, the `TypeRef` carriers) additionally sit
// in `soft-keyword-colon-guard.ts`.
CommonSoftKeywords returns string:
    SoftKeywordsExceptSort | 'sort';

// Every common soft keyword but `sort` — the name position of a call argument
// (`CallArgName`) takes these, so `sort:` inside a call is only ever the
// repository `all(…)` sort slot on `PostfixSuffix`, never an ordinary named
// argument whose value is a list (`[code]` would parse both ways).
SoftKeywordsExceptSort returns string:
      'abstract' | 'action' | 'adapter' | 'adapters' | 'against' | 'aggregates' | 'allow' | 'angular' | 'app' | 'apps' | 'at' | 'attachment'
      | 'api' | 'area' | 'asc' | 'audience' | 'audited' | 'auth' | 'bind'
      | 'body' | 'bytes' | 'broadcast' | 'by' | 'cache' | 'can' | 'canonical' | 'capability' | 'carries' | 'channel'
      | 'channels' | 'channelSource' | 'check' | 'claims' | 'clientId' | 'clientSecret'
      | 'command' | 'commandHandler' | 'component' | 'config' | 'connection' | 'context' | 'contexts'
      | 'cookie' | 'covers' | 'criterion' | 'cron' | 'crossTenant'
      | 'dataSources' | 'date' | 'delivery' | 'deny' | 'denyByDefault' | 'deployable' | 'desc' | 'description'
      | 'design' | 'document' | 'domainService' | 'dotnet' | 'e2e' | 'elixir' | 'exposed'
      | 'embedded' | 'enforcement' | 'entitles' | 'env' | 'ephemeral' | 'error' | 'event'
      | 'eventLog' | 'eventSourced' | 'every' | 'exists' | 'extern' | 'favicon' | 'feliz' | 'filter'
      | 'flutter' | 'footer' | 'form' | 'frame' | 'framework' | 'gateway' | 'gathers' | 'grants' | 'group' | 'has' | 'header' | 'hosts' | 'httpStatus'
      | 'i18n' | 'immutable' | 'implements' | 'implies' | 'index' | 'inheritanceUsing' | 'instance'
      | 'internal' | 'is' | 'isolation' | 'isolationLevel' | 'issuer' | 'java' | 'join' | 'jwt' | 'key' | 'keyed'
      | 'keyPrefix' | 'kind' | 'label' | 'language' | 'layout' | 'link' | 'literal' | 'loads' | 'local' | 'log'
      | 'mailer' | 'main' | 'managed' | 'mask' | 'menu' | 'migration' | 'mock'
      | 'modules' | 'money' | 'node' | 'none' | 'objectStore' | 'observe' | 'of' | 'ogImage' | 'oidc'
      | 'onCreate' | 'onDelete' | 'onUpdate' | 'opt' | 'or' | 'origins' | 'overlap' | 'own' | 'ownTable' | 'paged' | 'parent'
      | 'part' | 'path' | 'payload' | 'permissions' | 'persistedAs' | 'persistence' | 'phoenixLiveView' | 'platform' | 'plural' | 'policy'
      | 'port' | 'projection' | 'provenanced' | 'provider' | 'published'
      | 'python' | 'query' | 'queryHandler' | 'queue' | 'raw' | 'react' | 'readCommitted'
      | 'readonly' | 'readUncommitted' | 'relational' | 'repeatableRead' | 'replica' | 'reply'
      | 'required' | 'requirement' | 'resource' | 'response' | 'retain' | 'retention'
      | 'retrieval' | 'roles' | 'route' | 'schema' | 'scopes' | 'secret' | 'section' | 'seed' | 'select'
      | 'send' | 'sensitive' | 'sensitivity' | 'serializable' | 'serves' | 'service' | 'sessions' | 'share'
      | 'shape' | 'sharedTable' | 'sidebar' | 'slot' | 'snapshot'
      | 'solution' | 'source' | 'sql' | 'stamp' | 'state' | 'storage' | 'store' | 'subframe'
      | 'subdomain' | 'svelte' | 'tablePrefix' | 'targets' | 'term' | 'tenancy' | 'tenant' | 'testCase' | 'theme' | 'timerSource'
      | 'title' | 'token' | 'transactional' | 'ttl' | 'type' | 'updated' | 'ui' | 'unchecked' | 'urlStyle' | 'use' | 'user' | 'using'
      | 'valueobject' | 'valueObject' | 'verifies' | 'views' | 'vue' | 'work' | 'workflow' | 'workflows' | 'write'
      | 'enum' | 'import' | 'extends' | 'system' | 'repository' | 'aggregate' | 'web'
      | 'step' | 'undo' | 'final' | 'version';

// LooseName — admissible identifiers in name positions that need to
// accept Loom keywords as ordinary names.  Used by `Parameter.name`
// (so `id` works as a route-param name on pages — `page Detail(id:
// Id<Order>)` — the IdRef magic-identifier doesn't shadow it),
// `MenuMetaEntry.name` (so `section: "Sales"` admits the same
// keyword `MenuSection` reserves), `MenuLinkProp.name` (likewise),
// and `CallArg.name` (so `Form(state: foo)` is legal even though
// `state` is reserved by `StateBlock`).  Adding a token here does
// NOT make it parseable as a NameRef in expression position — that
// remains `NameRefIdent`.  Validators enforce semantic constraints
// (e.g. only specific names are valid for menu metadata).
LooseName returns string:
    ID | CommonSoftKeywords
    // LooseName-only (soft here but not in every value position):
    | 'await' | 'contains' | 'from' | 'id' | 'ignoring' | 'notFound' | 'page';

// A dotted page reference for `menu { link <Area>.<Page> }` — lets a menu link
// disambiguate role-named scaffold pages (`List` / `New` / `Detail`) by their
// area, e.g. `link Orders.List`.  A single segment (`link Home`) still parses
// and resolves by bare name.  The area-qualified name is exported by
// `DddScopeComputation` (see ddd-scope.ts).
QualifiedPageName returns string:
    LooseName ('.' LooseName)*;

// ---------------------------------------------------------------------------
// Type references
// ---------------------------------------------------------------------------

// ML-postfix generic instantiation: `customer paged`.  The
// `(ctors+=GenericCtor)*` list accumulates left-associatively, so
// `string paged paged` folds to `paged(paged(string))` in lowering (and is
// refused by the carrier-bound check).  Array/optional stay outermost —
// `customer paged[]` is array-of-(paged customer).  The constructors are a
// blessed closed keyword set; keyword tokens can't be confused with an
// adjacent ID field name, which is what makes the otherwise-ambiguous postfix
// form (`a: string b: int`) safe.  User-declared generics +
// identifier-postfix instantiation are deferred.
// Anonymous `or` unions: `A or B or C` in any type position.  Postfix
// constructor (`paged`) and the array / optional
// markers bind tighter than `or`, so `string or int paged` parses as
// `string or (int paged)` and `A or B[]` as `A or (B[])`.  The head atom's
// fields stay on `TypeRef` itself (backward-compatible: a non-union TypeRef
// has an empty `alternatives`, and every existing consumer reading `.base` /
// `.ctors` / `.array` / `.optional` is unchanged); each `or` adds one more
// `TypeAtom`.  Lowering folds the head + alternatives into a single `union`
// TypeIR when `alternatives` is non-empty.
TypeRef:
    base=BaseType (ctors+=GenericCtor)* (array?='[]')? (optional?='?')?
    ('or' alternatives+=TypeAtom)*;

// One type-union variant — the same atom shape as a `TypeRef` head, used for
// the `or`-alternative tail and for named-union `payload Foo = A or B` arms.
TypeAtom:
    base=BaseType (ctors+=GenericCtor)* (array?='[]')? (optional?='?')?;

GenericCtor returns string:
    'paged';

BaseType:
    PrimitiveType | SlotType | ActionType | SelfType | IdType | NamedType;

// `bytes(max: N)` — an opaque byte string whose maximum size is part of the
// type.  The argument reads like a call argument: positional (`bytes(65536)`)
// or named (`bytes(max: 65536)`); the validator requires it and checks the
// name (`loom.bytes-max`).
PrimitiveType:
    name=('int' | 'long' | 'decimal' | 'money' | 'string' | 'bool' | 'date' | 'datetime' | 'guid' | 'json' | 'File' | 'AuditEntry')
    | name='bytes' ('(' (argName=ID ':')? max=INT ')')?;

// Element-shaped param type for component slot injection.  Valid only on a
// `component`'s parameter list; values flow as JSX (`React.ReactNode`-ish in
// TS land) from the caller's expression scope into the component's body, where
// a bare ref `paramName` renders the caller's expr at that position.  The
// validator pins the position restriction.
SlotType:
    name='slot';

// Function-valued param type for component behaviour injection —
// `slot` carries elements, `action` carries behaviours.
// Bare `action` is a zero-arg callback; `action(Order)` declares the
// callback's single argument type explicitly on the param (argument types are
// never inferred from call sites — lambda param types flow forward from the
// expected type).  Valid only on a component's parameter list; the caller
// passes a (block-body) lambda whose body is walked and hoisted in the
// caller's scope, exactly as `onSubmit` is.
ActionType:
    name='action' ('(' arg=TypeRef ')')?;

// `Self id` — a self-referential entity reference, valid only inside a
// `capability` body (the anchored-type / Eiffel `like Current` construct).
// `Self` resolves to the implementing aggregate's own type: the expander
// rewrites `Self id` → `<Host> id` when it splices the capability into an
// aggregate, so lowering and the backends only ever see a concrete `X id`.  A
// `Self id` outside a capability is a validation error.
SelfType:
    selfRef?='Self' 'id';

IdType:
    target=[NamedDecl:ContextQualifiedName] 'id';

NamedType:
    target=[NamedDecl:ContextQualifiedName];

// EventDecl / PayloadDecl join the union so a bare name in a type position can
// resolve to a transport type (an `event` or a `command`/`query`/… payload).
// The scope provider (ddd-scope.ts) offers them in front of the ordinary types
// only at a transport boundary the type-position table admits
// (type-positions.ts); elsewhere they resolve behind the ordinary types and the
// position check refuses them (`loom.transport-type-position`).  IdType (`X id`)
// ranks them behind aggregates and parts — `PaymentReceived id` is meaningless.
// A Workflow joins for one position only: a workflow `create`'s result type
// may name its own workflow (`create(…): Fulfillment { …; return this }`),
// and the scope provider offers it nowhere else.  A Projection joins for one
// position too: a `queryHandler` return names the read model it hands back
// (`queryHandler Board(): OrderBoard[] { let xs = OrderBoard.all()  return xs }`).
type NamedDecl = Aggregate | EntityPart | EnumDecl | ValueObject | EventDecl | PayloadDecl | Workflow | Projection;

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

Statement:
    PreconditionStmt
  | RequiresStmt
  | LetStmt
  | EmitStmt
  | ForStmt
  // `if let` FIRST: both start with `if`, and only `if let` can have `let`
  // (a hard keyword, never the start of an expression) as its second token.
  | IfLetStmt
  | IfStmt
  | ReturnStmt
  | NotFoundStmt
  // A `match SUBJECT { Variant b => <stmts> }` used for its EFFECTS — the
  // statement form of the match, whose arms run statements (`state := …`,
  // `navigate(…)`) rather than yield a value.  Keyword-led, so no ambiguity
  // with `AssignOrCallStmt` (which starts with a NameRef).
  | MatchStmt
  // `send` / `step` FIRST among the name-led forms: `send`, `step` and
  // `let` all start other statements too (`step := 1` assigns a property
  // named `step`; `let x = …` binds an expression), and only these rules
  // continue with a record name (`send X {`) or a step name and a block
  // (`step pay {`).  A workflow body sends; the validators refuse a send
  // anywhere else and a `step` everywhere.
  | SendStmt
  | StepStmt
  | AsTenantStmt
  | WithStmt
  | AssignOrCallStmt;

// `as tenant o { … }` — the removed spelling of `with organizationContext.org
// = o.tenantId { … }`.  It still parses so the error lands on the keyword the
// author wrote (`validators/removed-forms.ts`).  No other statement starts with
// `as`; `tenant` is soft (a field may still be named `tenant`).
AsTenantStmt:
    legacyAsTenant?='as' 'tenant' row=ForIterable '{'
        body+=Statement*
    '}';

// `with <provider> = <value> { … }` — reconfigures one provider for the block:
// `organizationContext.org = x` runs the body in org `x` (filters, stamps,
// gates, masks, nested calls and local sends read it; `causedBy` never
// changes) and `currentUser = cause | user X` acts as another principal.  The
// provider is a dotted name checked by the validator (only those two exist);
// the value takes the `ForIterable` shape so the block's `{` is never read as
// a record literal.  `with` also opens the declaration macro clause, which
// never appears in statement position.
WithStmt:
    'with' provider=WithProvider '=' value=ForIterable '{'
        body+=Statement*
    '}';

WithProvider returns string:
    ID ('.' ID)?;

// The effect-form match.  Distinct from the value-yielding `MatchExpr`
// (its arms are `=> Expression`): here each arm runs a statement block, so
// state-writes and multi-statement bodies parse.  Reuses `MatchSubject` (so the
// subject may be `await <call>`) and `TypeAtom` for the variant tag.  Arm bodies
// are a braced block or a single unbraced statement (`{` unambiguously opens a
// block — no statement starts with `{`).
MatchStmt:
    'match' subject=MatchSubject '{'
        (varArms+=VariantStmtArm (','? varArms+=VariantStmtArm)* ','?)?
        ('else' '=>' ('{' elseBody+=Statement* '}' | elseBody+=Statement) ','?)?
    '}';

VariantStmtArm:
    varType=TypeAtom (binding=ID)? '=>' ('{' body+=Statement* '}' | body+=Statement);

// `if let <var> = <source> { <then> } else { <else> }` — bind an optional
// retrieval result (`Repo.find(<Criterion>)`) and branch on its presence.
// `<var>` is bound (unwrapped, non-null) only in the then-body; the optional
// `else` runs when no row matched.  The single option/null-handling construct
// in a workflow body — without it a nullable repo return has nowhere to go
// (see the `loom.workflow-*` checks).  `source` reuses `ForIterable` (NameRef
// + postfix suffixes), exactly the `Repo.find(C)` shape, which also keeps a
// trailing `{ }` block from being swallowed by a `BuilderCall` the way the
// loop iterable does.
IfLetStmt:
    'if' 'let' var=(ID | CommonSoftKeywords) '=' source=ForIterable '{'
        thenBody+=Statement*
    '}' ('else' '{'
        elseBody+=Statement*
    '}')?;

// `if <cond> { … } else { … }` — the plain conditional statement.  Distinct
// from `if let` (which BINDS an optional retrieval result) and from the
// effect-form `match` (which discriminates a union): this one branches on a
// boolean, the shape every imperative body needs and the one an author reaches
// for first.  `else if` chains through `elseIf` (an `IfStmt` of its own), so
// `if a { } else if b { } else { }` parses without parenthesising.
//
// `cond` is `CondExpr`, NOT the full `Expression` — see that rule: a full
// expression would let `BuilderCall` (`Name { … }`) swallow the `if`'s own
// body block, exactly as it would for `for`'s iterable and `match`'s subject.
IfStmt:
    'if' cond=CondExpr '{'
        thenBody+=Statement*
    '}' ('else' (
        elseIf=IfStmt
      | '{' elseBody+=Statement* '}'
    ))?;

// `return <expr>` — an operation's designed-in outcome.  Produces the
// operation's declared `or`-union return value; the route translates an
// `error`-variant result to a ProblemDetails status, a success variant to
// HTTP 200.
//
// `fail <Error> { … }` / `fail v` — the same statement answering a declared
// `error` instead of a success: a new one, or one already bound (a `match`
// arm's `Declined d => { fail d }`).  The two words split the outcomes, so an
// error never leaves through `return` and a `fail` never answers a success
// (`validators/fail-statement.ts`).
ReturnStmt:
    (fail?='fail' | 'return') value=Expression;

// `notFound` / `notFound "detail"` — end a handler or workflow body with the
// standard ProblemDetails not-found answer, the same response a `getById` miss
// earns on that backend.  The `else` of an `if let … = Repo.find(C(args))` is
// the canonical home: a criterion read has no uniqueness guarantee, so a
// must-exist lookup over one is spelled as a branch, and this is how its empty
// side answers.  Placement (handler / workflow bodies only, last in its block)
// is the AST validator's (`loom.not-found-placement`, `loom.not-found-unreachable`).
NotFoundStmt:
    {infer NotFoundStmt} 'notFound' (detail=STRING)?;

// `for <var> in <iterable> { <body> }` — iterate an aggregate array
// (typically `Repo.run(<Retrieval>(args), page?)`), binding each element
// to `<var>` in the body.  The body reuses `Statement*`, so op-calls,
// lets, emits, and nested loops all parse.  Each iteration's mutations to
// `<var>` persist via a per-iteration save (see the for-each lowering).
// `for` is already a hard keyword elsewhere (`repository X for Agg`); the
// leading statement position disambiguates the loop.
ForStmt:
    'for' var=(ID | CommonSoftKeywords) 'in' iterable=ForIterable '{'
        body+=Statement*
    '}';

// The loop iterable is restricted to a name or a postfix chain
// (`customers`, `Customers.run(R(args), …)`) — deliberately NOT the full
// `Expression`, because `BuilderCall` (`Name { … }`) would otherwise
// swallow the loop's own `{ body }` block.  These are the only forms
// that produce an aggregate array anyway.
// An `if let` source shares the rule, so a trailing `ignoring …` parses here
// for the natural-key read it widens (`if let p = Products.findBy(sku: s)
// ignoring softDeletable { … }`); `validators/bypass-placement.ts` refuses it
// on any other iterable.
ForIterable infers Expression:
    NameRef ({infer PostfixChain.head=current} suffixes+=PostfixSuffix+ IgnoringClause?)?;

PreconditionStmt:
    // `precondition [name:] <expr>` — the optional `name:` names the rule
    // (see `Invariant`).
    'precondition' (name=ID ':')? expr=Expression;

// Authorization gate.  Semantically `requires` reads as "this caller
// is allowed to invoke this op / workflow" — a declarative
// authorization check that maps to HTTP 403, distinct from
// `precondition` (a domain validity check that maps to 400).  The
// expression types to bool exactly like `precondition`; failure
// short-circuits the body and surfaces as ForbiddenException (.NET)
// / ForbiddenError (TS).
RequiresStmt:
    'requires' expr=Expression;

// A binding a body can READ back, so it admits exactly the words a bare
// name-ref does (`NameRefIdent`'s shared core): `let event = …` then
// `event.amount`.
// `let x = e` takes the expression's type; `let x: T = e` declares it, and the
// value is checked against (and a bare literal promoted to) `T`.
// `let x = <expr>` and `let r = send <Record> { … }` are ONE rule: both start
// with `let`, and two alternatives that do cannot be told apart by lookahead —
// the parser then reports every failed `let` right-hand side at the `let`
// itself instead of naming what an expression may start with.  `send` carries
// the bound-send right-hand side (see `SendStmt`); exactly one of `expr` /
// `send` is present.
LetStmt:
    'let' name=(ID | CommonSoftKeywords) (':' type=TypeRef)? '=' (send=SendRhs | expr=Expression);

// `send <Record> { field: value, … }` — a workflow sends a command or a query
// to the record's one handler.  `let r = send …` binds the handler's declared
// result.  The record is bare (a record of the sending workflow's own
// context) or context-qualified (`send Billing.ChargeAccount { … }`).  A
// statement, not an expression: a send is a step of the workflow, never a
// value inside a larger expression.
SendStmt:
    rhs=SendRhs;

// The right-hand side of a send: `send <Record> { … }`.  Shared by the bare
// statement form and the `let`-bound form, so both carry the same node.
SendRhs:
    'send' target=SendTarget '{'
        (fields+=EmitField (',' fields+=EmitField)* ','?)?
    '}';

SendTarget:
    (context=[BoundedContext:ID] '.')? record=ID;

// `step <name> { … } undo { … }` / `step <name> { … } final` — a legacy
// spelling.  Workflow steps come in a later language version, so the parser
// keeps the form only to let the validator refuse it at the author's keyword
// (`loom.workflow-steps-later-version`); nothing downstream renders it.
StepStmt:
    'step' name=(ID | CommonSoftKeywords) '{'
        body+=Statement*
    '}' (final?='final' | hasUndo?='undo' '{' undo+=Statement* '}')?;

EmitStmt:
    'emit' event=[EventDecl:ID] '{'
        (fields+=EmitField (',' fields+=EmitField)* ','?)?
    '}';

EmitField:
    name=LooseName ':' value=Expression;

// Combined assignment / call statement.  We parse an LValue first, then
// optionally consume a mutation suffix.  Without a suffix the LValue
// must contain a call — i.e. it is a bare invocation as a statement.
AssignOrCallStmt:
    target=LValue (
        op=':=' value=Expression
      | op='+=' value=Expression
      | op='-=' value=Expression
    )?;

// LValue accepts the same soft-keyword set as MemberName / NameRefIdent
// for both `head` and `tail` segments — so e2e test bodies like
// `ui.workflows.placeOrder({...})` and `ui.views.activeOrders()` parse
// cleanly when `ui` / `workflows` / `views` are reserved by the page-
// metamodel grammar.
// An optional `this.` prefix roots the path in the enclosing aggregate
// EXPLICITLY.  `docs/language.md` has always described `:=` as "assignment to
// a property reachable from `this`", and the un-prefixed spelling stays exactly
// that — but a factory / setter parameter named after the field it fills
// (`operation rename(name: string) { this.name := name }`) has no other way to
// say which side is which.  The flag is load-bearing at lowering, not cosmetic:
// a `thisRef` head resolves straight to a this-prop and must NOT be considered
// for the action / function / private-operation / store / domain-service /
// resource call arms, nor be shadowed by a local of the same name when the
// target's type is computed.  `'this'` is already a token (`ThisRef`) and the
// same `('this' '.')?` prefix is already spelled on `LoadPath`.  The head may
// be `AuditEntry`, the built-in audit store's keyword, so an observer appends
// to it as to any append-only aggregate (`AuditEntry.create(…)`).
LValue:
    (thisRef?='this' '.')? head=(LValueIdent | 'AuditEntry') ('.' tail+=LValueTail)*
      (call?='(' (args+=CallArg (',' args+=CallArg)* ','?)? ')')?;

// A segment AFTER the head: the plural-slug keywords are admissible here (a
// call statement `api.claims.file(rec)` names an aggregate slug), but not as
// the head — `this` there is the `thisRef` prefix.
LValueTail returns string:
    LValueIdent | PluralSlugKeyword;

// Plural-shaped HARD keywords (wave C3 D2).  An aggregate's e2e slug is
// `snake(plural(Name))`, so `aggregate Claim` is addressed as `api.claims` —
// and `claims` is the `auth { claims: … }` keyword, so the declarable
// aggregate was unaddressable from a `test e2e` block.  Every keyword that is
// the plural of some aggregate name is admitted after a `.` (MemberName, and
// LValueTail for a call statement); the SLUG FLOOR in
// `keyword-identifier-completeness.test.ts` derives the set from the grammar
// and fails naming any plural-shaped keyword left out (it is literal:
// `aggregate A` is `api.as`; `aggregate Extend` is `api.extends`, which the
// shared core now admits).  Only the plural-shaped keywords that are NOT already soft in
// `CommonSoftKeywords` are listed — the rest (`claims`, `serves`, `targets`,
// …) are admissible through the shared core, and a word spelled in two
// alternatives of the same rule is an ambiguous alternative.  `requires` is
// HARD (no statement may start with it: a gate line missing its subject must
// fail, not parse as a call on a name `requires`), so it is listed here —
// admitting it only after a `.` cannot start a statement.  The slug floor
// derives its set from every grammar keyword and checks ADMISSIBILITY, not
// membership in this rule, so a word moving between the two lists is
// invisible to it.
PluralSlugKeyword returns string:
    'as' | 'requires' | 'this';

LValueIdent returns string:
    ID | CommonSoftKeywords
    // LValueIdent-only extras (structural keywords not in the shared
    // value core; assignment / call statement target).  Composing CommonSoftKeywords here also closes the
    // "declarable-but-unreadable" class (M-T5.18 Track C, BUG-004: `e.resource`).
    | 'contains' | 'create' | 'destroy' | 'id' | 'page';

// ---------------------------------------------------------------------------
// Expressions (precedence climbing, lowest to highest)
// ---------------------------------------------------------------------------

// `Lambda` lives at the top of the precedence ladder (a whole-expression
// form: a call arg / handler value), NOT as a `PrimaryExpr`.  Keeping it out
// of binary operands removes the `ID '=>'` ambiguity with match arms: in
// `match { status == Confirmed => "x" }` the `Confirmed => "x"` must not be
// parsed as a lambda inside the `==` RHS, stealing the arm's `=>`.
Expression:
    Lambda | MatchExpr | TernaryExpr;

// Predicate-arms expression — first arm whose `cond` evaluates to
// `true` returns its value; optional `else` is the fallthrough.
// Lives in the expression engine so it can appear anywhere an
// expression is allowed (page bodies, derived properties, view
// `bind` exprs, filter lambdas, function bodies, etc.).
//
// `match` only enters this rule when followed by `{` or a `subject`
// expression — bare occurrences of `match` as an identifier remain
// free.  Two forms share one rule, disambiguated by `subject`
// presence:
//   * boolean-arms  — `match { cond => value, … else => … }`
//     (the predicate-arms form; `subject` absent).
//   * variant-match — `match SUBJECT { VariantType binding => value, … }`
//     dispatches a `or`-union scrutinee by variant, optionally binding
//     the matched variant to a name narrowed to that variant's type.
// The `subject` is the disambiguator: present ⇒ arms parse as variant
// arms (`varType ...`), absent ⇒ as boolean arms (`cond ...`).  This
// resolves the `Type binding =>` vs `cond =>` ambiguity — a single
// arm rule could not tell a bare-NameRef cond from a bare type atom.
// Validator may warn on non-exhaustive matches that lack `else`.
MatchExpr:
    'match' (subject=MatchSubject '{'
                 (varArms+=VariantArm (','? varArms+=VariantArm)* ','?)?
                 ('else' '=>' elseExpr=Expression ','?)?
             '}'
           | '{'
                 (arms+=MatchArm (','? arms+=MatchArm)* ','?)?
                 ('else' '=>' elseExpr=Expression ','?)?
             '}');

MatchArm:
    cond=MatchArmCond '=>' value=Expression;

// An arm CONDITION is a boolean expression, never a lambda.  `Expression`
// admits `Lambda` (`ID '=>' body`) at the top of the ladder, so a BARE-NAME
// condition was swallowed whole:
//
//     match {
//       pwOk => Badge { "ok" }     // parsed as the lambda `pwOk => Badge {…}`
//       else => Text { "no" }      // …so the arm's own `=>` was missing here
//     }
//
// and the error landed on `else`, two lines below the real cause, saying
// `Expecting token of type '=>' but found 'else'`.  `pwOk == true` parsed
// fine, which is the tell: a binary expression cannot start a lambda, so only
// the bare-name form was affected.  Excluding `Lambda` from the condition
// costs nothing — a lambda is not a boolean — and is the same reasoning that
// already keeps `Lambda` out of binary operands (see `Expression`).
MatchArmCond infers Expression:
    MatchExpr | TernaryExpr;

// The variant-match scrutinee.  Reuses `ForIterable` (a `NameRef` plus
// optional postfix suffixes) so a bare name (`outcome`) or a simple
// member read (`wrapper.value`) parses — and crucially so a trailing
// `{` opens the arm block instead of being swallowed as a `BuilderCall`
// /ObjectLit (the same reason `if let … = ForIterable` uses it).  The
// "subject must be a simple ref / let-bound name, not a side-effecting
// call" constraint is enforced by the validator
// (`loom.match-subject-not-simple`), not the grammar, so a call subject
// gets a friendly diagnostic rather than a raw parse error.
//
// EXCEPTION — an `await`-marked call (`match await placeOrder(draft) { … }`).
// A frontend action may discriminate the `or`-union result of a remote op by
// awaiting it in the subject position.  `await <scrutinee>` wraps it in an
// `AwaitExpr`; this is the only place a call subject is admitted (bare,
// unmarked call subjects stay rejected).  `await` is a soft keyword (see
// `LooseName`) so a field named `await` parses.
MatchSubject infers Expression:
      {infer AwaitExpr} 'await' inner=MatchScrutinee
    | MatchScrutinee;

MatchScrutinee infers Expression:
    NameRef ({infer PostfixChain.head=current} suffixes+=PostfixSuffix+)?;

// One variant-match arm: a union variant type, an optional binding
// name (narrowed to the variant in the arm body), then the value.
// `varType` reuses `TypeAtom` (the same atom shape a union variant is
// declared with); `binding` is optional (`NotFound => x` is legal
// alongside `NotFound n => x`).
VariantArm:
    varType=TypeAtom (binding=ID)? '=>' value=Expression;

TernaryExpr infers Expression:
    CoalesceExpr (
        {infer TernaryExpr.cond=current} '?' thenExpr=Expression ':' elseExpr=Expression
    )?;

// `a ?? b` — nullish coalescing: the left operand unless it is null, else the
// right one.  Its own precedence band, binding LOOSER than `||` and TIGHTER
// than `?:`, so `x ?? y || z` is `x ?? (y || z)` and `a ?? b ? c : d` is
// `(a ?? b) ? c : d`.  It is pure SUGAR: `lowerBinaryChain` rewrites it to the
// existing `ternary` IR (`a == null ? b : a`), right-associatively, so no
// backend or frontend renderer learns a new node — the operator works
// everywhere an expression does (operation bodies, page bodies, derived
// props, …).  It reuses `BinaryChain` (rather than minting an AST type) for
// the same reason every other band does: the printer, the round-trip and the
// operand walkers already handle that shape.
CoalesceExpr infers Expression:
    OrExpr ({infer BinaryChain.head=current} (ops+='??' rest+=OrExpr)+)?;

OrExpr infers Expression:
    AndExpr ({infer BinaryChain.head=current} (ops+='||' rest+=AndExpr)+)?;

AndExpr infers Expression:
    EqualityExpr ({infer BinaryChain.head=current} (ops+='&&' rest+=EqualityExpr)+)?;

EqualityExpr infers Expression:
    ComparisonExpr ({infer BinaryChain.head=current} (ops+=('=='|'!=') rest+=ComparisonExpr)+)?;

ComparisonExpr infers Expression:
    AdditiveExpr ({infer BinaryChain.head=current} (ops+=('<='|'>='|'<'|'>') rest+=AdditiveExpr)+)?;

AdditiveExpr infers Expression:
    MultiplicativeExpr ({infer BinaryChain.head=current} (ops+=('+'|'-') rest+=MultiplicativeExpr)+)?;

MultiplicativeExpr infers Expression:
    UnaryExpr ({infer BinaryChain.head=current} (ops+=('*'|'/'|'%') rest+=UnaryExpr)+)?;

UnaryExpr infers Expression:
    {infer UnaryExpr} op=('!'|'-') operand=PostfixExpr
  | PostfixExpr;

PostfixExpr infers Expression:
    // A trailing `ignoring` clause is admitted on the whole postfix chain so an
    // inline read `Repo.findAll(...) ignoring softDeletable` / `... ignoring *`
    // parses.  It is only meaningful on a repo read call; the lowering for
    // `Repo.findAll`/`Repo.run` consumes `bypass`/`bypassAll`, and the IR
    // validator rejects it elsewhere.  Kept on the chain (a
    // discriminator/flat-list, not a recursive action) so it never alters the
    // existing PostfixChain shape for callers that ignore it.
    PrimaryExpr ({infer PostfixChain.head=current} suffixes+=PostfixSuffix+ IgnoringClause?)?;

// ---------------------------------------------------------------------------
// The `if`-condition ladder — the SAME precedence chain as `TernaryExpr` …
// `PrimaryExpr` above, minus the three `{`-opening primaries (`BuilderCall`,
// `ObjectLit`, `MatchExpr`) and the ternary / `??` bands.
//
// WHY a parallel ladder: the statement is `if <cond> '{' …`, and
// `BuilderCall` is `ID '{' … '}'`.  With the full `Expression` the parser
// commits to `BuilderCall` on `if isActive {` and swallows the `if`'s own
// body block — the same trap `ForIterable`, `MatchScrutinee` and
// `CorrelationExpr` each side-step by restricting their expression, and one
// Langium's grammar language cannot express any other way (it has no
// syntactic predicate — see `soft-keyword-colon-guard.ts` for the same
// finding).  Every rule `infers Expression` and reuses the SAME inferred
// action types (`BinaryChain` / `UnaryExpr` / `PostfixChain`) as the main
// ladder, so this adds NO AST type: lowering, printing and every expression
// walker see exactly the nodes they already handle.
//
// A `{`-opening or ternary form is still reachable in a condition — wrap it in
// parentheses (`if (a ?? b) { … }`), since `ParenExpr` re-enters the full
// `Expression`.
CondExpr infers Expression:
    CondOrExpr;

CondOrExpr infers Expression:
    CondAndExpr ({infer BinaryChain.head=current} (ops+='||' rest+=CondAndExpr)+)?;

CondAndExpr infers Expression:
    CondEqualityExpr ({infer BinaryChain.head=current} (ops+='&&' rest+=CondEqualityExpr)+)?;

CondEqualityExpr infers Expression:
    CondComparisonExpr ({infer BinaryChain.head=current} (ops+=('=='|'!=') rest+=CondComparisonExpr)+)?;

CondComparisonExpr infers Expression:
    CondAdditiveExpr ({infer BinaryChain.head=current} (ops+=('<='|'>='|'<'|'>') rest+=CondAdditiveExpr)+)?;

CondAdditiveExpr infers Expression:
    CondMultiplicativeExpr ({infer BinaryChain.head=current} (ops+=('+'|'-') rest+=CondMultiplicativeExpr)+)?;

CondMultiplicativeExpr infers Expression:
    CondUnaryExpr ({infer BinaryChain.head=current} (ops+=('*'|'/'|'%') rest+=CondUnaryExpr)+)?;

CondUnaryExpr infers Expression:
    {infer UnaryExpr} op=('!'|'-') operand=CondPostfixExpr
  | CondPostfixExpr;

CondPostfixExpr infers Expression:
    CondPrimaryExpr ({infer PostfixChain.head=current} suffixes+=PostfixSuffix+ IgnoringClause?)?;

CondPrimaryExpr infers Expression:
      ParenExpr
    | ListLit
    | TemplateString
    | LiteralExpr
    | PrimitiveConversion
    | NowExpr
    | ThisRef
    | IdRef
    | CondExistsExpr
    | NameRef;

// `exists … where <cond>` in a condition position: the predicate is a
// `CondExpr`, so a header gate `requires exists X as x where x.a == b { … }`
// keeps its body block.  Same AST node as `ExistsExpr`.
CondExistsExpr infers Expression:
    {infer ExistsExpr} 'exists' aggregate=[Aggregate:ID] (forWrite?='for' 'write')? 'as' binding=ID 'where' where=CondExpr;

PostfixSuffix:
      {infer MemberSuffix} '.' member=MemberName
        ( call?='(' ( throwKind=ThrowKind | (MemberCallArg (',' MemberCallArg)* ','?)? ) ')' )?
    | {infer CallSuffix}   '(' (args+=CallArg (',' args+=CallArg)* ','?)? ')';

// One argument of a member call — an ordinary `CallArg`, or the `sort:` slot
// of a repository read: `Orders.all(Active, sort: [placedAt desc, code])`.  The
// slot takes `SortItem`s (structural paths over the candidate, each with an
// optional direction), the same items a declared `retrieval` sorts by; a path
// is not an expression, so it cannot ride a `CallArg`.  `sorted` records that
// the slot was written (an empty `sort: []` included).  The grammar admits it
// on any member call; the validator accepts it only on a repository `all`
// (`loom.repo-sort-placement`).
fragment MemberCallArg:
    sorted?='sort' ':' '[' (sort+=SortItem (',' sort+=SortItem)* ','?)? ']'
  | args+=CallArg;

// The failure RUNG a unit-tier `expect(<call>).toThrow(<kind>)` pins —
// `precondition` (a domain validity check the operation body declares) or
// `invariant` (a whole-state rule the aggregate declares).  Without the
// discrimination both rungs are one undifferentiated "it threw": the audit
// deleted a `precondition` from a generated aggregate and the test stayed
// GREEN, because the invariant threw instead and the assertion could not tell
// them apart (2026-09-13 testability audit, F11).
//
// It is a SLOT on the suffix rather than an ordinary `CallArg`, because both
// words are HARD keywords (`PreconditionStmt` / `InvariantDecl` own them) and
// so cannot reach an argument position as a `NameRef`.  Admitting them to
// `NameRefIdent` instead would put `precondition` at the head of an
// expression — exactly where `Statement` must still read it as the start of a
// `PreconditionStmt`, including inside a `test` body (`TestStatement` lists
// `PreconditionStmt`).  Confining the words to the inside of a `.member(...)`
// call keeps that decision untouched: the slot is unreachable until the parser
// has already committed to a member call.  A kind word in any OTHER call is a
// parse success and a validator refusal (`loom.throw-kind-outside-tothrow`) —
// the catalogue stays closed and compiler-known.
//
// The slot is unambiguous ONLY while both words stay HARD.  Soften either into
// `NameRefIdent` and it is also a one-token `CallArg`, so `toThrow(precondition)`
// parses two ways and ALL(*) prints "Ambiguous Alternatives Detected … inside
// <PostfixSuffix>" to the user's stdout on every `ddd parse` / `generate` /
// `verify`.  `test/language/parsing/grammar-ambiguity.test.ts` pins both the
// hardness and the silent parse.
ThrowKind returns string:
    'precondition' | 'invariant';

// Call arguments admit an optional `name:` prefix.
// Positional usage (`Money(10.5, "USD")`) keeps working; named usage
// (`OperationForm(of: Order, op: confirm)`) lets
// component invocations in the page metamodel surface the parameter
// names rather than relying on positional discipline.  Lowering
// threads the name into `CallExpr.argNames` / `MethodCall.argNames`
// parallel to `args`; renderers that don't care can ignore them.
//
// The name uses `LooseName` so common page-metamodel parameter
// keywords (`of`, `by`, `state`, `body`, …) are admissible — without
// this, e.g. `Form(state: order)` would fail because `state` is a
// hard keyword from `StateBlock`.
CallArg:
    (name=CallArgName ':')? value=Expression;

// The name of a call argument: a `LooseName` minus `sort` (see
// `SoftKeywordsExceptSort`).
CallArgName returns string:
    ID | SoftKeywordsExceptSort
    | 'await' | 'contains' | 'from' | 'id' | 'ignoring' | 'page';

// Accept reserved keywords as ordinary member names so `prod.id`,
// `currentUser.permissions`, `someArray.contains(x)`, and the e2e
// surface (`ui.products.create(...)`, `ui.workflows.<name>(...)`,
// `ui.views.<name>()`) all parse cleanly.  The magic-identifier
// resolution / collection-op dispatch lives in the lowering
// (lower-expr.ts + type-system.ts) rather than the grammar.
MemberName returns string:
    ID | CommonSoftKeywords
    // MemberName-only extras (structural keywords not in the shared
    // value core; member access after `.`).  Composing CommonSoftKeywords here also closes the
    // "declarable-but-unreadable" class (M-T5.18 Track C, BUG-004: `e.resource`).
    | 'contains' | 'create' | 'destroy' | 'find' | 'id' | 'ignoring' | 'page' | 'where'
    | PluralSlugKeyword;

// Lambdas accept either a single expression body or a brace-wrapped block of
// statements.  Block bodies are required for multi-statement event handlers in
// pages — e.g. `c => { draft.customerId := c.customerId; step := 1 }`.  The
// block reuses the existing `Statement` rule so all of `let`, `:=`, `+=`,
// `-=`, calls, and `emit` are admissible inside.
Lambda:
    // `step` / `undo` / `final` are soft keywords: a parameter may still be
    // named one (`final => final > 0`).
    param=(ID | 'step' | 'undo' | 'final') '=>' (
        body=Expression
      | '{' stmts+=Statement* '}'
    );

PrimaryExpr infers Expression:
      ExistsExpr
    | CanExpr
    | BuilderCall
    | ObjectLit
    | ParenExpr
    | ListLit
    | TemplateString
    | LiteralExpr
    | PrimitiveConversion
    | ModelText
    | NowExpr
    | ThisRef
    | IdRef
    | NameRef;

// Existential quantifier over an aggregate's rows —
// `exists CategoryShare as s where s.category == c && s.grantee == currentUser.id`.
// `binding` names one row of `aggregate` inside `where`; the enclosing row is
// still `this` (or its own binding), and params / `currentUser` stay in scope.
// It is a QUERY predicate: it lowers to a SQL `EXISTS (SELECT 1 …)` on every
// backend, so it is admitted only where a predicate is compiled into a query
// (`criterion`, a find / retrieval `where`, a row `filter`); everywhere else
// `loom.exists-outside-query` refuses it.  `where` takes a whole
// `Expression`, so the predicate runs to the end of the enclosing expression —
// parenthesise the quantifier to combine it (`(exists … where p) && q`).
// `exists` is soft (see `SoftKeywordsExceptSort`): it starts this form only
// when an aggregate name and `as` follow.
// `for write` quantifies over the rows the caller may WRITE (the quantified
// aggregate's read scope AND its write scope) instead of the rows it may read.
ExistsExpr:
    'exists' aggregate=[Aggregate:ID] (forWrite?='for' 'write')? 'as' binding=ID 'where' where=Expression;

// Permission query — `can o.ship("DHL")`: true when the operation's own gates
// (its `requires` predicates and its `when`) would let it run on the bound
// aggregate `o` for the current caller, without running it.  It lowers to that
// boolean expression itself, with `this` rebound to the receiver and the
// operation's parameters to the arguments, so no target renders a new node.
// `can` is soft (see `SoftKeywordsExceptSort`): it starts this form only when a
// name, a `.` and an operation call follow.
CanExpr:
    'can' receiver=NameRef '.' op=(ID | 'write' | 'exists' | 'send' | 'step' | 'undo' | 'final') '(' (args+=Expression (',' args+=Expression)* ','?)? ')';

// String interpolation — a backtick-delimited template with `{expr}` holes,
// e.g. `Order {id} for {customer.name}`.  It lowers to plain string
// concatenation of the literal segments and the `string()`-converted holes,
// so NO backend sees a new node — it rides the existing `+` / `convert` paths.
// `strings` holds the N+1 literal segments, `holes` the N hole expressions,
// interleaved segment / hole / segment / … .  Holes are full expressions,
// EXCEPT ones carrying a literal `{ }` block (object / `match` / builder
// literals): the dedicated `interpolation` lexer mode (see `DddTokenBuilder`)
// drops `{` / `}` inside a hole so the first `}` closes it.  A literal brace in
// text is written `\{` / `\}`; a literal backtick `` \` ``.
TemplateString infers Expression:
    {infer TemplateStr} (
        strings+=TEMPLATE_FULL
      | strings+=TEMPLATE_START holes+=TemplateHole
        (strings+=TEMPLATE_MIDDLE holes+=TemplateHole)*
        strings+=TEMPLATE_END
    );

// One interpolation hole — the expression plus an OPTIONAL ICU format suffix
// (i18n, M-T1.11).  `{order.total, number, ::currency/USD}` carries
// `value=order.total` and `format=", number, ::currency/USD"` (the raw suffix,
// leading comma + spaces preserved for round-trip).  The `TEMPLATE_FORMAT`
// terminal is matched by a paren/brace-aware custom pattern (see
// `DddTokenBuilder`) so a call-argument comma inside the hole
// (`{max(a, b)}`) is NOT mistaken for the format start — only a comma at
// hole-paren-depth 0 begins the suffix.
TemplateHole:
    value=Expression (format=TEMPLATE_FORMAT)?;

// Bracketed list literal — `[3, 2, 1]`.  Used as the value of named
// args that admit a list shape (e.g. `Grid { cols: [3, 2, 1] }` for
// responsive breakpoints).  Heterogeneous expression elements are
// admitted at the grammar level; the type system / each consumer
// validates element shape per use site.
ListLit:
    // Two spellings, because `[]` is a single KEYWORD token — the array
    // marker in `string[]` / `Order id[]`.  The lexer matches keywords
    // longest-first, so an UNSPACED `[]` becomes that one token and can never
    // reach the bracket-pair form below; a SPACED `[ ]` lexes as '[' + ']'
    // and does.  Both must be accepted, or `[]` stays a parse error (it was)
    // and `[ ]` becomes one (it briefly did).
    {infer ListLit} '[]'
  | {infer ListLit} '[' (elements+=Expression (',' elements+=Expression)* ','?)? ']';

// Universal construction form.  Replaces `new Part { ... }`
// and the walker-call form (`Form(state: ..., body: ...)`).  The
// type name resolves at lowering time:
//   - ValueObject / EntityPart  → value construction, runs invariants
//   - EventDecl                 → event construction (only as `emit` operand)
//   - Component (stdlib walker primitive or user component) → UI element
// Entries are `(name ':')? expr` so named slots and bare positional
// children (Stack { Heading{...}, Button{...} }) coexist.  Explicit
// alternation (not optional `(name ':')?`) is required for stable
// LL(*) selection on bare-positional entries whose token is a soft
// keyword (e.g. `Card { title, Slot {} }`).
BuilderCall:
    type=ID '{'
        (entries+=BuilderEntry (',' entries+=BuilderEntry)* ','?)?
    '}';

BuilderEntry:
      name=LooseName ':' value=Expression
    | value=Expression;

// Bare object literal — used inside e2e test bodies to build request
// payloads (`api.orders.create({ customerId: "..." })`).  Distinct
// from a typed `BuilderCall`: no type binding, no invariant checks; it
// is a structural literal that the e2e renderer hands straight to
// JSON.stringify.
ObjectLit:
    '{' (fields+=ObjectFieldInit (',' fields+=ObjectFieldInit)* ','?)? '}';

ObjectFieldInit:
    name=LooseName ':' value=Expression;

// `exposed(expr)` accepts that a value computed from a `mask unless` field
// leaves by the one exit it is written at (docs/auth.md → "Where a masked
// value flows").  It groups like plain parentheses and changes nothing at run
// time.
ParenExpr:
    (exposed?='exposed')? '(' inner=Expression ')';

LiteralExpr:
      {infer StringLit} value=STRING
    | {infer IntLit}    value=INT
    | {infer DecLit}    value=DECIMAL
    | {infer BoolLit}   value=('true'|'false')
    | {infer NullLit}   value='null';

// Loom-style explicit conversion vocabulary — `<target>(value)` where
// `target` is a primitive type and `value` is the expression to
// convert.  Used for things the strict binary validator requires
// to be explicit: `"Hello " + string(age)` instead of bare
// `"Hello " + age`, `money(decimalField)` to bridge a typed decimal
// into money, `decimal(moneyValue)` for the lossy projection.
//
// Targets (infallible only):
//   string  ← {int, long, decimal, money, bool}
//   long    ← int
//   decimal ← {int, long, money}
//   money   ← {int, long, decimal}
//
// Notably missing — fallible parses (`int("42")`, `decimal("3.14")`,
// `datetime("...")`, …) need a `T?`-or-throw decision before the
// vocabulary settles; deferred.
//
// THE `money("10.50")` LITERAL PARSES HERE TOO — there is exactly ONE
// grammar path for `money(`.  There used to be two: a separate
// `MoneyLit: 'money' '(' value=STRING ')'` rule listed ahead of this one in
// `PrimaryExpr`, on the theory that "first alternative wins" settled it.  It
// did settle the parse RESULT — and it was still an ambiguity, because a
// `STRING` is also an `Expression`, so no finite lookahead can separate the
// two alternatives.  Chevrotain's ALL(*) analysis says so out loud, lazily, to
// stderr, on the first input that reaches the alternation:
//
//     Ambiguous Alternatives Detected: <7, 8> in <OR1> inside <PrimaryExpr>
//     Rule, <money, (, STRING, ), function> may appears as a prefix path …
//
// — four lines of parser-generator internals plus a chevrotain.io link, on
// `ddd parse examples/showcase.ddd`.  Deleting `MoneyLit` and folding the
// string-arg form in here removes the ALTERNATION, so there is nothing left to
// be ambiguous about (audit #2864 § Papercuts / M-T9.60).
//
// The two forms are told apart AFTER the parse, by the shape of `value`:
//   * `money("10.50")` — a STRING-literal argument — is the compile-time
//     money LITERAL.  `checkSinglePrimitiveConversion` validates the string as
//     a decimal (`loom.money-literal-malformed`) instead of applying the
//     conversion table, and `lowerExprInner` lowers it to `lit("money", …)`.
//   * `money(someDecimal)` — any other argument — is the conversion, and
//     lowers to `{ kind: "convert", target: "money" }` as before.
// The IR both produce is byte-identical to what the two-rule grammar produced,
// so no backend, emitter or IR consumer sees this change.
PrimitiveConversion:
    {infer PrimitiveConversion} target=('string' | 'long' | 'decimal' | 'money') '(' value=Expression ')';

// The translated text a user sees for a model element (i18n identity keys):
// `label(Task)` (singular name), `plural(Task)` (plural name),
// `label(Task.title)` (a field), `label(Task.complete)` (an operation),
// `label(Status.Draft)` (an enum value).  `path` is a flat `[Ctx.]Type[.member]`
// list resolved by `src/language/model-text.ts`; the call is admitted only in a
// user-visible page / component position (`loom.model-text-outside-ui`).  Both
// words are soft, so `label:` stays a named argument and a field may be
// called `label`.
ModelText:
    {infer ModelText} kind=('label' | 'plural') '(' path+=NameRefIdent ('.' path+=MemberName)* ')';

NowExpr:
    {infer NowExpr} 'now' '(' ')';

ThisRef:
    {infer ThisRef} 'this';

IdRef:
    {infer IdRef} 'id';

// `name` accepts `permissions` as a soft keyword so an expression
// can use it as the receiver of a member access (`permissions.foo`).
// The `permissions { ... }` block keeps the keyword form because the
// surrounding `module { ... }` context disambiguates.
NameRef:
    name=NameRefIdent;

NameRefIdent returns string:
    ID | CommonSoftKeywords
    // NameRefIdent-only (soft here but not in every value position):
    | 'contains' | 'create' | 'destroy' | 'ignoring' | 'page';

// ---------------------------------------------------------------------------
// Terminals
// ---------------------------------------------------------------------------

hidden terminal WS: /\s+/;
hidden terminal ML_COMMENT: /\/\*[\s\S]*?\*\//;
hidden terminal SL_COMMENT: /\/\/[^\n\r]*/;

terminal STRING: /"(\\.|[^"\\])*"/;
// Backtick template segments.  Each token is `<delim>text<delim>` with
// single-char delimiters; `text` admits `\.` escapes and any char except
// backtick / backslash / `{` (a literal `{` is written `\{`).  FULL is a
// hole-free `` `…` ``; START `` `…{ ``, MIDDLE `` }…{ ``, END `` }…` ``.
// MIDDLE and END begin with `}` and are placed by `DddTokenBuilder` ONLY in
// the `interpolation` lexer mode, so they never shadow the block-closing `}`
// keyword in ordinary code.
terminal TEMPLATE_FULL:   /`(\\.|[^`\\{])*`/;
terminal TEMPLATE_START:  /`(\\.|[^`\\{])*\{/;
terminal TEMPLATE_MIDDLE: /\}(\\.|[^`\\{])*\{/;
terminal TEMPLATE_END:    /\}(\\.|[^`\\{])*`/;
// ICU format suffix on an interpolation hole (i18n, M-T1.11) — the `, number,
// ::currency/USD` tail of `{order.total, number, ::currency/USD}`.  This regex
// is only a PLACEHOLDER: `DddTokenBuilder` replaces the pattern at lexer-build
// time with a paren/brace-aware custom matcher that (a) only starts at a comma
// sitting at hole-paren-depth 0 (so a call-arg comma `{max(a, b)}` is not the
// format start) and (b) captures the raw suffix up to the brace that closes the
// hole (brace-balanced, so slice-2 plural/select bodies reuse the same
// terminal).  It lives ONLY in the `interpolation` lexer mode.
terminal TEMPLATE_FORMAT: /,[^`}]*/;
// Duration literal — `<int><unit>`, unit ∈ {ms,s,m,h,d}.  Used by `timerSource`'s
// `every:` cadence (scheduling.md).  Declared before INT so `15s` lexes as one
// DURATION token, not INT `15` + ID `s`; a suffix-less number still falls through
// to INT (the regex requires a unit).  Values are spaced in house style, so this
// never captures an ordinary numeric literal.
terminal DURATION: /[0-9]+(ms|s|m|h|d)/;
terminal DECIMAL: /[0-9]+\.[0-9]+/;
terminal INT returns number: /[0-9]+/;
// Ticket-style trace identifier (`US-001`, `AC-001`, `SOL-001`).  Must
// end in `-<digits>` so ordinary hyphen-free identifiers fall through
// to ID and so expression subtraction that ends in an identifier
// (`price-discount`) is never captured.  The only residual collision
// is `name-<digits>` written with no surrounding spaces (e.g. `x-1`);
// Loom's house style — and every example — spaces binary operators,
// so this stays theoretical.  Declared before ID for longest-match
// priority on inputs like `US-001`.
terminal TRACE_ID: /[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)*-[0-9]+/;
terminal ID: /[_a-zA-Z][\w_]*/;
