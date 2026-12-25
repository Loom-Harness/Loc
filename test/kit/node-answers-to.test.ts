// Whom a refusal is answered to (`kit/node/platform/obs/als`): the caller of the
// request, whatever a `with` block runs as.
import { describe, expect, it } from "vitest";
import {
  answerMayCarry,
  answersToThere,
  type RequestContext,
  requestContextStore,
} from "~/platform/obs/als";

interface Person {
  readonly role: string;
}
const HR: Person = { role: "hr" };
const CLERK: Person = { role: "clerk" };

const frame = (currentUser: unknown, answersTo?: readonly unknown[]): RequestContext =>
  ({ currentUser, ...(answersTo ? { answersTo } : {}) }) as RequestContext;
const shown = (of: RequestContext): boolean =>
  requestContextStore.run(of, () => answerMayCarry<Person>((user) => user.role === "hr"));
/** The frame of `with currentTenant`, entered from `from` as `there`. */
const enter = (from: RequestContext, there: Person): RequestContext =>
  frame(there, answersToThere(from, there));

describe("answerMayCarry", () => {
  it("asks the caller of the request, and hides from nobody known", () => {
    expect(shown(frame(HR))).toBe(true);
    expect(shown(frame(CLERK))).toBe(false);
    expect(shown(frame(null))).toBe(false);
    expect(answerMayCarry(() => true)).toBe(false);
  });

  it("asks the caller, not the principal a block runs as", () => {
    expect(shown(frame(HR, [CLERK]))).toBe(false);
    expect(shown(frame(CLERK, [HR]))).toBe(true);
    expect(shown(frame(HR, [null]))).toBe(false);
  });

  it("asks for both roles of a caller who enters another tenant", () => {
    expect(shown(enter(frame({ ...HR }), { ...HR }))).toBe(true);
    expect(shown(enter(frame({ ...HR }), { ...CLERK }))).toBe(false);
    expect(shown(enter(frame({ ...CLERK }), { ...HR }))).toBe(false);
    // A second tenant inside the first.
    const first = enter(frame({ ...HR }), { ...HR });
    expect(shown(enter(first, { ...HR }))).toBe(true);
    expect(shown(enter(first, { ...CLERK }))).toBe(false);
  });

  it("shows nothing of a tenant somebody else entered for the caller", () => {
    expect(shown(enter(frame(HR, [{ ...HR }]), HR))).toBe(false);
  });
});
