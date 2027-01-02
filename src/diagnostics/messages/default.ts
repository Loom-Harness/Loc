// The `default` family of the diagnostic-message catalog: what `enforcement:
// denyByDefault` finds ungated, and a field default that reads a user who is not there.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** Why a handler without a `requires` is not let through: the first thing it does that
 *  nothing guards (`Unprotected`, `src/ir/plan/handler-protection.ts`). */
const OPEN_HANDLER: Readonly<Record<string, (name: string) => string>> = {
  operation: (n) => `calls '${n}', which declares no \`requires\``,
  create: (n) => `creates '${n}', whose \`create\` declares no \`requires\``,
  destroy: (n) => `removes '${n}', whose \`destroy\` declares no \`requires\``,
  handler: (n) => `sends to '${n}', which declares no \`requires\``,
  "workflow-start": (n) => `starts workflow '${n}', whose \`create\` declares no \`requires\``,
  "operation-in-expression": (n) =>
    `calls '${n}' inside an expression, where its \`requires\` does not run`,
  read: (n) =>
    `reads '${n}', and no \`policy { read ${n} requires <expr> }\` gate runs before that read`,
  projection: (n) => `reads projection '${n}', and no \`requires\` of it runs before that read`,
  instances: (n) =>
    `reads the instances of workflow '${n}', and no \`requires\` of it runs before that read`,
  resource: (n) =>
    `reads '${n}', and no \`policy { read ${n} requires <expr> }\` gate runs before that read`,
  widened: (n) => `reads or writes '${n}' past its filters (\`ignoring\`)`,
  emit: (n) => `emits '${n}', which no gate guards`,
  "outside-call": (n) => `calls '${n}', which no gate guards`,
  "other-principal": (n) => `runs a block as '${n}', whose gates say nothing about the caller`,
  "other-tenant": () => "runs a block in another tenant (`with currentTenant`)",
  "every-tenant": (n) => `goes through every tenant ('${n}')`,
  nothing: () => "calls and reads nothing that has a gate of its own",
  other: (n) => `does something no gate guards ('${n}')`,
};
/** The same for a thing whose `requires` does not decide about the caller. */
const UNDECIDED_GATE: Readonly<Record<string, (name: string) => string>> = {
  operation: (n) => `calls '${n}', whose \`requires\``,
  create: (n) => `creates '${n}', whose \`create\` has a \`requires\` that`,
  destroy: (n) => `removes '${n}', whose \`destroy\` has a \`requires\` that`,
  handler: (n) => `sends to '${n}', whose \`requires\``,
  "workflow-start": (n) => `starts workflow '${n}', whose \`create\` has a \`requires\` that`,
};
const openHandler = (
  open: { kind: string; name: string; undecided?: true | string } | undefined,
): string => {
  const gate = open?.undecided && UNDECIDED_GATE[open.kind]?.(open.name);
  const why = !gate
    ? open && OPEN_HANDLER[open.kind]?.(open.name)
    : open.undecided === true
      ? `${gate} does not ask who is calling (\`currentUser\`)`
      : `${gate} compares the caller with '${open.undecided}', which the handler does not hand on unchanged from its own record`;
  return why ? `, and it ${why}` : "";
};

/** The code first-segments this family owns. */
export const segments = ["default"] as const;

