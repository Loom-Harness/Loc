// `ddd unfold` prints what a macro stands for and writes nothing.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unfoldFile } from "../../src/cli/commands/unfold.js";

const MODEL = `system Shop {
  subdomain Sales {
    context Sales has handlers {
      aggregate Item has crud, softDelete {
        title: string
      }
      aggregate Tag { name: string }
    }
  }
  api ShopApi has routes(of: Sales)
}
language Domain { term Item { plural: Items }  term Tag { plural: Tags } }
`;

describe("ddd unfold", () => {
  let dir: string;
  let file: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-unfold-"));
    file = path.join(dir, "main.ddd");
    fs.writeFileSync(file, MODEL);
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("prints the declaration one macro writes into, at the left margin", async () => {
    const { text, refused } = await unfoldFile(file, { macro: "crud", on: "Item" });
    expect(text).toBe(`aggregate Item has softDelete {
  title: string

  operation update(title: string) {
    patch(title)
  }

  create(title: string) {
    title := title
  }

  destroy {}
}`);
    expect(refused).toEqual([]);
  });

  it("writes a macro out through its smaller calls", async () => {
    const { text } = await unfoldFile(file, { macro: "handlers" });
    expect(text).toMatch(/^context Sales \{/);
    expect(text).toContain("commandHandler RestoreItem(cmd: RestoreItem) {");
    expect(text).toContain("let item = Item.get(cmd.id) ignoring softDeletable");
    expect(text).not.toContain("handlers(of:");
    // The other macros stay as they are written.
    expect(text).toContain("aggregate Item has crud, softDelete {");
  });

  it("prints the whole file without an option, and says what stays", async () => {
    const { text, refused } = await unfoldFile(file, {});
    expect(text).toMatch(/^system Shop \{/);
    expect(text).toContain("api ShopApi has routes(of: Sales)");
    expect(text).not.toMatch(/has (crud|handlers|softDelete)/);
    expect(refused.join("\n")).toContain("routes(of: Sales) on ShopApi: ");
  }, 60_000);

  it("names the macros the file has when the asked one is not there", async () => {
    await expect(unfoldFile(file, { macro: "sharing" })).rejects.toThrow(
      /No macro 'sharing' in .*It has: handlers on Sales, crud on Item/,
    );
  });

  it("leaves the file alone", () => {
    expect(fs.readFileSync(file, "utf8")).toBe(MODEL);
  });
});
