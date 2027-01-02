// Pinned findings for the EMITTED-SOURCE authorization census
// (`authz-emitted-census-gate.ts`, M-T9.41).
//
// Every entry is a defect the census FOUND in emitted code and this packet —
// test-only by charter (wave C3) — handed off rather than fixed.  The register
// RATCHETS both ways, like `authz-gate-census-pins.ts`: a new finding fails
// until it is fixed or pinned here, and a pin whose finding no longer
// reproduces fails as STALE, so the fix deletes its pin in the same change.
//
// Keys are `<case> <variant>` → `{ <finding key>: <reason> }`, the finding key
// exactly as the census prints it (`findingKey` in `authz-emitted-census.ts`),
// so a failure message can be pasted here verbatim.

/** Reason classes — one per distinct defect, shared by every cell it shows up in.
 *  A sweep-G finding (an IR gate with no emitted guard) is keyed `gate:<surface>`. */
export const R = {} as const;

export const EMITTED_FINDING_PINS: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

/** How many pins each reason carries — recomputed from the pins by the gate and
 *  compared both ways (a prose tally is a cache with no invalidation). */
export const PIN_CLASS_CENSUS: Readonly<Record<string, number>> = {};

/** Reads the census cannot LOCATE, so it checks nothing about them.  A frozen
 *  backend reads an event stream from its context's event log, whose name no
 *  aggregate matches; its output is locked, and the fixture's `test e2e` drives the
 *  tenant scope of these reads.  Ratchets both ways, like the findings above. */
const EVENT_STREAM_READS: readonly string[] = [
  "Order.all",
  "Order.findFirstByCodeIgnoringTenantOwned",
  "Order.findAllByByCode",
  "Order.findAllByByCodeIgnoringTenantOwned",
  "Order.<byId>",
];
export const UNLOCATED_READ_PINS: Readonly<Record<string, readonly string[]>> = {
  "corpus/es-tenant-bypass × java": EVENT_STREAM_READS,
  "corpus/es-tenant-bypass × python": EVENT_STREAM_READS,
  "corpus/es-tenant-bypass × elixir": EVENT_STREAM_READS,
};

/** Reads the model declares and node emits, but nothing in the app calls: a
 *  retrieval no handler names, and one its handler serves through the paged twin.
 *  So is the plain read of a list with filters, whose handler reads through them.
 *  No request reaches them, so they prove nothing about one.  Ratchets both ways. */
export const UNCALLED_READ_PINS: Readonly<Record<string, readonly string[]>> = {
  "corpus/list-filters": ["Org.all", "Person.all", "Task.all", "Sheet.all"],
  "corpus/principal-read-filter": ["WorkOrder.MyOpenWork"],
  "corpus/principal-read-routes": ["Job.OpenMine"],
};

/** Every gate that is constant true in the IR, by case: `<surface>: <403 detail>`.  Node
 *  writes nothing for one, so this list is where a gate that stopped asking anything is
 *  seen.  Ratchets both ways. */
