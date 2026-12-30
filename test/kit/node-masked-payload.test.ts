// Whose view of a stored event a read answers (`kit/node/platform/masked-payload`).
import { describe, expect, it } from "vitest";
import { maskedPayload, payloadFor, viewerOf } from "~/platform/masked-payload";

interface Person {
  readonly role: string;
}
const medic: Person = { role: "medic" };
const clerk: Person = { role: "clerk" };
const column = () =>
  maskedPayload({ type: "Rung", text: "flu" }, (copy, viewer: Person | null) => {
    if (!(viewer !== null && viewer.role === "medic")) copy.text = null;
  });

describe("the payload of a stored event", () => {
  it("hides a masked field from a reader that does not say who asks", () => {
    expect(column()).toEqual({ type: "Rung", text: null });
    expect(viewerOf(column())).toBeNull();
  });

  it("shows it to a viewer who may read it, whoever asked before", () => {
    const row = column();
    expect(payloadFor(row, clerk)).toEqual({ type: "Rung", text: null });
    const shown = payloadFor(row, medic);
    expect(shown).toEqual({ type: "Rung", text: "flu" });
    expect(payloadFor(shown, clerk)).toEqual({ type: "Rung", text: null });
    expect(row).toEqual({ type: "Rung", text: null });
  });

  it("remembers whom it was shown to", () => {
    expect(viewerOf<Person>(payloadFor(column(), medic))).toBe(medic);
  });

  it("leaves a payload no mask touches alone", () => {
    const plain = { type: "Paid" };
    expect(payloadFor(plain, medic)).toBe(plain);
    expect(payloadFor(null, medic)).toBeNull();
    expect(viewerOf(plain)).toBeNull();
  });
});
