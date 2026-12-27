// The node behavioral leg runs as N CI shards (`LOOM_BH_SHARD=i/N`, set by the
// matrix in .github/workflows/behavioral-e2e.yml).  Each shard is its own
// runner, so no process state (the mock OIDC issuer's env, the wire gate, the
// mail inbox) is shared between slices.
//
// The split is round-robin over the NAME-SORTED case list: deterministic from
// the case list alone, so every shard computes the same partition without
// talking to the others, and the slow cases (the `reactor-*` group sorts
// together) land on consecutive shards instead of one.
//
// Pure and dependency-free: the fast suite imports it (shard.test.ts).

/** Parse `i/N` (0-based i < N).  Absent ⇒ the whole list as one shard.
 *  `variable` names the environment variable in the error. */
export function parseShard(spec, variable = "LOOM_BH_SHARD") {
  if (spec == null || spec === "") return { index: 0, count: 1 };
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  const index = m ? Number(m[1]) : Number.NaN;
  const count = m ? Number(m[2]) : Number.NaN;
  if (!m || count < 1 || index >= count) {
    throw new Error(`${variable} must be "i/N" with 0 <= i < N, got ${JSON.stringify(spec)}`);
  }
  return { index, count };
}

/** The shard (0-based) that owns `name` among `names`.  A name not in the
 *  list belongs to shard 0, so a run-level ratchet over a case that no longer
 *  runs anywhere is still judged exactly once. */
export function shardOf(name, names, count) {
  const sorted = [...new Set(names)].sort();
  const k = sorted.indexOf(name);
  return k < 0 ? 0 : k % count;
}

/** The run-level checks boot their own systems and are no cases, so they are dealt
 *  out apart: the function answers whether this shard runs the check it is asked
 *  about, and the answer goes by the order of asking.  Every shard asks about every
 *  check in one order, so each check has exactly one owner.  Dealing starts at the
 *  last shard. */
export function checkDealer({ index, count }) {
  let asked = 0;
  return () => count - 1 - (asked++ % count) === index;
}

/** Split `cases` (objects with a unique `name`) into `count` slices.  Throws
 *  when a name repeats, since a repeated name could not be owned by one shard. */
export function partition(cases, count) {
  const names = cases.map((c) => c.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new Error(`behavioral case name ${dup} appears twice`);
  const sorted = [...cases].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const slices = Array.from({ length: count }, () => []);
  sorted.forEach((c, k) => slices[k % count].push(c));
  return slices;
}

/** Proof that `slices` covers `cases` exactly once: every case in one slice,
 *  no slice holding a case twice or one that is not in the list.  Returns the
 *  problems found (empty ⇒ a sound split). */
export function coverageProblems(cases, slices) {
  const want = new Set(cases.map((c) => c.name));
  const seen = new Map();
  const problems = [];
  slices.forEach((slice, i) => {
    for (const c of slice) {
      if (!want.has(c.name)) problems.push(`shard ${i} runs ${c.name}, which is not in the case list`);
      if (seen.has(c.name)) problems.push(`${c.name} runs on shard ${seen.get(c.name)} and shard ${i}`);
      seen.set(c.name, i);
    }
  });
  for (const n of want) if (!seen.has(n)) problems.push(`${n} runs on no shard`);
  return problems;
}
