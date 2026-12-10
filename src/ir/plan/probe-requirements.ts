// Probe → requirement: which user requirements a conformance probe speaks for.
//
// A probe targets one entry, so it targets one code element — an aggregate
// operation, an aggregate, or a context.  A requirement is covered by that
// element when one of its solutions `entitles` the element or an ancestor of
// it (the aggregate, then the context).  Both `ddd conform` and `ddd verify`
// read this one function.

import type { LoomModel } from "../types/model.js";

/** The code element a probe attacks, from the entry's owner. */
export interface ProbeSubject {
  readonly context?: string;
  readonly aggregate?: string;
  readonly operation?: string;
}

/** The element and its ancestors, nearest first, each as dotted segments. */
function chain(s: ProbeSubject): string[][] {
  const out: string[][] = [];
  if (s.context && s.aggregate && s.operation) out.push([s.context, s.aggregate, s.operation]);
  else if (s.aggregate && s.operation) out.push([s.aggregate, s.operation]);
  if (s.aggregate) out.push(s.context ? [s.context, s.aggregate] : [s.aggregate]);
  if (s.context) out.push([s.context]);
  return out;
}

const endsWith = (long: readonly string[], short: readonly string[]): boolean =>
  short.length <= long.length &&
  short.every((seg, i) => seg === long[long.length - short.length + i]);

/** An entitled name is written as the author spelled it (`Invoice.writeOff`,
 *  `Billing.Invoice.writeOff`, `Core.Billing.Invoice`): it names the element
 *  when one spelling is a trailing run of the other. */
function names(entitled: string, element: readonly string[]): boolean {
  const segs = entitled.split(".");
  return endsWith(segs, element) || endsWith(element, segs);
}

/** Requirement ids whose solution entitles the subject or an ancestor, sorted. */
export function requirementsForProbe(loom: LoomModel, subject: ProbeSubject): string[] {
  const elements = chain(subject);
  const ids = new Set<string>();
  for (const sol of loom.solutions) {
    if (sol.entitles.some((e) => elements.some((el) => names(e.qualifiedName, el)))) {
      ids.add(sol.forRequirement);
    }
  }
  return [...ids].sort();
}
