/** The name of a deployable outside the model, in dashes: the folder its
 *  generated project lives in, its compose service and that service's host, its
 *  contract file.  A `storage` that compose runs as a service is named the same
 *  way.  It is the exact suffix set an api-e2e vitest title can carry
 *  (` against <serviceSlug>`), which `ddd verify` undoes when joining results
 *  onto the requirements graph.  Consecutive capitals stay together
 *  (`APIGateway` → `apigateway`), unlike `naming.snake`. */
export function serviceSlug(name: string): string {
  return identifierSlug(name).replace(/_/g, "-");
}

/** {@link serviceSlug} in underscores, for a name that has to be an identifier:
 *  a Postgres database or role, which a dash would force into quotes, and the
 *  middle of an environment variable. */
export function identifierSlug(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}
