// `changeAudited` is prelude source (`src/macros/prelude.ts`): the printer
// spells it as the `observe` members an author could have written, and that
// source parses back to the same capability.  Its runtime behaviour on node is
// the `change-audited` corpus fixture.

import { describe, expect, it } from "vitest";
import { isCapability } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { builtinCapabilities } from "../../src/macros/prelude.js";
import { parseString } from "../_helpers/parse.js";

describe("prelude changeAudited", () => {
  const printed = printStructural(builtinCapabilities().get("changeAudited")!);

  it("prints as three observers appending an AuditEntry", () => {
    expect(printed).toMatchInlineSnapshot(`
      "capability changeAudited {
        observe onCreate when command.isPublic {
          AuditEntry.create(
            kind: change,
            targetType: typeName(this),
            targetId: this.id,
            action: command.name,
            commandId: command.id,
            after: snapshot(this),
            actor: currentUser.copy,
            at: now()
          )
        }

        observe onUpdate when command.isPublic {
          AuditEntry.create(
            kind: change,
            targetType: typeName(this),
            targetId: this.id,
            action: command.name,
            commandId: command.id,
            before: snapshot(persisted),
            after: snapshot(this),
            actor: currentUser.copy,
            at: now()
          )
        }

        observe onDelete when command.isPublic {
          AuditEntry.create(
            kind: change,
            targetType: typeName(this),
            targetId: this.id,
            action: command.name,
            commandId: command.id,
            before: snapshot(this),
            actor: currentUser.copy,
            at: now()
          )
        }
      }"
    `);
  });

  it("parses back to the same capability", async () => {
    const { doc, model } = await parseString(
      printed.replace("changeAudited", "changeAuditedCopy"),
      { validate: false },
    );
    expect(doc.parseResult.parserErrors.map((e) => e.message)).toEqual([]);
    const cap = model.members?.find(isCapability);
    expect(cap && printStructural(cap).replace("changeAuditedCopy", "changeAudited")).toBe(printed);
  });
});
