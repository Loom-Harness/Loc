// The empty value of a non-optional strong-id claim: the system principal an
// event reactor runs as carries every claim empty, and the emitted id is a
// nominal type, so the zero identity goes through its construction syntax.
// The seed is decided once; each backend owns the import of the id class,
// behind the same `claimsReferenceIds` gate its claim types go through.

import { javaProjectRef } from "../_imports/java.js";

const ZERO_GUID = "00000000-0000-0000-0000-000000000000";

/** The emitted language an id construction is rendered into. */
export type ZeroIdLang = "csharp" | "python" | "java";

/** `<Target>Id` built around the zero identity.  Unqualified on purpose: the
 *  caller adds the id class's import.  On java it is a project reference, which
 *  the import finalizer spells. */
export function zeroIdExpr(t: { targetName: string }, lang: ZeroIdLang): string {
  const cls = `${t.targetName}Id`;
  switch (lang) {
    // python's ids are `NewType("<T>Id", str)`.
    case "python":
      return `${cls}("${ZERO_GUID}")`;
    case "csharp":
      return `new ${cls}(System.Guid.Empty)`;
    // `java.util.UUID` is spelled out rather than imported: the import set
    // is derived from the claim TYPES, and this seed is the only place a
    // UUID appears for an id whose own class already hides it.
    case "java":
      return `new ${javaProjectRef(cls, "id")}(new java.util.UUID(0L, 0L))`;
    default: {
      const never: never = lang;
      throw new Error(`unhandled zero-id language: ${String(never)}`);
    }
  }
}
