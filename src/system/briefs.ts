// Briefs: one Markdown page per unit of work a backend deployable serves — each
// aggregate create, operation and destroy, each routed handler, each workflow
// start — written for whoever implements that unit in another stack.
//
// A brief states what the unit must check and in which order, what it may
// write and when that commits, which refusals answer which statuses, and the
// conventions a client depends on (merge-patch, `If-Match`/`ETag`).  It is
// rendered from `entryRules` and the entry surface alone, the same plan facts
// the reference OpenAPI document's `x-rules` read
// (`test/system/entry-rules-census.test.ts`); the statuses come from that
// document, so a brief and the contract cannot disagree.
//
// Emitted under `docs/briefs/<deployable>/`, with an index per deployable, and
// served by the `loom_briefs` tool.

import {
  type AggregateSave,
  type EntryRules,
  entryRules,
  type RuleGate,
  refusal,
} from "../ir/plan/entry-rules.js";
import { type Entry, entrySurface, httpEntries } from "../ir/plan/entry-surface.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  EnrichedDeclaredSystemIR,
  SystemIR,
} from "../ir/types/loom-ir.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { emissionSink } from "../util/emission-sink.js";
import { inLanguageOf } from "../util/naming.js";
import { serviceSlug } from "../util/service-slug.js";
import { contextForEmission, namedView, systemForEmission } from "./deployable-view.js";
import { renderSystemOpenApi } from "./openapi.js";

/** Where a deployable's briefs live. */
const briefsDir = (deployableSlug: string): string => `docs/briefs/${deployableSlug}`;

/** One rendered brief. */
export interface Brief {
  /** The unit's handle: `Invoice.writeOff`, `workflow payInvoice`, … */
  readonly unit: string;
  /** The page's file name under its deployable's directory. */
  readonly file: string;
  readonly markdown: string;
  /** The route the unit answers. */
  readonly route: { readonly method: string; readonly path: string };
  /** What the unit does and its order of checks, as the page states them:
   *  the lines a stub carries above its body (skeleton form C). */
  readonly outline: readonly string[];
}

type OpenApiOp = { responses?: Record<string, { description?: string }> };
type OpenApiDoc = { paths?: Record<string, Record<string, OpenApiOp>> };

/** The entry kinds a brief is written for: the units of work. */
const UNIT_KINDS = new Set<Entry["kind"]>([
  "create",
  "operation",
  "destroy",
  "workflowStart",
  "explicitRoute",
]);

/** Every brief of deployable `d`, given its reference OpenAPI document. */
function deployableBriefs(
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly BoundedContextIR[],
  openapi: OpenApiDoc | undefined,
): Brief[] {
  const surface = entrySurface({ deployable: d, contexts, sys });
  const units = httpEntries(surface).filter(
    (e) => UNIT_KINDS.has(e.kind) && e.trigger.via === "http",
  );
  const named = new Map<string, number>();
  for (const e of units) named.set(unitName(e), (named.get(unitName(e)) ?? 0) + 1);
  const briefs: Brief[] = [];
  for (const entry of units) {
    if (entry.trigger.via !== "http") continue;
    const rules = entryRules(entry, { sys, contexts });
    // Two routes can reach one handler: each gets its own page, named by route.
    const base = unitName(entry);
    const t = entry.trigger;
    const unit = (named.get(base) ?? 0) > 1 ? `${base} ${t.method.toUpperCase()} ${t.path}` : base;
    const op = openapi?.paths?.[t.path]?.[t.method];
    briefs.push({
      unit,
      file: `${unit.replace(/[^A-Za-z0-9.]+/g, "-").replace(/-+$/, "")}.md`,
      markdown: renderBrief(sys, entry, rules, op),
      route: { method: t.method, path: t.path },
      outline: [...whatItDoes(entry), ...ladder(entry, rules)],
    });
  }
  return briefs;
}

/** The briefs of every backend deployable of `sys` that has a reference
 *  document (`documents`, keyed by service slug; rendered here when absent). */
