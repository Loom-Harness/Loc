import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

/** The refused reads of a context with `members` beside `Owner` and `Folder`. */
async function refused(members: { folder?: string; context?: string }): Promise<string[]> {
  const loom = await buildLoomModel(`system S {
  subdomain D { context C {
    aggregate Region is optimisticallyConcurrent { code: string }
    aggregate Owner is optimisticallyConcurrent {
      name: string  vip: bool  region: Region id
      function hi(): string = name
    }
    valueObject Seat { row: int }
    aggregate Folder is optimisticallyConcurrent {
      owner: Owner id
      second: Owner id?
      note: string
      ${members.folder ?? ""}
    }
    event Moved { folder: Folder id  note: string }
    ${members.context ?? ""}
  } }
}`);
  return validateLoomModel(loom)
    .filter((d) => d.code === "loom.member-through-id")
    .map((d) => d.message);
}

describe("loom.member-through-id", () => {
  it.each([
    ["a derived value", "derived x: string = owner.name"],
    ["a function", "function x(): string = owner.name"],
    ["an invariant", 'invariant x: owner.name != ""'],
    ["an operation body", "operation x() { note := owner.name }"],
    ["an operation gate", "operation x() requires owner.vip { note := note }"],
    ["a `when` guard", "operation x() when owner.vip { note := note }"],
    ["a create body", "create(owner: Owner id) { note := owner.name }"],
    ["a member of a part", "entity Line { by: Owner id  derived x: string = by.name }"],
    ["an absent id", 'derived x: string = second == null ? "" : second.name'],
    ["a method of the row", "derived x: string = owner.hi()"],
  ])("refuses the read in %s", async (_, folder) => {
    const found = await refused({ folder });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("an id of `Owner` names the row and does not load it");
    expect(found[0]).toContain("sees its own row only");
  });

  it("refuses it on a value object", async () => {
    const context = "valueObject Tag { owner: Owner id  derived x: string = owner.name }";
    expect(await refused({ context })).toHaveLength(1);
  });

  it("names the first step of a longer path, once", async () => {
    const found = await refused({ folder: "derived x: string = owner.region.code" });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("`owner.region`");
  });

  it("tells a handler to load the row", async () => {
    const context = `command Greet { folder: Folder id }
      response Greeting { text: string }
      commandHandler Greet(cmd: Greet): Greeting {
        let folder = Folder.get(cmd.folder)
        return Greeting { text: folder.owner.name }
      }`;
    const found = await refused({ context });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("`let row = Owner.get(…)`");
  });

  it("tells a projection to join, and a fold to read its event", async () => {
    const query = "projection List { x: string  from Folder as f select x = f.owner.name }";
    expect((await refused({ context: query }))[0]).toContain("`join Owner as row on …`");
    const fold = `projection Seen keyed by folder { folder: Folder id  x: string
      on(e: Moved) by e.folder { x := e.folder.note } }`;
    expect((await refused({ context: fold }))[0]).toContain("A fold reads its event only");
  });

  it("admits the loaded row, the join, the id itself and a test's assertion on it", async () => {
    const found = await refused({
      folder: `derived same: bool = owner == second
        test "holds its owner" {
          let o = Owner.create(name: "a", vip: true, region: "00000000-0000-0000-0000-000000000001")
          expect(Folder.create(owner: o.id, note: "").owner).toBe(o.id)
        }`,
      context: `command Greet { folder: Folder id }
        response Greeting { text: string }
        commandHandler Greet(cmd: Greet): Greeting {
          let folder = Folder.get(cmd.folder)
          let owner = Owner.get(folder.owner)
          return Greeting { text: owner.name }
        }
        projection List { x: string  from Folder as f join Owner as o on f.owner select x = o.name }`,
    });
    expect(found).toEqual([]);
  });
});
