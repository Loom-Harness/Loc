// A generated name moves aside for a model type of the same name, and spells
// alike in every file of a project (D-RESERVED-GENERATED-NAMES).

import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { finalizeTsModule, refType, tsGenerated } from "../../../src/generator/_imports/ts.js";
import { NameScope } from "../../../src/generator/_symbols/scope.js";

const repo = tsGenerated("~/c/h.repository", "HRepository");
const declaring = `import { HRepository } from "./model";\nexport class ${ref(repo)} { of(x: HRepository) {} }`;
const using = `const r: ${refType(repo)} = new ${ref(repo)}();`;

describe("tsGenerated", () => {
  it("keeps its name in a project whose model does not take it", () => {
    const names = new NameScope(["H"]);
    expect(finalizeTsModule(using, { path: "a/x.ts", names })).toBe(
      `import { HRepository } from "../c/h.repository";\nconst r: HRepository = new HRepository();`,
    );
  });

  it("moves aside alike where it is declared and where it is imported", () => {
    const names = new NameScope(["H", "HRepository"]);
    expect(finalizeTsModule(declaring, { path: "c/h.repository.ts", names })).toBe(
      `import { HRepository } from "./model";\nexport class _HRepository { of(x: HRepository) {} }`,
    );
    expect(finalizeTsModule(using, { path: "a/x.ts", names })).toBe(
      `import { _HRepository } from "../c/h.repository";\nconst r: _HRepository = new _HRepository();`,
    );
  });

  it("skips an aside name the model also takes", () => {
    expect(new NameScope(["A", "_A"]).spell("A")).toBe("__A");
  });
});
