// The types a ui names: a declaration of a context is known to the frontend by its bare name, and
// only when the backend the frontend is generated against hosts that context.
//
//   - a bare name two contexts declare does not say which is meant (`loom.ambiguous-ui-type`; for
//     a builder `checkBuilderCallType` says it);
//   - two of one name in one ui are one name in the generated app (`loom.foreign-name-clash`),
//     except enums and value objects, which the backend tells apart (`isRenamed`);
//   - a type of a context no backend of the ui hosts has no declaration there
//     (`loom.ui-type-not-served`).
//
// An `X id` is a string wherever it comes from, so none of this concerns it.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { projectNodes } from "../composed-roots.js";
import {
  type BoundedContext,
  type Deployable,
  isAggregate,
  isBoundedContext,
  isBuilderCall,
  isCallSuffix,
  isComponent,
  isEntityPart,
  isEnumDecl,
  isFunctionDecl,
  isNamedType,
  isNameRef,
  isPayloadDecl,
  isPostfixChain,
  isProjection,
  isUi,
  isUiFunction,
  isValueObject,
  type Model,
  type PostfixChain,
  type Ui,
  type ValueObject,
} from "../generated/ast.js";
import { uiHosts } from "../ui-hosts.js";
import { contextValueObjects, inFrontendDecl } from "../ui-value-object.js";
import { isRenamed } from "./foreign-names.js";
import { modelContents } from "./model-contents.js";

const isUiType = (n: AstNode): n is AstNode & { name: string } =>
  isValueObject(n) ||
  isEnumDecl(n) ||
  isAggregate(n) ||
  isEntityPart(n) ||
  isPayloadDecl(n) ||
  isProjection(n);

const homeOf = (n: AstNode): BoundedContext | undefined =>
  AstUtils.getContainerOfType(n, isBoundedContext);

/** The backend a deployable's frontend is generated against: the one it targets, else itself. */
const backendOf = (d: Deployable): Deployable => d.targets?.ref ?? d;

export function checkUiForeignTypes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model))
    if (isPostfixChain(node)) checkBareConstruction(node, model, accept);
  const uses = modelContents(model).flatMap((node) => {
    const use = node.$cstNode && inFrontendDecl(node) ? typeUse(node) : undefined;
    return use ? [use] : [];
  });
  const clashes = new Map<Ui, Map<string, { context: BoundedContext; renamed: boolean }>>();
  let named: Map<string, Set<string>> | undefined;
  for (const { node, property, target, bare } of uses) {
    const home = homeOf(target);
    if (!home) continue;
    const name = target.name;
    const context = home.name;
    const report = <Code extends string>(code: Code, message: string): void =>
      accept("error", message, { node, property: property as never, code });
    if (bare && isNamedType(node)) {
      named ??= contextsByTypeName(model);
      const contexts = [...(named.get(name) ?? [])];
      if (contexts.length > 1) {
        report(
          "loom.ambiguous-ui-type",
          diagMessage("loom.ambiguous-ui-type", {
            name,
            contexts: contexts.map((c) => `'${c}'`).join(", "),
            spellings: contexts.map((c) => `\`${c}.${name}\``).join(" or "),
          }),
        );
        continue;
      }
    }
    const ui = AstUtils.getContainerOfType(node, isUi);
    // A root-level component is generated into every frontend.
    const uis = ui ? [ui] : projectNodes(node).filter(isUi).toArray();
    const unserved = (namesVariant(node) ? [] : uis)
      .flatMap((u) => uiHosts(u).map((d) => ({ ui: u, deployable: d, backend: backendOf(d) })))
      .find(({ backend }) => !backend.contextRefs.some((c) => c.$refText === context));
    if (unserved) {
      report(
        "loom.ui-type-not-served",
        diagMessage("loom.ui-type-not-served", {
          name,
          context,
          ui: unserved.ui.name,
          deployable: unserved.deployable.name,
          backend: unserved.backend.name,
        }),
      );
      continue;
    }
    if (!ui) continue;
    const held = clashes.get(ui) ?? new Map();
    clashes.set(ui, held);
    const first = held.get(name) ?? { context: home, renamed: isRenamed(target) };
    held.set(name, first);
    if (first.context.name !== context && !(first.renamed && isRenamed(target)))
      report(
        "loom.foreign-name-clash",
        diagMessage("loom.foreign-name-clash#ui-types", {
          name,
          ui: ui.name,
          first: first.context.name,
          context,
        }),
      );
  }
}

/** `Price(9, "EUR")` in a page constructs a value object by its bare name.  Where
 *  the backend of a ui hosts two of the name, that does not say which. */
function checkBareConstruction(call: PostfixChain, model: Model, accept: ValidationAcceptor): void {
  const ui = AstUtils.getContainerOfType(call, isUi);
  if (!ui || !isNameRef(call.head) || !isCallSuffix(call.suffixes[0])) return;
  const { name } = call.head;
  // What the page may call by that name before a value object.
  const nearer = projectNodes(model).some(
    (n) =>
      (isComponent(n) || isUiFunction(n) || isFunctionDecl(n)) && n.name === name && !homeOf(n),
  );
  if (nearer) return;
  const homes = projectNodes(model)
    .filter((n): n is ValueObject => isValueObject(n) && n.name === name)
    .toArray()
    .flatMap((v) => homeOf(v)?.name ?? []);
  for (const d of uiHosts(ui)) {
    const hosted = homes.filter((h) => backendOf(d).contextRefs.some((c) => c.$refText === h));
    if (hosted.length < 2) continue;
    accept(
      "error",
      diagMessage("loom.ambiguous-value-object", {
        name,
        contexts: hosted.map((c) => `'${c}'`).join(", "),
        spellings: hosted.map((c) => `\`${c}.${name} { … }\``).join(" or "),
      }),
      { node: call.head, code: "loom.ambiguous-value-object" },
    );
    return;
  }
}

/** The declaration `node` names, when it is a type annotation or a builder. */
function typeUse(node: AstNode) {
  if (isNamedType(node)) {
    const target = node.target?.ref;
    if (!target || !isUiType(target)) return undefined;
    return { node, property: "target", target, bare: !node.target.$refText.includes(".") };
  }
  if (!isBuilderCall(node)) return undefined;
  const [target, other] = contextValueObjects(node);
  return target && !other ? { node, property: "type", target, bare: false } : undefined;
}

/** The type of a `match` arm names an outcome of the matched value, so whether the backend serves
 *  it is settled where that value is read or called. */
const namesVariant = (node: AstNode): boolean => node.$container?.$containerProperty === "varType";

/** The names of the contexts declaring each type name. */
function contextsByTypeName(model: Model): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const n of projectNodes(model)) {
    const home = isUiType(n) ? homeOf(n) : undefined;
    if (!home || !isUiType(n)) continue;
    out.set(n.name, (out.get(n.name) ?? new Set()).add(home.name));
  }
  return out;
}
