// The names an operation form's dialog goes by, shared by the page shell that
// declares it and the use the walker writes.

import { escapeTsIdent, lowerFirst, upperFirst } from "../../util/naming.js";
import type { OperationFormState } from "./walker-core.js";

/** The dialog's component name and its mutation's local; the second form of one
 *  write on a page is numbered. */
export function opDialogNames(state: Pick<OperationFormState, "op" | "nth" | "local">): {
  opPascal: string;
  opCamel: string;
} {
  const nth = state.nth ?? "";
  return {
    opPascal: `${upperFirst(state.op.name)}${nth}`,
    opCamel: state.local ?? escapeTsIdent(`${lowerFirst(state.op.name)}${nth}`),
  };
}

/** The values a call gives, as the object the dialog takes. */
export const givenObject = (given: NonNullable<OperationFormState["given"]>): string =>
  `{ ${given.map((g) => `${g.name}: ${g.value}`).join(", ")} }`;
