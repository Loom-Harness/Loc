// Which of two routes answers a request both fit, and the order a router that
// takes the first match registers them in.
//
// The OpenAPI document promises that a fixed path is matched before a templated
// one.  The rule is read segment by segment: at the first segment where one
// route is fixed and the other a parameter, the fixed one is the closer.  So
// `/signs/summary` comes before `/signs/{name}`, whatever order the model
// declares them in.  Two routes with the same pattern have no order; a model
// that mounts both is refused (`loom.serves-route-duplicate`).

/** A route by its method and its path, parameters spelled `{name}` or `:name`. */
export interface RouteAt {
  readonly method: string;
  readonly path: string;
}

const segments = (path: string): string[] => path.split("/").filter((s) => s !== "");
const isParam = (segment: string): boolean => segment.includes("{") || segment.startsWith(":");

/** Whether one request path fits both routes. */
function shareAPath(a: RouteAt, b: RouteAt): boolean {
  const [x, y] = [segments(a.path), segments(b.path)];
  return (
    a.method.toLowerCase() === b.method.toLowerCase() &&
    x.length === y.length &&
    x.every((s, i) => isParam(s) || isParam(y[i]!) || s === y[i])
  );
}

/** Whether `a` answers the requests that fit `b` as well. */
export function answersBefore(a: RouteAt, b: RouteAt): boolean {
  if (!shareAPath(a, b)) return false;
  const [x, y] = [segments(a.path), segments(b.path)];
  const i = x.findIndex((s, n) => isParam(s) !== isParam(y[n]!));
  return i >= 0 && !isParam(x[i]!);
}

/** `items` with each route moved after those that answer before it: a list with
 *  no such pair out of order comes back as it is. */
export function inMatchOrder<T>(items: readonly T[], at: (item: T) => RouteAt): T[] {
  const closer = new Map(items.map((r) => [r, items.filter((o) => answersBefore(at(o), at(r)))]));
  const out = new Set<T>();
  const place = (r: T): void => {
    if (out.has(r)) return;
    // A closer route has its first difference earlier, so this ends.
    for (const o of closer.get(r) ?? []) place(o);
    out.add(r);
  };
  for (const r of items) place(r);
  return [...out];
}

/** The route among `routes` that answers `method path`, a request's own path. */
export function routeAnswering<T>(
  routes: readonly T[],
  at: (item: T) => RouteAt,
  request: RouteAt,
): T | undefined {
  const asked = segments(request.path);
  const fits = routes.filter((r) => {
    const { method, path } = at(r);
    const own = segments(path);
    return (
      method.toLowerCase() === request.method.toLowerCase() &&
      own.length === asked.length &&
      own.every((s, i) => isParam(s) || s === asked[i])
    );
  });
  return inMatchOrder(fits, at)[0];
}

/** The order one app mounts its routers in, where each api has its own router
 *  and `mounted` are the app's other routes, mounted after them: per route of
 *  `apis`, 0 for the router mounted ahead of `mounted`, and one more for each
 *  router another file's closer route makes it wait for. */
export function mountRounds<T>(
  apis: readonly (readonly T[])[],
  at: (item: T) => RouteAt,
  mounted: readonly RouteAt[],
): Map<T, number> {
  const api = new Map(apis.flatMap((routes, i) => routes.map((r) => [r, i] as const)));
  const rounds = new Map<T, number>();
  // A closer route comes earlier in match order, so its round is known.
  for (const r of inMatchOrder([...api.keys()], at)) {
    let round = mounted.some((m) => answersBefore(m, at(r))) ? 1 : 0;
    for (const [o, n] of rounds) {
      if (answersBefore(at(o), at(r)))
        round = Math.max(round, api.get(o) === api.get(r) ? n : n + 1);
    }
    rounds.set(r, round);
  }
  return rounds;
}
