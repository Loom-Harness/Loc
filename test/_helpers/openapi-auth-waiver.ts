// A dated waiver for the one difference the node document has over the other
// backends' OpenAPI documents: node declares auth (a 401 on every protected
// operation, a 403 where the operating-scope switch exists), the others do not
// yet (#6790).  It narrows the `errorResponseDiffs` strict-parity check and
// nothing else: `security`, `securitySchemes` and the `x-tenant-context` parameter
// are not dimensions `diffSpecs` compares, so they need no entry.
//
// An error-response difference is waived only when ALL hold:
//   - the reference side is `node` (a pair of two other backends is never waived);
//   - every response the other side declares is declared identically by node;
//   - every response only node declares is a 401 or a 403.
// A missing, extra or differently-bodied response of any other status, and any
// difference in the other direction, still fails.
//
// The waiver expires: past `AUTH_WAIVER_EXPIRES` it throws, so it cannot outlive
// the work that deletes it.

export const AUTH_WAIVER_ISSUE = "#6790";
export const AUTH_WAIVER_EXPIRES = "2027-01-31";

const ENTRY = /^(?<op>.+?): (?<ref>[\w-]+)=\[(?<r>[^\]]*)\], (?<other>[\w-]+)=\[(?<o>[^\]]*)\]$/;

const entries = (list: string): string[] => (list === "" ? [] : list.split(","));
const AUTH_STATUS = /^(401|403):/;

/** The `errorResponseDiffs` that remain once node's auth declarations are waived. */
export function withoutNodeAuthDeclarations(
  diffs: readonly string[],
  refName: string,
  now: Date = new Date(),
): string[] {
  if (now.getTime() > Date.parse(`${AUTH_WAIVER_EXPIRES}T23:59:59Z`)) {
    throw new Error(
      `the node auth-declaration parity waiver expired on ${AUTH_WAIVER_EXPIRES}: ` +
        `delete it (test/_helpers/openapi-auth-waiver.ts) once ${AUTH_WAIVER_ISSUE} has landed, ` +
        `or extend it with a reason`,
    );
  }
  if (refName !== "node") return [...diffs];
  return diffs.filter((d) => {
    const m = ENTRY.exec(d)?.groups;
    if (!m) return true;
    const node = entries(m.r ?? "");
    const other = new Set(entries(m.o ?? ""));
    const nodeSet = new Set(node);
    if (![...other].every((e) => nodeSet.has(e))) return true;
    return !node.filter((e) => !other.has(e)).every((e) => AUTH_STATUS.test(e));
  });
}
