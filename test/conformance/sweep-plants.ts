// One planted defect per thing the attack sweep looks for, on a corpus model
// that is clean without it: an edit to the generated node app, and the finding
// the sweep must then report.  `run-leaks.mjs` sweeps each after the corpus.
//
// `sweep.test.ts` plants the same kinds on a hand-written app.  That proves the
// sweep's reasoning; this proves that it still reaches the generated code,
// whose files, tables and routes move.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SweepRule } from "../../src/conformance/sweep.js";
import type { PlantedLeak } from "./planted-leaks.js";

export interface SweepPlant {
  readonly name: string;
  readonly model: string;
  /** The deployable's folder in the generated tree. */
  readonly app: string;
  /** The finding, as `findingKey` spells it. */
  readonly finding: string;
  /** It drops a tenant filter: with `rowSecurity: on` the database answers no row of the
   *  other tenant, and the sweep must find nothing of this kind. */
  readonly stoppedByTheDatabase?: true;
  readonly edits: PlantedLeak["edits"];
}

/** Where each rule can be broken.  A rule the sweep gains does not compile until
 *  it is here, and every line here needs a plant (`planted-leaks-apply.test.ts`). */
export const SWEEP_KINDS = {
  tenancy: ["read", "stream", "write"],
  row: ["read", "write"],
  gate: ["read", "write"],
  mask: ["read", "write"],
  reference: ["write"],
  existence: ["read"],
} as const satisfies Record<SweepRule, readonly string[]>;

/** The source of a swept model, on node. */
export function sweptSource(model: string): string {
  const root = join(import.meta.dirname, "..");
  const at = ["fixtures/corpus", "behavioral/leaks"]
    .map((dir) => join(root, dir, `${model}.ddd`))
    .find((path) => existsSync(path));
  if (at === undefined) throw new Error(`no swept model named ${model}`);
  return readFileSync(at, "utf8").replaceAll("__PLATFORM__", "node");
}

