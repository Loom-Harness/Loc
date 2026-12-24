// `loom.projection-skips-read-gate` — a query-time projection may not serve the
// rows of a gated source without a `requires` of its own.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const CODE = "loom.projection-skips-read-gate";
const GATE = "currentUser.role == clerk";

const model = (o: { body: string; other?: string; auth?: string }): string => `
system S {
  roles { clerk }
  user { id: string  role: string }
  ${o.auth ?? ""}
  subdomain D {
    context C has handlers {
      event Booked { booking: Booking id }
      aggregate Room has crud { label: string }
      aggregate Booking has crud { guest: string  room: Room id }
${o.body}
    }
    ${o.other ?? ""}
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ${o.other ? "resource st2 { for: Other, kind: state, use: pg }" : ""}
  deployable d {
    platform: node
    contexts: [C${o.other ? ", Other" : ""}]
    dataSources: [st${o.other ? ", st2" : ""}]
    serves: A
    port: 4000
    auth: required
  }
}`;

const found = async (o: Parameters<typeof model>[0]) =>
  validateLoomModel(await buildLoomModel(model(o))).filter((d) => d.severity === "error");
const messages = async (o: Parameters<typeof model>[0]): Promise<string[]> =>
  (await found(o)).filter((d) => d.code === CODE).map((d) => d.message);

const POLICY = `policy { read Booking requires ${GATE} }`;
const from = (header = "") =>
  `projection Upcoming ${header} { guest: string  from Booking as b  select guest = b.guest }`;

describe("a projection over a read-gated aggregate of its own context", () => {
  it("is refused without a gate, naming the aggregate, its gate and both ways out", async () => {
    const [message, ...rest] = await messages({ body: `${POLICY} ${from()}` });
    expect(rest).toEqual([]);
    expect(message).toContain("'Booking'");
    // A role in a gate's text reads as the string the server compares.
    expect(message).toContain('requires currentUser.role == "clerk"');
    expect(message).toContain("projection Upcoming requires …");
    expect(message).toContain("requires true");
  });

  it("is refused when only a `join` reads the aggregate", async () => {
    const body = `policy { read Room requires ${GATE} }
      projection Upcoming { room: string  from Booking as b join Room as r on b.room == r.id  select room = r.label }`;
    expect((await messages({ body }))[0]).toContain("'Room'");
  });

  it("is refused under every enforcement, once", async () => {
    for (const e of ["opt", "denyByDefault"]) {
      const auth = `auth { oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") } enforcement: ${e} }`;
      const on = (await found({ body: `${POLICY} ${from()}`, auth })).filter(
        (d) => d.source === "projection/Upcoming",
      );
      expect(
        on.map((d) => d.code),
        e,
      ).toEqual([CODE]);
    }
  });

  it.each([
    ["the same gate", from(`requires ${GATE}`)],
    ["a gate of its own", from("requires currentUser.id != null")],
    ["`requires true`", from("requires true")],
  ])("is accepted with %s", async (_what, projection) => {
    expect(await messages({ body: `${POLICY} ${projection}` })).toEqual([]);
  });

  it("is accepted when the policy admits everyone, or gates nothing it reads", async () => {
    expect(await messages({ body: `policy { read Booking requires true } ${from()}` })).toEqual([]);
    expect(await messages({ body: `policy { read Room requires ${GATE} } ${from()}` })).toEqual([]);
  });

  it("is refused over an abstract base with a gated subtype", async () => {
    const body = `abstract aggregate Asset { tag: string }
      aggregate Van extends Asset has crud { seats: int }
      policy { read Van requires ${GATE} }
      projection Tags { tag: string  from Asset as a  select tag = a.tag }`;
    expect((await messages({ body }))[0]).toContain("'Van'");
  });
});

describe("a projection over a source that carries its own gate", () => {
  const folded = (gate: string) =>
    `projection Seen keyed by booking ${gate} { booking: Booking id  n: int  on(e: Booked) { n += 1 } }
     projection Busy { n: int  from Seen as s  select n = s.n }`;

  it("is refused without one, naming the source", async () => {
    const [message] = await messages({ body: folded(`requires ${GATE}`) });
    expect(message).toContain("projection 'Seen'");
  });

  it("is accepted over an ungated or public one", async () => {
    expect(await messages({ body: folded("") })).toEqual([]);
    expect(await messages({ body: folded("requires true") })).toEqual([]);
  });
});

describe("what the rule leaves alone", () => {
  it("a sibling context's aggregate, whose gate the read applies", async () => {
    const other = `context Other has handlers {
      aggregate Guest has crud { name: string }
      policy { read Guest requires ${GATE} }
    }`;
    const body = `projection Names { name: string  from Other.Guest as g  select name = g.name }`;
    expect(await messages({ body, other })).toEqual([]);
  });

  it("a folded projection, which keeps what its events carry", async () => {
    const body = `${POLICY}
      projection Seen keyed by booking { booking: Booking id  n: int  on(e: Booked) { n += 1 } }`;
    expect(await messages({ body })).toEqual([]);
  });

  it("the `dashboard` macro's projections, which copy the policy's gate", async () => {
    const body = POLICY;
    const src = model({ body }).replace(
      "context C has handlers",
      "context C has handlers, dashboard",
    );
    const errors = validateLoomModel(await buildLoomModel(src)).filter(
      (d) => d.severity === "error",
    );
    expect(errors.filter((d) => d.code === CODE)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
