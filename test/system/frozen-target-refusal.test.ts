import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import {
  POST_FREEZE_ROWS,
  type PostFreezeRow,
  validateFrozenTargets,
} from "../../src/ir/validate/checks/frozen-target-checks.js";
import {
  POST_FREEZE_CONSTRUCTS,
  POST_FREEZE_PRIMITIVES,
} from "../../src/util/post-freeze-constructs.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseValid } from "../_helpers/index.js";
import { systemsOf } from "../_helpers/system-view.js";
import { designClauseFor, platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// The default refusal for a construct added after the target freeze.  A
// stand-in row (one use per aggregate, one per page) drives it here, proving
// the verdict is read from the frozen facts: refused on every frozen
// platform, ui framework and design pack, silent on the reference pair.  Each
// shipped construct's own detector is tested beside its feature.
// ---------------------------------------------------------------------------

const STAND_IN: PostFreezeRow = {
  label: "`stand-in`",
  backend: (ctx) =>
    ctx.aggregates.map((a) => ({ what: `aggregate '${a.name}'`, source: `${ctx.name}/${a.name}` })),
  ui: (ui) => ui.pages.map((p) => ({ what: `page '${p.name}'`, source: `${ui.name}/${p.name}` })),
};

const domain = `
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }`;

const backendSystem = (platform: string): string =>
  bindUiApis(`
system W {${domain}
  deployable api { platform: ${platformSource(platform)}, contexts: [Orders], resources: [st], serves: SalesApi, port: 3000 }
}`);

const uiSystem = (framework: string, design: string | undefined, uiMember = ""): string => {
  const designClause = design ? `, design: ${design}` : "";
  const deployables =
    framework === "phoenixLiveView"
      ? `deployable app { platform: elixir design: coreComponents, contexts: [Orders], resources: [st], serves: SalesApi, ui: WebApp { SalesApi: app }, port: 4000 }`
      : `deployable api { platform: node, contexts: [Orders], resources: [st], serves: SalesApi, port: 3000 }
  deployable web { platform: ${framework === "feliz" || framework === "flutter" ? framework : "web"}${design ? "" : designClauseFor(framework)}, targets: api, port: 3001${designClause}, ui: WebApp { SalesApi: api } }`;
  return bindUiApis(`
system W {${domain}
  ui WebApp {
    framework: ${framework}
    ${uiMember}
    page X { route: "/x"  title: "X"  body: Text { "x" } }
  }
  ${deployables}
}`);
};

async function frameDiags(src: string): Promise<LoomDiagnostic[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(src)));
  const diags: LoomDiagnostic[] = [];
  for (const sys of systemsOf(loom)) validateFrozenTargets(sys, diags, ["markup:frame@ui"]);
  return diags;
}

async function frozenDiags(src: string): Promise<LoomDiagnostic[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(src)));
  const diags: LoomDiagnostic[] = [];
  for (const sys of systemsOf(loom)) {
    validateFrozenTargets(sys, diags, ["stand-in"], { "stand-in": STAND_IN });
  }
  return diags;
}

describe("loom.target-frozen-unsupported", () => {
  it("keeps both lists in key order, so two new constructs do not conflict", () => {
    expect(POST_FREEZE_CONSTRUCTS).toEqual([...POST_FREEZE_CONSTRUCTS].sort());
    expect(Object.keys(POST_FREEZE_ROWS)).toEqual(Object.keys(POST_FREEZE_ROWS).sort());
  });

  it("lists every post-freeze construct with its detector", () => {
    expect(Object.keys(POST_FREEZE_ROWS).sort()).toEqual([...POST_FREEZE_CONSTRUCTS].sort());
    expect(POST_FREEZE_PRIMITIVES).toEqual([
      "primitive-frame",
      "primitive-subframe",
      "primitive-nav",
      "primitive-nav-section",
      "primitive-nav-link",
      "primitive-choice-field",
      "primitive-date-range-field",
      "primitive-draft-field",
      "primitive-filter-bar",
    ]);
  });

  it("is silent on the reference backend", async () => {
    expect(await frozenDiags(backendSystem("node"))).toEqual([]);
  });

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("refuses a post-freeze construct on frozen backend %s", async (platform) => {
    const diags = await frozenDiags(backendSystem(platform));
    expect(diags.map((d) => d.code)).toEqual(["loom.target-frozen-unsupported"]);
    expect(diags[0]?.message).toBe(
      `aggregate 'Customer' uses \`stand-in\`, which deployable 'api' does not render: ` +
        `its platform ${platform} is frozen and takes no new rendering. Rendered on: node.`,
    );
    expect(diags[0]?.source).toBe("Orders/Customer");
  });

  it("is silent on the reference ui (React with shadcn)", async () => {
    expect(await frozenDiags(uiSystem("react", "shadcn"))).toEqual([]);
  });

  it.each([
    ["react", "mantine", "design pack mantine"],
    ["react", "chakra", "design pack chakra"],
    ["vue", undefined, "ui framework vue"],
    ["svelte", undefined, "ui framework svelte"],
    ["angular", undefined, "ui framework angular"],
    ["feliz", undefined, "ui framework feliz"],
    ["flutter", undefined, "ui framework flutter"],
  ])("refuses a post-freeze page construct on %s (design %s)", async (fw, design, target) => {
    const diags = (await frozenDiags(uiSystem(fw, design))).filter((d) =>
      d.source?.startsWith("WebApp/"),
    );
    expect(diags.map((d) => d.message)).toEqual([
      `page 'X' uses \`stand-in\`, which deployable 'web' does not render: its ${target} is ` +
        "frozen and takes no new rendering. Rendered on: react (shadcn).",
    ]);
  });

  it("refuses both halves of a LiveView deployable", async () => {
    const diags = await frozenDiags(uiSystem("phoenixLiveView", undefined));
    expect(diags.map((d) => d.source).sort()).toEqual(["Orders/Customer", "WebApp/X"]);
  });
});