export function systemBriefs(
  sys: EnrichedDeclaredSystemIR,
  documents: ReadonlyMap<string, string> = renderSystemOpenApi(sys),
): { deployable: DeployableIR; slug: string; briefs: Brief[] }[] {
  return inLanguageOf(sys, () => systemBriefsIn(sys, documents));
}

function systemBriefsIn(
  sys: EnrichedDeclaredSystemIR,
  documents: ReadonlyMap<string, string> = renderSystemOpenApi(sys),
): { deployable: DeployableIR; slug: string; briefs: Brief[] }[] {
  const out: { deployable: DeployableIR; slug: string; briefs: Brief[] }[] = [];
  for (const d of sys.deployables) {
    const slug = serviceSlug(d.name);
    const text = documents.get(slug);
    if (text === undefined) continue;
    const want = new Set(d.contextNames);
    const view = namedView(sys, d);
    const contexts = view.subdomains
      .flatMap((m) => m.contexts)
      .filter((c) => want.has(c.name))
      .map((c) => contextForEmission(c, d, view.apis));
    const briefs = deployableBriefs(
      systemForEmission(view, d),
      d,
      contexts,
      JSON.parse(text) as OpenApiDoc,
    );
    if (briefs.length > 0) out.push({ deployable: d, slug, briefs });
  }
  return out;
}

/** {@link systemBriefs} as output paths, with an index per deployable. */
export function renderSystemBriefs(
  sys: EnrichedDeclaredSystemIR,
  documents: ReadonlyMap<string, string>,
): Map<string, string> {
  return inLanguageOf(sys, () => renderSystemBriefsIn(sys, documents));
}

function renderSystemBriefsIn(
  sys: EnrichedDeclaredSystemIR,
  documents: ReadonlyMap<string, string>,
): Map<string, string> {
  const out = emissionSink("system/briefs");
  for (const { deployable, slug, briefs } of systemBriefs(sys, documents)) {
    const dir = briefsDir(slug);
    for (const b of briefs) out.set(`${dir}/${b.file}`, b.markdown);
    out.set(`${dir}/README.md`, renderIndex(sys, deployable, briefs));
  }
  return out;
}

function unitName(e: Entry): string {
  const o = e.owner;
  switch (e.kind) {
    case "create":
      return `${o.aggregate}.create`;
    case "destroy":
      return `${o.aggregate}.destroy`;
    case "operation":
      return `${o.aggregate}.${o.operation}`;
    case "workflowStart":
      return `workflow ${o.workflow}`;
    default:
      return `handler ${o.handler}`;
  }
}

function renderIndex(sys: DeclaredSystemIR, d: DeployableIR, briefs: readonly Brief[]): string {
  return [
    `# Briefs — ${sys.name} / ${d.name}`,
    "",
    "One page per unit of work this deployable serves: what it must check, in which",
    "order, what it writes and how each refusal answers.  Generated from the model;",
    "the statuses are the reference contract's (`contracts/*.openapi.json`).",
    "",
    "The deployable serves that contract at `/openapi.json`, behind the same token as",
    "`/metrics`.",
    "",
    ...briefs.map((b) => `- [${b.unit}](${b.file})`),
    "",
  ].join("\n");
}

const code = (s: string): string => `\`${s}\``;

function renderBrief(sys: SystemIR, e: Entry, r: EntryRules, op: OpenApiOp | undefined): string {
  const t = e.trigger.via === "http" ? e.trigger : undefined;
  const out: string[] = [
    `# ${unitName(e)} — ${t ? `${t.method.toUpperCase()} ${t.path}` : e.kind}`,
    "",
    ...whatItDoes(e),
    "",
    "## Who may call it",
    "",
    ...whoMayCall(sys, e, r),
    "",
    "## Order of checks",
    "",
    "Each check runs only when the ones before it pass; the first refusal answers.",
    "",
    ...ladder(e, r),
    "",
  ];
  if (r.update) out.push("## Request", "", ...mergePatch(), "");
  if (r.saves.length > 0) out.push("## What it writes", "", ...writes(r), "");
  if (r.concurrency.ifMatch || r.concurrency.etag) {
    out.push("## Concurrency", "", ...concurrency(r), "");
  }
  out.push("## Statuses", "", ...statuses(e, r, op), "");
  return `${out.join("\n").trimEnd()}\n`;
}

