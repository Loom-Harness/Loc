// The multi-backend harness's pure half: which backends the harness boots, and
// the `.ddd` each one boots from.
//
// A context belongs to exactly one backend deployable, and every deployable
// owns its database, so backends never share a store.  The harness instead
// boots THE SAME MODEL once per backend: a corpus fixture spells ONE deployable,
// `platform: __PLATFORM__`, and `variantFor` re-targets that deployable at one
// member's platform clause and changes nothing else.  Each variant is its own
// stack (its own compose project, database and redis); the booted half drives
// the same request script against each and holds every member's wire to one
// golden.
//
// No `node:` import and no docker here: the fast suite pins this file
// (`test/multi-backend/topology.test.ts`) without booting anything.

/** Every backend the harness can boot, in golden order — the first member
 *  booted is the reference the others' wire is held to.  `clause` is the
 *  deployable's `platform:` clause.  The two persistence adapters are members
 *  like any other: a member the generator refuses is a known-failure row in the
 *  fixture's sidecar, never a silent omission. */
export const MEMBERS = [
  { key: "node", clause: "node" },
  { key: "python", clause: "python" },
  { key: "java", clause: "java" },
  { key: "dotnet", clause: "dotnet" },
  { key: "elixir", clause: "elixir" },
  { key: "mikroorm", clause: "node { persistence: mikroorm }" },
  { key: "dapper", clause: "dotnet { persistence: dapper }" },
];

export const MEMBER_KEYS = MEMBERS.map((m) => m.key);

/** The harness's three checks; with the member keys, the names a sidecar's
 *  `multiBackend.xfail` row may carry.
 *  * `wire`     — the member's observed wire equals the golden.
 *  * `database` — the member's own database holds the schema facts (the
 *                 null-consistency CHECK, the optional value object's absence).
 *  * `cache`    — the member's own by-id cache (hit after the row changed,
 *                 etag replay, the six unreadable entry shapes). */
export const CHECKS = ["wire", "database", "cache"];

/** The compose project a member's stack boots under. */
export const projectOf = (key) => `loommultibackend-${key}`;

const member = (key) => {
  const m = MEMBERS.find((x) => x.key === key);
  if (!m) throw new Error(`multi-backend: unknown member ${JSON.stringify(key)}`);
  return m;
};

/** The name of the fixture's one `platform: __PLATFORM__` deployable. */
export function platformDeployable(source) {
  const all = [...source.matchAll(/\bdeployable\s+(\w+)\s*\{[^{}]*\bplatform:\s*__PLATFORM__\b/g)];
  if (all.length !== 1)
    throw new Error(`multi-backend: expected exactly one \`platform: __PLATFORM__\` deployable, found ${all.length}`);
  return all[0][1];
}

/** `source` with its one `__PLATFORM__` deployable re-targeted at `key`'s
 *  platform clause — every other byte unchanged (the `.mjs` twin of
 *  `onBackend` in `test/_helpers/backend-system.ts`, taking a whole clause so
 *  a persistence adapter is a member too).  Returns the source and the
 *  deployable, which is the compose service and the project directory. */
export function variantFor(source, key) {
  const m = member(key);
  const deployable = platformDeployable(source);
  const head = new RegExp(`(\\bdeployable\\s+${deployable}\\s*\\{[^{}]*?\\bplatform:\\s*)__PLATFORM__\\b`);
  return { source: source.replace(head, `$1${m.clause === "elixir" ? "elixir design: coreComponents" : m.clause}`), deployable };
}

/** The members a run boots: `LOOM_MB_MEMBERS`'s list (in golden order, so the
 *  reference is the same whatever order the list was spelled in), or all. */
export function selectMembers(spec) {
  if (!spec) return [...MEMBER_KEYS];
  const keys = spec.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = keys.filter((k) => !MEMBER_KEYS.includes(k));
  if (unknown.length > 0) throw new Error(`LOOM_MB_MEMBERS: unknown ${unknown.join(", ")}`);
  if (keys.length === 0) throw new Error("LOOM_MB_MEMBERS: no members");
  return MEMBER_KEYS.filter((k) => keys.includes(k));
}
