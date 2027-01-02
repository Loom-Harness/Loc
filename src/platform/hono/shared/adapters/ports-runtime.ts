// The node runtime of ports (target-language.md §10), for a deployable that
// hosts a context declaring one:
//
//   platform/resources/ports.ts — generated every time:
//     * one interface per port (`Billing$PaymentGateway`) and one settings
//       type per adapter (`StripeGatewaySettings`);
//     * the settings read from their environment variables at boot
//       (`adapterSettings`); a missing one logs `config_missing` and stops
//       the process;
//     * `ports`, each hosted port's bound adapter (`portBinding`);
//     * `callPort`, which every call on a port goes through: an effect gets
//       its key (`beginPortKeys` sets the base; `PORT_EFFECT_KEY_BASES`), the
//       call runs under `PORT_CALL_TIMEOUT_MS` inside a span, and a throw or a
//       timeout is logged (`port_call_failed`) and rethrown as
//       `UpstreamFailed`, which the error ladder answers with
//       `UPSTREAM_FAILED` (502);
//   adapters/<adapter>.ts — the hand-written adapter, written once
//       (`hatchStub`); its stub throws, so an unfilled adapter answers 502.
//
// A deployable with no port emits neither file.  `platform/resources/port-kit.ts`
// (`portKitSource`) holds `UpstreamFailed`, which a mailer client raises too.

import { ref } from "../../../../generator/_imports/symbol.js";
import {
  refType,
  type TsDeclaration,
  tsDeclSlot,
  tsLocal,
  tsNamed,
} from "../../../../generator/_imports/ts.js";
import { renderHonoBaseLogCall } from "../../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES, tsSignatureName } from "../../../../generator/_symbols/plan.js";
import { renderOperationReturnType } from "../../../../generator/typescript/emit/aggregate.js";
import { barrel, NODE_MODULES, resourceFile } from "../../../../generator/typescript/layout.js";
import { renderTsType } from "../../../../generator/typescript/render-expr.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { EFFECT_KEY_SEPARATOR } from "../../../../ir/plan/effect-key.js";
import {
  adapterBaseUrl,
  adapterSettings,
  PORT_CALL_TIMEOUT_MS,
  portBinding,
} from "../../../../ir/plan/index.js";
import type {
  AdapterIR,
  BoundedContextIR,
  DeployableIR,
  PortIR,
  PortOperationIR,
  SystemIR,
  TypeIR,
} from "../../../../ir/types/loom-ir.js";
import { dedupeByName } from "../../../../util/dedupe.js";
import { emissionSink } from "../../../../util/emission-sink.js";
import { hatchStub } from "../../../../util/hatch.js";
import { escapeTsIdent, lowerFirst, snake, upperFirst } from "../../../../util/naming.js";

/** `adapters/<kebab>.ts`, the hand-written adapter file. */
function adapterFilePath(adapter: string): string {
  return `adapters/${snake(adapter).replace(/_/g, "-")}.ts`;
}

/** The generated interface a port's adapter implements. */
/** The factory an adapter's hand-written file exports. */
function adapterSymbol(a: AdapterIR) {
  return tsNamed(`~/${adapterFilePath(a.name).replace(/\.ts$/, "")}`, adapterFactory(a));
}

function portInterfaceName(context: string, port: string): string {
  return `${context}$${port}`;
}

const settingsTypeName = (a: AdapterIR): string => `${upperFirst(a.name)}Settings`;
// An imported name, not a local: it is spelled as the module exports it, and the
// import finalizer aliases it where another symbol shares it.
const adapterFactory = (a: AdapterIR): string => escapeTsIdent(lowerFirst(a.name));

/** A type of a port's signature.  A record it names is declared in this module. */
const signatureType = (t: TypeIR): string =>
  renderTsType(t, (kind, name) =>
    kind === "entity" ? ref(tsLocal(name, name)) : refType(tsNamed(barrel("value-objects"), name)),
  );

function settingTs(t: TypeIR): string {
  const base = t.kind === "optional" ? t.inner : t;
  const ts = base.kind === "primitive" && base.name === "int" ? "number" : signatureType(base);
  return t.kind === "optional" ? `${ts} | undefined` : ts;
}

