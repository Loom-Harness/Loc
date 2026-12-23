// The `rateLimited` counter and its answer, for a model whose handler carries a
// limit: the table and its migration, the store on both node adapters, the 429 in
// the route's declared statuses, and the frozen refusal.  The limit is set on the
// IR, so this holds whatever the clause is spelled like.

import { describe, expect, it } from "vitest";
import type { EnrichedLoomModel, RateLimitIR } from "../../src/ir/types/loom-ir.js";
import { routedErrorStatuses } from "../../src/ir/util/routed-handler.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemsFromLoom } from "../../src/system/index.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SRC = (platform: string) => `
system S {
  user { id: string }
  subdomain M {
    context C {
      command Go { k: string }
      commandHandler GoH(c: Go) { }
      commandHandler Free(c: Go) { }
    }
  }
  api A { route POST "/go" -> C.GoH  route POST "/free" -> C.Free }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [s], port: 3000, serves: A, auth: required }
}`;

async function model(
  platform: string,
  limited = true,
  src = SRC(platform),
): Promise<EnrichedLoomModel> {
  const loom = await buildLoomModel(src);
  const rateLimit: RateLimitIR = {
    bucket: "C.GoH",
    max: 5,
    windowMs: 3_600_000,
    key: {
      kind: "member",
      receiver: { kind: "ref", name: "currentUser", refKind: "current-user" },
      member: "id",
      receiverType: { kind: "entity", name: "User", declKind: "principal" },
      memberType: { kind: "primitive", name: "string" },
    },
  };
  if (limited)
    loom.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "C")!
      .commandHandlers[0]!.rateLimit = rateLimit;
  return loom;
}

const STORE = "d/platform/rate-limit.store.ts";

describe("the rateLimited counter", () => {
  it.each([
    ["drizzle", platformSource("node")],
    ["mikroorm", "node { persistence: mikroorm }"],
  ])("ships its table, migration and store on node with %s", async (_n, platform) => {
    const { files } = generateSystemsFromLoom(await model(platform));
    const sql = [...files]
      .filter(([p]) => p.endsWith(".sql"))
      .map(([, t]) => t)
      .join("\n");
    expect(sql).toMatch(
      /CREATE TABLE [^\n]*__rate_limit" \([^;]*PRIMARY KEY \("bucket", "key", "window_start"\)/,
    );
    expect(files.get(STORE)).toContain(
      "on conflict (bucket, key, window_start) do update set count =",
    );
  });

  it("ships neither for a model that counts nothing", async () => {
    const { files } = generateSystemsFromLoom(await model(platformSource("node"), false));
    expect(files.has(STORE)).toBe(false);
    expect([...files.values()].join("\n")).not.toContain("rate_limit");
  });

  // The corpus tier boots one database, so which one holds the counters is read
  // off the emitted store.
  it("counts on the deployable's own database when it keeps several", async () => {
    const two = SRC(platformSource("node"))
      .replace(
        "    context C {",
        "    context Other { aggregate Thing { label: string } }\n    context C {",
      )
      .replace("contexts: [C], dataSources: [s]", "contexts: [Other, C], dataSources: [o, s]")
      .replace(
        "  resource s {",
        "  storage pg2 { type: postgres }\n  resource o { for: Other, kind: state, use: pg }\n  resource s {",
      )
      .replace("kind: state, use: pg }\n  deployable", "kind: state, use: pg2 }\n  deployable");
    const { files } = generateSystemsFromLoom(await model(platformSource("node"), true, two));
    expect(files.get(STORE)).toContain('onDatabase("d", sqlOf<');
    const counting = [...files.values()].filter((t) => /openRateLimits\(db, /.test(t));
    expect(counting.join("\n")).toContain('onDatabase("d_pg2", __given)');
  });

  it("is declared as 429 on the limited route only", async () => {
    const loom = await model(platformSource("node"));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const [go, free] = loom.systems[0]!.apis[0]!.routes;
    expect(routedErrorStatuses(go!, ctx.commandHandlers[0]!, ctx)).toContain(429);
    expect(routedErrorStatuses(free!, ctx.commandHandlers[1]!, ctx)).not.toContain(429);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on frozen %s", async (platform) => {
    const diags = validateLoomModel(await model(platformSource(platform)));
    const refused = diags.filter((d) => d.code === "loom.target-frozen-unsupported");
    expect(refused.map((d) => d.message).join("\n")).toContain("rateLimited");
  });
});
