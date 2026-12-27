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

/** Reads the census cannot LOCATE yet, so it checks nothing about them.  An
 *  event stream is read from its context's event log, whose name no aggregate
 *  matches (#7980); the fixture's `test e2e` drives the tenant scope of these
 *  reads.  Ratchets both ways, like the findings above. */
const EVENT_STREAM_READS: readonly string[] = [
  "Order.all",
  "Order.findFirstByCodeIgnoringTenantOwned",
  "Order.findAllByByCode",
  "Order.findAllByByCodeIgnoringTenantOwned",
  "Order.<byId>",
];
const NO_TENANT_STREAM_READS: readonly string[] = [
  "Entry.all",
  "Entry.findAllByAnyEntryIgnoringAll",
  "Entry.<byId>",
  "Secret.all",
  "Secret.<byId>",
];
export const UNLOCATED_READ_PINS: Readonly<Record<string, readonly string[]>> = {
  "corpus/absent-claim-stream × node": ["Entry.all", "Entry.<byId>"],
  "corpus/es-tenant-bypass × node": EVENT_STREAM_READS,
  "corpus/es-tenant-bypass × java": EVENT_STREAM_READS,
  "corpus/es-tenant-bypass × python": EVENT_STREAM_READS,
  "corpus/es-tenant-bypass × elixir": EVENT_STREAM_READS,
  "corpus/row-rules-without-tenant-stream × node": NO_TENANT_STREAM_READS,
  "corpus/row-rules-without-tenant-stream × mikroorm": NO_TENANT_STREAM_READS,
  "corpus/row-rules-ignoring-stream × node": [
    "Entry.all",
    "Entry.findAllByAnyEntryIgnoringTenantOwned",
    "Entry.<byId>",
    "Secret.all",
    "Secret.<byId>",
  ],
};

/** Reads the model declares and node emits, but nothing in the app calls: a
 *  retrieval no handler names, and one its handler serves through the paged twin.
 *  No request reaches them, so they prove nothing about one.  Ratchets both ways. */
export const UNCALLED_READ_PINS: Readonly<Record<string, readonly string[]>> = {
  "corpus/principal-read-filter": ["WorkOrder.MyOpenWork"],
  "corpus/principal-read-routes": ["Job.OpenMine"],
};
