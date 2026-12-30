// How an event is written where one deployable holds two of a name.
//
// A deployable knows an event by its bare name.  Where it holds two of one name,
// its view (`src/ir/plan/shared-names.ts`) names both `<Context>.<Event>`, the
// type a broker envelope carries.  A declared name never holds a dot, so the
// name alone says which form it is, and every text written from it (a dispatch
// tag, an outbox type, a destination, a browser frame) is right as it stands.
// Generated code cannot spell a dot in an identifier: `eventIdent` is the one
// place an event's name becomes one.

/** `<Context>.<Event>`; a name already written with its context stays. */
export const qualifiedEvent = (context: string, event: string): string =>
  event.includes(".") ? event : `${context}.${event}`;

/** The name the event is declared under. */
export const declaredEvent = (event: string): string => event.slice(event.lastIndexOf(".") + 1);

/** The event as an identifier of generated code: `Sales.Placed` is `SalesPlaced`. */
export const eventIdent = (event: string): string => event.replace(".", "");

/** The name a declaration has in the model, whatever a deployable's view calls
 *  it: what a message id, a problem code or a stored name is made of. */
export const declaredName = (d: { readonly name: string; readonly declaredAs?: string }): string =>
  d.declaredAs ?? d.name;

/** The name generated code gives an id type, without its `Id`. */
export const idTypeName = (t: {
  readonly targetName: string;
  readonly typeName?: string;
}): string => t.typeName ?? t.targetName;

/** The same, of a list of references (`AssociationIR`). */
export const targetTypeName = (a: {
  readonly targetAgg: string;
  readonly targetTypeName?: string;
}): string => a.targetTypeName ?? a.targetAgg;

/** An event as a key of an object literal. */
export const eventAsKey = (event: string): string =>
  event.includes(".") ? JSON.stringify(event) : event;
