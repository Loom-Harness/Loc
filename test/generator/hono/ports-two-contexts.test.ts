// Two contexts of one deployable each hold their own copy of a built-in record:
// `DeadLetterResponse` with a durable channel, `CanResult` with an operation that
// has a `when`.  The ports module declares a record a port signature names once, so
// neither stops the generation.  A port and its records are checked by the
// behavioural `ports` fixture; this holds only that the model generates.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const model = (a: string, b: string): string => `
payload Card { s: string }
system S {
  subdomain D {
    context A has handlers { ${a} }
    context B has handlers {
      ${b}
      port Out { effect call(n: int): Card }
      command Go { n: int }
      commandHandler Go(c: Go): string { let r = Out.call(n: c.n)  return r.s }
    }
  }
  api Api has routes(of: D) { route POST "/go" send B.Go }
  storage pg { type: postgres }
  storage web { type: restApi, config: { baseUrl: "https://example.com" } }
  resource a { for: A, kind: state, use: pg }
  resource b { for: B, kind: state, use: pg }
  adapter Http() for B.Out { use: web }
  deployable api { platform: node contexts: [A, B] resources: [a, b] adapters: [Http] serves: Api port: 4000 }
}`;

const channel = (x: string): string => `
  aggregate ${x} is optimisticallyConcurrent { n: int  create(n: int) { emit Made${x} { x: id } }  operation bump() { n += 1 } }
  event Made${x} { x: ${x} id }
  channel C${x} { carries: Made${x}  delivery: queue  retention: work }
  workflow W${x} { on(e: Made${x}) { send Bump${x} { id: e.x } } }`;

const gated = (x: string): string =>
  `aggregate ${x} is optimisticallyConcurrent { n: int  create(n: int) { }  operation go() when n == 1 { n := 2 } }`;

describe("a port beside two contexts with the same built-in record", () => {
  it.each([
    ["DeadLetterResponse", channel],
    ["CanResult", gated],
  ])("generates with two copies of %s", async (_name, members) => {
    const files = await generateSystemFiles(model(members("X"), members("Y")));
    const ports = files.get("api/platform/resources/ports.ts")!;
    expect(ports.match(/export interface Card /g)).toHaveLength(1);
  });
});
