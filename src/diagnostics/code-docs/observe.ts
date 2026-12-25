// The `observe` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `observe` message family owns (`../messages/observe.ts`).

const OBSERVE = "11-capabilities-filters-stamps.md#observe--a-post-write-observer";
const OBSERVE_READS =
  "11-capabilities-filters-stamps.md#observe-onread--ondisclose--what-an-answer-serves";

export const anchors: Readonly<Record<string, string>> = {
  "loom.observe-body-statement": OBSERVE,
  "loom.observe-body-effect": OBSERVE,
  "loom.observe-event-log": OBSERVE,
  "loom.observe-frozen-public-only": OBSERVE,
  "loom.observe-gate-unsatisfiable": OBSERVE,
  "loom.observe-persisted-on-create": OBSERVE,
  "loom.observe-persistence-unsupported": OBSERVE,
  "loom.observe-mixed-join-points": OBSERVE_READS,
  "loom.observe-tags-misplaced": OBSERVE_READS,
  "loom.observe-read-body": OBSERVE_READS,
  "loom.disclosure-subject-field": OBSERVE_READS,
  "loom.disclosure-unnamed": OBSERVE_READS,
  "loom.disclosure-dead-letter-unsupported": OBSERVE_READS,
};
