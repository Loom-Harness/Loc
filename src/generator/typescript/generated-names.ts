// The names the node backend chooses for what it derives from a model
// declaration.  Each is a symbol (`tsGenerated`): the declaration and every use
// write it through here, and the finalizer moves it aside in every file when
// the model has a type of that name.

import { ref } from "../_imports/symbol.js";
import { refType, tsGenerated, tsImportSlot } from "../_imports/ts.js";
import { barrel, repositoryModule } from "./layout.js";

const repository = (agg: string) => tsGenerated(repositoryModule(agg), `${agg}Repository`);

/** Aggregate `agg`'s repository class, as a value. */
export const repositoryClass = (agg: string): string => ref(repository(agg));

/** Aggregate `agg`'s repository class, in a type position. */
export const repositoryType = (agg: string): string => refType(repository(agg));

/** Where a module's import of `agg`'s repository goes. */
export const repositoryImport = (agg: string): string => tsImportSlot(repositoryModule(agg));

/** The module every importer reads the repository ports by — its own
 *  context's ports from inside a context, the host's outside one. */
const PORT_POOL_MODULE = barrel("repository-ports");

/** Aggregate `agg`'s repository port: the interface its repository implements
 *  and the domain layer is typed against. */
export const repositoryPort = (agg: string): string =>
  refType(tsGenerated(PORT_POOL_MODULE, `${agg}RepositoryPort`));

/** Where a module's import of the repository ports goes. */
export const repositoryPortImport = (): string => tsImportSlot(PORT_POOL_MODULE);