export const messages = {
  "loom.default-deny-ungated#denybydefault-is-reachable": (p: { name: unknown; opName: unknown }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` (use \`requires true\` to allow anonymous access).`,
  // Same rule on a `create` / `destroy`: the message spells the header form, since
  // the parameter list may be empty and the name absent.
  "loom.default-deny-ungated#denybydefault-lifecycle-is-reachable": (p: {
    name: unknown;
    opName: unknown;
    label: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Write it in the header, after the parameters: \`${p.label}(...) requires <expr> { ... }\` (use \`requires true\` to allow anonymous access).`,
  // Same rule, but the member came from a MACRO — so there is no declaration
  // header in the `.ddd` to add a `requires` to, and naming the member alone
  // sends the author looking for a line that does not exist.  Name the macro
  // call they DO own, and the parameter that carries the gate.
  "loom.default-deny-ungated#denybydefault-is-reachable-macro": (p: {
    name: unknown;
    opName: unknown;
    macroName: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Its body comes from \`has ${p.macroName}(...)\`, so there is no member here to add one to — name the gate as a \`policy\` and hand it to the macro (\`has ${p.macroName}(requires: <Policy>)\`), or drop \`has ${p.macroName}\` and hand-write the member with its own \`requires\`.`,
  "loom.default-deny-ungated#denybydefault-is-reachable-macro-no-gate-arg": (p: {
    name: unknown;
    opName: unknown;
    macroName: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Its body comes from \`${p.macroName}\`, which takes no gate argument. Declare '${p.name}.${p.opName}' yourself with its own \`requires\`: the declared member replaces the generated one.`,
  "loom.default-deny-ungated#denybydefault-workflow": (p: { label: unknown }) =>
    `denyByDefault: workflow '${p.label}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Write it on the \`create\`, after its parameters: \`create(…) requires <expr> { … }\` (use \`requires true\` to allow anonymous access). A \`requires\` on the workflow's own header gates its instance reads instead.`,
  "loom.default-deny-ungated#denybydefault-find-is-reachable": (p: {
    name: unknown;
    findName: unknown;
    aggregate: unknown;
  }) =>
    `denyByDefault: find '${p.name}.${p.findName}' is reachable on an 'auth: required' deployable but '${p.aggregate}' has no read gate. Add \`policy { read ${p.aggregate} requires <expr> }\` to its context — it gates every read of '${p.aggregate}' (use \`requires true\` to allow anonymous access).`,
  // The SYNTHESISED by-id read under denyByDefault: REFUSED AT RUNTIME (403)
  // unless the aggregate has a `policy { read X requires <expr> }` gate.  An
  // error for an author's aggregate, a warning for a built-in's.
  "loom.default-deny-by-id-ungated": (p: { name: unknown; path: unknown }) =>
    `denyByDefault: the by-id read '${p.path}' on aggregate '${p.name}' has no read gate, ` +
    `so it would be REFUSED AT RUNTIME (403) for every caller. To serve it, add ` +
    `\`policy { read ${p.name} requires <expr> }\` to its context — it gates every read of ` +
    `'${p.name}' (\`requires true\` makes it public, \`requires false\` keeps it closed), ` +
    `or set \`enforcement: opt\`.`,
  // The aggregate LIST read under denyByDefault: the same tier as the by-id
  // read above.
  "loom.default-deny-list-ungated": (p: { name: unknown; path: unknown }) =>
    `denyByDefault: the list read 'GET ${p.path}' on aggregate '${p.name}' has no read ` +
    `gate, so it would be REFUSED AT RUNTIME (403) for every caller. To serve it, add ` +
    `\`policy { read ${p.name} requires <expr> }\` to its context — it gates every read of ` +
    `'${p.name}' (\`requires true\` makes it public, \`requires false\` keeps it closed), ` +
    `or set \`enforcement: opt\`.`,
  // An event-sourced `create` under denyByDefault.  A WARNING with its own code,
  // for RECOURSE (the reason the by-id read was a warning until M-T3.19 gave it
  // a surface): the author cannot gate this one — a body `requires` here is refused outright by
  // `loom.target-unsupported#lifecycle-guard-event-sourced`, so demanding one would be an
  // unsatisfiable error.  See the long-form reason at the call site in
  // `default-deny-checks.ts`.
  "loom.default-deny-es-create-ungateable": (p: {
    name: unknown;
    opName: unknown;
    path: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' serves \`POST ${p.path}\` to ANY authenticated caller, and it cannot be gated where it is declared: '${p.name}' is \`persistedAs: eventLog\`, and a \`requires\` in an event-sourced \`create\` body is refused (\`loom.target-unsupported#lifecycle-guard-event-sourced\`) because that body renders into the domain \`_init\`, which has no principal in scope. This is a WARNING rather than an error precisely because there is no \`requires\` you could add — erroring would make every event-sourced aggregate with a creation endpoint unbuildable under \`denyByDefault\`. The model has no gate for this route: keep the deployable that serves it off the public network, or drop \`persistedAs: eventLog\` (and the \`apply\` blocks) and gate the \`create\` in its header.`,
  "loom.default-deny-ungated#denybydefault-projection": (p: { name: unknown }) =>
    `denyByDefault: projection '${p.name}' is served as a read endpoint on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` after its declaration header (use \`requires true\` to allow anonymous access).`,
  // Same rule, but the projection came from a MACRO (`dashboard`),
  // which copies the source aggregate's policy read gate onto it — so the
  // missing gate is that policy rule, and the fix is to write it.
  "loom.default-deny-ungated#denybydefault-projection-macro": (p: {
    name: unknown;
    macroName: unknown;
    source: unknown;
  }) =>
    `denyByDefault: projection '${p.name}' (from \`has ${p.macroName}\`) is served as a read endpoint on an 'auth: required' deployable but has no read gate — it summarises '${p.source}', which declares no \`policy { read ${p.source} requires <expr> }\` rule. Add that rule to the context: \`${p.macroName}\` copies it onto the projection, and it gates every other read of '${p.source}' too (use \`requires true\` to allow anonymous access).`,
  "loom.default-deny-ungated#denybydefault-workflow-instances": (p: { name: unknown }) =>
    `denyByDefault: workflow '${p.name}' serves its instance reads (\`/workflows/${String(p.name).toLowerCase()}/instances\`) on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` to the workflow header (use \`requires true\` to allow anonymous access) — it gates the READS; the command entries keep their own body gates.`,
  "loom.default-deny-ungated#denybydefault-handler": (p: {
    kind: unknown;
    ctx: unknown;
    handler: unknown;
    method: unknown;
    path: unknown;
    open?: { readonly kind: string; readonly name: string };
  }) =>
    `denyByDefault: ${p.kind} '${p.ctx}.${p.handler}' is bound to \`route ${p.method} "${p.path}"\` on an 'auth: required' deployable but declares no \`requires\` gate${openHandler(p.open)}. Add a \`requires <expr>\` to its header. For anonymous access write \`requires true\`, and run what its caller may not do themselves as a service principal: \`user Booker { role: booker }\` in the system, \`with currentUser = Booker { … }\` in the body. A gate in the block is checked for \`Booker\`, so the operations it calls stay closed to everyone else.`,
  "loom.default-deny-ungated#denybydefault-handler-extern": (p: {
    kind: unknown;
    ctx: unknown;
    handler: unknown;
    method: unknown;
    path: unknown;
  }) =>
    `denyByDefault: extern ${p.kind} '${p.ctx}.${p.handler}' is bound to \`route ${p.method} "${p.path}"\` on an 'auth: required' deployable but declares no \`requires\` gate. Add it to the header, \`extern requires <expr>;\` (use \`requires true\` to allow anonymous access); the generated wrapper checks it before your implementation runs.`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/system-default-checks.ts
  // ----------------------------------------------------------------------
  "loom.default-reads-no-user": (p: {
    entry: unknown;
    field: unknown;
    claim: unknown;
    how: unknown;
  }) =>
    `The default of '${p.field}' reads \`currentUser.${p.claim}\`, but '${p.entry}' runs for no signed-in user, so ` +
    `${p.how} leaves it empty. Write the value there, or give the default one for this case: ` +
    `\`currentUser.isSystem ? … : currentUser.${p.claim}\`.`,
  "loom.default-reads-no-user#named": (p: {
    entry: unknown;
    field: unknown;
    claim: unknown;
    how: unknown;
    who: unknown;
  }) =>
    `The default of '${p.field}' reads \`currentUser.${p.claim}\`, but in '${p.entry}' it is filled in as ${p.who}, of whom ` +
    `only the id, the role, the permissions and the tenant are known, so ${p.how} leaves it empty. Write the value there.`,
  "loom.default-reads-no-user#seed": (p: {
    dataset: unknown;
    field: unknown;
    name: unknown;
    aggregate: unknown;
  }) =>
    `The default of '${p.field}' reads \`currentUser\`, but seed '${p.dataset}' runs before anyone signs in, so the ` +
    `field would be stored empty. Write it in the row: \`${p.aggregate} { ${p.name}: … }\`.`,
} satisfies Record<string, MessageEntry>;
