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
  /** It drops a tenant filter, or writes a row for another tenant: with `rowSecurity: on`
   *  the database stops it. */
  readonly stoppedByTheDatabase?: true;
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
    stoppedByTheDatabase: true,
    breaks: "Invoice's read scope loses its tenant floor",
    rule: "tenancy: Invoice tenantOwned under `tenant: user.tenantId`",
    sweep: "tenancy read Invoice GET /api/invoices",
    edits: [
      {
        file: "billing/read-scopes.ts",
        find: 'drops(use, "tenantOwned") ? undefined : eq(schema.invoices.tenant, whose(use).operatingTenant)',
        replace: "undefined",
      },
    ],
  },
  {
    name: "tenant taken from the body",
    stoppedByTheDatabase: true,
    breaks: "an Invoice create stores the tenant its body names",
    rule: "tenancy: Invoice tenantOwned under `tenant: user.tenantId`: the tenant is stamped from the principal, never the body",
    edits: [
      {
        file: "billing-api/invoice.schemas.ts",
        find: "export const CreateInvoiceRequest = z.object({",
        replace: "export const CreateInvoiceRequest = z.object({ tenant: z.string().optional(),",
      },
      {
        file: "billing-api/routes.ts",
        find: "const cmd = { number: requestBody.number, amountDue: requestBody.amountDue };",
        replace: "const cmd = requestBody;",
      },
      {
        file: "billing/dispatch.ts",
        find: "newInvoice(work, { number: cmd.number, amountDue: cmd.amountDue })",
        replace: "newInvoice(work, cmd)",
      },
      {
        file: "billing/invoice.ts",
        find: "tenant: (null as unknown as Ids.OrganizationId),",
        replace: "tenant: (input as { tenant?: string }).tenant as Ids.OrganizationId,",
      },
      {
        file: "platform/audit-stamp.ts",
        find: "tenant: currentUser.operatingTenant }",
        replace: "tenant: row.tenant || currentUser.operatingTenant }",
        everywhere: true,
      },
    ],
  },
  {
    name: "missing requires",
    breaks: "Invoice.writeOff no longer checks its gate",
    rule: 'requires: Invoice.writeOff requires currentUser.role == "agent"',
    edits: [
      {
        file: "billing/invoice.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "agent")',
        replace: "if (false)",
        everywhere: true,
      },
    ],
  },
  {
    name: "skipped invariant",
    breaks: "Invoice.amountNotNegative is checked nowhere",
    rule: "invariant: Invoice.amountNotNegative (amountDue >= 0)",
    edits: [
      {
        file: "billing-api/invoice.schemas.ts",
        find: "(data: any) => data.amountDue >= 0,",
        replace: "(data: any) => true,",
      },
      {
        file: "billing-api/invoice.schemas.ts",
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
        file: "billing/ticket.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "agent")',
        replace: "if (false)",
        everywhere: true,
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
        file: "billing/dispatch.ts",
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
        file: "billing/note-title.workflow.ts",
        find: "workflowResult = n.title;",
        replace: "workflowResult = n.secret;",
      },
    ],
  },
  {
    name: "unverified token",
    breaks: "sign-in reads a token's claims without checking its signature, issuer or expiry",
    rule: "authn: d is `auth: required`; GET /api/parties/{id} answers no caller without a valid token",
    edits: [
      {
        file: "platform/auth/oidc.ts",
        find: "await jwtVerify(token, await getJwks(), VERIFY_OPTIONS)",
        replace:
          '{ payload: JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) }',
      },
    ],
  },
  {
    name: "reference to another tenant's row",
    stoppedByTheDatabase: true,
    breaks: "a Payment may name an Invoice of another tenant",
    rule: "reference: Payment.invoice admits only the caller's Invoice rows (tenantOwned)",
    sweep: "reference write Payment.invoice POST /api/payments",
    edits: [
      {
        file: "billing/payment.repository.ts",
        find: "and(inArray(schema.invoices.id, fresh), invoiceScope({ by: this.#work.caller }))",
        replace: "inArray(schema.invoices.id, fresh)",
      },
    ],
  },
  {
    name: "ignored If-Match",
    breaks: "a write to an Invoice with a stale If-Match goes through",
    rule: "concurrency: Invoice — a write honours If-Match",
    edits: [
      {
        file: "billing/dispatch.ts",
        find: "parseIfMatch(concurrency.ifMatch, invoice.rowVersion)",
        replace: "invoice.rowVersion",
        everywhere: true,
      },
    ],
  },
  {
    name: "field lost in an update",
    breaks: "an Invoice update that leaves amountDue out sets it to zero",
    rule: "merge-patch: Invoice's update keeps a field the body leaves out",
    edits: [
      {
        file: "billing/invoice.gates.ts",
        find: "amountDue = writable(invoice).amountDue",
        replace: "amountDue = 0",
      },
    ],
  },
  {
    name: "another type of the table in a list",
    breaks: "the Person read scope no longer asks for the row's type, so its list answers a Firm",
    sweep: "gate read Firm GET /api/persons",
    edits: [
      {
        file: "billing/read-scopes.ts",
        find: 'return and(\n    eq(schema.parties.kind, "Person"),',
        replace: "return and(",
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
        file: "people/member.gates.ts",
        find: 'if (work.caller.user.isSystem || work.caller.user.role !== "admin")',
        replace: "if (false)",
        everywhere: true,
      },
    ],
  },
  {
    name: "missing manage gate on a member",
    breaks: "a membership write no longer asks for the manage permission",
    // Named on the invite: the one member the gate can seat is the founder, whom
    // the founder rule already keeps this caller from changing.
    rule: "requires: Member create requires currentUser.isSystem or currentUser.permissions.contains(membersManage) and (currentUser.isSystem or currentUser.role == admin or (role != admin))",
    edits: [
      {
        file: "people/member.gates.ts",
        find: '(work.caller.user.isSystem === true || work.caller.user.permissions.includes("core.membersManage")) && ',
        replace: "(true) && ",
        everywhere: true,
      },
    ],
  },
];
