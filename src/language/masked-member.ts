// Which members of an aggregate or part the api may answer `null` for because a
// `mask unless` hides them from the caller: the masked fields, and every derived
// value and function computed from one.  A page reads such a member as a value
// that may be absent.
//
// It goes by name: a derived value that mentions a masked field counts, wherever
// the mention stands.  What each caller is shown is the label flow's answer
// (`src/ir/enrich/mask-flow.ts`).

import { AstUtils } from "langium";
import {
  type Aggregate,
  type EntityPart,
  isDerivedProp,
  isEntityPart,
  isFunctionDecl,
  isMemberSuffix,
  isNameRef,
  isProperty,
} from "./generated/ast.js";

export function maskHides(entity: Aggregate | EntityPart, member: string): boolean {
  return hidden(membersOf(entity), member, new Set());
}

type Member = (Aggregate | EntityPart)["members"][number];

/** The members of a part, or of an aggregate with the bases it extends. */
function membersOf(entity: Aggregate | EntityPart): Member[] {
  const out: Member[] = [];
  const seen = new Set<Aggregate | EntityPart>();
  for (let e: Aggregate | EntityPart | undefined = entity; e && !seen.has(e); ) {
    seen.add(e);
    out.push(...e.members);
    e = isEntityPart(e) ? undefined : e.superType?.ref;
  }
  return out;
}

function hidden(members: readonly Member[], name: string, asked: Set<string>): boolean {
  if (asked.has(name)) return false;
  asked.add(name);
  return members.some((m) => {
    // A value computed over the parts reads their masked fields (`lines.sum(l => l.cost)`).
    if (isEntityPart(m))
      return m.members.some((x) => isProperty(x) && x.name === name && x.maskUnless);
    if (!("name" in m) || m.name !== name) return false;
    if (isProperty(m)) return m.maskUnless !== undefined;
    if (!isDerivedProp(m) && !isFunctionDecl(m)) return false;
    return AstUtils.streamAst(m).some(
      (n) =>
        (isNameRef(n) && hidden(members, n.name, asked)) ||
        (isMemberSuffix(n) && hidden(members, n.member, asked)),
    );
  });
}
