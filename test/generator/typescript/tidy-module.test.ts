// How the parts of a finished module meet: absence and spelling, with no effect a booted
// tier could observe.
import { describe, expect, it } from "vitest";
import { tidyTsModule } from "../../../src/generator/_imports/tidy.js";

describe("tidyTsModule", () => {
  it("imports from a module once, and keeps its types apart", () => {
    const text = `import { a } from "./kit";
import type { T } from "./kit";
import { b } from "./other";
import { b as c, a } from "./kit";

a(b, c);
`;
    expect(tidyTsModule(text, { oneLine: true })).toBe(`import { a, b as c } from "./kit";
import type { T } from "./kit";
import { b } from "./other";

a(b, c);
`);
    expect(tidyTsModule(text)).toContain('import {\n  a,\n  b as c,\n} from "./kit";\n');
  });

  it("puts a blank line after a function, and none into a template literal", () => {
    const text = `function a() {
}
/** b */
export function b() {
  return \`
}
kept\`;
}

const c = 1;
`;
    expect(tidyTsModule(text)).toBe(text.replace("}\n/** b", "}\n\n/** b"));
  });
});
