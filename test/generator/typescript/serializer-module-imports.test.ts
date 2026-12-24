// Holds D-TYPED-EXITS (docs/decisions/D-TYPED-EXITS.md).
// The node output map refuses the kit's `wire` / `snapshot` outside a serializer
// module, so an emitter cannot mark a domain object as serialized at a route.
import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";

const write = (path: string, text: string) => () => new TsOutputMap("t").set(path, text);
const refused = /only a serializer module/;

describe("the kit's marks", () => {
  const marked = `export const x = ${ref(tsNamed("~/platform/wire", "wire"))}({ a: 1 });\n`;

  it("are importable from a serializer module", () => {
    expect(write("staff/employee.wire.ts", marked)).not.toThrow();
    expect(write("staff/record-wires.ts", marked)).not.toThrow();
  });

  it("are refused anywhere else, however they are imported", () => {
    expect(write("staff-api/routes.ts", marked)).toThrow(refused);
    for (const line of [
      'import { answer, wire as w } from "../platform/wire";',
      'import {\n  answer,\n  snapshot,\n} from "../platform/wire";',
      'import * as kit from "../platform/wire";',
      'export * from "../platform/wire";',
      'const w = (await import("../platform/wire")).wire;',
    ]) {
      expect(write("staff-api/routes.ts", `${line}\n`), line).toThrow(refused);
    }
  });

  it("leave the rest of the kit module to every route", () => {
    const line = 'import { answer, wireList, wirePage, type Wire } from "../platform/wire";\n';
    expect(write("staff-api/routes.ts", line)).not.toThrow();
    // Another module of the same name is not the kit's.
    expect(write("staff-api/routes.ts", 'import { wire } from "./wire";\n')).not.toThrow();
  });
});
