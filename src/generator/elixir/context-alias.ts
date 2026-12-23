/** The standard modules the fixed part of a handler or workflow module names. */
const NAMED_BY_MODULE = new Set(["Ecto", "Enum", "Exception", "Logger", "Map", "Repo"]);

/** How a handler or workflow module names its context: `alias Shop.Billing`,
 *  then `Billing.get_order(id)`.  The alias would hide a module the body already
 *  names by that word (a context called `Map`), or the app's own root
 *  (`Shop.Shop`); the context is then aliased `as: Context`. */
export function contextAliasOf(
  contextModule: string,
  body: string,
): { alias: string; apply: (text: string) => string } {
  const segments = contextModule.split(".");
  const name = segments.at(-1)!;
  const qualified = new RegExp(`(?<![\\w.])${contextModule.replaceAll(".", "\\.")}(?!\\w)`, "g");
  const rest = body.replace(qualified, "");
  const hides =
    name === segments[0] ||
    NAMED_BY_MODULE.has(name) ||
    new RegExp(`(?<![\\w.])${name}(?!\\w)`).test(rest);
  const as = hides ? "Context" : name;
  return {
    alias: hides ? `alias ${contextModule}, as: Context` : `alias ${contextModule}`,
    apply: (text) => text.replace(qualified, as),
  };
}
