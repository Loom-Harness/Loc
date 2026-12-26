// Whom a refusal is answered to (`kit/node/platform/obs/als`): the caller of the
// request, whatever a `with currentUser` block runs as.
import { describe, expect, it } from "vitest";
import { answerMayCarry, type RequestContext, requestContextStore } from "~/platform/obs/als";

interface Person {
  readonly role: string;
}
const HR: Person = { role: "hr" };
const CLERK: Person = { role: "clerk" };

const frame = (currentUser: unknown, answersTo?: { user: unknown }): RequestContext =>
  ({ currentUser, ...(answersTo ? { answersTo } : {}) }) as RequestContext;
const shown = (of: RequestContext): boolean =>
  requestContextStore.run(of, () => answerMayCarry<Person>((user) => user.role === "hr"));

describe("answerMayCarry", () => {
  it("asks the caller of the request, and hides from nobody known", () => {
    expect(shown(frame(HR))).toBe(true);
    expect(shown(frame(CLERK))).toBe(false);
    expect(shown(frame(null))).toBe(false);
    expect(answerMayCarry(() => true)).toBe(false);
  });

  it("asks the caller, not the principal a block runs as", () => {
    expect(shown(frame(HR, { user: CLERK }))).toBe(false);
    expect(shown(frame(CLERK, { user: HR }))).toBe(true);
    expect(shown(frame(HR, { user: null }))).toBe(false);
  });
});
