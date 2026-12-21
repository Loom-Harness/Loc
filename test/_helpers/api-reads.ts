// Rewrites the aggregate-shaped reads of a ui model (`Shop.Customer.all`,
// `Shop.Product.byId(id)`, headed by the ui's api param `Shop: ShopApi`) into the api
// reads the reference pair (React on the shadcn pack) renders (`ShopApi.allCustomer()`,
// `ShopApi.getProductById(id: id)`).  A model shared across frontends keeps its
// aggregate-shaped reads for every other target; this is applied only to the reference pair's.

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** True when the model's web deployable renders React on a shadcn design pack. */
export function rendersOnReferencePair(src: string): boolean {
  const designs = [...src.matchAll(/design:\s*"?([A-Za-z]+)(?:@v\d+)?"?/g)].map((m) => m[1]);
  return (
    designs.length > 0 &&
    designs.every((d) => d === "shadcn") &&
    !/framework:\s*(vue|svelte|angular)/.test(src) &&
    !/platform:\s*(feliz|flutter|elixir)/.test(src)
  );
}

export function apiReads(src: string): string {
  const handles = [...src.matchAll(/\bapi\s+(\w+)\s*:\s*(\w+)\b/g)];
  if (handles.length === 0) return src;
  let out = src.replace(/\bcontext\s+(\w+)\s*\{/g, "context $1 has handlers {");
  for (const [, param, api] of handles as unknown as [string, string, string][]) {
    out = out
      .replace(
        new RegExp(`\\b${param}\\.(\\w+)\\.byId\\((\\w+)\\)`, "g"),
        (_m, agg: string, id: string) => `${api}.get${upper(agg)}ById(id: ${id})`,
      )
      .replace(
        new RegExp(`\\b${param}\\.(\\w+)\\.all\\b(\\(\\))?`, "g"),
        (_m, agg: string) => `${api}.all${upper(agg)}()`,
      )
      .replace(
        /\b(\w+)\.history\((\w+)\)/g,
        (_m, agg: string, id: string) => `${api}.get${agg}History(id: ${id})`,
      );
  }
  return out;
}

/** `src` as the reference pair renders it, otherwise unchanged. */
export function forReferencePair(src: string): string {
  return rendersOnReferencePair(src) ? apiReads(src) : src;
}
