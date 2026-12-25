// How generated node code opens a repository.  Every emitter writes it through
// here, so what a repository is opened with changes in one place
// (`test/system/open-repository-census.test.ts`).

import { type ImportSymbol, ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { repositoryModule } from "./layout.js";

/** The repository class of `aggregate`. */
export const repositorySymbol = (aggregate: string): ImportSymbol =>
  tsNamed(repositoryModule(aggregate), `${aggregate}Repository`);

/** A reference to it. */
export const repositoryRef = (aggregate: string): string => ref(repositorySymbol(aggregate));

/** Open `repository` (its class, as the file spells it) over `handle`, raising its
 *  events through `dispatcher`; all three are expressions in the emitted code. */
export function openRepository(repository: string, handle: string, dispatcher: string): string {
  return `new ${repository}(${handle}, ${dispatcher})`;
}
