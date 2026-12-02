// The model fingerprint: which model a generated deployable was generated
// from, baked in at generation and served by its `/info` route.
//
// It is the SHA-256 of the lowered system, serialized with sorted keys and
// without source positions (`span`, `origin`), so reformatting the `.ddd`, or
// moving it on disk, keeps the fingerprint, and any change to what the model
// says changes it.  Pure: the same system always gives the same fingerprint.

import { sha256 } from "../../util/sha256.js";
import type { SystemIR } from "../types/loom-ir.js";

/** Keys that locate a node in its source rather than say anything about it. */
const POSITION_KEYS = new Set(["span", "origin"]);

/** `value` as JSON with sorted object keys, without position keys or
 *  `undefined` members.  A reference back to an enclosing object is written
 *  as `"[cycle]"`. */
function canonicalJson(value: unknown, enclosing: Set<object> = new Set()): string {
  if (value === null || typeof value !== "object") {
    return value === undefined || typeof value === "function" ? "null" : JSON.stringify(value);
  }
  if (enclosing.has(value)) return JSON.stringify("[cycle]");
  enclosing.add(value);
  let out: string;
  if (Array.isArray(value)) {
    out = `[${value.map((v) => canonicalJson(v, enclosing)).join(",")}]`;
  } else if (value instanceof Map || value instanceof Set) {
    out = canonicalJson([...value], enclosing);
  } else {
    const members = Object.keys(value)
      .filter((k) => !POSITION_KEYS.has(k))
      .sort()
      .flatMap((k) => {
        const v = (value as Record<string, unknown>)[k];
        if (v === undefined || typeof v === "function") return [];
        return [`${JSON.stringify(k)}:${canonicalJson(v, enclosing)}`];
      });
    out = `{${members.join(",")}}`;
  }
  enclosing.delete(value);
  return out;
}

/** The fingerprint of `sys`: lower-case hex SHA-256. */
export function modelFingerprint(sys: SystemIR): string {
  const digest = sha256(new TextEncoder().encode(canonicalJson(sys)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}
