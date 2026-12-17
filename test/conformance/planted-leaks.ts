// The planted leaks the conformance gate must catch on the generated node
// backend: each is a small edit to the generated output that breaks one model
// rule, and names the rule the gate's failure must name.
//
// A plant is an output edit, not a compiler switch, so it proves the gate
// against a server exactly as a hand-written one would be wrong.  Each edit
// must apply (a plant whose text is not in the output fails the test, so a
// change to the emitter that moves the text cannot quietly turn a plant into
// a no-op).

export interface PlantedLeak {
  readonly name: string;
  /** What the leak breaks, as a reader of the plant list sees it. */
  readonly breaks: string;
  /** The rule statement every failing probe of this plant must carry; at
   *  least one probe must fail with it. */
  readonly rule: string;
  /** Edits to the generated node project, relative to its root. */
  readonly edits: readonly {
    readonly file: string;
    readonly find: string;
    readonly replace: string;
  }[];
}

export const PLANTED_LEAKS: readonly PlantedLeak[] = [
  {
    name: "dropped tenant filter",
    breaks: "Invoice's read scope loses its tenant floor",
    rule: "tenancy: Invoice tenantOwned under `tenancy by user.tenantId`",
    edits: [
      {
        file: "billing/read-scopes.ts",
        find: 'drops(use, "tenantOwned") ? undefined : eq(schema.invoices.tenantId, requireCurrentUser().operatingTenant)',
        replace: "undefined",
      },
    ],
  },
  {
    name: "missing requires",
    breaks: "Invoice.writeOff no longer checks its gate",
    rule: 'requires: Invoice.writeOff requires currentUser.role == "agent"',
    edits: [
      {
        file: "billing-api/invoice.routes.ts",
        find: 'if (!(currentUser.role === "agent")) throw new ForbiddenError',
        replace: "if (false) throw new ForbiddenError",
      },
    ],
  },
  {
    name: "skipped invariant",
    breaks: "Invoice.amountNotNegative is checked nowhere",
    rule: "invariant: Invoice.amountNotNegative (amountDue >= 0)",
    edits: [
      {
        file: "billing-api/invoice.routes.ts",
        find: "(data: any) => data.amountDue >= 0,",
        replace: "(data: any) => true,",
      },
      {
        file: "billing-api/invoice.routes.ts",
        find: "data.amountDue === undefined || (data.amountDue >= 0)",
        replace: "true",
      },
      {
        file: "billing/invoice.ts",
        find: "if (!(this._amountDue >= 0)) throw",
        replace: "if (false) throw",
      },
    ],
  },
  {
    name: "missing gate on delete",
    breaks:
      "Ticket's destroy no longer checks its gate (a delete passes the row's read gate, then its own gate)",
    rule: 'requires: Ticket destroy requires currentUser.role == "agent"',
    edits: [
      {
        file: "billing-api/ticket.routes.ts",
        find: 'if (!(currentUser.role === "agent")) throw new ForbiddenError',
        replace: "if (false) throw new ForbiddenError",
      },
    ],
  },
  {
    name: "dropped mask",
    breaks: "Note.secret reaches a caller its mask refuses",
    rule: 'mask: Note.secret mask unless currentUser.role == "agent"',
    edits: [
      {
        file: "billing/note.repository.ts",
        find: "wire.secret = null;",
        replace: "",
      },
    ],
  },
];
