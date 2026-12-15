// M-FT.24, the OpenAPI half: an operation returning `T or <Error>` publishes
// the contract it SERVES, identically on all five backends.
//
// What every backend serves (unchanged by this gate, and pinned at runtime by
// the `operation-returns` corpus row's behavioural legs):
//   - a success arm → 200, the tagged body `{ "type": "string", "value": … }`;
//   - an `error` arm → its resolved status (`httpStatus` override, else the
//     stdlib default) as `application/problem+json`, with the arm's fields
//     merged into the problem body (`resource`, `attemptedCode`).
//
// What every backend PUBLISHED before this fix: the whole union, error arm
// included, as the 200 schema, and plain `ProblemDetails` (which has no
// `resource`) at the error arm's status.  A client generated from any of the
// five documents typed a 200 that can never carry `NotFound`, and a 404 that
// cannot carry the fields it does.  Schemathesis' response-conformance check
// could not see it either: the 404 body is a valid ProblemDetails, and the 200
// never carries the error arm.
//
// What they publish now (one split, `opUnionResponses` in
// `src/generator/_payload/union-wire.ts`, rendered per backend):
//   - 200 → `<Union>Success`: a tagged `oneOf` over the success arms only;
//   - <arm status> → `anyOf: [ProblemDetails, <Tag>Problem]`, where
//     `<Tag>Problem` = ProblemDetails + the arm's fields, required.
//
// The assertions read each backend's EMITTED source, normalised to one shape,
// so the five-way comparison is structural and not a string match on one
// dialect.  The booted documents were checked by hand on all five when this
// landed (node/.NET/java/python served `/openapi.json`, elixir via
// `mix openapi.spec.json`) and agreed with the shape below.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { elixirDocumentedOperations } from "../_helpers/elixir-openapi-ops.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { javaDocumentedRoutes, javaRequiredSets } from "../_helpers/java-openapi-annotations.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string): string => `
system RU {
  subdomain D {
    context Shop with scaffoldHandlers {
      error NotFound { resource: string, attemptedCode: string }
      error OutOfStock { sku: string }
      aggregate Order {
        code: string
        reserved: bool
        operation reject(): string or NotFound { return NotFound { resource: code, attemptedCode: code } }
        operation hold(): string or OutOfStock { return OutOfStock { sku: code } }
      }
      repository Orders for Order { }
    }
  }
  api A with scaffoldApi(of: D) { httpStatus OutOfStock -> 409 }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Shop]
    dataSources: [st]
    serves: A
    port: 4000
  }
}`;

/** One backend's published contract for the two union operations, normalised:
 *  per op, the 200 component's name + the wire tags its arms carry, and per
 *  declared error-arm status, the components the `anyOf` offers; per problem
 *  component, its required arm fields. */
interface Published {
  ops: Record<string, { success: string; successTags: string[]; errors: Record<string, string[]> }>;
  problems: Record<string, string[]>;
}

const EXPECTED: Published = {
  ops: {
    reject: {
      success: "stringOrNotFoundSuccess",
      successTags: ["string"],
      errors: { "404": ["NotFoundProblem", "ProblemDetails"] },
    },
    hold: {
      success: "stringOrOutOfStockSuccess",
      successTags: ["string"],
      errors: { "409": ["OutOfStockProblem", "ProblemDetails"] },
    },
  },
  problems: {
    NotFoundProblem: ["attemptedCode", "resource"],
    OutOfStockProblem: ["sku"],
  },
};

const OPS = ["reject", "hold"] as const;

async function files(platform: string): Promise<Map<string, string>> {
  return generateSystemFiles(SOURCE(platform));
}

function fileEnding(out: Map<string, string>, suffix: string): string {
  if (suffix.endsWith(".py")) {
    const py = pyFile(out, suffix);
    if (py !== undefined) return py;
  }
  const key = dotnetPaths(out, suffix)[0];
  if (!key) throw new Error(`no emitted file ends with ${suffix}`);
  return out.get(key)!;
}

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
const sorted = (xs: Iterable<string>): string[] => [...xs].sort();
const all = (re: RegExp, s: string): string[] => [...s.matchAll(re)].map((m) => m[1]!);

/** The JSON-schema dialect python and java bake: tags of a `oneOf`, required
 *  arm fields of an `allOf: [$ref ProblemDetails, {…}]`, refs of an `anyOf`. */
const jsonTags = (schema: { oneOf: { properties: { type: { enum: string[] } } }[] }): string[] =>
  schema.oneOf.map((a) => a.properties.type.enum[0]!);
const jsonProblemRequired = (schema: { allOf: { required?: string[] }[] }): string[] =>
  sorted(schema.allOf.flatMap((p) => p.required ?? []));
const jsonAnyOfRefs = (schema: { anyOf: { $ref: string }[] }): string[] =>
  sorted(schema.anyOf.map((r) => r.$ref.replace("#/components/schemas/", "")));

function fromNode(out: Map<string, string>): Published {
  const src = fileEnding(out, "a/routes.ts");
  const ops: Published["ops"] = {};
  for (const op of OPS) {
    const i = src.indexOf(`operationId: "${op}Order"`);
    const route = src.slice(i, src.indexOf("async (httpCtx)", i));
    const success = route.match(/200: \{[^\n]*schema: (\w+) \}/)![1]!;
    const decl = src.match(new RegExp(`const ${success} = (.*)\\.openapi`))![1]!;
    const errors: Record<string, string[]> = {};
    for (const m of route.matchAll(/(\d{3}): \{[^\n]*schema: z\.union\(\[([\w, ]+)\]\)/g)) {
      errors[m[1]!] = sorted(m[2]!.split(", "));
    }
    ops[op] = { success, successTags: all(/z\.literal\("([^"]+)"\)/g, decl), errors };
  }
  const problems: Published["problems"] = {};
  for (const m of src.matchAll(/const (\w+Problem) = ProblemDetails\.extend\(\{ (.*) \}\)/g)) {
    problems[m[1]!] = sorted(
      m[2]!
        .split(/, (?=\w+: )/)
        .filter((f) => !/\.(optional|nullish)\(\)/.test(f))
        .map((f) => f.split(":")[0]!),
    );
  }
  return { ops, problems };
}

function fromPython(out: Map<string, string>): Published {
  const src = fileEnding(out, "app/platform/http/problem.py");
  const routes = fileEnding(out, "app/http/order_routes.py");
  // Each body is a `DeclaredSchema` model carrying its JSON schema; the route
  // names the models in its own `responses=`.
  const components = Object.fromEntries(
    [...src.matchAll(/^class (\w+)\(DeclaredSchema\):\n {4}wire_schema: [^=]+= (.*)$/gm)].map(
      (m) => [m[1]!, JSON.parse(m[2]!)],
    ),
  );
  const ops: Published["ops"] = {};
  for (const op of OPS) {
    const decorator = routes.split("\n").find((l) => l.includes(`operation_id="${op}Order"`))!;
    const success = decorator.match(/200: \{"model": (\w+)/)![1]!;
    const errors: Record<string, string[]> = {};
    for (const m of decorator.matchAll(
      /(\d{3}): \{"model": [^{]*"content": (\{"application\/problem\+json":\{"schema":\{"anyOf":\[[^\]]*\]\}\}\})/g,
    )) {
      errors[m[1]!] = jsonAnyOfRefs(JSON.parse(m[2]!)["application/problem+json"].schema);
    }
    ops[op] = { success, successTags: jsonTags(components[success]!), errors };
  }
  const problems = Object.fromEntries(
    Object.entries(components)
      .filter(([n]) => n.endsWith("Problem"))
      .map(([n, sc]) => [n, jsonProblemRequired(sc)]),
  );
  return { ops, problems };
}

function fromJava(out: Map<string, string>): Published {
  const routes = javaDocumentedRoutes(out);
  // Class simple name -> published schema name + the @Schema argument text.
  const schemas = new Map<string, { name: string; args: string }>();
  for (const [path, src] of out) {
    if (!path.endsWith(".java")) continue;
    for (const m of src.matchAll(
      /@io\.swagger\.v3\.oas\.annotations\.media\.Schema\(([^\n]*)\)\s*\n\s*public (?:sealed interface|record) (\w+)/g,
    )) {
      const name = m[1]!.match(/(?:^|, )name = "([^"]+)"/)?.[1] ?? m[2]!;
      schemas.set(m[2]!, { name, args: m[1]! });
    }
  }
  const published = (cls: string): string => {
    const hit = schemas.get(cls);
    if (!hit) throw new Error(`java: no @Schema on ${cls}`);
    return hit.name;
  };
  const ops: Published["ops"] = {};
  for (const op of OPS) {
    const route = [...routes].find(([k]) => k.startsWith("post ") && k.endsWith(`/${op}`))?.[1];
    expect(route, `java: no documented route for ${op}`).toBeDefined();
    const successClass = route!.successSchema!;
    const oneOf = schemas.get(successClass)!.args.match(/oneOf = \{([^}]*)\}/)![1]!;
    const successTags = [...oneOf.matchAll(/(\w+)\.class/g)].map(
      (m) =>
        schemas.get(m[1]!)!.args.match(/allowableValues = \{"([^"]+)"\}/)?.[1] ??
        out
          .get(dotnetPaths(out, `/${m[1]}.java`)[0]!)!
          .match(/allowableValues = \{"([^"]+)"\}/)![1]!,
    );
    const errors: Record<string, string[]> = {};
    for (const [status, ext] of route!.errorAnyOf) {
      errors[String(status)] = sorted(["ProblemDetails", ...ext.map(published)]);
    }
    ops[op] = { success: published(successClass), successTags, errors };
  }
  const problems = Object.fromEntries(
    [...javaRequiredSets(out)].filter(([n]) => n.endsWith("Problem")),
  );
  return { ops, problems };
}

/** .NET publishes through Swashbuckle alone (D-OPENAPI-FRAMEWORK-NATIVE), read
 *  here off the source metadata the schema generator reads: the 200's
 *  `[ProducesResponseType]` record, that record's `[JsonDerivedType]` tags, and
 *  the record each error status declares.  Swashbuckle composes `oneOf`
 *  (polymorphism) but never `anyOf`, so an error-arm status declares the open
 *  `ProblemDetails` body alone — which accepts exactly the bodies
 *  `anyOf: [ProblemDetails, <Tag>Problem]` accepts — and publishes no
 *  `<Tag>Problem` component. */
function fromDotnet(out: Map<string, string>): Published {
  const ctrl = fileEnding(out, "Api/OrdersController.cs");
  const ops: Published["ops"] = {};
  for (const op of OPS) {
    const i = ctrl.indexOf(`[HttpPost("{id}/${op}")]`);
    const block = ctrl.slice(i, ctrl.indexOf("public async", i));
    const success = block.match(/\[ProducesResponseType\(typeof\([\w.]*?(\w+)\), 200\)\]/)![1]!;
    const unionFile = [...out.entries()].find(
      ([k, v]) => k.endsWith(".cs") && v.includes(`public abstract record ${success} `),
    )![1];
    const decl = unionFile.slice(0, unionFile.indexOf(`public abstract record ${success} `));
    const attrs = decl.slice(decl.lastIndexOf("[JsonPolymorphic"));
    const errors: Record<string, string[]> = {};
    for (const m of block.matchAll(
      /\[ProducesResponseType\(typeof\((\w+)\), (\d{3}), "application\/problem\+json"\)\]/g,
    )) {
      // Only the error-arm statuses are compared; the route's other refusals
      // are the shared matrix's, not this split's.
      if (m[2]! in EXPECTED.ops[op]!.errors) {
        errors[m[2]!] = [m[1] === "ProblemResponse" ? "ProblemDetails" : m[1]!];
      }
    }
    ops[op] = { success: lowerFirst(success), successTags: all(/, "([^"]+)"\)\]/g, attrs), errors };
  }
  return { ops, problems: {} };
}

/** The contract every backend publishes, with each error-arm status read the way
 *  a validator reads it: \`anyOf: [ProblemDetails, <Tag>Problem]\` accepts the
 *  same bodies as the open \`ProblemDetails\` alone, so both spellings compare
 *  as \`ProblemDetails\`, and the arm problem components drop out. */
function asAccepted(pub: Published): Published {
  const ops: Published["ops"] = {};
  for (const [op, o] of Object.entries(pub.ops)) {
    const errors: Record<string, string[]> = {};
    for (const status of Object.keys(o.errors)) errors[status] = ["ProblemDetails"];
    ops[op] = { ...o, errors };
  }
  return { ops, problems: {} };
}

function fromElixir(out: Map<string, string>): Published {
  const documented = elixirDocumentedOperations(out);
  const moduleFile = (alias: string): string =>
    fileEnding(out, `/schemas/${alias.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase()}.ex`);
  const ops: Published["ops"] = {};
  for (const op of OPS) {
    const block = documented.get(`post /api/orders/{id}/${op}`)!;
    const successAlias = block.match(/200 => [\s\S]*?schema: \w+\.\w+\.Schemas\.(\w+)\}/)![1]!;
    const errors: Record<string, string[]> = {};
    for (const m of block.matchAll(/(\d{3}) => [^\n]*anyOf: \[([^\]]*)\]/g)) {
      errors[m[1]!] = sorted(all(/Schemas\.(\w+)/g, m[2]!));
    }
    ops[op] = {
      success: lowerFirst(successAlias),
      successTags: all(
        /type: %OpenApiSpex\.Schema\{type: :string, enum: \["([^"]+)"\]\}/g,
        moduleFile(successAlias),
      ),
      errors,
    };
  }
  const problems: Published["problems"] = {};
  for (const [path, body] of out) {
    const m = path.match(/\/schemas\/(\w+)_problem\.ex$/);
    if (!m) continue;
    const name = body.match(/title: "(\w+)"/)![1]!;
    problems[name] = sorted(all(/:(\w+)/g, body.match(/required: \[([^\]]*)\]/)![1]!));
  }
  return { ops, problems };
}

const EXTRACT: Record<string, (out: Map<string, string>) => Published> = {
  node: fromNode,
  python: fromPython,
  java: fromJava,
  dotnet: fromDotnet,
  elixir: fromElixir,
};

describe("M-FT.24 — an op-return union's error arm is published as a problem, not a 200 arm", () => {
  for (const [platform, extract] of Object.entries(EXTRACT)) {
    if (platform === "dotnet") continue;
    it(`${platform}: 200 = success arms only; the error arm's status = ProblemDetails | <Tag>Problem`, async () => {
      expect(extract(await files(platform))).toEqual(EXPECTED);
    });
  }

  it("dotnet: 200 = success arms only; the error arm's status = ProblemDetails", async () => {
    expect(fromDotnet(await files("dotnet"))).toEqual(asAccepted(EXPECTED));
  });

  it("all five publish the same split", async () => {
    const published = await Promise.all(
      Object.entries(EXTRACT).map(
        async ([p, extract]) => [p, asAccepted(extract(await files(p)))] as const,
      ),
    );
    const [ref, ...rest] = published;
    for (const [p, pub] of rest) expect(pub, `${p} vs ${ref![0]}`).toEqual(ref![1]);
  });
});
