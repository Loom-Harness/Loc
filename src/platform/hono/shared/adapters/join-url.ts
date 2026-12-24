/** `joinUrl`, emitted into each module that calls another service: the call path
 *  is APPENDED to the base URL's own path (docs/resources.md), where
 *  `new URL(path, base)` would replace it. */
export const JOIN_URL_TS: readonly string[] = [
  `/** \`path\` appended to \`base\`, keeping any path \`base\` itself carries. */`,
  `function joinUrl(base: string, path: string): URL {`,
  `  return new URL(base.replace(/\\/+$/, "") + "/" + path.replace(/^\\/+/, ""));`,
  `}`,
  ``,
];
