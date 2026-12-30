// The node kit's wait for a database that is away, for a test that runs a generated
// module out of its project.  Imported by a computed path: the kit's own imports
// (`~/…`) resolve in the kit's typecheck project, not in the toolchain's.

interface Kit {
  awaitDatabase: unknown;
  loggedText: unknown;
  DatabaseUnavailable: new (cause: unknown) => Error;
}

const load = (file: string): Promise<Partial<Kit>> =>
  import(/* @vite-ignore */ new URL(`../../kit/node/platform/${file}.ts`, import.meta.url).href);

export async function kitDatabase(): Promise<Kit> {
  return {
    ...(await load("await-database")),
    ...(await load("obs/database")),
    ...(await load("obs/quiet")),
  } as Kit;
}

/** The generated module's own reading of a broker message, for a test that cuts one
 *  transport out of it. */
export const envelopeIn = (text: string): unknown => JSON.parse(text);

/** What a delivery fails with while its database is away. */
export async function databaseAway(): Promise<Error> {
  const { DatabaseUnavailable } = await kitDatabase();
  return new Error("Failed query", {
    cause: new DatabaseUnavailable(new Error("connect ECONNREFUSED")),
  });
}
