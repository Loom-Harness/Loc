import { describe, expect, it } from "vitest";
import { AUTH_WAIVER_EXPIRES, withoutNodeAuthDeclarations } from "./openapi-auth-waiver.js";

const PD = "ProblemDetails";
const NOW = new Date("2026-12-01T00:00:00Z");
const waive = (diffs: string[], ref = "node") => withoutNodeAuthDeclarations(diffs, ref, NOW);

describe("node auth-declaration parity waiver", () => {
  it("waives a 401 and a 403 only node declares", () => {
    expect(
      waive([
        `GET /projects: node=[401:${PD},422:${PD}], dotnet=[422:${PD}]`,
        `POST /p/{id}/rename: node=[401:${PD},403:${PD},404:${PD}], dotnet=[404:${PD}]`,
      ]),
    ).toEqual([]);
  });

  it("still fails every other difference between node and the others", () => {
    const other = [
      // a non-auth status only node declares
      `GET /a: node=[404:${PD},422:${PD}], dotnet=[422:${PD}]`,
      // a status the other side declares and node does not
      `GET /b: node=[422:${PD}], dotnet=[401:${PD},422:${PD}]`,
      // the same status with a different body
      `GET /c: node=[401:${PD}], dotnet=[401:Other]`,
      // an auth extra alongside a non-auth one
      `GET /d: node=[401:${PD},409:${PD}], dotnet=[]`,
    ];
    expect(waive(other)).toEqual(other);
  });

  it("never waives a pair that is not node-referenced", () => {
    const d = [`GET /a: dotnet=[401:${PD}], python=[]`];
    expect(waive(d, "dotnet")).toEqual(d);
  });

  it("is stale-proof: it throws once expired", () => {
    expect(() =>
      withoutNodeAuthDeclarations([], "node", new Date(`${AUTH_WAIVER_EXPIRES}T23:59:59Z`)),
    ).not.toThrow();
    expect(() => withoutNodeAuthDeclarations([], "node", new Date("2027-02-01T00:00:00Z"))).toThrow(
      /expired/,
    );
  });
});
