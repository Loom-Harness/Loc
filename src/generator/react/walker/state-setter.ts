import { upperFirst } from "../../../util/naming.js";

/** The setter of the `useState` cell `name` (`note` → `setNote`), at its declaration and at every
 *  write.  Reserved spelling, settled by `spellLocals`: an action, a parameter or another cell of
 *  the page may be called `setNote`. */
export const reactStateSetter = (name: string): string => `__set${upperFirst(name)}__0`;

/** The binding that holds the current value of the cell `name` (`useCell`), under the same rule. */
export const reactStateNow = (name: string): string => `__${name}Now__0`;
