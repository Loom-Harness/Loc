// A page's call on an api operation, as lowering resolves it and the frontend
// contract completes it.

import type { TypeIR } from "./types.js";

/** A call a page or component body makes on an api declaration, by the operation's id.  The
 *  operation is resolved against the api's derived operation set at lowering, so a backend or
 *  frontend emitter renders it without re-resolving the receiver.  `params` are in the
 *  operation's declared order; the call's `args` bind to them by `argNames`. */
export interface PageApiOpIR {
  apiName: string;
  /** `ApiOperationIR.id`. */
  operationId: string;
  method: string;
  /** Absolute wire path, `API_BASE_PATH` included. */
  path: string;
  params: readonly {
    name: string;
    location: "path" | "query" | "body";
    type: TypeIR;
    /** The slot's name on the wire: the field's own, or the one an
     *  explicit route's binding gives it (`text: query "q"`). */
    wire: string;
  }[];
  errorStatuses: readonly number[];
  /** A link to a link-only route in a ui with a tenant switcher: the URL
   *  carries the tab's tenant (`src/ir/plan/link-tenant.ts`).  Set in the
   *  frontend contract. */
  tenantLink?: true;
  /** The columns a paged read sorts by, where the page's address holds its `sortKey:`.
   *  Set in the frontend contract. */
  sortColumns?: readonly string[];
  /** On the subject of a `match await`: the request the route parses and
   *  what it answers (`awaitedWrite`, `src/ir/plan/awaited-result.ts`).
   *  Set in the frontend contract. */
  sent?: PageApiSent;
  /** The operation's kind (`ApiOperationIR.kind`): a read (`getById`, `find`) or a write. */
  kind: "create" | "getById" | "destroy" | "operation" | "gateProbe" | "find" | "route";
  /** The aggregate the operation belongs to; empty for an explicit `route`. */
  aggregate: string;
  /** Its name on the aggregate: `create`, `byId`, `delete`, its own, or the find's (`all`: the list). */
  verb: string;
  /** The workflow a `route` operand starts (`WorkflowForm { SalesApi.startShip }`). */
  startsWorkflow?: string;
  /** The aggregate whose create's route a `route` is (`RouteOperation.creates`). */
  creates?: string;
  /** The aggregate whose destroy's route a `route` is (`RouteOperation.destroys`). */
  destroys?: string;
  /** What an explicit `route` answers: its handler's return type.  Absent on every other kind. */
  responseType?: TypeIR;
  /** NAMED, not sent (`OperationForm { SalesApi.shipOrder(id: id) }`): the form sends it, with
   *  the arguments the call gives and the fields it asks for. */
  bare?: true;
  /** A `find` answering one page: the call also takes `pagingControls` (`ir/plan/page-calls.ts`). */
  paged?: true;
}

/** An awaited write's request and answer, as a client sends and reads them. */
export interface PageApiSent {
  /** The context whose names the request and the answer use. */
  context: string;
  params: readonly {
    name: string;
    location: "path" | "query" | "body";
    type: TypeIR;
    wire: string;
  }[];
  /** What the route answers; absent when it answers nothing. */
  answer?: TypeIR;
  /** The answer crosses as `{ id }`. */
  idObject?: true;
  /** The write is guarded by the row version the client read (`If-Match`). */
  ifMatch?: true;
  /** On the operand of a form (`formWriteOf`, `src/ir/plan/form-write.ts`). */
  form?: PageApiForm;
}

/** What a form does with the fields of the write it sends. */
export interface PageApiForm {
  /** The request record the route sends. */
  record?: string;
  /** The fields that name the record it changes, each with its aggregate. */
  subjects: readonly PageApiFormSubject[];
  /** The fields that change a stored field of that record. */
  stored: readonly string[];
}

export interface PageApiFormSubject {
  readonly param: string;
  readonly aggregate: string;
}