function opSignature(op: PortOperationIR, ctx: BoundedContextIR): string {
  const params = op.params.map(
    (p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${signatureType(p.type)}`,
  );
  if (op.kind === "effect") params.push("opts: { idempotencyKey: string }");
  const ret = op.returnType ? renderOperationReturnType(op.returnType, ctx, signatureType) : "void";
  return `${tsSignatureName(op.name)}(${params.join(", ")}): Promise<${ret}>`;
}

function portInterface(context: string, port: PortIR, ctx: BoundedContextIR): string[] {
  return [
    `/** The \`${context}.${port.name}\` port: what its adapter implements.  An`,
    ` *  effect receives its effect key as \`opts.idempotencyKey\`; send it to the`,
    ` *  provider so a retried call does not repeat the effect. */`,
    `export interface ${portInterfaceName(context, port.name)} {`,
    ...port.operations.map((op) => `  ${opSignature(op, ctx)};`),
    `}`,
  ];
}

/** The plain object shapes of the payload records, for the port signatures that name
 *  one: a payload has no domain class on this backend.  A built-in record
 *  (`DeadLetterResponse`, `CanResult`) and a system-level one is each context's own
 *  copy; two records a context declares never share a name on one deployable
 *  (`loom.hosted-type-name-collision`). */
const payloadDecls = (ctxs: readonly BoundedContextIR[]): TsDeclaration[] =>
  dedupeByName(ctxs.flatMap((ctx) => ctx.payloads ?? []))
    .filter((pl) => !pl.variants)
    .map((pl) => ({
      name: pl.name,
      lines: [
        `export interface ${pl.name} { ${pl.fields.map((f) => `${f.name}: ${signatureType(f.type)}`).join("; ")} }`,
      ],
    }));

/** `platform/resources/port-kit.ts`: the time limit of an outside call, the failure
 *  it raises, and the calls type of a hand-written body's ports.  A module of its own that binds no
 *  model name, so a domain record of the same name is imported beside them under
 *  an alias. */
export function portKitSource(): string {
  return [
    `/** A port as a hand-written body calls it: an effect without its options,`,
    ` *  which the generated wrapper supplies. */`,
    `export type PortCallsOf<I> = {`,
    `  [K in keyof I]: I[K] extends (...a: infer P) => infer R`,
    `    ? (...a: P extends [...infer A, { idempotencyKey: string }] ? A : P) => R`,
    `    : never;`,
    `};`,
    "",
    `/** A call on an outside system that failed: a port call in a way its`,
    ` *  operation does not declare, a mail, or a resource call.  The request answers 502. */`,
    `export class UpstreamFailed extends Error {`,
    `  readonly port: string;`,
    `  readonly op: string;`,
    `  constructor(port: string, op: string, cause: unknown) {`,
    "    super(`${port}.${op} failed`, { cause });",
    `    this.name = "UpstreamFailed";`,
    `    this.port = port;`,
    `    this.op = op;`,
    `  }`,
    `}`,
    "",
    `/** Run \`work\`, given up after ${PORT_CALL_TIMEOUT_MS / 1000} seconds.  Its signal then ends what it`,
    ` *  still waits for, so that no socket is held for an answer nobody reads. */`,
    `export async function withinLimit<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {`,
    `  const abort = new AbortController();`,
    `  let timer: ReturnType<typeof setTimeout> | undefined;`,
    `  try {`,
    `    return await Promise.race([`,
    `      work(abort.signal),`,
    `      new Promise<never>((_, reject) => {`,
    `        timer = setTimeout(() => {`,
    `          const late = new Error("timed out after ${PORT_CALL_TIMEOUT_MS} ms");`,
    `          reject(late);`,
    `          abort.abort(late);`,
    `        }, ${PORT_CALL_TIMEOUT_MS});`,
    `      }),`,
    `    ]);`,
    `  } finally {`,
    `    clearTimeout(timer);`,
    `  }`,
    `}`,
    "",
    `/** Run a call on an outside system within the limit: a failure is logged and`,
    ` *  raised as \`UpstreamFailed\`.  What \`run\` answers, an absent read included, passes. */`,
    `export function upstreamCall<T>(`,
    `  port: string,`,
    `  op: string,`,
    `  run: (signal: AbortSignal) => Promise<T>,`,
    `): Promise<T> {`,
    `  return upstreamTransfer(port, op, () => withinLimit(run));`,
    `}`,
    "",
    `/** \`upstreamCall\` without the limit, for a file's bytes: how long they take`,
    ` *  depends on the file.  The client that moves them ends a silent store's call. */`,
    `export async function upstreamTransfer<T>(port: string, op: string, run: () => Promise<T>): Promise<T> {`,
    `  try {`,
    `    return await run();`,
    `  } catch (err) {`,
    `    if (err instanceof UpstreamFailed) throw err;`,
    `    ${T.requestLog}().error({ event: "port_call_failed", port, op, error: String(err) });`,
    `    throw new UpstreamFailed(port, op, err);`,
    `  }`,
    `}`,
    "",
  ].join("\n");
}

/** The files a deployable's ports need, or none when it hosts no port. */
export function emitPortsRuntime(
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly BoundedContextIR[],
): Map<string, string> {
  const out = emissionSink("ports-runtime");
  const bindings = portBinding(sys, d).filter((b) => b.adapters.length === 1);
  if (bindings.length === 0) return out;
  const ctxOf = (name: string): BoundedContextIR => contexts.find((c) => c.name === name)!;
  const adapters = bindings.map((b) => b.adapters[0]!);

  const interfaces = bindings.flatMap((b) => [
    ...portInterface(b.context, b.port, ctxOf(b.context)),
    "",
  ]);
  const settingsTypes = adapters.flatMap((a) => {
    const fields = adapterSettings(a).map(
      (s) => `  ${s.name}${s.optional ? "?" : ""}: ${settingTs(s.type)};`,
    );
    if (a.use) fields.push("  /** The `use:` storage's base URL. */", "  baseUrl: string;");
    return [`export interface ${settingsTypeName(a)} {`, ...fields, `}`, ""];
  });

  const settingValues = adapters.flatMap((a) => {
    const entries = adapterSettings(a).map((s) => {
      const base = s.type.kind === "optional" ? s.type.inner : s.type;
      const kind = base.kind === "primitive" ? base.name : "string";
      return `  ${s.name}: setting(${JSON.stringify(s.env)}, ${s.optional}, ${JSON.stringify(kind)}),`;
    });
    const url = adapterBaseUrl(a, sys);
    if (url) entries.push(`  baseUrl: process.env.${url.env} || ${JSON.stringify(url.fallback)},`);
    return [`const ${adapterFactory(a)}Settings = {`, ...entries, `} as ${settingsTypeName(a)};`];
  });

  const byContext = new Map<string, string[]>();
  bindings.forEach((b, i) => {
    const list = byContext.get(b.context) ?? [];
    list.push(
      `    ${b.port.name}: ${ref(adapterSymbol(adapters[i]!))}(${adapterFactory(adapters[i]!)}Settings),`,
    );
    byContext.set(b.context, list);
  });
  const portsValue = [...byContext].flatMap(([c, lines]) => [`  ${c}: {`, ...lines, `  },`]);
  // What a hand-written body's `ctx.ports` holds: each operation of each
  // bound port, called through `callPort` so it is keyed, timed and answered
  // like a Loom body's call; the key is the wrapper's, not the body's.
  const callsValue = [...byContext].flatMap(([c]) => [
    `  ${c}: {`,
    ...bindings
      .filter((b) => b.context === c)
      .flatMap((b) => [
        `    ${b.port.name}: {`,
        ...b.port.operations.map((op) => {
          const effect = op.kind === "effect";
          const target = `ports.${c}.${b.port.name}.${op.name}`;
          return effect
            ? `      ${op.name}: (...a) => callPort(${JSON.stringify(b.port.name)}, ${JSON.stringify(op.name)}, true, (opts) => ${target}(...a, opts)),`
            : `      ${op.name}: (...a) => callPort(${JSON.stringify(b.port.name)}, ${JSON.stringify(op.name)}, false, () => ${target}(...a)),`;
        }),
        `    },`,
      ]),
    `  },`,
  ]);
  const callsType = [...byContext].flatMap(([c]) => {
    const ps = bindings.filter((b) => b.context === c);
    return [
      `  ${c}: { ${ps.map((b) => `${b.port.name}: ${T.PortCallsOf}<${portInterfaceName(c, b.port.name)}>`).join("; ")} };`,
    ];
  });
  const portsType = [...byContext].flatMap(([c]) => {
    const ps = bindings.filter((b) => b.context === c);
    return [
      `  ${c}: { ${ps.map((b) => `${b.port.name}: ${portInterfaceName(c, b.port.name)}`).join("; ")} };`,
    ];
  });

  const sep = JSON.stringify(EFFECT_KEY_SEPARATOR);
  const lines = [
    `// Auto-generated.  The ports this app uses and the adapters bound`,
    `// to them.  Regenerated on every build; the adapters themselves live in`,
    `// adapters/ and are yours.`,
    "",
    tsDeclSlot(payloadDecls(contexts), [""]),
    ...interfaces,
    ...settingsTypes,
    `const missing: string[] = [];`,
    `function setting(env: string, optional: boolean, kind: string): unknown {`,
    `  const raw = process.env[env];`,
    `  if (raw === undefined || raw === "") {`,
    `    if (!optional) missing.push(env);`,
    `    return undefined;`,
    `  }`,
    `  if (kind === "int") return Number(raw);`,
    `  if (kind === "bool") return raw === "true";`,
    `  return raw;`,
    `}`,
    "",
    ...settingValues,
    "",
    `if (missing.length > 0) {`,
    `  ${renderHonoBaseLogCall("configMissing", `setting: "adapters", vars: missing`).replace("baseLogger", `${T.baseLogger}`)}`,
    `  process.exit(1);`,
    `}`,
    "",
    `/** Each hosted port's bound adapter. */`,
    `export const ports: {`,
    ...portsType,
    `} = {`,
    ...portsValue,
    `};`,
    "",
    `const keyScope = new ${ref(tsNamed("node:async_hooks", "AsyncLocalStorage"))}<{ base: string; position: number }>();`,
    "",
    `/** Start the effect keys of one body under \`base\` (platform/effect-keys.ts). */`,
    `export function beginPortKeys(base: string): void {`,
    `  keyScope.enterWith({ base, position: 0 });`,
    `}`,
    "",
    `function keys(): { base: string; position: number } {`,
    `  let scope = keyScope.getStore();`,
    `  if (!scope) {`,
    `    scope = { base: ${ref(tsNamed("node:crypto", "randomUUID"))}(), position: 0 };`,
    `    keyScope.enterWith(scope);`,
    `  }`,
    `  return scope;`,
    `}`,
    "",
    `function nextKey(step: string): string {`,
    `  const scope = keys();`,
    `  return scope.base + ${sep} + step + ${sep} + scope.position++;`,
    `}`,
    "",
    `/** The base of this execution's effect keys: what a hand-written body`,
    ` *  receives as \`ctx.idempotencyKey\`. */`,
    `export function currentKeyBase(): string {`,
    `  return keys().base;`,
    `}`,
    "",
    `/** One call on a port: an effect gets its key, the call runs under a`,
    ` *  ${PORT_CALL_TIMEOUT_MS / 1000}-second limit inside a span, and a throw or a timeout becomes`,
    ` *  \`UpstreamFailed\`.  A declared error is a returned value, not a throw. */`,
    `export async function callPort<R>(`,
    `  port: string,`,
    `  op: string,`,
    `  effect: boolean,`,
    `  call: (opts: { idempotencyKey: string }) => Promise<R>,`,
    `): Promise<R> {`,
    '  const opts = { idempotencyKey: effect ? nextKey(`${port}.${op}`) : "" };',
    "  const span = " + `${T.tracer}` + ".startSpan(`${port}.${op}`);",
    `  try {`,
    `    const result = await ${T.withinLimit}(() => call(opts));`,
    `    span.setStatus({ code: ${T.SpanStatusCode}.OK });`,
    `    return result;`,
    `  } catch (err) {`,
    `    ${T.requestLog}().error({ event: "port_call_failed", port, op, error: String(err) });`,
    `    span.setStatus({ code: ${T.SpanStatusCode}.ERROR });`,
    `    throw new ${T.UpstreamFailed}(port, op, err);`,
    `  } finally {`,
    `    span.end();`,
    `  }`,
    `}`,
    "",
    `/** Each hosted port's operations as a hand-written body calls them. */`,
    `export const portCalls: {`,
    ...callsType,
    `} = {`,
    ...callsValue,
    `};`,
  ];
  // An id type renders as `Ids.<Agg>Id`; spelled through the namespace
  // symbol, the module imports `Ids` exactly when a port names an id.
  out.set(resourceFile("ports"), `${lines.join("\n").replace(/\bIds\./g, `${TT.Ids}.`)}\n`);

  for (const [i, a] of adapters.entries()) {
    const b = bindings[i]!;
    out.set(
      adapterFilePath(a.name),
      hatchStub(renderAdapterStub(a, b.context, b.port), `${b.context}.${a.name}`),
    );
  }
  return out;
}

function renderAdapterStub(a: AdapterIR, context: string, port: PortIR): string {
  const iface = portInterfaceName(context, port.name);
  const msg = `adapter '${a.name}' is not implemented — fill in ${adapterFilePath(a.name)}`;
  const methods = port.operations.map((op) => {
    const params = op.params.map((p) => `_${p.name}`);
    if (op.kind === "effect") params.push("_opts");
    return [
      `    async ${op.name}(${params.join(", ")}) {`,
      `      throw new Error(${JSON.stringify(msg)});`,
      `    },`,
    ].join("\n");
  });
  return `// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it.  Implement each operation of the
// \`${context}.${port.name}\` port against the outside system.  An effect receives
// its effect key as \`opts.idempotencyKey\`: send it with the request so a
// retried call does not repeat the effect.  Return a declared error as a
// value; anything you throw answers 502.  For an address a user typed in, call
// \`fetchOutside\` (${NODE_MODULES.fetchOutside}), never \`fetch\`: it refuses the
// addresses only this server can reach.
import type { ${iface}, ${settingsTypeName(a)} } from "~/${resourceFile("ports").replace(/\.ts$/, "")}";

export function ${adapterFactory(a)}(_settings: ${settingsTypeName(a)}): ${iface} {
  return {
${methods.join("\n")}
  };
}
`;
}
