// Statement null-narrowing: an `if`'s block, the rest of a body after a
// `precondition` or an early-return guard. A region that can change the path
// before the use (a write to it, or an operation call when it is aggregate state) does not
// narrow, and a `requires` does not narrow (it is checked at the route).

import { describe, expect, it } from "vitest";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const sys = (members: string) => `
system Demo {
  subdomain S {
    context C {
      valueObject Addr { city: string }
      aggregate R has crud {
        name: string
        note: string?
        addr: Addr?
        operation touch() { name := "t" }
        ${members}
      }
    }
  }
}`;

async function codes(members: string): Promise<string[]> {
  const { diagnostics } = await parseString(sys(members), { validate: true });
  return lspCodes(diagnostics);
}

const NULLABLE = "loom.nullable-receiver";

describe("statement narrowing — admitted", () => {
  it.each([
    [
      "a call before the test in the same condition",
      "private operation wipe(): bool { note := null  return true } operation a() { if wipe() and note != null { name := note.trim() } }",
    ],
    [
      "a test repeated after the call",
      "private operation wipe(): bool { note := null  return true } operation a() { if note != null and wipe() and note != null { name := note.trim() } }",
    ],
    [
      "a parameter, which no operation changes",
      "private operation wipe(): bool { note := null  return true } operation a(o: string?) { if o != null and wipe() { name := o.trim() } }",
    ],
    [
      "a pure call after the test",
      'function ok(): bool = name != "" operation a() { if note != null and ok() { name := note.trim() } }',
    ],
    [
      "an `if != null` block, param",
      "operation a(o: string?) { if o != null { name := o.trim() } }",
    ],
    [
      "an `if != null` block, `this.` field",
      "operation a() { if this.note != null { name := this.note.trim() } }",
    ],
    [
      "the else block of `if == null`",
      'operation a() { if note == null { name := "" } else { name := note.trim() } }',
    ],
    [
      "an else-if after `if == null`",
      'operation a() { if note == null { name := "" } else if name == "" { name := note.trim() } }',
    ],
    [
      "the rest of a body after a precondition",
      "operation a() { precondition note != null  name := note.trim() }",
    ],
    [
      "the rest of a body after an early return",
      'operation a(o: string?): string { if o == null { return "" }  return o.trim() }',
    ],
    [
      "a nested block inside the narrowed region",
      'operation a() { if note != null { if name == "" { name := note.trim() } } }',
    ],
    [
      "a param across an operation call",
      "operation a(o: string?) { if o != null { touch()  name := o.trim() } }",
    ],
    [
      "the value an assignment to the path itself reads",
      "operation a() { if note != null { note := note.trim() } }",
    ],
    [
      "a use before the write, in a block of its own",
      'operation a() { precondition note != null  if name == "" { note := note.trim() }  note := null }',
    ],
  ])("%s", async (_what, op) => {
    expect(await codes(op)).toEqual([]);
  });
});

describe("statement narrowing — refused", () => {
  it.each([
    [
      "after the `if` block",
      'operation a() { if note != null { name := "x" }  name := note.trim() }',
    ],
    ["the then block of `if == null`", "operation a() { if note == null { name := note.trim() } }"],
    ["a `requires` guard", "operation a() requires note != null { name := note.trim() }"],
    [
      "a region that writes the path",
      "operation a() { if note != null { note := null  name := note.trim() } }",
    ],
    [
      "a region that writes a prefix of the path",
      "operation a() { if addr != null { addr := null  name := addr.city } }",
    ],
    [
      "a `this.` path written by its bare name",
      "operation a() { if this.note != null { note := null  name := this.note.trim() } }",
    ],
    [
      "a use after a write that read the path",
      "operation a() { if note != null { note := note.trim()  name := note.trim() } }",
    ],
    [
      "a use after a write in an earlier block",
      'operation a() { precondition note != null  if name == "" { note := null }  name := note.trim() }',
    ],
    [
      "a use that calls an operation while it assigns the path",
      'private operation wipe(): string { note := null  return "" } operation a() { if note != null { note := wipe() + note.trim() } }',
    ],
    [
      "aggregate state across an operation call",
      "operation a() { if note != null { touch()  name := note.trim() } }",
    ],
    [
      "an operation call after the test in an `if`",
      "private operation wipe(): bool { note := null  return true } operation a() { if note != null and wipe() { name := note.trim() } }",
    ],
    [
      "an operation call after the test in a `precondition`",
      "private operation wipe(): bool { note := null  return true } operation a() { precondition note != null and wipe()  name := note.trim() }",
    ],
    [
      "an operation call after the test in an early return",
      "private operation wipe(): bool { note := null  return true } operation a(): int { if note == null or not wipe() { return 1 }  name := note.trim()  return 2 }",
    ],
    [
      "an operation call after the test in a nested chain",
      'private operation wipe(): bool { note := null  return true } operation a() { if (note != null and wipe()) and name != "" { name := note.trim() } }',
    ],
    [
      "an operation call after the test in a `? :`",
      'private operation wipe(): bool { note := null  return true } operation a() { name := (note != null and wipe()) ? note.trim() : "" }',
    ],
    [
      "an `if == null` guard that does not return",
      'operation a() { if note == null { name := "" }  name := note.trim() }',
    ],
  ])("%s", async (_what, op) => {
    expect(await codes(op)).toContain(NULLABLE);
  });
});

