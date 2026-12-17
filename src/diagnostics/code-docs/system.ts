// The `system` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `system` message family owns (`../messages/system.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.api-call-unmatched": "../page-metamodel.md#calling-an-api-operation",
  "loom.api-use-not-a-call": "../page-metamodel.md#calling-an-api-operation",
  "loom.api-call-unknown-operation": "../page-metamodel.md#calling-an-api-operation",
  "loom.api-call-argument": "../page-metamodel.md#calling-an-api-operation",
  "loom.api-call-unrouted-probe": "../page-metamodel.md#calling-an-api-operation",
  "loom.api-call-unserved": "../page-metamodel.md#calling-an-api-operation",
  "loom.anonymous-route-tenant-data": "17-auth.md#anonymous-routes--requires-true",
  "loom.api-call-principal-unsupported": "../auth.md#calling-an-api-that-requires-auth",
  "loom.capability-shadowed-by-macro": "22-macros.md#macros-vs-capabilities",
  "loom.cache-read-uncached": "../resources.md#the-by-id-read-cache--kind-cache",
  "loom.cache-writer-not-evicting": "../resources.md#the-by-id-read-cache--kind-cache",
  "loom.cache-in-memory-shared": "../resources.md#the-by-id-read-cache--kind-cache",
  // --- src/language/ddd-validator.ts (M-T9.56 drain) ----------------------
  "loom.api-status-command-code":
    "09-payloads-and-unions.md#error--httpstatus--exception-less-problemdetails",
  "loom.api-status-unknown":
    "09-payloads-and-unions.md#error--httpstatus--exception-less-problemdetails",
  "loom.api-from-removed": "14-apis-storage-resources-channels.md#api",

  // --- src/language/validators/structural.ts (M-T9.56 drain) --------------
  "loom.hosted-type-name-collision": "03-domain-modeling.md#aggregate",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.resource-verb-invalid": "13-workflows.md#resource-consumption",
  "loom.resource-read-gate-placement": "13-workflows.md#resource-consumption",
  "loom.queue-stats-name-reserved": "13-workflows.md#resource-consumption",

  // --- src/language/validators/deployable.ts (M-T9.56 drain) ---------------
  "loom.targets-misplaced": "02-systems-and-topology.md#frontend-platforms--targets",
  "loom.platform-unknown": "02-systems-and-topology.md#deployable",
  "loom.platform-version-unknown": "02-systems-and-topology.md#backend-platforms",

  // --- the gateway platform's `gathers:` clause -----------------------------
  "loom.gateway-gathers-misplaced": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-gathers-missing": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-clause-invalid": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-path-invalid": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-path-duplicate": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-part-duplicate": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-apps-misplaced": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-app-not-gathered": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-app-duplicate": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-part-not-web": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-targets-mixed": "02-systems-and-topology.md#gateway-platform--gathers",
  "loom.gateway-part-shared": "02-systems-and-topology.md#gateway-platform--gathers",

  // --- src/language/validators/datasource.ts (M-T9.56 drain) --------------
  "loom.storage-type-unknown": "14-apis-storage-resources-channels.md#storage",
  "loom.resource-layout-on-event-sourced":
    "14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing",
  "loom.resource-layout-unknown-aggregate":
    "14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing",
  "loom.resource-layout-not-state":
    "14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing",
  "loom.resource-layout-duplicate":
    "14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing",
  "loom.resource-kind-storage-mismatch":
    "14-apis-storage-resources-channels.md#the-kind--storage-matrix",
  "loom.resource-knob-kind-mismatch":
    "14-apis-storage-resources-channels.md#the-knobs-and-their-guards",
  "loom.resource-knob-storage-mismatch":
    "14-apis-storage-resources-channels.md#the-knobs-and-their-guards",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.datasource-context-unlisted": "14-apis-storage-resources-channels.md#resource",
  "loom.datasource-duplicate": "14-apis-storage-resources-channels.md#resource",
  "loom.datasource-multiple-storages": "14-apis-storage-resources-channels.md#resource",
  "loom.datasource-several-databases-unsupported": "14-apis-storage-resources-channels.md#resource",
  "loom.deployable-shares-context": "02-systems-and-topology.md#deployable",
  "loom.serves-on-frontend":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.serves-required": "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.serves-none-with-apis":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.serves-unknown-api":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.serves-duplicate-api":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.api-unserved": "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.route-send-record":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-send-placeholder":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-send-binding":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-send-handler":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.api-no-surface": "14-apis-storage-resources-channels.md#api",
  "loom.serves-context-unhosted":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.serves-route-duplicate":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
};
