// The handler `has handlers` writes for an operation that clears the soft-delete flag
// loads the row past that filter, on a live target alone.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

const model = (platform: string, aggregate: string, context = ""): string => `system Shop {
  subdomain Sales {
    context Sales has handlers${context} {
      ${aggregate}
    }
  }
  api ShopApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable app { platform: ${platform}  contexts: [Sales]  resources: [st]  serves: ShopApi  port: 3000 }
}
language Domain { term Item { plural: Items } }
`;
const textOf = async (source: string): Promise<string> =>
  [...(await generateSystemFiles(source)).values()].join("\n");

const WIDENED = /getByIdIgnoringSoftDeletable\(cmd\.id\)/g;

describe("restore", () => {
  it.each([
    ["has softDelete", "aggregate Item has softDelete { label: string }", ""],
    [
      "the two operations written out",
      `aggregate Item is softDeletable { label: string
        operation hide() { isDeleted := true }
        operation show() { isDeleted := false } }`,
      "",
    ],
    ["has softDelete on the context", "aggregate Item { label: string }", ", softDelete"],
  ])("loads a deleted row: %s", async (_name, aggregate, context) => {
    expect((await textOf(model("node", aggregate, context))).match(WIDENED)).toHaveLength(1);
  });

  // `isDeleted` of the author's own, which no filter hides by.
  it("loads as any write where nothing hides the row", async () => {
    const own = `aggregate Item { label: string  isDeleted: bool = false
      operation show() { isDeleted := false } }`;
    expect(await textOf(model("node", own))).not.toMatch(WIDENED);
  });

  it("keeps the plain load on a frozen target", async () => {
    const text = await textOf(model("python", "aggregate Item has softDelete { label: string }"));
    expect(text).not.toMatch(/ignoring_soft_deletable/i);
  });
});

describe("the generated pages", () => {
  it("offer the soft delete and not `restore`", async () => {
    const source = model("node", "aggregate Item has softDelete { label: string }").replace(
      "  storage pg",
      `  ui Web has pages(of: [ShopApi]), home { }
  deployable web { platform: web  design: shadcn  targets: app  ui: Web { ShopApi: app }  port: 3001 }
  storage pg`,
    );
    const pages = [...(await generateSystemFiles(source))].filter(([p]) =>
      /^web\/.*pages\//.test(p),
    );
    const text = pages.map(([, t]) => t).join("\n");
    expect(text).toContain("items-op-softDelete");
    expect(text).not.toContain("items-op-restore");
  });
});