function whatItDoes(e: Entry): string[] {
  const o = e.owner;
  switch (e.kind) {
    case "create":
      return [
        `Creates one ${code(o.aggregate!)} row (context ${code(o.context!)}) from the request body and answers \`201 { id }\` with its new id.`,
      ];
    case "destroy":
      return [`Deletes one ${code(o.aggregate!)} row by id and answers \`204\`.`];
    case "operation":
      return [
        `Runs the operation ${code(o.operation!)} on one ${code(o.aggregate!)} row (context ${code(o.context!)}), loaded by the path's id, and saves the row.`,
      ];
    case "workflowStart":
      return [`Starts the workflow ${code(o.workflow!)} (context ${code(o.context!)}).`];
    default:
      return [
        `Runs the handler ${code(o.handler!)} (context ${code(o.context!)}) that api ${code(o.api!)} routes here.`,
      ];
  }
}

const STANCE: Record<string, string> = {
  tenantOwned:
    "the row belongs to one tenant: only rows of the caller's operating tenant are visible, and another tenant's row answers exactly like a missing one (404).",
  crossTenant: "the rows are shared by every tenant: no tenant filter applies.",
  registry:
    "this is the tenant registry: a caller sees only the row whose id is its own tenant claim.",
  unscoped: "the aggregate takes no tenancy stance.",
  callerTenant:
    "it runs in the caller's tenant: every aggregate it reads or writes applies its own stance (a tenant-owned row of another tenant is invisible).",
};

function whoMayCall(sys: SystemIR, e: Entry, r: EntryRules): string[] {
  const out: string[] = [];
  if (e.principal === "caller") {
    out.push(
      `- A signed-in caller.  A request without valid credentials is refused ${refusal("unauthenticated").status}.`,
    );
  } else {
    out.push("- Anyone: the deployable does not require sign-in.");
  }
  if (sys.tenancy && e.tenancy !== "none") {
    out.push(`- Tenancy (${code(e.tenancy)}): ${STANCE[e.tenancy] ?? e.tenancy}`);
    if (r.floor?.selfScope === "guid-from-string") {
      out.push(
        `- The tenant claim ${code(sys.tenancy.claimField)} is a string compared with the registry's id: a claim that is not a well-formed id matches no row (an empty read, never a 500).`,
      );
    }
  }
  if (r.tenantContext) {
    out.push(
      "- The request may carry `x-tenant-context: <org id>` to operate in another tenant the caller can read in the registry; any other value is refused 403.",
    );
  }
  for (const g of r.gates.filter((x) => !x.folds)) out.push(`- ${gateLine(g)}`);
  for (const g of r.gates.filter((x) => x.folds)) {
    out.push(`- ${code(g.source ?? "(derived)")} decides the \`{ allowed }\` answer.`);
  }
  return out;
}

function gateLine(g: RuleGate): string {
  const pred = code(g.source ?? "(derived gate)");
  const f = refusal("forbidden");
  switch (g.step) {
    case "read":
      return `requires ${pred}, the row's read gate, checked before the row is loaded: a caller who fails it is refused ${f.status} (\`${f.code}\`) whether or not the id exists, exactly as the read of the row refuses it.`;
    case "requires":
      return g.rung === "afterLoad"
        ? `requires ${pred}, checked after the row is loaded and before any gate that reads it: a caller who fails it is refused ${f.status} (\`${f.code}\`).`
        : `requires ${pred}, checked before the row is loaded: a caller who fails it is refused ${f.status} (\`${f.code}\`) whether or not the id exists.`;
    case "row-requires":
      return `requires ${pred}, checked on the loaded row: a caller who fails it is refused ${f.status} (\`${f.code}\`).`;
    case "domain":
      return `requires ${pred}, checked as the body runs: a caller who fails it is refused ${f.status} (\`${f.code}\`).`;
  }
}

