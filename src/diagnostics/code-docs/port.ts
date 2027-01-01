// The `port` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `port` message family owns (`../messages/port.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

const PORTS = "../target-language.md#10-integration-hand-written-code-ports-resources";

export const anchors: Readonly<Record<string, string>> = {
  "loom.adapter-port-not-hosted": PORTS,
  "loom.adapter-setting-type": PORTS,
  "loom.adapter-use-not-rest": PORTS,
  "loom.port-ambiguous": PORTS,
  "loom.port-call-placement": PORTS,
  "loom.waiting-call-in-lambda": "05-expressions.md#lambdas",
  "loom.port-op-kind": PORTS,
  "loom.port-type-not-allowed": PORTS,
  "loom.port-unbound": PORTS,
};
