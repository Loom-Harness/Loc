// The `core` family of the diagnostic-message catalog: name resolution (unknown / unresolved / duplicate / ambiguous names), parse errors, macro expansion, and internal compiler errors.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "unknown",
  "unresolved",
  "duplicate",
  "ambiguous",
  "parse",
  "macro",
  "scaffold",
  "ir",
  "validator",
  "multiple",
  "no",
  "top",
  "published",
  "block",
  "import",
] as const;

type ListField = { aggregate: unknown; name: unknown; arg: unknown; given?: unknown };

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/block-keys.ts
  // ----------------------------------------------------------------------
  "loom.block-key-missing": (p: { block: unknown; key: unknown }) =>
    `This ${p.block} has no '${p.key}:' clause.  Its clauses may come in any order, but '${p.key}:' is required.`,
  "loom.block-key-duplicate": (p: { block: unknown; key: unknown }) =>
    `This ${p.block} sets '${p.key}' more than once.  Keep one.`,
  "loom.block-comma-mixed": (p: { block: unknown }) =>
    `This '${p.block}' block puts a comma after some members and not after others.  The comma between members is optional; use it after every member or after none.`,

  // ----------------------------------------------------------------------
  // src/language/validators/builder-call.ts
  // ----------------------------------------------------------------------
  "loom.unknown-construction-field": (p: {
    type: unknown;
    name: unknown;
    size: unknown;
    fields: unknown;
    suggestion?: unknown;
  }) =>
    `'${p.type}' has no field '${p.name}'.` +
    didYouMean(p.suggestion) +
    (p.size ? ` Declared fields: ${p.fields}.` : ""),
  "loom.unknown-builder-type": (p: { name: unknown }) =>
    `Unknown builder type '${p.name}'. Expected a ValueObject, EntityPart, user-defined component, or stdlib walker primitive (e.g., Stack, CreateForm, Card).`,

  // ----------------------------------------------------------------------
  // src/language/validators/composition.ts
  // ----------------------------------------------------------------------
  "loom.top-level-domain-needs-single-system": (p: { kw: unknown; reason: unknown }) =>
    `A top-level '${p.kw}' composes into the project's single 'system', but ${p.reason}. ` +
    "Declare exactly one 'system { ... }' across the import graph (it may hold just the name, theme, user and deployment), or nest this declaration inside it.",
  "loom.multiple-systems": (p: { count: unknown }) =>
    `The project declares ${p.count} 'system { ... }' blocks across the import graph, but a project has exactly one. ` +
    "The system is what composition folds into and what 'generate system' emits as one deployment, so a second one has no resolution — both are merged into a single tree and a single docker-compose.yml. " +
    "Keep one 'system { ... }' and move the other's members into it, or split them into separate projects.",
  "loom.duplicate-user-block": (p: { userCount: unknown }) =>
    `The project declares ${p.userCount} 'user { ... }' blocks, but a system admits at most one. ` +
    "Keep a single user block (it may live in any file that composes into the system).",
  "loom.duplicate-theme-block": (p: { themeCount: unknown }) =>
    `The project declares ${p.themeCount} 'theme { ... }' blocks, but a system admits at most one. ` +
    "Keep a single theme block (it may live in any file that composes into the system).",
  // The SAME rule, checked a second time one scope down (M-T9.56 drain of
  // `ddd-validator.ts`): `composition.ts` counts theme blocks across every file
  // that composes into the project, this arm counts them inside one `system`
  // block.  One code, two `#slug`s — a reader who looks the code up gets one
  // rule, not two.
  "loom.duplicate-theme-block#system-scope": (p: { name: unknown }) =>
    `system '${p.name}' declares more than one 'theme { ... }' block; keep just the first.`,

  // ----------------------------------------------------------------------
  // src/language/validators/duplicates.ts
  // ----------------------------------------------------------------------
  // The two APPLICATION handler kinds share one route-target namespace.
  "loom.duplicate-handler": (p: { name: unknown; ctxName: unknown; kind: unknown }) =>
    `Duplicate handler '${p.name}' in context '${p.ctxName}'; a ${p.kind} shares its name ` +
    `with another handler. A 'route -> ${p.ctxName}.${p.name}' would ` +
    `be ambiguous — commandHandler and queryHandler names must be unique within a context.`,

  // ----------------------------------------------------------------------
  // src/language/validators/names.ts
  // ----------------------------------------------------------------------
  "loom.unknown-name#this":
    "`this` names the record whose member is running, and nothing here has one: a service, a handler and a test work on the values they load. Name the value you mean.",
  "loom.unknown-name#field-in-test": (p: { name: unknown }) =>
    `'${p.name}' is a field, and a test runs outside any instance. Read it from the value you built: 'x.${p.name}'.`,
  "loom.unknown-name#not-a-value": (p: { name: unknown; what: unknown }) =>
    `'${p.name}' names ${p.what}, which is not a value. Read a row of it, or name the value you mean.`,
  "loom.unknown-name#date-call":
    "`date(…)` is no function: a date is not written out in an expression. Take it as a parameter " +
    "or a field, or reckon from `today()` (`today().addDays(30)`).",
  "loom.unknown-name#not-callable": (p: { name: unknown; what: unknown }) =>
    `'${p.name}' names ${p.what}, not a function. Write it without the parentheses, or call a function.`,
  "loom.duplicate-declaration": (p: { ctx: unknown; kind: unknown; name: unknown }) =>
    `context '${p.ctx}' declares ${p.kind} '${p.name}' twice, and a use of the name finds only one. Rename or remove one.`,
  "loom.duplicate-declaration#sibling": (p: { kind: unknown; name: unknown; scope: unknown }) =>
    `${p.scope} declares ${p.kind} '${p.name}' twice, and only one takes effect. Rename or remove one.`,
  "loom.duplicate-declaration#unique": (p: { columns: unknown }) =>
    `'unique (${p.columns})' is declared twice. Remove one.`,
  "loom.duplicate-argument": (p: { name: unknown; record: unknown }) =>
    `${p.record} gives '${p.name}' twice, and only one value takes effect. Remove one.`,
  "loom.duplicate-operation": (p: { name: unknown; owner: unknown }) =>
    `${p.owner} declares operation '${p.name}' twice; a call names it by its name alone. Rename one.`,
  "loom.unknown-name": (p: { hint: unknown; name: unknown }) =>
    p.hint
      ? `Unknown name '${p.name}' — did you mean '${p.hint}'?`
      : `Unknown name '${p.name}' — no parameter, local, field, enum value, or declaration with this name is in scope.`,

  // --- the M-T9.56 drain of `statements.ts` -------------------------------
  "loom.unresolved-call": (p: { name: unknown; agg: unknown }) =>
    `Cannot resolve call to '${p.name}' from '${p.agg}'.`,
  // Two slugs, one code: a member that does not resolve while walking an
  // l-value / member-call chain.  The `#on-type` variant can name the receiver
  // type (the chain's last step knows it); the bare one cannot.
  "loom.unresolved-member": (p: { member: unknown }) => `Cannot resolve member '${p.member}'.`,
  "loom.unresolved-member#on-type": (p: { member: unknown; recv: unknown }) =>
    `Cannot resolve member '${p.member}' on type '${p.recv}'.`,
  // src/language/validators/published.ts — what `published` opens and what
  // it requires.
  "loom.published-carries-internal": (p: {
    kind: unknown;
    decl: unknown;
    name: unknown;
    context: unknown;
    keyword: unknown;
  }) =>
    `Published ${p.kind} '${p.decl}' carries '${p.name}', which is internal to ${p.context}. ` +
    `Mark it \`published ${p.keyword} ${p.name}\`, move it to root level, or leave it out of '${p.decl}'.`,
  "loom.published-root-level": (p: { kind: unknown; name: unknown }) =>
    `\`published\` on '${p.name}' is redundant: a root-level declaration is the shared kernel, and ` +
    `every context already uses it. Drop the word from \`${p.kind} ${p.name}\`.`,
  "loom.unresolved-lvalue-head": (p: { head: unknown }) => `Cannot resolve '${p.head}'.`,
  "loom.duplicate-let": (p: { keyword: "let" | "for"; name: unknown; what: unknown }) =>
    `'${p.keyword} ${p.name}' rebinds a name ${p.what} already binds in this body. Java and C# refuse a ` +
    "local that redeclares or shadows another — pick a new name.",
  // The lowering backstop (`ir/validate/checks/unresolved-type-checks.ts`): an
  // expression whose type the typing pass could not work out, in a model no
  // other diagnostic refuses.
  "loom.unresolved-type": (p: { text: unknown; why: unknown }) =>
    `Cannot work out the type of '${p.text}': ${p.why}. Every value a target generates ` +
    "needs a type the model declares — a field, a parameter, a result, or a literal.",

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  "loom.duplicate-entity-part": (p: { name: unknown; agg: unknown }) =>
    `Duplicate entity part '${p.name}' in aggregate '${p.agg}'.`,
  "loom.duplicate-derived": (p: { name: unknown; agg: unknown }) =>
    `Aggregate '${p.agg}' declares multiple 'derived ${p.name}' fields; at most one is allowed.`,
  "loom.ambiguous-part-ref": (p: { name: unknown; list: unknown; names: unknown }) =>
    `Ambiguous entity-part reference '${p.name} id' — '${p.name}' is declared in ${p.list}. ` +
    `Entity parts are aggregate-local; reference the owning aggregate's root instead (e.g. '${p.names} id'), ` +
    `or rename one of the parts so the link is unambiguous.`,
  "loom.duplicate-applier#ast": (p: { name: unknown; ap: unknown }) =>
    `Aggregate '${p.name}' declares more than one applier for event '${p.ap}'. ` +
    `An event folds into state exactly one way — declare a single apply(${p.ap}).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/structural-checks.ts
  // ----------------------------------------------------------------------
  "loom.duplicate-applier#ir": (p: { name: unknown; count: unknown; eventName: unknown }) =>
    `aggregate '${p.name}' declares ${p.count} appliers for event '${p.eventName}'. ` +
    `An event folds into state exactly one way — declare a single apply(${p.eventName}).`,
  "loom.duplicate-valueobject": (p: { name: unknown }) =>
    `duplicate root-level value object '${p.name}' — declare it once in the workspace.`,
  "loom.duplicate-enum": (p: { name: unknown }) =>
    `duplicate root-level enum '${p.name}' — declare it once in the workspace.`,
  "loom.duplicate-enum#value-object": (p: { name: unknown }) =>
    `'${p.name}' is declared at the model root both as a value object and as an enum.  The two share one type-name namespace — rename one.`,
  "loom.duplicate-context-type#root": (p: {
    name: unknown;
    kind: unknown;
    ctxName: unknown;
    root: unknown;
  }) =>
    `context '${p.ctxName}' declares ${p.kind} '${p.name}', and the model root declares ${p.root} '${p.name}', ` +
    `which every context sees under that bare name. Rename one of them.`,
  "loom.duplicate-toplevel-function": (p: { name: unknown }) =>
    `top-level function '${p.name}' is declared more than once in the project. ` +
    `A call names one body, so rename or delete the others.`,
  "loom.duplicate-system": (p: { name: unknown }) =>
    `duplicate system '${p.name}' — declare each system once across the workspace.`,
  "loom.duplicate-context": (p: { name: unknown }) =>
    `duplicate context '${p.name}' — context names must be unique across the workspace.`,
  "loom.duplicate-table": (p: { who: unknown; key: unknown }) =>
    `aggregates ${p.who} all map to the same database table \`${p.key}\` — ` +
    `their migrations would create and clobber one relation. Give the ` +
    `owning contexts distinct \`resource\` schemas (\`schema: "..."\`) so ` +
    `each lands in its own Postgres schema, or rename one aggregate.`,

  // --- M-T5.34 / #2864 D6, decision D-2 -----------------------------------
  "loom.ambiguous-enum-value": (p: { value: unknown; enums: unknown; qualified: unknown }) =>
    `bare enum value '${p.value}' is declared by more than one enum in scope ('${p.enums}'), ` +
    `and this use has no expected type to choose between them. ` +
    `Write it qualified — ${p.qualified} — or rename one of the values. ` +
    `Loom resolves a bare value from the SITE's type (a field or parameter default, a ':=' target, ` +
    `either side of a comparison); nothing here supplies one, and guessing would compile to a ` +
    `comparison between two different enums.`,
  "loom.ambiguous-name": (p: { name: unknown; contexts: unknown; spellings: unknown }) =>
    `'${p.name}' is declared by several contexts (${p.contexts}). Name the context: ${p.spellings}.`,
  "loom.ambiguous-name#page-macro": (p: { name: unknown; spellings: unknown }) =>
    `'${p.name}' is declared in several places. Write which one is meant: ${p.spellings}.`,
  "loom.ambiguous-ui-type": (p: { name: unknown; contexts: unknown; spellings: unknown }) =>
    `'${p.name}' is a type of several contexts (${p.contexts}). Name the context: ${p.spellings}.`,
  "loom.ambiguous-value-object": (p: { name: unknown; contexts: unknown; spellings: unknown }) =>
    `'${p.name}' is a value object of several contexts (${p.contexts}). ` +
    `Name the context: ${p.spellings}.`,
  "loom.scaffold-unexpanded": (p: { name: unknown }) =>
    `un-expanded scaffold primitive '${p.name}' — the scaffold macro could not resolve its ` +
    `target aggregate or workflow; check that the referenced symbol exists in the ` +
    `surrounding context.`,

  // --- the M-T9.56 drain of `match.ts` ------------------------------------
  "loom.unknown-permission": (p: { name: unknown }) =>
    `permissions.${p.name}: no permission named '${p.name}' is declared in this subdomain's 'permissions { ... }' block. ` +
    `Either add the declaration or fix the reference.`,
  // A `ui` is a system member, so it sees the union of every subdomain's
  // catalogue rather than one subdomain's — which means the name can fail to
  // resolve for a SECOND reason the context-scoped wording cannot express: two
  // subdomains declaring the same bare name give different runtime strings
  // (`sales.read` / `billing.read`), and binding the gate to whichever lowered
  // first would silently gate the page on the wrong subdomain's permission.
  "loom.unknown-permission#ui": (p: { name: unknown }) =>
    `permissions.${p.name}: no permission named '${p.name}' resolves from a 'ui'. ` +
    `A ui sees every subdomain's 'permissions { ... }' catalogue, so either no subdomain ` +
    `declares '${p.name}', or more than one does and the bare name is ambiguous — ` +
    `two subdomains declaring it produce different runtime strings. ` +
    `Declare it in exactly one subdomain, or rename so the gate names a single permission.`,

  // ----------------------------------------------------------------------
  // src/language/validators/types.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `types.ts` ------------------------------------
  "loom.unknown-member": (p: { member: unknown; record: unknown }) =>
    `'${p.member}' is not a member of '${p.record}'.`,
  // A `function` called on a record in a ui body: it exists in the domain, and a
  // frontend holds what the api answered.
  "loom.unknown-member#ui-record-function": (p: {
    record: string;
    type: string;
    fn: string;
    /** Where a `derived` field can hold the value. */
    on: string;
    /** The call is given arguments. */
    given: boolean;
  }) =>
    `\`${p.record}.${p.fn}(…)\` is no call a page can make: the '${p.type}' a page holds is what the api ` +
    `answered, which has no functions. Declare a \`derived\` field on ${p.on} that makes the call, and read it.` +
    (p.given
      ? " Where an argument comes from the page, let a `queryHandler` take it and answer the value."
      : ""),
  // A `derived` of a value object read in a ui body.
  "loom.unknown-member#ui-value-derived": (p: { record: string; type: string; field: string }) =>
    `\`${p.record}.${p.field}\` is not there for a page to read: on a page, a '${p.type}' has its ` +
    `declared fields and no \`derived\` one. Declare a \`derived\` field on ` +
    `the aggregate that holds the '${p.type}' and give it the value of '${p.field}', and read that.`,
  "loom.unknown-member#not-answered": (p: { member: unknown; response: unknown }) =>
    `'${p.member}' is not in '${p.response}', so the api never sends it and a ui cannot read it.  ` +
    `Read a field the response carries, or answer the value from a query handler.`,
  "loom.unknown-method": (p: {
    member: unknown;
    shape: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `'${p.shape}' has no method '${p.member}'.${didYouMean(p.suggestion)} ` +
    `Methods on '${p.shape}': ${p.known || "none"}.`,
  "loom.unknown-user-claim": (p: { member: unknown; claims: unknown }) =>
    `'${p.member}' is not a claim on the principal. 'currentUser' carries exactly the fields declared in the system's 'user { }' block (${p.claims}), plus the built-in 'isSystem'. Declare it ('${p.member}: <type>' inside 'user { }') or fix the spelling — an undeclared claim reaches the generated backend verbatim, whose 'UserClaims' shape is built from that same block, and breaks its own compile.`,
  "loom.unknown-user-claim#no-user-block": (p: { member: unknown }) =>
    `'currentUser.${p.member}' reads a claim, but the system declares no 'user { }' block, so the principal carries none. Declare it ('user { ${p.member}: <type> }', with 'auth' on the deployable that serves it); without a declaration the claim has no type, and its generated read is a guess.`,
  "loom.unknown-primitive-member": (p: { member: unknown; prim: unknown; known: unknown }) =>
    `'${p.member}' is not a member of '${p.prim}'. '${p.prim}' is a PRIMITIVE value, not a record — it has no fields.${p.known} An invented member is not caught anywhere downstream: it reaches the generated code verbatim, where node/.NET/Java fail their own compile and python/elixir do not — so an invariant written over one silently never fires.`,
  "loom.unknown-primitive-member#money": (p: { member: unknown; known: unknown }) =>
    `'${p.member}' is not a member of 'money'. 'money' is a PRIMITIVE — a precise decimal (decimal.js / decimal / BigDecimal / Decimal per backend), not a record: it carries an amount and nothing else, so it has no '.amount' and no '.currency' to read.${p.known} Compare or arithmetic the value directly ('limit > deductible'); if you wanted an amount with its currency, type the field with the built-in 'Money' ('{ amount: money, currency: Currency }'). Left un-rejected, '.${p.member}' reaches the generated code verbatim: node/.NET/Java fail their own compile, python/elixir do not, so an invariant over it silently never fires.`,
  "loom.unknown-primitive-member#json": (p: { member: unknown }) =>
    `'${p.member}' is not a member of 'json'. 'json' is an OPAQUE blob — Loom does not model its interior, so no member of it can be typed, validated, or rendered. Declare a 'valueObject' (or an entity part) when the shape is known, and keep 'json' for genuinely freeform payloads.`,
  "loom.unknown-primitive-member#file": (p: { member: unknown }) =>
    `'${p.member}' is not a member of 'File'. A 'File' field carries a wire-only REFERENCE — its '{ url, key, contentType, size }' shape is emitted at the boundary, but Loom does not expose those members to expressions on any backend, so '.${p.member}' would be rendered verbatim into code that has no such value. Pass the whole 'File' value to the primitive that renders it ('FileLink { a.attachment }' downloads it, 'FileUpload' writes it); if you need a member in domain logic, store it as its own field.`,

  // --- the M-T9.56 drain of `ui.ts` ---------------------------------------
  "loom.duplicate-action": (p: { name: unknown; surface: unknown }) =>
    `Duplicate action '${p.name}' on ${p.surface}; action names must be unique on a page/component.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.duplicate-host-port": (p: { port: unknown; owners: unknown }) =>
    `Host port ${p.port} is published by more than one service (${p.owners}); ` +
    `\`docker compose up\` would abort with a port-in-use error. Give each deployable a ` +
    `distinct \`port:\`.`,
  "loom.duplicate-service-slug": (p: { names: unknown; slug: unknown }) =>
    `Deployables ${p.names} all resolve to the same ` +
    `docker-compose service slug '${p.slug}', so they would silently merge into one output ` +
    `directory and one compose service. Rename them to distinct slugs (names must differ by ` +
    `more than case / punctuation).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/sensitivity-checks.ts
  // ----------------------------------------------------------------------
  "loom.duplicate-permission": (p: { name: unknown; pName: unknown }) =>
    `subdomain '${p.name}': permission '${p.pName}' is declared more than once.`,

  // --------------------------------------------------------------------
  // The BODY-WALKER GIVE-UP codes (M-T9.55).
  //
  // These four name the conditions under which the frontend body walker
  // declines to render a construct.  They are unusual in this catalog:
  // today they are attached at the EMISSION site (`giveUp()` in
  // `src/generator/_walker/give-up.ts` renders the code into the
  // `unrendered: [<code>] …` comment) rather than raised as a
  // diagnostic, because codegen has no diagnostic channel.  The wording
  // still lives here, for the one reason the catalog exists: the text a
  // user reads about a `loom.*` code must have exactly one home, whichever
  // phase puts it in front of them.  When `generate system` grows a
  // give-up-reporting pass these become ordinary reported diagnostics with
  // no change to the emitters.
  // --------------------------------------------------------------------
  "loom.unknown-page-element": (p: { where: unknown; name: unknown }) =>
    `\`${p.name}(…)\` names no walker primitive, component, value object, or ` +
    `\`extern\` function, so the frontend renders nothing for it — in a text slot the ` +
    `content is silently DROPPED (\`Text(${p.name}(…))\` emits an empty element).  Check the ` +
    `spelling, declare a \`component ${p.name}(…)\`, or import it as an \`extern\` function.`,
  // Same code, the case where the callee has no name to quote.  The leading
  // cause is a page `action` called with arguments (`onClick: pick("x")`) —
  // an action is passed BY NAME to an event slot and receives its payload
  // from the primitive, so the call form has no lowering and the frontend
  // renders nothing.
  // No `where` hole: unlike its sibling this message names nothing from the
  // model, and the CLI already prints the diagnostic's `source` ahead of the
  // text (`${d.code} ${d.source}: ${d.message}`).
  "loom.unknown-page-element#computed-callee":
    `a call in a rendered slot has a computed callee — the thing being called is ` +
    `an expression, not a name the walker can resolve, so the frontend renders nothing ` +
    `for it and in a text slot the content is silently DROPPED. Call the callee by its ` +
    `name: a primitive, a component, or a page \`action\` on a \`Button\`'s \`onClick:\`.`,
  "loom.unknown-page-element#page-body": (p: { page: unknown }) =>
    `the body of page \`${p.page}\` is not a page element, so the page is not generated.  ` +
    `Put the value in one, \`Text { … }\`.`,
  "loom.unresolved-page-ref": (p: { name: unknown }) =>
    `\`${p.name}\` names nothing that can be read here: no route parameter, \`state\` field, ` +
    `\`derived\` binding, enclosing lambda parameter, \`let\`, store field or enum value. ` +
    `Check the spelling, or declare \`${p.name}\`.`,
  "loom.unresolved-action-ref#call-references-no-sibling": (p: { where: unknown; name: unknown }) =>
    `call \`${p.name}(…)\` references no sibling action and resolves to no ` +
    `function — declare an \`action ${p.name}(…)\` on this page/component, or fix the name.`,
  "loom.unresolved-action-ref#store": (p: { store: unknown; action: unknown }) =>
    `store '${p.store}' declares no action '${p.action}' — declare \`action ${p.action}(…)\` ` +
    `in the store, or fix the name.`,
  "loom.unresolved-action-ref#references-which-is-not": (p: {
    where: unknown;
    name: unknown;
    slot: unknown;
    argName: unknown;
  }) =>
    `\`${p.name} { ${p.slot}: ${p.argName} }\` references '${p.argName}', which is ` +
    `not a sibling action on this page/component — declare \`action ${p.argName}(…)\`, or fix the name.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.duplicate-workflow": (p: { name: unknown; wfName: unknown }) =>
    `context '${p.name}': workflow '${p.wfName}' is declared more than once.`,

  // ----------------------------------------------------------------------
  // src/language/ddd-validator.ts
  // ----------------------------------------------------------------------
  "loom.validator-check-crashed": (p: { name: unknown; message: unknown }) =>
    `Validator check '${p.name}' crashed and was skipped; the remaining checks still ran. (${p.message})`,
  "loom.duplicate-auth-block": (p: { name: unknown }) =>
    `system '${p.name}' declares more than one 'auth { ... }' block; keep just the first.`,

  // --- the M-T9.56 drain of `ddd-validator.ts` ----------------------------
  // The four system-scope name-uniqueness rules plus the api → subdomain
  // resolution rule.  Four codes, not one: `ui` / `api` / `storage` /
  // `resource` are four declaration kinds with four different fix hints, and
  // the Problems panel dispatches on the code.
  "loom.duplicate-ui": (p: { name: unknown }) =>
    `Duplicate ui block '${p.name}'; ui names must be unique within a system.`,
  "loom.duplicate-api": (p: { name: unknown }) =>
    `Duplicate api '${p.name}'; api names must be unique within a system.`,
  "loom.duplicate-storage": (p: { name: unknown }) =>
    `Duplicate storage '${p.name}'; storage names must be unique within a system.`,
  "loom.duplicate-resource": (p: { name: unknown }) =>
    `Duplicate resource '${p.name}'; resource names must be unique within a system.`,

  // ----------------------------------------------------------------------
  // src/macros/expander.ts
  // ----------------------------------------------------------------------
  "loom.unknown-capability": (p: { cap: unknown }) =>
    `Unknown capability '${p.cap}': declare \`capability ${p.cap} { … }\`, or name one of the built-in capabilities after \`is\`.`,
  "loom.macro-positional-arg": (p: { name: unknown; value: unknown }) =>
    `\`${p.name}(${p.value})\`: '${p.name}' takes named arguments only (\`${p.name}(<name>: ${p.value})\`). Only \`has multitenancy(<Registry>)\` takes a bare name.`,
  "loom.macro-word-mismatch#macro": (p: { name: unknown }) =>
    `'${p.name}' is a macro, not a capability: write \`has ${p.name}\`.`,
  "loom.macro-word-mismatch#capability": (p: { name: unknown }) =>
    `'${p.name}' is a capability, not a macro: write \`is ${p.name}\`.`,
  "loom.macro-word-mismatch#event": (p: { name: unknown }) =>
    `An event's header takes \`is\` items only: write \`is ${p.name}\`, not \`has ${p.name}\`.`,
  "loom.unknown-macro#top-level": (p: { name: unknown; listMacroNames: unknown }) =>
    `Unknown macro '${p.name}'.  Available macros: ${p.listMacroNames}.`,
  "loom.unknown-macro#nested": (p: {
    name: unknown;
    childName: unknown;
    listMacroNames: unknown;
  }) =>
    `Macro '${p.name}' invoked unknown macro '${p.childName}'.  ` +
    `Available: ${p.listMacroNames}.`,
  "loom.macro-target-mismatch": (p: { name: unknown; target: unknown; hostKind: unknown }) =>
    `Macro '${p.name}' targets '${p.target}' but was invoked on a '${p.hostKind}'.`,
  "loom.macro-threw#nested": (p: { childName: unknown; name: unknown; message: unknown }) =>
    `Macro '${p.childName}' (invoked from '${p.name}') threw: ${p.message}`,
  "loom.macro-threw#direct": (p: { name: unknown; message: unknown }) =>
    `Macro '${p.name}' threw during expansion: ${p.message}`,
  // Not a diagnostic of its own: the attribution any AST-phase diagnostic on a
  // macro-synthesised node is wrapped in (`DddDocumentValidator.toDiagnostic`),
  // which keeps that diagnostic's code and moves it onto the header item.
  "loom.macro-synthesised": (p: { message: unknown; macro: unknown }) =>
    `${String(p.message).replace(/\.\s*$/, "")} (in code synthesised by '${p.macro}')`,
  "loom.macro-non-ast-result": (p: { v1: unknown }) =>
    `Macro returned a non-AST value (${p.v1}); expected an AST member or capability node.`,
  "loom.macro-escapes-host":
    "Macro emitted a node targeting a destination outside the host's subtree.  " +
    "Macros may only modify their host or its descendants (e.g. a context-level macro " +
    "may invoke an aggregate-level macro against an aggregate inside the context).",
  "loom.macro-escapes-host#sibling":
    "Macro emitted a sibling declaration, but only an aggregate inside a context has a place " +
    "for siblings (its context).",
  "loom.scaffold-name-taken": (p: {
    context: unknown;
    name: unknown;
    kind: unknown;
    target: unknown;
  }) =>
    `handlers cannot emit ${p.target} in context '${p.context}': the name '${p.name}' is already declared there (${p.kind} '${p.name}'). ` +
    `A scaffold never takes over an authored name, and never skips one silently. Rename the ${p.kind}, or drop handlers.`,
  "loom.scaffold-list-of": (p: { arg: unknown; macro: unknown; context: unknown }) =>
    `\`${p.arg}: […]\` names fields of one aggregate, and \`has handlers\` on '${p.context}' is for all of them. Write \`handlers(of: <Aggregate>, ${p.arg}: […])\`, or \`${p.arg}: ${p.macro}()\` for the fields of each.`,
  "loom.scaffold-list-of#names-one": (p: { macro: unknown; given: unknown }) =>
    `\`${p.macro}(of: ${p.given})\` stands in a \`handlers\` for every aggregate of the context. Leave \`of:\` out, or write \`handlers(of: ${p.given}, …)\`.`,
  "loom.scaffold-list-of#names-none": (p: { macro: unknown; name: unknown; given?: unknown }) =>
    `In \`handlers(of: ${p.name}, …)\` the list is of '${p.name}'${p.given ? `, not of '${p.given}'` : ""}: write \`${p.macro}(of: ${p.name})\`.`,
  "loom.scaffold-list-of#not-aggregate": (p: { arg: unknown; name: unknown }) =>
    `\`${p.arg}:\` is for the list of an aggregate the context declares, and '${p.name}' is none. Leave it out.`,
  "loom.scaffold-list-of#abstract": (p: { arg: unknown; name: unknown }) =>
    `'${p.name}' is abstract, and the list of an abstract base answers every row. Leave \`${p.arg}:\` out, and put it on the lists of its subtypes.`,
  "loom.scaffold-list-field#unknown": (p: ListField) =>
    `'${p.name}' in \`${p.arg}:\` is not a field of '${p.aggregate}'.`,
  "loom.scaffold-list-field#except": (p: ListField) =>
    `\`except:\` leaves out '${p.name}', which \`${p.arg}:\` ${p.aggregate ? `of '${p.aggregate}' ` : ""}would not have. Delete it.`,
  "loom.scaffold-list-field#twice": (p: ListField) =>
    `\`${p.arg}:\` names '${p.name}' twice. Keep one.`,
  "loom.scaffold-list-field#hidden": (p: ListField) =>
    `'${p.aggregate}.${p.name}' has a \`mask unless\`, so it cannot stand in \`${p.arg}:\`: the rows a list answers, and their number, would tell a caller who may not read the value what it is.`,
  "loom.scaffold-list-field#classified": (p: ListField) =>
    `'${p.aggregate}.${p.name}' is \`sensitive\`, so it cannot stand in \`${p.arg}:\`: what a caller looks for is kept in addresses and logs, and the rows a list answers tell the value.`,
  "loom.scaffold-list-field#unserved": (p: ListField) =>
    `'${p.aggregate}.${p.name}' is not served, so it cannot stand in \`${p.arg}:\`: the rows a list answers would tell its value.`,
  "loom.scaffold-list-field#token": (p: ListField) =>
    `'${p.aggregate}.${p.name}' is a \`token\`, which no list is filtered by.`,
  "loom.scaffold-list-field#text": (p: ListField) =>
    `\`search:\` takes string fields, and '${p.aggregate}.${p.name}' is none.`,
  "loom.scaffold-list-field#kind": (p: ListField) =>
    `\`filters:\` takes enum, bool, date, datetime, number, money and reference fields, and '${p.aggregate}.${p.name}' is none. A string field goes in \`search:\`.`,
  "loom.scaffold-list-field#name": (p: ListField) =>
    `The filter on '${p.aggregate}.${p.name}' would take the request parameter '${p.given}', which the list has already. Write the query handler out, with a name of your own.`,
  "loom.scaffold-handlers-of": (p: { name: string; context: string }) =>
    `'${p.name}' is not declared in context '${p.context}', and \`handlers\` writes only for its own context. Write \`has handlers(of: ${p.name})\` on the context that declares it.`,
  "loom.scaffold-handlers-of#beside-all": (p: { name: string; context: string }) =>
    `\`has handlers\` on '${p.context}' writes the handlers of '${p.name}' already. Delete \`handlers(of: ${p.name})\`, or name each declaration in place of \`handlers\`.`,
  "loom.scaffold-handlers-of#twice": (p: { name: string; context: string }) =>
    `'${p.context}' says \`handlers(of: ${p.name})\` more than once. Keep one.`,
  "loom.scaffold-handlers-of#nothing": (p: { name: string; context: string }) =>
    `\`handlers(of: ${p.name})\` writes nothing: '${p.name}' of '${p.context}' is a workflow without instances to read, or a projection no handler can read. Delete it.`,
  "loom.macro-arg-duplicate": (p: { name: unknown; macroName: unknown }) =>
    `Duplicate argument '${p.name}' in call to macro '${p.macroName}'.`,
  "loom.macro-arg-unknown": (p: { name: unknown; macroName: unknown; spec: unknown }) =>
    `Unknown argument '${p.name}' for macro '${p.macroName}'.  ` +
    `Declared parameters: ${p.spec}.`,
  "loom.macro-arg-unknown#capability": (p: { name: unknown; capName: unknown }) =>
    `Unknown argument '${p.name}' for capability '${p.capName}': a capability takes no arguments.`,
  "loom.macro-arg-missing": (p: { name: unknown; name2: unknown; kind: unknown }) =>
    `Macro '${p.name}' requires argument '${p.name2}' (kind=${p.kind}).`,
  "loom.macro-arg-unresolved-ref": (p: {
    argName: unknown;
    macroName: unknown;
    of: unknown;
    refText: unknown;
  }) =>
    `Argument '${p.argName}' to macro '${p.macroName}' references unknown ${p.of} '${p.refText}'.`,
  "loom.macro-arg-kind-mismatch#fields": (p: {
    argName: unknown;
    macroName: unknown;
    macro: unknown;
  }) =>
    `\`${p.argName}:\` of '${p.macroName}' takes a list of fields, \`[title, note]\`, or \`${p.macro}()\`, which may say \`of:\` and \`except: [note]\`.`,
  "loom.macro-arg-kind-mismatch#call": (p: {
    argName: unknown;
    macroName: unknown;
    call: unknown;
  }) =>
    `\`${p.argName}:\` of '${p.macroName}' takes no macro, and '${p.call}(…)' is one. Only \`search:\` and \`filters:\` of 'handlers' do.`,
  "loom.macro-arg-kind-mismatch": (p: { argName: unknown; macroName: unknown; kind: unknown }) =>
    `Argument '${p.argName}' to macro '${p.macroName}' expected kind '${p.kind}'.`,

  // ----------------------------------------------------------------------
  // src/api/evolve.ts
  // ----------------------------------------------------------------------
  "loom.ir-internal#snapshot-lowering": "Lowering failed before snapshot capture.",
  "loom.ir-internal#evolve-lowering": "Lowering the current source failed.",
  "loom.ir-internal#migration-derivation": (p: { message: unknown }) =>
    `Migration derivation failed: ${p.message}`,
  "loom.no-system":
    "Source has no `system` block — schema migrations and the wire contract are derived per system, so there is nothing to evolve yet.",

  // ----------------------------------------------------------------------
  // src/api/index.ts
  // ----------------------------------------------------------------------
  "loom.ir-internal#generation": (p: { err: unknown }) =>
    `IR phase failed before generation: ${p.err}`,
  // The well-formedness backstop (`ir/validate/checks/lowering-checks.ts`):
  // lowering produced an IR that disagrees with itself.
  "loom.ir-ill-formed": (p: { violation: unknown }) =>
    `Internal compiler error: lowering produced an ill-formed IR (${p.violation}). ` +
    "The model validated, so this is a Loom defect, not a problem in your source — please report it.",

  // ----------------------------------------------------------------------
  // src/language/parse-errors.ts  (phase ①)
  // ----------------------------------------------------------------------
  // Chevrotain's own text for this is a numbered dump of every lookahead
  // path it considered — 14 lines for a mistyped design pack, over a hundred
  // in a member position.  Every alternation the author can hit is a CLOSED
  // SET, so the reply is the nearest legal spelling plus a sample of the set.
  "loom.import-not-found": (p: { path: unknown; resolved: unknown }) =>
    `import "${p.path}" names no file: nothing exists at ${p.resolved}.`,
  "loom.import-unread": (p: { paths: unknown }) =>
    `This call reads one source and no other file, so ${p.paths} is not followed and what it declares is unknown here.  Check the project from its entry file on disk: \`ddd parse <entry.ddd> --json\`.`,
  "loom.import-misplaced": () =>
    "An 'import' comes before every declaration of the file.  Move it up, under the 'version' line.",
  "loom.parse-error#unexpected-token": (p: {
    found: unknown;
    suggestion: unknown;
    candidates: unknown;
  }) => `Unexpected '${p.found}'.${p.suggestion} Expected one of: ${p.candidates}.`,
  // A keyword sitting where a NAME was expected.  Chevrotain's own wording
  // ("Expecting token of type 'ID' but found `slot`") describes the token
  // stream, not the author's mistake — it never says the word is spoken for,
  // so the reader has no way to tell a typo from a word Loom has taken (audit
  // #2864 § Papercuts).  Naming the remedy matters as much as naming the
  // cause: renaming is the whole fix, and it is not obvious one is needed.
  //
  // "keyword … here" rather than "reserved word", deliberately.  Most of
  // Loom's keywords are SOFT — reserved only where their own rule begins — so
  // a word refused in this position is often perfectly legal as a name three
  // lines up (`page` is a field name but not a `derived` name).  Claiming it
  // is reserved outright would send the author looking for a rule that does
  // not exist.
  "loom.parse-error#reserved-name": (p: { found: unknown; expected: unknown }) =>
    `'${p.found}' is a Loom keyword, so it cannot be used as a ${p.expected} here. ` +
    `Rename it — '${p.found}Ref' or a domain-specific synonym.`,
  "loom.parse-error#built-in-name": (p: { found: unknown }) =>
    `'${p.found}' is a declaration Loom provides, so a model cannot declare it. To use the built-in, delete ` +
    `this declaration; to keep your own, give it another name, such as 'App${p.found}'.`,
  "loom.parse-error#ignoring-on-aggregate": () =>
    "'ignoring' cannot sit on an aggregate: a capability applies to every row of it. Write " +
    "the clause on the one statement that needs it — a read ('<Aggregate>.all(C) ignoring X') or a " +
    "create ('let x = Agg.create(…) ignoring X').",
  // A declaration of a built-in library type: the model already sees the
  // built-in, so the fix is deleting the declaration, not renaming it.
  "loom.parse-error#builtin-money": (p: { found: unknown }) =>
    `'${p.found}' is a built-in type (\`valueObject Money { amount: money  currency: Currency }\`, ` +
    `\`Currency\` the ISO 4217 codes written bare, e.g. \`currency: EUR\`), so it cannot be declared. ` +
    `Delete this declaration and use the built-in.`,
  // A declaration one scope off — `migration` inside `system { … }`,
  // `aggregate` straight in a `system`, `deployable` inside a `context`.  The
  // enclosing block's member loop exits, so chevrotain's own text is
  // "Expecting token of type '}' but found `migration`" — an unbalanced-brace
  // reading of a file whose braces are fine.  Say where the declaration
  // belongs and how to move it there; the valid scopes are derived from the
  // grammar (`src/language/misplaced-declaration.ts`).
  // A vendor setting written beside `type:` in a `storage` block.  The block
  // takes a fixed clause set and every vendor parameter is a `config` entry,
  // so the remedy is to move the key — not to rename it (which is what the
  // reserved-name text would say for `from`), and not to balance a brace
  // (which is what chevrotain's "Expecting '}'" suggests for `bucket`).
  "loom.parse-error#storage-config-key": (p: {
    key: unknown;
    storage: unknown;
    clauses: unknown;
  }) =>
    `'${p.key}' is not a clause of \`storage ${p.storage}\` (it takes ${p.clauses}) — ` +
    `vendor settings go inside its config map: \`config: { ${p.key}: … }\`.`,
  "loom.parse-error#channel-tenant": (p: { channel: unknown }) =>
    `\`channel ${p.channel}\` takes no 'tenant' clause — a channel is a topic and names no tenant: ` +
    `an event's tenant comes from the frame that emits it.  To emit into another tenant, write ` +
    `\`with currentTenant = x { emit … }\`.`,
  "loom.parse-error#misplaced-declaration": (p: {
    keyword: unknown;
    where: unknown;
    notHere: unknown;
    remedy: unknown;
  }) => `'${p.keyword}' declarations belong ${p.where}${p.notHere} — ${p.remedy}.`,
  // An access modifier after the field's default — `status: S = Draft
  // protected`.  The property ends at the default and the modifier is read as
  // the next field's NAME, so chevrotain reports "Expecting ':'" on the line
  // below.  Say the order (`src/language/parse-errors.ts`).
  "loom.parse-error#bare-condition": (p: { keyword: unknown }) =>
    `The condition of '${p.keyword}' ends at the first \`{\`, which opens the body, so it cannot hold a bare \`a ? b : c\`, \`match { … }\`, lambda or \`Name { … }\`. Put that part in parentheses, as in \`${p.keyword} (a ? b : c) { … }\`.`,
  "loom.parse-error#sort-text":
    `'sort:' takes the fields of a repository read ('Order.all(Open, sort: [code desc])'), not a text. ` +
    `A call on an api sorts its page with 'sortKey:' (the field's name) and 'sortDir:' ("asc" or "desc").`,
  "loom.parse-error#two-caller-words": (p: { action: unknown }) =>
    p.action === "operation"
      ? `An 'operation' takes one of 'private' and 'internal': 'private' keeps it to its own aggregate, ` +
        `'internal' lets workflows, listeners and handlers call it too, and no api serves either.`
      : `A '${p.action}' takes 'internal' alone: workflows, listeners and handlers call it, and no api serves it.`,
  "loom.parse-error#declared-find":
    "There is no `find` declaration. Name the condition with `criterion <Name>(…) of <Aggregate> = …` " +
    "and read through the aggregate in a body: `<Aggregate>.find(<Name>(…))` for one row, " +
    "`<Aggregate>.all(<Name>(…))` for many; a `queryHandler` serves it. A `repository` block holding " +
    "the `find` is deleted with it.",
  "loom.parse-error#projection-clause-order": (p: { clause: unknown; later: unknown }) =>
    `'${p.clause}' goes before '${p.later}': a projection's clauses are written in the order ` +
    "`from … as`, `where`, `ignoring`, `join`, `group by`, `select`.",
} satisfies Record<string, MessageEntry>;
