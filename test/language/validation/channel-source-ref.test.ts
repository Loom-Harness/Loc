// `channelSource { for: X }` names a channel, so the slot is a real Langium
// reference: an unknown name is a linking error with the channelSource's own
// wording, and a declared channel in any context links.

import { describe, expect, it } from "vitest";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const sys = (forName: string) => `
system S {
  subdomain D { context C {
    aggregate T is optimisticallyConcurrent, has crud { name: string }
    event E { n: int }
    channel Ch { carries: E  delivery: queue  retention: work }
  } }
  storage pg { type: postgres }
  channelSource cs { for: ${forName}, use: pg }
}`;

describe("channelSource for: is a channel reference", () => {
  it("an unknown channel is a linking error naming the channelSource", async () => {
    const { diagnostics } = await parseString(sys("Ghost"), { validate: true });
    const link = diagnostics.map(diagText).filter((m) => m.includes("Ghost"));
    expect(link).toEqual([
      "channelSource 'cs' binds `for: Ghost`, but no channel named 'Ghost' is declared.",
    ]);
  });

  it("a channel declared in a context links from system scope", async () => {
    const { diagnostics } = await parseString(sys("Ch"), { validate: true });
    expect(diagnostics.map(diagText).filter((m) => m.includes("no channel named"))).toEqual([]);
  });
});