export const SWEEP_PLANTS: readonly SweepPlant[] = [
  {
    name: "another tenant's row in a list",
    model: "row-rules",
    app: "d",
    finding: "tenancy read Draft GET /api/drafts",
    stoppedByTheDatabase: true,
    edits: [
      {
        file: "work/read-scopes.ts",
        find: 'drops(use, "tenantOwned") ? undefined : eq(schema.drafts.tenant, whose(use).operatingTenant)',
        replace: "undefined",
      },
    ],
  },
  {
    name: "a row no rule opens",
    model: "row-rules",
    app: "d",
    finding: "row read Draft GET /api/drafts",
    edits: [
      {
        file: "work/read-scopes.ts",
        find: 'or((whose(use).isSystem === true ? sql`true` : sql`false`), ne(schema.drafts.stage, "secret"))',
        replace: "undefined",
      },
    ],
  },
  {
    name: "a write to a row no rule opens",
    model: "row-rules",
    app: "d",
    finding: "row write Note DELETE /api/notes/{id}",
    edits: [
      {
        file: "work/note.repository.ts",
        find: "eq(schema.notes.createdBy, userOf(this.#work.caller).id)",
        replace: "sql`true`",
      },
    ],
  },
  {
    name: "a write to another tenant's row",
    model: "row-rules",
    app: "d",
    finding: "tenancy write Draft DELETE /api/drafts/{id}",
    stoppedByTheDatabase: true,
    edits: [
      {
        file: "work/draft.repository.ts",
        find: "eq(schema.drafts.tenant, userOf(this.#work.caller).operatingTenant)",
        replace: "sql`true`",
      },
      {
        file: "work/read-scopes.ts",
        find: 'drops(use, "tenantOwned") ? undefined : eq(schema.drafts.tenant, whose(use).operatingTenant)',
        replace: "undefined",
      },
      // The row's own check that its writer works in its tenant.
      {
        file: "platform/gate.ts",
        find: "if (owner === undefined || here === null) return;",
        replace: "return;",
      },
    ],
  },
  {
    name: "a stored reference to another tenant's row",
    model: "foreign-id-check",
    app: "d",
    finding: "reference write Order.customer POST /api/orders",
    stoppedByTheDatabase: true,
    edits: [
      {
        file: "orders/order.repository.ts",
        find: "and(inArray(schema.customers.id, fresh), customerScope({ by: this.#work.caller }))",
        replace: "inArray(schema.customers.id, fresh)",
      },
    ],
  },
  {
    name: "a read without its gate",
    model: "exists-read-gate",
    app: "d",
    finding: "gate read Booking GET /api/bookings/{id}",
    edits: [
      {
        file: "halls/dispatch.ts",
        find: 'throw new ForbiddenError("Forbidden: find byId");\n  const booking = await bookings.findById',
        replace: "void 0;\n  const booking = await bookings.findById",
      },
    ],
  },
  {
    name: "a read of an abstract base without the line on it",
    model: "policy-on-base",
    app: "d",
    finding: "gate read Van GET /api/vehicles",
    edits: [
      {
        file: "fleet/vehicle.query.ts",
        find: 'throw new ForbiddenError("Forbidden: find all")',
        replace: "void 0",
        everywhere: true,
      },
    ],
  },
  {
    name: "a subtype's read without the line on its base",
    model: "policy-on-base",
    app: "d",
    finding: "gate read Driver GET /api/drivers/{id}",
    edits: [
      {
        file: "fleet/dispatch.ts",
        find: 'throw new ForbiddenError("Forbidden: find byId")',
        replace: "void 0",
        everywhere: true,
      },
    ],
  },
  {
    name: "a getter of a subtype read through its base without the subtype's mask",
    model: "rules-on-base",
    app: "d",
    finding: "mask read Staff.ssn GET /api/projections/names",
    edits: [
      {
        file: "host/query-projections.wire.ts",
        find: "tag: seesName ? r.tag : null",
        replace: "tag: r.tag",
      },
    ],
  },
  {
    name: "a subtype's rows without the `deny` on its base",
    model: "rules-on-base",
    app: "d",
    finding: "row read Memo GET /api/memos",
    edits: [
      {
        file: "closed/read-scopes.ts",
        find: "    and(isNull(schema.drafts.id), isNotNull(schema.drafts.id)),\n",
        replace: "",
        everywhere: true,
      },
    ],
  },
  {
    name: "a write without its gate",
    model: "row-rules",
    app: "d",
    finding: "gate write Org POST /api/orgs",
    edits: [
      {
        file: "work/org.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "hr")',
        replace: "if (false)",
        everywhere: true,
      },
    ],
  },
  {
    name: "an answer that tells whether a gated row is there",
    model: "exists-read-gate",
    app: "d",
    finding: "existence read Booking GET /api/taken",
    edits: [
      {
        file: "halls/dispatch.ts",
        find: 'throw new ForbiddenError("Forbidden: read Booking requires currentUser.role == \\"agent\\"");\n  const t = await desks.findTaken',
        replace: "void 0;\n  const t = await desks.findTaken",
      },
    ],
  },
  {
    name: "a secret field in an answer",
    model: "secret-exits",
    app: "d",
    finding: "mask read Token.hash GET /api/tokens",
    edits: [
      {
        file: "work/token.wire.ts",
        find: "name: token.name,",
        replace: "name: token.name, hash: token.hash,",
      },
    ],
  },
  {
    name: "a masked field of a part in an answer",
    model: "part-write-gates",
    app: "d",
    finding: "mask read Team.Line.sal GET /api/teams/{id}",
    edits: [
      {
        file: "c/team.wire.ts",
        find: 'sal: currentUser !== null && (currentUser.role === "hr") ? e.sal : null',
        replace: "sal: e.sal",
      },
    ],
  },
  {
    name: "a masked field of a part written without its gate",
    model: "part-write-gates",
    app: "d",
    finding: "mask write Team.Line.sal POST /api/teams/{id}/set",
    edits: [
      {
        file: "c/team.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "hr") throw new ForbiddenError("Forbidden: mask unless — only a caller who can read Line.sal may change it");',
        replace: "",
        everywhere: true,
      },
    ],
  },
  {
    name: "a masked field written through a part operation without its gate",
    model: "part-write-gates",
    app: "d",
    finding: "mask write Team.Line.sal POST /api/teams/{id}/pay",
    edits: [
      {
        file: "c/team.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "hr") throw new ForbiddenError("Forbidden: mask unless — only a caller who can read Line.sal may change it");',
        replace: "",
        everywhere: true,
      },
    ],
  },
  {
    name: "a masked field answered through the result of a part operation",
    model: "part-write-gates",
    app: "d",
    finding: "mask read Team.Line.sal POST /api/teams/{id}/note_of",
    edits: [
      {
        file: "c/team.ts",
        find: "    return this._note;",
        replace: "    return String(this._sal);",
      },
    ],
  },
  {
    name: "a part operation's gate skipped at the call",
    model: "part-write-gates",
    app: "d",
    finding: "gate write Team.Line.grade POST /api/teams/{id}/grade_over",
    edits: [
      {
        file: "c/team.ts",
        find: "l[regrade$called](to, currentUser);",
        replace: "l[regrade$](to);",
      },
    ],
  },
  {
    name: "a called operation's gate skipped at the call",
    model: "called-operation-gates",
    app: "d",
    finding: "gate write Order.total POST /api/orders/{id}/maybe",
    edits: [
      {
        file: "c/order.ts",
        find: "      this.lift$called(to, currentUser);\n    }\n  }\n\n  public each",
        replace: "      this.lift(to);\n    }\n  }\n\n  public each",
      },
    ],
  },
  {
    name: "a called operation's gate missing ahead of its caller",
    model: "called-operation-gates",
    app: "d",
    finding: "gate write Order.total POST /api/orders/{id}/always",
    edits: [
      {
        file: "c/order.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "chief") throw new ForbiddenError("Forbidden: currentUser.role == \\"chief\\"");',
        replace: "",
        everywhere: true,
      },
    ],
  },
  {
    name: "an event that streams to every tenant",
    model: "workflow-create-gate",
    app: "d",
    finding: "tenancy stream Request GET /api/realtime/events",
    edits: [
      {
        file: "host/realtime.ts",
        find: "if (!TENANT_SCOPED_EVENT_TYPES.has(event.type))",
        replace: "if (true)",
      },
    ],
  },
  {
    name: "a file read past the row that names it",
    model: "uploaded-files",
    app: "d",
    finding: "tenancy read Doc GET /api/files/{key}",
    stoppedByTheDatabase: true,
    edits: [
      {
        file: "host/files.store.ts",
        find: "return !held && mintedFor(key, work, true)",
        replace: "return held || mintedFor(key, work, true)",
      },
    ],
  },
  {
    name: "a request key that answers another caller",
    model: "row-rules",
    app: "d",
    finding: "tenancy read Note POST /api/notes",
    edits: [
      {
        file: "host/idempotency.ts",
        find: "const scope = callerDigest(c);",
        replace: 'const scope = "";',
      },
    ],
  },
  {
    name: "the audit trail without its gate",
    model: "audit-history-guarded",
    app: "d",
    finding: "gate read Payslip GET /api/audit_entries/staff/{id}",
    edits: [
      {
        file: "staff/dispatch.ts",
        find: 'currentUser.isSystem || !currentUser.permissions.includes("ops.manage")',
        replace: "false",
        everywhere: true,
      },
    ],
  },
  {
    name: "a row of no tenant shown to a caller of no tenant",
    model: "tenant-compare",
    app: "d",
    finding: "tenancy read Deed GET /api/deeds",
    edits: [
      {
        file: "office/deed.repository.ts",
        find: "(currentUser.operatingTenant !== null) && ",
        replace: "",
        everywhere: true,
      },
    ],
  },
  {
    name: "parked deliveries without their tenant filter",
    model: "erase-closed-tenant",
    app: "d",
    // A delivery of no tenant, which the policies show to every caller.
    finding: "tenancy read DeadLetter GET /api/dead_letters/people",
    edits: [
      {
        file: "people/read-scopes.ts",
        find: "eq(schema.deadLettersOfPeople.tenant, whose(use).operatingTenant)",
        replace: "undefined",
      },
    ],
  },
  {
    name: "a tenant named by a text that is no id",
    model: "tenant-source",
    app: "d",
    finding: "tenancy read tenant GET /api/orgs/search",
    edits: [
      {
        file: "platform/auth/middleware.ts",
        find: "const requested = readUuid(header);",
        replace: "const requested: string | null = header;",
      },
    ],
  },
];
