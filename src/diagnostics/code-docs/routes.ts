// The `routes` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `routes` message family owns (`../messages/routes.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.route-path-invalid": "14-apis-storage-resources-channels.md#api",
  "loom.route-get-command": "14-apis-storage-resources-channels.md#api",
  "loom.route-operation-duplicate":
    "14-apis-storage-resources-channels.md#serves-and-the-openapi-document",
  "loom.route-path-reserved": "14-apis-storage-resources-channels.md#reserved-route-addresses",
  "loom.route-tenant-param-reserved": "15-ui-pages-structure.md#the-tenant-switcher",
  "loom.route-send-record":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-handler-mismatch":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-send-placeholder":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-send-binding":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-send-handler":
    "14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record",
  "loom.route-param-undecodable":
    "14-apis-storage-resources-channels.md#route--the-explicit-transport-binding",
  "loom.route-reply": "14-apis-storage-resources-channels.md#reply--the-wire-form-of-the-answer",
};