export const OPEN_GATES: Readonly<Record<string, readonly string[]>> = {
  "corpus/anonymous-listener": [
    "create Request: Forbidden: true",
    "find Entry.all: Forbidden: find all",
    "find Request.all: Forbidden: find all",
    "handler CreateRequest: Forbidden: true",
    "handler GetEntryById: Forbidden: find byId",
    "handler GetRequestById: Forbidden: find byId",
    "handler ListEntries: Forbidden: find all",
    "handler ListRequests: Forbidden: find all",
  ],
  "corpus/anonymous-listener-tenancy": [
    "create Request: Forbidden: true",
    "find Entry.all: Forbidden: find all",
    "find Request.all: Forbidden: find all",
    "handler CreateRequest: Forbidden: true",
    "handler GetEntryById: Forbidden: find byId",
    "handler GetRequestById: Forbidden: find byId",
    "handler ListEntries: Forbidden: find all",
    "handler ListRequests: Forbidden: find all",
  ],
  "corpus/anonymous-reference": [
    "create Request: Forbidden: true",
    "handler CreateRequest: Forbidden: true",
  ],
  "corpus/anonymous-routes": [
    "find Notice.all: Forbidden: find all",
    "handler GetNoticeById: Forbidden: find byId",
    "handler ListNotices: Forbidden: find all",
  ],
  "corpus/audit-history": [
    "find AuditEntry.all: Forbidden: find all",
    "handler GetInvoiceHistory: Forbidden: find history",
    "handler GetMemoHistory: Forbidden: find history",
    "handler GetOrderHistory: Forbidden: find history",
    "handler GetOrderingAuditEntryById: Forbidden: find byId",
    "handler ListOrderingAuditEntries: Forbidden: find all",
    "handler MemoChangeCount: Forbidden: find history",
    "handler OrderChangeCount: Forbidden: find history",
    "history Invoice: Forbidden: find history",
    "history Memo: Forbidden: find history",
    "history Order: Forbidden: find history",
  ],
  "corpus/audited": [
    "find AuditEntry.all: Forbidden: find all",
    "handler GetOrderHistory: Forbidden: find history",
    "handler GetOrderingAuditEntryById: Forbidden: find byId",
    "handler GetShipmentHistory: Forbidden: find history",
    "handler ListOrderingAuditEntries: Forbidden: find all",
    "history Order: Forbidden: find history",
    "history Shipment: Forbidden: find history",
  ],
  "corpus/namesake-event-tenancy": [
    "create Post: Forbidden: true",
    "find Post.all: Forbidden: find all",
    "handler CreatePost: Forbidden: true",
    "handler GetPostById: Forbidden: find byId",
    "handler ListPosts: Forbidden: find all",
    "handler PublishPost: Forbidden: true",
    "operation Post.publish: Forbidden: true",
  ],
  "corpus/refusal-in-service-block": ["workflow relaying.create: Forbidden: true"],
  "corpus/service-principal-anonymous": [
    "create Note: Forbidden: true",
    "create Tag: Forbidden: true",
    "find Note.all: Forbidden: find all",
    "find Tag.all: Forbidden: find all",
    "handler ConfirmPublic: Forbidden: true",
    "handler CreateNote: Forbidden: true",
    "handler CreateTag: Forbidden: true",
    "handler GetNoteById: Forbidden: find byId",
    "handler GetTagById: Forbidden: find byId",
    "handler ListNotes: Forbidden: find all",
    "handler ListTags: Forbidden: find all",
    "handler NoteAny: Forbidden: true",
    "handler PlaceBooking: Forbidden: true",
    "handler TagAny: Forbidden: true",
  ],
  "corpus/service-principal-gates": [
    "create Stay: Forbidden: true",
    "find Stay.all: Forbidden: find all",
    "handler CancelPublic: Forbidden: true",
    "handler ConfirmPublic: Forbidden: true",
    "handler CreateStay: Forbidden: true",
    "handler Drop: Forbidden: true",
    "handler GetStayById: Forbidden: find byId",
    "handler HoldAsAuditor: Forbidden: true",
    "handler HoldAsBooker: Forbidden: true",
    "handler ListStays: Forbidden: find all",
    "handler Loaded: Forbidden: true",
    "handler MoveStay: Forbidden: true",
    "handler PlaceBooking: Forbidden: true",
    "handler SpendPublic: Forbidden: true",
    "handler SwapAsAuditor: Forbidden: read Stay requires true",
    "handler SwapAsAuditor: Forbidden: true",
    "handler VoidPublic: Forbidden: true",
    "operation Stay.move: Forbidden: true",
  ],
  "corpus/value-object-secret": [
    "find AuditEntry.all: Forbidden: find all",
    "handler GetAccountHistory: Forbidden: find history",
    "handler GetWorkAuditEntryById: Forbidden: find byId",
    "handler ListWorkAuditEntries: Forbidden: find all",
    "history Account: Forbidden: find history",
  ],
  "corpus/workflow-expected-failure": [
    "find AuditEntry.all: Forbidden: find all",
    "handler GetLedgerAuditEntryById: Forbidden: find byId",
    "handler GetWalletHistory: Forbidden: find history",
    "handler ListLedgerAuditEntries: Forbidden: find all",
    "history Wallet: Forbidden: find history",
  ],
  "corpus/workflow-save-once-effects": [
    "find AuditEntry.all: Forbidden: find all",
    "handler GetCounterHistory: Forbidden: find history",
    "handler GetShopAuditEntryById: Forbidden: find byId",
    "handler ListShopAuditEntries: Forbidden: find all",
    "history Counter: Forbidden: find history",
  ],
};