function ladder(e: Entry, r: EntryRules): string[] {
  const out: string[] = [];
  let n = 1;
  const add = (s: string) => out.push(`${n++}. ${s}`);
  const gates = new Map(r.gates.map((g) => [g.expr, g]));
  for (const rung of e.ladder) {
    switch (rung.step) {
      case "authn":
        add(`Authentication — ${refusal("unauthenticated").status}.`);
        break;
      case "shape":
        add(
          `The request binds (path, query, body types) — ${refusal("field-invalid").status} \`${refusal("field-invalid").code}\`, or 400 for a body that is not JSON.`,
        );
        break;
      case "read":
      case "requires":
      case "row-requires": {
        const g = rung.gate ? gates.get(rung.gate) : undefined;
        add(
          g?.folds
            ? `${code(g.source ?? "(derived)")} — folds into \`{ allowed }\`.`
            : `requires ${code(g?.source ?? "(derived gate)")} — ${refusal("forbidden").status}.`,
        );
        break;
      }
      case "load":
        add(
          `Load the row by id through the read scope — ${refusal("not-found").status} \`${refusal("not-found").code}\` when it is missing or outside the caller's scope.`,
        );
        break;
      case "version":
        add(
          `\`If-Match\`, when sent, names the stored version — ${refusal("version-conflict").status} \`${refusal("version-conflict").code}\` when stale, ${refusal("malformed-if-match").status} \`${refusal("malformed-if-match").code}\` when malformed.`,
        );
        break;
      case "when":
        add(
          `The operation's \`when\` state gate holds — ${refusal("state-gate").status} \`${refusal("state-gate").code}\`.`,
        );
        break;
      case "domain": {
        const g = rung.gate ? gates.get(rung.gate) : undefined;
        add(
          `requires ${code(g?.source ?? "(derived gate)")}, as the body runs — ${refusal("forbidden").status}.`,
        );
        break;
      }
    }
  }
  if (r.saves.length > 0) {
    add("The writes below are checked and stored; a rule that fails refuses the whole request.");
  }
  return out;
}

function mergePatch(): string[] {
  return [
    "`update` is a **merge patch**: every body field is optional.",
    "",
    "- A field the body leaves out keeps its stored value.",
    "- A field present in the body replaces the stored value.",
    "- The merged row is what the rules below are checked against.",
  ];
}

function writes(r: EntryRules): string[] {
  const out: string[] = [];
  for (const s of r.saves) out.push(...saveLines(s));
  const commit = {
    save: "The row and its reference checks commit in one transaction.",
    body: "The whole body commits in one transaction: a refusal part-way leaves none of its writes.",
    "each-save": "Each save commits on its own: a refusal part-way keeps the saves before it.",
    none: "",
  }[r.commits];
  if (commit) out.push("", commit);
  if (r.emits.length > 0) {
    out.push("", `Raises ${r.emits.map(code).join(", ")} once its writes commit.`);
  }
  return out;
}

