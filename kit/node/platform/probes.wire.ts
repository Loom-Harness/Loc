// What the host's own routes answer: the probes, the version report, the served
// OpenAPI document and the test hooks.  They carry no row, so nothing is masked.
import { wire } from "./wire";

export function statusWire<const S extends "ok" | "ready" | "reset" | "advanced">(status: S) {
  return wire({ status });
}

/** A reset answers how many tables it emptied. */
export function resetWire(tables: number) {
  return wire({ status: "reset", tables });
}

/** `settle`: whether the outbox drained, and the deliveries that parked. */
export function settledWire(
  settled: boolean,
  parked: readonly { type: string; destination: string | null; error: string | null }[],
) {
  return wire({ settled, parked });
}

export function versionWire(
  build: string | null,
  schema: { deployable: string | null; contexts: Record<string, string | null> },
  toolchain: string,
  language: number,
) {
  return wire({ build, schema, toolchain, language });
}

export function openApiWire<D extends { openapi: string }>(document: D) {
  return wire(document);
}
