// Every planted leak still edits the text it names.  The gate itself runs once a
// night (`exit-proof.test.ts`), so without this a change to the emitter that
// moves the text, or leaves it only at another rule's gate, turns that run red a
// day later.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { exitGateSource } from "./exit-model.js";
import { memberGateSource } from "./member-model.js";
import { MEMBER_PLANTED_LEAKS, PLANTED_LEAKS } from "./planted-leaks.js";

describe.each([
  { model: "exit", source: exitGateSource, leaks: PLANTED_LEAKS },
  { model: "member", source: memberGateSource, leaks: MEMBER_PLANTED_LEAKS },
])("the planted leaks on the $model model", ({ source, leaks }) => {
  it("each edit the one place they name in the generated node app", async () => {
    const files = await generateSystemFiles(source());
    const wrong = leaks.flatMap((leak) =>
      leak.edits.flatMap((e) => {
        const places = (files.get(`d/${e.file}`) ?? "").split(e.find).length - 1;
        return places === 1 || (e.everywhere && places > 1)
          ? []
          : [`${leak.name}: ${e.file} has ${places} place(s) with ${e.find}`];
      }),
    );
    expect(wrong).toEqual([]);
  });
});
