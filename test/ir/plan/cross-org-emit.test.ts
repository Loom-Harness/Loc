// `crossOrgEmits`: which emits raise their event across orgs.  An emit inside
// a `with organizationContext.org = …` block (at any depth) does; one outside
// does not; the partnership host's own link events are exempt.

import { describe, expect, it } from "vitest";
import {
  crossOrgEmits,
  partnerLink,
  systemHasCrossOrgEmits,
} from "../../../src/ir/plan/cross-org-emit.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const model = (extra: string) => `
system S {
  user { id: string  tenantId: string  permissions: string[] }
  subdomain Ops {
    permissions { manage }
    tenancy using Org { partnership using Partner(manage: manage) }
    context Directory {
      aggregate Org { name: string }
      aggregate Partner is tenantOwned { note: string? }
      event Pinged { text: string }
      command Ping { to: Org id, text: string }
      ${extra}
      policy { write Org requires currentUser.permissions.contains(permissions.manage) }
    }
  }
}`;

async function emitsOf(extra: string): Promise<string[]> {
  const loom = await buildLoomModel(model(extra));
  const sys = theSystem(loom);
  const ctx = sys.subdomains[0]!.contexts[0]!;
  return (ctx.commandHandlers ?? [])
    .flatMap((h) => [...crossOrgEmits(sys, h.statements)])
    .map((e) => e.eventName)
    .sort();
}

describe("crossOrgEmits", () => {
  it("an emit inside a with block crosses orgs; one outside does not", async () => {
    const names = await emitsOf(`
      commandHandler PingHandler(cmd: Ping): int {
        emit Pinged { text: "here" }
        with organizationContext.org = cmd.to {
          if cmd.text != "" { emit Pinged { text: cmd.text } }
        }
        return 1
      }`);
    expect(names).toEqual(["Pinged"]);
  });

  it("the partnership host's own link events are exempt", async () => {
    // The unlink handler the entry writes raises `PartnerUnlinked` inside its
    // `with` blocks.
    expect(await emitsOf("")).toEqual([]);
  });

  it("the system carries the check only when some body crosses orgs", async () => {
    const without = await buildLoomModel(model(""));
    expect(systemHasCrossOrgEmits(theSystem(without))).toBe(false);
    const withPing = await buildLoomModel(
      model(`
      commandHandler PingHandler(cmd: Ping): int {
        with organizationContext.org = cmd.to { emit Pinged { text: cmd.text } }
        return 1
      }`),
    );
    expect(systemHasCrossOrgEmits(theSystem(withPing))).toBe(true);
    expect(partnerLink(theSystem(withPing))?.aggregate.name).toBe("Partner");
  });
});
