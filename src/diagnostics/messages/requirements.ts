// The `loom.requirement-…` diagnostics: the traceability graph's requirements.

/** The code first-segments this family owns. */
export const segments = ["requirement"] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/traceability.ts  (M-T9.56 drain)
  // The `requirement { … }` property block: an unknown key, a repeated key,
  // the four per-value shape rules, the two required keys and the parent-chain
  // cycle.  The menus are DERIVED from the same sets the checks test against.
  "loom.requirement-property-unknown": (p: { name: unknown; known: unknown }) =>
    `Unknown requirement property '${p.name}'; expected one of ${p.known}.`,
  "loom.requirement-property-duplicate": (p: { name: unknown }) =>
    `Duplicate requirement property '${p.name}'.`,
  "loom.requirement-type-invalid": (p: { known: unknown }) =>
    `requirement type must be one of ${p.known}.`,
  "loom.requirement-status-invalid": (p: { known: unknown }) =>
    `requirement status must be one of ${p.known}.`,
  "loom.requirement-title-not-string": "requirement title must be a string literal.",
  "loom.requirement-priority-not-int": "requirement priority must be an integer.",
  // One code, two slugs — `type` and `title` are the two required properties,
  // and "you left out a required property" is one rule.
  "loom.requirement-property-missing#type": (p: { name: unknown }) =>
    `requirement '${p.name}' is missing the required 'type' property.`,
  "loom.requirement-property-missing#title": (p: { name: unknown }) =>
    `requirement '${p.name}' is missing the required 'title' property.`,
  "loom.requirement-parent-cycle": (p: { name: unknown }) =>
    `requirement '${p.name}' has a cyclic parent chain.`,
  "loom.requirement-value-invalid#text": (p: { name: unknown }) =>
    `requirement ${p.name} must be a string literal.`,
  "loom.requirement-value-invalid#source":
    'requirement source must be a string or a list of strings, e.g. source: ["https://tracker.example/T-112", "workshop 2026-11-03"].',
  "loom.requirement-value-invalid#tags":
    "requirement tags must be a list of names or strings, e.g. tags: [auth, mvp].",
  "loom.requirement-target-ambiguous": (p: { name: unknown; count: unknown }) =>
    `'${p.name}' names ${p.count} declarations; rename one so the reference names exactly one.`,
};