describe("loom.target-frozen-unsupported — a nested returned match", () => {
  const NESTED = (platform: string) =>
    bindUiApis(`
system S {
  subdomain D { context C has handlers {
    payload Held { reason: string }
    aggregate Order has crud {
      code: string
      operation decide(kind: string): string or Held {
        return match {
          kind == "x" => match { kind == "y" => kind, else => Held { reason: code } },
          else => code
        }
      }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platform} contexts: [C] resources: [st] serves: A port: 4000 ${platform === "elixir" ? "design: coreComponents" : ""} }
}`);

  const diagsFor = async (platform: string): Promise<LoomDiagnostic[]> => {
    const loom = enrichLoomModel(lowerModel(await parseValid(NESTED(platform))));
    const diags: LoomDiagnostic[] = [];
    for (const sys of systemsOf(loom)) {
      validateFrozenTargets(sys, diags, ["result:nestedMatch@return"]);
    }
    return diags;
  };

  it("is silent on node", async () => {
    expect(await diagsFor("node")).toEqual([]);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    expect((await diagsFor(platform)).map((d) => [d.code, d.source])).toEqual([
      ["loom.target-frozen-unsupported", "C/Order/decide"],
    ]);
  });
});

describe("loom.target-frozen-unsupported — an extern frame", () => {
  const EXTERN_FRAME = 'frame: extern from "./shell/Shell"';

  it("is silent on the reference ui (React with shadcn)", async () => {
    expect(await frameDiags(uiSystem("react", "shadcn", EXTERN_FRAME))).toEqual([]);
  });

  it.each([
    ["react", "mantine"],
    ["vue", undefined],
    ["svelte", undefined],
    ["angular", undefined],
  ])("refuses it on %s (design %s)", async (fw, design) => {
    const diags = await frameDiags(uiSystem(fw, design, EXTERN_FRAME));
    expect(diags.map((d) => [d.code, d.source])).toEqual([
      ["loom.target-frozen-unsupported", "WebApp"],
    ]);
    expect(diags[0]?.message).toContain("ui 'WebApp' (its `frame:`)");
  });
});

describe("loom.target-frozen-unsupported — an exact decimal of its own size", () => {
  const RATES = (platform: string, members: string) =>
    bindUiApis(`
system S {
  subdomain D { context C has handlers {
    aggregate Rate has crud { price: money  ${members} }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platform} contexts: [C] resources: [st] serves: A port: 4000 ${platform === "elixir" ? "design: coreComponents" : ""} }
}`);

  const diagsFor = async (platform: string, members: string): Promise<LoomDiagnostic[]> => {
    const loom = enrichLoomModel(lowerModel(await parseValid(RATES(platform, members))));
    const diags: LoomDiagnostic[] = [];
    for (const sys of systemsOf(loom)) {
      validateFrozenTargets(sys, diags, ["op:exactProduct@body", "type:exactDecimal@model"]);
    }
    return diags;
  };
  const SIZED = "fx: decimal(28, 10)";
  const PRODUCT = "derived square: money = price * price";
  // `money`, its long spelling and money by a scalar are older than the freeze.
  const OLDER = "total: decimal(19, 4)  derived twice: money = price * 2";

  it("is silent on node", async () => {
    expect(await diagsFor("node", `${SIZED}  ${PRODUCT}`)).toEqual([]);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const labels = async (members: string) =>
      (await diagsFor(platform, members)).map((d) => [
        d.source,
        /uses (a .*?),/.exec(d.message)?.[1],
      ]);
    expect(await labels(SIZED)).toEqual([["C/Rate", "a `decimal(p"]]);
    expect(await labels(PRODUCT)).toEqual([
      ["C/Rate", "a product or quotient of two exact decimals (`money`"],
    ]);
    expect(await labels(OLDER)).toEqual([]);
  });
});