function saveLines(s: AggregateSave): string[] {
  const out = [`### ${s.aggregate} (${s.writes.join(", ")})`, ""];
  const fi = refusal("field-invalid");
  for (const i of s.invariants) {
    const refused = `refused ${fi.status} \`${fi.code}\`${i.key ? `, \`errors[].code\` = \`${i.key}\`` : ""}`;
    const answers = [
      ...(i.refuses
        ? [i.defect ? `${refused} when the request's own values break it` : refused]
        : []),
      ...(i.defect
        ? [
            `a body that breaks it is a bug: ${refusal("internal").status}, and the response does not name the rule`,
          ]
        : []),
    ];
    out.push(
      `- Invariant ${code(i.source)} on every insert and update${answers.map((a) => ` — ${a}`).join("")}.`,
    );
  }
  for (const p of s.preconditions) {
    out.push(
      `- Precondition ${code(p.source)} before the body runs — refused ${fi.status}${p.key ? `, \`errors[].code\` = \`${p.key}\`` : ""}.`,
    );
  }
  for (const p of s.saveGuards) {
    out.push(
      `- On ${p.event}, the stored row must satisfy the save precondition (${code(p.error)}).`,
    );
  }
  const dangling = refusal("dangling-reference");
  for (const ref of s.references) {
    const field = code(ref.part ? `${ref.part}.${ref.field}` : ref.field);
    if (ref.scope === "row-tenant") {
      out.push(
        `- ${field} must name a ${code(ref.target)} row in the same tenant as this row; one outside it is refused exactly like a missing one: ${dangling.status} \`${dangling.code}\`.`,
      );
    } else {
      out.push(
        `- ${field} must name an existing ${code(ref.target)} row — ${dangling.status} \`${dangling.code}\` otherwise.`,
      );
    }
  }
  if (s.writes.includes("delete")) {
    const inUse = refusal("referenced-in-use");
    out.push(
      `- A row another row still references is not deleted — ${inUse.status} \`${inUse.code}\`.`,
    );
  }
  return out;
}

function concurrency(r: EntryRules): string[] {
  const out: string[] = [];
  if (r.concurrency.etag) {
    out.push(
      '- The response carries the row\'s version as a strong `ETag` (`"3"`); a client sends it back as `If-Match` on its next write.',
    );
  }
  if (r.concurrency.ifMatch) {
    out.push(
      "- `If-Match` is optional.  Absent or `*`: no client check, but the save is still guarded on the version the row was loaded at, so a write that loses a race answers 409.",
      `- Accepted forms: \`"3"\`, \`W/"3"\`, \`3\`.  Anything else: ${refusal("malformed-if-match").status} \`${refusal("malformed-if-match").code}\`.`,
      `- A version other than the stored one: ${refusal("version-conflict").status} \`${refusal("version-conflict").code}\`.`,
    );
  }
  return out;
}

/** What each status means for a unit, by the refusals its brief names. */
function statusMeanings(e: Entry, r: EntryRules): Map<number, string> {
  const out = new Map<number, string>();
  const add = (cls: Parameters<typeof refusal>[0], text: string) => {
    const { status, code: c } = refusal(cls);
    const prev = out.get(status);
    out.set(status, prev ? `${prev}; ${text} (\`${c}\`)` : `${text} (\`${c}\`)`);
  };
  if (e.principal === "caller") add("unauthenticated", "not signed in");
  if (r.gates.some((g) => !g.folds) || r.tenantContext)
    add("forbidden", "a gate refused the caller");
  if (e.ladder.some((x) => x.step === "load"))
    add("not-found", "no such row in the caller's scope");
  if (r.concurrency.ifMatch) {
    add("malformed-if-match", "`If-Match` is malformed");
    add("version-conflict", "the row changed since the client read it");
  }
  if (r.saves.some((s) => s.invariants.some((i) => i.refuses) || s.preconditions.length > 0)) {
    add("field-invalid", "a rule refused the request");
  }
  if (r.saves.some((s) => s.references.length > 0)) {
    add("dangling-reference", "a reference names no row in its scope");
  }
  if (r.saves.some((s) => s.writes.includes("delete"))) {
    add("referenced-in-use", "another row still references this one");
  }
  return out;
}

function statuses(e: Entry, r: EntryRules, op: OpenApiOp | undefined): string[] {
  const responses = op?.responses ?? {};
  const meanings = statusMeanings(e, r);
  const codes = [...new Set([...Object.keys(responses).map(Number), ...meanings.keys()])].sort(
    (a, b) => a - b,
  );
  return [
    "| Status | Meaning |",
    "| --- | --- |",
    ...codes.map((c) => `| ${c} | ${meanings.get(c) ?? responses[String(c)]?.description ?? ""} |`),
    "",
    "Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.",
  ];
}
