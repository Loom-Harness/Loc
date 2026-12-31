// The `removed` family of the diagnostic-message catalog: one code per
// spelling the language dropped (`loom.removed-<form>`), each naming the
// spelling that replaces it.  A dropped spelling is a syntax error whose text is
// recognised where the parser stops (`src/language/removed-spellings.ts`); a
// dropped name that still reads as one is refused on the AST
// (`src/language/validators/removed-forms.ts`).
// Every such code lives here so one review removes the whole set.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["removed"] as const;

export const messages = {
  "loom.removed-ui-api-param": (p: { name: unknown; api: unknown }) =>
    `a ui declares no api: a page names the api itself. Delete \`api ${p.name}: ${p.api}\`, write \`${p.api}.…\` where the pages say \`${p.name}.…\`, and bind it on the deployable by its own name (\`ui: Web { ${p.api}: … }\`) or not at all.`,
  "loom.removed-table-key-expr": (p: { key: string }) => {
    const field = /^\w+\.(.+)$/.exec(p.key)?.[1];
    return field
      ? `\`keyExpr: "${p.key}"\` is spelled \`key: r => r.${field}\`: a table's key is read off its row.`
      : `A \`Table\` has no \`keyExpr:\`. Write \`key: r => r.<field>\` to name the field that tells one row from another, or leave it out: a row keys on its \`id\`, and a row without one on its position.`;
  },
  "loom.removed-ui-channel": (p: { name: unknown; ctx: unknown }) =>
    `a ui has no \`channel\` parameter: it listens to published events directly. Delete \`channel ${p.name}: …\` and write each handler as \`on ${p.ctx}.<Event>(e) { … }\`.`,
  "loom.removed-as-tenant": () =>
    "`as tenant o { … }` is spelled `with currentTenant = o.tenant { … }` " +
    "(`o.id` for a registry row).",
  "loom.removed-resource-kind": (p: { kind: unknown }) =>
    `\`kind: ${p.kind}\` is not a resource kind: no backend realizes it. Drop the resource, or bind the context's data with \`kind: state\` (relational) or \`kind: eventLog\`.`,
  "loom.removed-resource-knob": (p: { knob: unknown }) =>
    p.knob === "ttl"
      ? "`ttl` takes a duration with a unit (`ttl: 60s`, `5m`, `1h`, `1d`), not a bare number."
      : `\`${p.knob}\` is not a resource knob: it configured the dropped \`snapshot\` kind. Remove it.`,
  "loom.removed-timer-clause": (p: { clause: unknown }) =>
    `A \`timerSource\` has no \`${p.clause}:\` clause. Remove it: a timer is its cadence (\`cron:\`, read in UTC, or \`every:\`) and the event it raises.`,
  "loom.removed-tenancy-by": (p: { claim: unknown; registry: unknown }) =>
    `\`tenancy by user.${p.claim} of ${p.registry}\` is spelled \`tenancy using ${p.registry}\` in the subdomain that ` +
    `declares ${p.registry}, and the claim moves to each deployable: \`tenant: user.${p.claim}\`.`,
  "loom.removed-union-bar": () =>
    "A union of payloads is spelled with `or`: write `payload Result = Ok or Failed`, not `Ok | Failed`.",
  "loom.removed-operator-symbol": (p: { symbol: string }) =>
    p.symbol === "!"
      ? "`!` is spelled `not`: write `not order.closed`. `not` binds weaker than a comparison, so beside one it takes parentheses: `(not a) == b`."
      : `\`${p.symbol}\` is spelled \`${p.symbol === "&&" ? "and" : "or"}\`.`,
  "loom.removed-managed": (p: { field: unknown }) =>
    `\`managed\` is two words: write \`protected ${p.field}: …\` for a field an operation changes, or ` +
    `\`stamped ${p.field}: …\` for one a \`stamp\` rule sets.`,
  "loom.removed-repository": (p: { name: string }) =>
    `There is no \`repository\` declaration: an aggregate is read through its own name. Delete \`repository ${p.name} for …\` and write \`Order.get(id)\`, \`Order.all()\`, \`Order.getBy(code: c)\`.`,
  "loom.removed-valueobject": () => "`valueobject` is spelled `valueObject` (capital O).",
  "loom.removed-backfill-equals": () =>
    "A migration backfill is assigned with `:=`: write `Order.status := <expr>`, not `Order.status = <expr>`.",
  "loom.removed-event-sourced": () =>
    "A workflow is event-sourced with `persistedAs: eventLog` (as an aggregate is), not `eventSourced`.",
  "loom.removed-retrieval-where-colon": () =>
    "A retrieval's `where` takes no colon: write `where <expr>`, not `where: <expr>`.",
  "loom.removed-aggregate-layout-header": (p: { clause: unknown; value: unknown }) =>
    `\`${p.clause}: ${p.value}\` is no longer written on an aggregate header: storage layout is declared ` +
    `per aggregate on the context's \`resource\` binding, as \`${p.clause}: { <Aggregate>: ${p.value} }\`. ` +
    "Run `node scripts/codemod-binding-layout.mjs <files…>` to move every header clause onto its binding.",
  "loom.removed-binding-shape-scalar": (p: { value: unknown }) =>
    `A binding's \`shape:\` names the aggregates it applies to: write \`shape: { <Aggregate>: ${p.value} }\`, ` +
    "not a bare shape for the whole context. " +
    "Run `node scripts/codemod-binding-layout.mjs <files…>` to rewrite it.",
  "loom.removed-string-role": (p: { name: unknown }) =>
    `A role is named bare, not as a string: write \`${p.name}\` (declared in \`roles { … }\`), not \`"${p.name}"\`.`,
  "loom.removed-string-permission": (p: { name: unknown }) =>
    `A permission is named bare, not as a string: write \`${p.name}\` (declared in \`permissions { … }\`, or \`Sub.permissions.${p.name}\` from another subdomain), not \`"${p.name}"\`.`,
  "loom.removed-with-header": () =>
    "A declaration header has no `with`: name capabilities after `is` and macros after `has`, e.g. `aggregate Note is tenantOwned has crud { … }`. An event's header takes `is` items only.",
  "loom.removed-cross-tenant": (p: { name: unknown }) =>
    `'${p.name}': \`crossTenant\` is not part of the language. Shared data is data outside a ` +
    `\`has multitenancy\` context: drop the word, and put tenant data in a context that ` +
    `\`has multitenancy\` (or mark it \`is tenantOwned\`).`,
  "loom.removed-cross-tenant#policy": (p: { target: unknown; verb: unknown }) =>
    `\`allow crossTenant … on ${p.target}\`: \`crossTenant\` is not part of the language, and a ` +
    "policy rule widens access across tenants in two ways only: a share record " +
    `(\`allow on ${p.target} as x where exists S as s where …\`), or the registry rung on the ` +
    `\`is tenantRegistry\` aggregate (\`allow ${p.verb}on <Registry> when <condition on currentUser>\`). ` +
    "A handler that must read other tenants' rows says so in code: `X.all() ignoring tenantOwned`, behind a permission.",
  "loom.removed-implements": (p: { cap: unknown }) =>
    `\`implements\` is removed: write \`is ${p.cap}\` in the declaration header (\`aggregate Order is ${p.cap} { … }\`).`,
  "loom.removed-layout": () =>
    "`layout` is removed: a ui's shell is its `frame:` (`frame: Frame { banner: …, nav: …, footer: … }`, or `frame: none` for no shell), and a page takes no `layout:`.",
  "loom.removed-menu": () =>
    "The `menu` block is removed: a ui's navigation is its frame's `nav:` (`frame: Frame { nav: Nav { NavLink { Orders(), label: \"Orders\" } } }`).",
  "loom.removed-audited": () =>
    "`audited` is not part of the language: audit is a property of the data. Write `is changeAudited` on the aggregate or context (it records every row written, whichever operation or workflow wrote it) and drop `audited` from operations, creates and destroys.",
  "loom.removed-auditable": () =>
    "`auditable` is split into `timestamped` (createdAt/updatedAt) and `attributed` (createdBy/updatedBy, needs a principal). Write `is timestamped, attributed`, or only the one the row needs.",
  "loom.removed-versioned": () =>
    "`versioned` is spelled `optimisticallyConcurrent`. Write `is optimisticallyConcurrent`: a write then checks the version it read, and a stale one answers 409.",
  "loom.removed-extern-last": (p: { name: unknown }) =>
    `Handler '${p.name}' writes \`extern\` after its gates. It goes right after the signature: \`extern requires <expr>;\`.`,
  "loom.removed-sensitive-of": () =>
    "`sensitive(…)` does not say whose data a field is: leave out `of` and the word after it. A disclosure entry names the row, the fields and the reader; to store the person too, write an `observe onDisclose`.",
  "loom.removed-route-arrow": (p: { ctx: unknown; handler: unknown }) =>
    `A route sends a request record, it does not name a handler. Write \`send ${p.ctx}.<Record>\`, the \`command\` or \`query\` record '${p.handler}' takes as its one parameter.`,
  "loom.removed-macro-name": (p: { name: unknown; replacement: unknown }) =>
    `The macro '${p.name}' is spelled '${p.replacement}'.`,
  "loom.removed-scaffold": (p: {
    ui: unknown;
    name: unknown;
    items: unknown;
    unrouted: unknown;
    declare: unknown;
    ambiguous: unknown;
    added: unknown;
  }) =>
    `'${p.name}(…)' no longer builds pages: a ui names the apis it calls.  ` +
    (p.unrouted
      ? `No api routes ${p.unrouted}: declare ${p.declare}, then list it in \`ui ${p.ui} has pages(of: [...]), home\`.`
      : p.ambiguous
        ? `Several apis route ${p.ambiguous}: list the one the pages call in \`ui ${p.ui} has pages(of: [...]), home\`.`
        : `Write \`ui ${p.ui} has ${p.items}\`.${
            p.added
              ? `  It builds pages for ${p.added} too, which the apis also route: unfold it and delete the ones you do not want.`
              : ""
          }`),
  "loom.removed-organization-context": () =>
    "'organizationContext.org' is now 'currentTenant' (the tenant this request operates in); " + // rename-tenant:keep
    "write 'currentTenant', and 'with currentTenant = <tenant id> { … }' to enter another tenant.",
} as const satisfies Record<string, MessageEntry>;
