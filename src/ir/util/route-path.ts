// The `{token}` names of a route path.

/** The `{token}` names of a route path, in path order. */
export function routePathTokens(path: string): string[] {
  return [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
}
