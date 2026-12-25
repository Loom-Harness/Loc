/** The rows of a list read: node answers a page of them, a frozen backend the
 *  bare list. */
export function listedRows<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)) {
    return (body as { items: T[] }).items;
  }
  throw new Error(`expected a list or {items:[…]} envelope, got: ${JSON.stringify(body)}`);
}
