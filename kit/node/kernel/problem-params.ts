// The values a refusal may carry: what a rule read, on its way to the caller as
// the problem's `params`.  Plain wire values only; a domain object, a `Decimal`
// or a `Date` is encoded where the rule throws.
export type ProblemValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ProblemValue[]
  | { readonly [key: string]: ProblemValue };

export type ProblemParams = { readonly [name: string]: ProblemValue };

// A validation refusal echoes what the caller sent, read off a parsed body whose
// static type is `unknown`, so the value is looked at before it leaves.  A member
// that is not a plain wire value, nests deeper than `ECHO_DEPTH` or no longer
// fits in `ECHO_ROOM` is left out: a `Date` or a class instance cannot be
// echoed, and an oversized body is not reflected back whole.  A file goes back
// without its `url`: every address an answer holds is the server's, and this one
// is whatever the client wrote.
const ECHO_DEPTH = 4;
/** Characters of keys and strings, plus one per value. */
const ECHO_ROOM = 4096;

export function echoedParams(value: unknown): ProblemParams {
  let room = ECHO_ROOM;
  const fits = (cost: number): boolean => {
    if (cost > room) return false;
    room -= cost;
    return true;
  };
  const take = (v: unknown, depth: number): ProblemValue => {
    // A 64-bit integer is its digits on the wire.
    if (typeof v === "bigint") return take(v.toString(), depth);
    if (typeof v === "string") return fits(v.length + 1) ? v : undefined;
    if (v === null || typeof v === "boolean") return fits(1) ? v : undefined;
    if (typeof v === "number") return Number.isFinite(v) && fits(1) ? v : undefined;
    if (typeof v !== "object" || depth >= ECHO_DEPTH || !fits(1)) return undefined;
    if (Array.isArray(v)) {
      // Whole or not at all: a list with a member missing would read as another list.
      const before = room;
      const items: ProblemValue[] = [];
      for (const item of v) {
        const taken = take(item, depth + 1);
        if (taken === undefined) {
          room = before;
          return undefined;
        }
        items.push(taken);
      }
      return items;
    }
    if (!isRecord(v)) return undefined;
    return members(isFile(v) ? { ...v, url: undefined } : v, depth + 1);
  };
  const members = (record: object, depth: number): ProblemParams => {
    const kept: [string, ProblemValue][] = [];
    for (const [name, member] of Object.entries(record)) {
      const before = room;
      const taken = fits(name.length) ? take(member, depth) : undefined;
      if (taken === undefined) room = before;
      else kept.push([name, taken]);
    }
    // `fromEntries` defines a member called `__proto__` instead of following it.
    return Object.fromEntries(kept);
  };
  return isRecord(value) ? members(value, 1) : {};
}

/** An object a JSON parser makes: no prototype of its own. */
function isRecord(v: unknown): v is object {
  if (typeof v !== "object" || v === null) return false;
  const prototype = Object.getPrototypeOf(v);
  return prototype === Object.prototype || prototype === null;
}

/** What a `File` looks like once its schema has passed; a rule runs only then. */
function isFile(v: object): boolean {
  const { url, key, contentType, size } = v as Record<string, unknown>;
  return [url, key, contentType].every((m) => typeof m === "string") && typeof size === "number";
}
