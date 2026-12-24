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
   *  least one probe must fail with it.  Absent for a leak no probe sees. */
  readonly rule?: string;
  /** The finding the attack sweep must report.  Absent for a leak it does not
   *  see: a skipped invariant shows no value and breaks no gate, and
   *  `writeOff`'s field is open to every caller through the plain update. */
  readonly sweep?: string;
  /** Edits to the generated node project, relative to its root. */
  readonly edits: readonly {
    readonly file: string;
    readonly find: string;
    readonly replace: string;
    /** The edit changes every place that carries the text; without it the text
     *  must be there once, so the plant breaks the rule it names. */
    readonly everywhere?: true;
  }[];
}

export const PLANTED_LEAKS: readonly PlantedLeak[] = [
  {
    name: "dropped tenant filter",
    breaks: "Invoice's read scope loses its tenant floor",
    rule: "tenancy: Invoice tenantOwned under `tenant: user.tenantId`",
    sweep: "tenancy read Invoice GET /api/invoices",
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
        file: "billing/dispatch.ts",
        find: 'new InvoiceRepository(ambientWork(tx, deferredEvents));\n    if (!((!currentUser.isSystem) && (currentUser.role === "agent")))',
        replace: "new InvoiceRepository(ambientWork(tx, deferredEvents));\n    if (false)",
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
    sweep: "gate write Ticket DELETE /api/tickets/{id}",
    edits: [
      {
        file: "billing/dispatch.ts",
        find: 'await tickets.getById(cmd.id);\n    if (!(((!currentUser.isSystem) && (currentUser.role === "agent")) as boolean))',
        replace: "await tickets.getById(cmd.id);\n    if (false)",
      },
    ],
  },
  {
    name: "dropped mask",
    breaks: "Note.secret reaches a caller its mask refuses",
    rule: 'mask: Note.secret mask unless currentUser.role == "agent"',
    sweep: "mask read Note.secret GET /api/notes/{id}",
    edits: [
      {
        file: "billing/note.wire.ts",
        find: 'secret: currentUser !== null && (currentUser.role === "agent") ? note.secret : null',
        replace: "secret: note.secret",
      },
    ],
  },
  {
    name: "handler answers the raw aggregate",
    breaks: "NotesTitled's route answers Note.secret to a caller its mask refuses",
    sweep: "mask read Note.secret GET /api/notes/titled/{t}",
    edits: [
      {
        file: "billing-api/routes.ts",
        find: "wireList(r.map((e) => noteWire(e, viewer)))",
        replace: 'wireList(r.map((e) => noteWire(e, { role: "agent" } as never)))',
      },
    ],
  },
  {
    name: "workflow answers a masked field",
    breaks: "noteTitle answers Note.secret to a caller its mask refuses",
    sweep: "mask read Note.secret POST /api/workflows/note_title",
    edits: [
      {
        file: "host/workflows.ts",
        find: "workflowResult = n.title;",
        replace: "workflowResult = n.secret;",
      },
    ],
  },
];

/** The plants on the member model (`member-model.ts`): gates that read the
 *  caller's membership row, which only a seated member reaches. */
export const MEMBER_PLANTED_LEAKS: readonly PlantedLeak[] = [
  {
    name: "missing role gate on a member",
    breaks: "Member.rename no longer asks for the membership role",
    rule: 'requires: Member.rename requires currentUser.role == "admin"',
    edits: [
      {
        file: "people/dispatch.ts",
        find: 'if (!(((!currentUser.isSystem) && (currentUser.role === "admin")) as boolean)) throw new ForbiddenError("Forbidden: currentUser.role',
        replace: 'if (false) throw new ForbiddenError("Forbidden: currentUser.role',
      },
    ],
  },
  {
    name: "missing manage gate on a member",
    breaks: "a membership write no longer asks for the manage permission",
    // Named on the invite: the one member the gate can seat is the founder, whom
    // the founder rule already keeps this caller from changing.
    rule: "requires: Member create requires currentUser.isSystem || currentUser.permissions.contains(membersManage) && (currentUser.isSystem || currentUser.role == admin || (role != admin))",
    edits: [
      {
        file: "people/dispatch.ts",
        find: '((currentUser.isSystem === true) || (currentUser.permissions).includes("core.membersManage")) && ',
        replace: "(true) && ",
        everywhere: true,
      },
    ],
  },
];
