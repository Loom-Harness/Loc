// The menu-link gate plan (`src/ir/plan/nav-link-gate.ts`): a link to a page
// evaluates that page's `requires`, and only under `auth: ui`.

import { describe, expect, it } from "vitest";
import {
  exactNavRoutes,
  navLinkGate,
  navLinkGates,
  navSectionGates,
} from "../../../src/ir/plan/nav-link-gate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SRC = `
system S {
  roles { admin }
  user { id: string  role: string }
  subdomain Sub { context C has handlers {
    aggregate Thing is optimisticallyConcurrent, has crud { name: string }
  } }
  api SubApi has routes(of: Sub)
  ui WebApp {
    page Home { route: "/"  title: "Home"  body: Text { "h" } }
    page Console { route: "/console"  title: "Console"  requires currentUser.role == admin  body: Text { "c" } }
  }
}`;

async function ui() {
  const loom = await buildLoomModel(SRC);
  return loom.systems[0]!.uis[0]!;
}

describe("nav-link gate plan", () => {
  it("a link to a gated page carries that page's gate under auth: ui", async () => {
    const u = await ui();
    const console_ = u.pages.find((p) => p.name === "Console")!;
    expect(navLinkGate(console_, true)).toBe(console_.requires);
    expect(console_.requires).toBeDefined();
    expect([...navLinkGates(u, true).keys()]).toEqual(["/console"]);
  });

  it("an ungated page's link is always shown", async () => {
    const u = await ui();
    const home = u.pages.find((p) => p.name === "Home")!;
    expect(navLinkGate(home, true)).toBeUndefined();
    expect(navLinkGates(u, true).has("/")).toBe(false);
  });

  it("no link is gated without a session to evaluate against", async () => {
    const u = await ui();
    expect(navLinkGate(u.pages.find((p) => p.name === "Console")!, false)).toBeUndefined();
    expect(navLinkGates(u, false).size).toBe(0);
  });
});

describe("nav section and active-link plan", () => {
  it("a heading stands behind its links' gates only when every link is gated", async () => {
    const gate = (await ui()).pages.find((p) => p.name === "Console")!.requires!;
    expect(navSectionGates([gate, gate])).toEqual([gate]);
    expect(navSectionGates([gate, undefined])).toBeUndefined();
    expect(navSectionGates([])).toBeUndefined();
  });

  it("a link is current only on itself at `/` and above another link of its menu", () => {
    const exact = exactNavRoutes([
      "/",
      "/workflows",
      "/workflows/ship",
      "/orders",
      "/orders_archive",
    ]);
    expect([...exact]).toEqual(["/", "/workflows"]);
  });
});