describe("a null test that ended says why, and what to write", () => {
  const messages = async (body: string): Promise<string[]> => {
    const { errors } = await parseString(
      `system Demo { subdomain S { context C { aggregate Order has crud {
        name: string
        tag: string?
        contains lines: Line[]
        entity Box { city: string  operation move(to: string) { city := to } }
        entity Box2 { city: string  operation move(to: string) { city := to } }
        entity Line {
          qty: int  note: string?
          contains box: Box?
          contains box2: Box2
          operation touch() { note := null }
          operation wiped(): bool { note := null  return true }
        }
        private operation prune() { lines := lines.where(l => l.qty > 0) }
        private operation take(s: string) { name := s }
        operation go(line: Line id): string { let l = lines.get(line)  ${body}  return "" }
      } } } }`,
      { validate: true },
    );
    return errors;
  };
  const ended = (path: string, by: string) =>
    `The null test of '${path}' no longer holds here: '${by}' runs after it and may change '${path}'.`;
  const takeIt = (path: string, name: string) =>
    `Take the value right after the test, \`let ${name} = ${path}\`, and use '${name}' from there on.`;

  it.each([
    ["a result", "if l.note != null { prune()  return l.note }", "l.note", "prune()", "note"],
    [
      "a call in the condition",
      "if l.note != null and l.wiped() { return l.note }",
      "l.note",
      "l.wiped()",
      "note",
    ],
    [
      "an assignment",
      "if l.note != null { l.touch()  name := l.note }",
      "l.note",
      "l.touch()",
      "note",
    ],
    [
      "an argument",
      "precondition l.note != null  prune()  take(l.note)",
      "l.note",
      "prune()",
      "note",
    ],
    [
      "an operand",
      'if l.note != null { prune()  return l.note + "x" }',
      "l.note",
      "prune()",
      "note",
    ],
    [
      "a member read",
      "if l.note != null { prune()  name := l.note.trim() }",
      "l.note",
      "prune()",
      "note",
    ],
    [
      "a branch",
      'if l.note != null { prune()  return name == "" ? l.note : "b" }',
      "l.note",
      "prune()",
      "note",
    ],
    ["a field of the row", "if tag != null { prune()  return tag }", "tag", "prune()", "found"],
    ["a write", "if tag != null { tag := null  return tag }", "tag", "tag := null", "found"],
  ])("%s", async (_what, body, path, by, name) => {
    const found = await messages(body);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`${ended(path, by)} ${takeIt(path, name)}`);
  });

  it.each([
    ["a call", 'if l.box != null { prune()  l.box.move("a") }'],
    ["a write of a part", 'if l.box != null { prune()  l.box.city := "a" }'],
  ])("%s has to reach the stored part", async (_what, body) => {
    const found = await messages(body);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(
      `${ended("l.box", "prune()")} Do this before 'prune()', or test 'l.box' again after it.`,
    );
  });

  it.each([
    [
      "the value taken before the call",
      "if l.note != null { let note = l.note  prune()  return note }",
    ],
    [
      "the test repeated",
      "if l.note != null { prune()  precondition l.note != null  return l.note }",
    ],
    ["a part's operation before the call", 'if l.box != null { l.box.move("a")  prune() }'],
  ])("%s is taken", async (_what, body) => {
    expect(await messages(body)).toEqual([]);
  });

  /** A body of the part `Line`, which is handed another line. */
  const inLine = async (body: string): Promise<string[]> => {
    const { errors } = await parseString(
      `system Demo { subdomain S { context C { aggregate Order has crud {
        name: string
        contains lines: Line[]
        contains spare: Spare?
        entity Spare {
          city: string  note: string?
          contains box: Box?
          operation move(to: string) { city := to }
        }
        entity Box { w: int  label: string?  operation widen(by: int) { w += by } }
        entity Line {
          must: string  note: string?
          contains box: Box?
          derived firstNote: string? = note
          derived boxLabel: string? = box != null ? box.label : null
          operation wipe() { note := null }
          operation go(o: Line) { ${body} }
        }
        operation all(line: Line id) { let l = lines.get(line)  l.go(l) }
      } } } }`,
      { validate: true },
    );
    return errors;
  };

  it.each([
    ["a call", "note", "wipe()"],
    ["a write of its own field", "note", "note := null"],
    ["a call, for a derived member", "firstNote", "wipe()"],
  ])("a part handed in as a parameter may be the one a body runs on: %s", async (_what, m, by) => {
    const found = await inLine(`if o.${m} != null { ${by}  must := o.${m} }`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(ended(`o.${m}`, by));
  });

  it("a reference bound in parentheses is one all the same", async () => {
    const found = await messages(
      "let p = (lines.get(line))  if p.note != null { l.touch()  name := p.note }",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(ended("p.note", "l.touch()"));
  });

  it.each([
    ["the part that holds it", 'if l.box != null { l.box.move("a")  l.box.move("b") }'],
    ["another kind of part", 'if l.note != null { l.box2.move("a")  name := l.note }'],
  ])("an operation of a part does not change %s", async (_what, body) => {
    expect(await messages(body)).toEqual([]);
  });

  it.each([
    ["its holder", "if box != null { box.widen(1)  box.widen(2) }"],
    ["a field of its holder", "if note != null and box != null { box.widen(1)  must := note }"],
  ])("in a part, one of a part inside does not change %s", async (_what, body) => {
    expect(await inLine(body)).toEqual([]);
  });

  it("an operation of a part changes that part's own fields", async () => {
    const found = await inLine(
      "if box != null { if box.label != null { box.widen(1)  must := box.label } }",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(ended("box.label", "box.widen(1)"));
  });

  it("an operation of a part changes what a derived member reads out of it", async () => {
    const found = await inLine(
      "if box != null { if boxLabel != null { box.widen(1)  must := boxLabel } }",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(ended("boxLabel", "box.widen(1)"));
  });

  it("says nothing of a test where there was none", async () => {
    expect((await messages("prune()  return l.note")).join()).not.toContain("null test");
  });
});
