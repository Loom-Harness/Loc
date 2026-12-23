// Cells that validate clean and do not compile, each group owned by an issue.
//
// The list only shrinks.  A fix deletes its group in the same change: a cell
// that no longer fails the way its group says fails the gate.  A new failure is
// fixed, or refused with a `loom.*` diagnostic, not added here.  A cell can be
// in two groups when two defects meet in it.

import type { KnownFailure } from "./register.js";

export const KNOWN_FAILURES: readonly KnownFailure[] = [
  // ── Node: a type in a position ──────────────────────────────────────────
  {
    issue: "#7864",
    what: "a `File[]` read back from its column is `unknown[]`",
    error: /repository\.ts:\d+ TS23(?:22|45) .*'unknown\[\]'/,
    cells: [
      "type/{aggregateField,partField,valueObjectField,payloadField,unionPayloadField,eventField}.File.list",
      "type/{operationParam,operationReturn,createParam,domainService,functionAndDerived}.File.list",
      "type/{workflowParam,commandField,handlerParam,handlerReturn,criterionParam}.File.list",
      "type/{foldedProjection,queryProjection,workflowState}.File.list",
      "storage/{embedded,mikroorm}.File.list",
    ],
  },
  {
    issue: "#7864",
    what: "a list in a GET request is read off one query string value",
    error: /routes\.ts:\d+ TS2339 Property 'map' does not exist on type 'string'/,
    cells: ["type/{queryField,criterionParam}.*.list"],
  },
  {
    issue: "#7864",
    what: "a value object in a GET request is read off one query string value",
    error: /routes\.ts:\d+ TS2339 Property '\w+' does not exist on type 'string'/,
    cells: ["type/queryField.{vo,voMoney,voNest}.{plain,opt}"],
  },
  {
    issue: "#7864",
    what: "a criterion compares a list the aggregate's own table does not hold",
    error: /repository\.ts:\d+ TS2339 Property 'f' does not exist on type 'PgTable/,
    cells: ["type/criterionParam.{id,vo,voMoney,voNest}.list"],
  },
  {
    issue: "#7864",
    what: "a criterion compares a `money[]` or `decimal[]` column with numbers",
    error: /repository\.ts:\d+ TS2769 /,
    cells: ["type/criterionParam.{money,decimal}.list"],
  },
  {
    issue: "#7864",
    what: "an enum a relayed event carries is revived by a name nothing imports",
    error: /host\/workflows\.ts:\d+ TS2304 Cannot find name 'Colour'/,
    cells: ["type/foldedProjection.enum.{opt,list}", "type/foldedProjection.voNest.opt"],
  },
  {
    issue: "#7864",
    what: "a `money[]` or `decimal[]` state column takes strings and is given numbers",
    error: /TS2322 Type '(?:Decimal|number)\[\]' is not assignable to type 'string\[\]'/,
    cells: ["type/{foldedProjection,workflowState}.{money,decimal}.list"],
  },
  {
    issue: "#7864",
    what: "an optional money fold dereferences null",
    error: /host\/projections\.ts:\d+ TS2531 /,
    cells: ["type/foldedProjection.money.opt"],
  },
  {
    issue: "#7864",
    what: "workflow state of this type is not on the state a create builds",
    error:
      /host\/workflows\.ts:\d+ TS2(?:339 Property 'f' does not exist|345 .*'WState|345 .*\{ h: HId; f: string; \}')/,
    cells: [
      "type/workflowState.{money,decimal}.opt",
      "type/workflowState.{vo,voMoney,voNest}.{plain,opt}",
    ],
  },

  // ── Node: storage shapes ────────────────────────────────────────────────
  {
    issue: "#7864",
    what: "an event-sourced aggregate casts a `File` payload it does not decode",
    error: /repository\.ts:\d+ TS2352 /,
    cells: ["storage/eventLog.File.{plain,list}"],
  },
  {
    issue: "#7864",
    what: "a document stores a `File` as a string",
    error: /repository\.ts:\d+ TS2322 /,
    cells: ["storage/document.File.*"],
  },
  {
    issue: "#7864",
    what: "a MikroORM `Colour[]` property is a `string[]`",
    error: /repository\.ts:\d+ TS2322 Type 'string\[\]' is not assignable to type 'Colour\[\]'/,
    cells: ["storage/mikroorm.enum.list"],
  },
  {
    issue: "#7864",
    what: "the MikroORM row hydrates a list column as its element type",
    error: /host\/entities\.ts:\d+ TS23(?:58|67) /,
    cells: ["storage/mikroorm.{datetime,bool}.list"],
  },
  {
    issue: "#7794",
    what: "a value-object list has no storage under this shape",
    error: /repository\.ts:\d+ TS(?:18004|2353|2769) /,
    cells: ["storage/embedded.{vo,voMoney,voNest}.list"],
  },

  // ── Node: what an entry answers or receives ─────────────────────────────
  {
    issue: "#7796",
    what: "an error's `type` field meets the union's tag",
    error: /TS2(?:300|717) .*[Pp]roperty 'type'|TS2300 Duplicate identifier 'type'/,
    cells: ["return/externHandler.errorWithTypeField"],
  },
  {
    issue: "#7785",
    what: "a workflow answers a record whose schemas it does not declare",
    error: /uses '\w+Schema'/,
    cells: ["return/{workflow,startedWorkflow}.aggregateOrError"],
  },
  {
    issue: "#7927",
    what: "two contexts' projections or domain services share a name",
    error:
      /(?:query-projections|host\/services|a\/routes)\.ts:\d+ TS(?:2300|2308|2323|2352|2393|2451) /,
    cells: ["contexts/{projection,domainService}.*"],
  },

  // ── Node: `currentUser` ─────────────────────────────────────────────────
  {
    issue: "#7864",
    what: "a workflow that reads it only in an argument or its answer",
    error: /host\/workflows\.ts:\d+ TS2304 Cannot find name 'currentUser'/,
    cells: ["currentUser/workflowReturn"],
  },

  // ── Node: an author's name an emitter's own local takes ─────────────────
  {
    issue: "#7733",
    what: "the emitter's local and the author's binding meet in one function",
    error:
      /(?:routes|dispatch|workflows)\.ts:\d+ TS(?:2300|2322|2339|2345|2349|2448|2451|2454|2698|7006|7022) /,
    cells: [
      "name/{workflowLet,workflowParam}.{body,deferredDispatcher,dispatchRen,httpCtx,requestLog,requireJsonContentType}",
      "name/{workflowLet,workflowParam}.tx",
      "name/reactorLet.{dispatchRen,loadW0,saveW0,state}",
      "name/commandHandlerLet.{parseIfMatch,recordDomainOperation,requestLog,tx}",
      "name/handlerParam.{deferredDispatcher,httpCtx,params,parseIfMatch,recordDomainOperation}",
      "name/handlerParam.{requestLog,requireJsonContentType,tx}",
      "name/queryHandlerLet.{httpCtx,params}",
      "name/listLet.httpCtx",
      "name/pagedHandlerParam.{hRepository,httpCtx,result}",
    ],
  },

  // ── Node on MikroORM: the behavioural corpus ───────────────────────────
  {
    issue: "#7931",
    what: "a repository read types a `money` or `decimal` parameter as a string",
    error:
      /(?:routes|query-projections)\.ts:\d+ TS2345 Argument of type '(?:Decimal|number)' .* type 'string'/,
    cells: ["corpus/{intrinsics,money-nullable,projection-params,scaffold-projection-params}"],
  },
  {
    issue: "#7931",
    what: "a repository read types an optional parameter as required",
    error: /dispatch\.ts:\d+ TS2345 .*'OrgId \| null'/,
    cells: ["corpus/tenant-links-sharing"],
  },
  {
    issue: "#7931",
    what: "an enum list is read back as a `string[]`",
    error: /repository\.ts:\d+ TS2322 Type 'string\[\]' is not assignable to type 'Skill\[\]'/,
    cells: ["corpus/enum-collection"],
  },
  {
    issue: "#7934",
    what: "a workflow answers its saga row through a cast the row class does not allow",
    error: /host\/workflows\.ts:\d+ TS2352 .*'HoldRow'/,
    cells: ["corpus/{workflow-expected-failure,workflow-tx-continuation}"],
  },

  // ── Node: a type name the modules it lands in already hold ──────────────
  {
    issue: "#8065",
    what: "an author's type named like one a repository module also holds",
    error:
      /^(?:a\/h\.routes|c\/h\.repository|c\/repository-ports|host\/query-projections|host\/workflows)\.ts:\d+ TS\d+ /,
    cells: [
      "landing/aggregate.ORepositoryPort",
      "landing/command.HRepositoryPort",
      "landing/document.{HDoc,HRepositoryPort,LineDoc}",
      "landing/embedded.{HRepositoryPort,LineDoc}",
      "landing/eventLog.HRepositoryPort",
      "landing/mikroorm.{HRepositoryPort,HRow}",
      "landing/queried.HRepositoryPort",
      "landing/table.HRepositoryPort",
      "landing/valueObject.HRepositoryPort",
      "landing/workflow.HRepositoryPort",
    ],
  },
  {
    issue: "#8065",
    what: "an author's type named like one an api module also holds",
    error: /^(?:a\/h\.routes|a\/routes)\.ts:\d+ TS\d+ /,
    cells: [
      "landing/command.{BadProblem,CreateHRequest,CreateHResponse,HOrBadSuccess,HPaged,SetHRequest,SwapHRequest,UpdateHRequest}",
      "landing/document.{CreateHRequest,SetHRequest,UpdateHRequest}",
      "landing/embedded.{CreateHRequest,SetHRequest,UpdateHRequest}",
      "landing/eventLog.CreateHRequest",
      "landing/mikroorm.{CreateHRequest,HPaged,SetHRequest,UpdateHRequest}",
      "landing/queried.{CreateHRequest,HPaged,UpdateHRequest}",
      "landing/table.{CreateHRequest,HPaged,SetHRequest,UpdateHRequest}",
      "landing/valueObject.{CreateHRequest,CreateHResponse,HListResponse,HPaged,UpdateHRequest}",
      "landing/workflow.{CreateHRequest,HPaged,UpdateHRequest}",
    ],
  },
  {
    issue: "#8065",
    what: "an author's type named like one the workflows module also holds",
    error: /^(?:host\/app|host\/boot|host\/workflows)\.ts:\d+ TS\d+ /,
    cells: [
      "landing/event.NoopDomainEventDispatcher",
      "landing/workflow.{DELIVERY_TARGETS,DURABLE_EVENT_TYPES,DeliveryTarget,EventOrigin,FRAME_DESTINATION,InProcessDispatchOptions,OutboxClaim,PARK_UNDESTINED,PICK_DELIVERY,ReferencedInUseError,RunRequest,WInstanceListResponse,WInstanceResponse,WState}",
    ],
  },
  {
    issue: "#8065",
    what: "a module names the author's type and a library or runtime one by reference",
    error: /two imports bind '\w+'/,
    cells: ["landing/folded.{AggregateNotFoundError,NodePgDatabase}"],
  },
  {
    issue: "#8065",
    what: "an author's type named like one a projection module also holds",
    error: /^(?:host\/projections|host\/query-projections)\.ts:\d+ TS\d+ /,
    cells: ["landing/queried.{PqResponse,PqRow}"],
  },
  {
    issue: "#8065",
    what: "an author's type named like one the bus also holds",
    error: /^(?:c\/bus)\.ts:\d+ TS\d+ /,
    cells: ["landing/commandRecord.{BusRequest,NodePgDatabase}"],
  },
  {
    issue: "#8065",
    what: "an aggregate named like a part's response record",
    error: /has no declared '\w+Response' record/,
    cells: ["landing/aggregate.LineResponse"],
  },

  // ── React on shadcn ─────────────────────────────────────────────────────
  {
    issue: "#7864",
    what: "a page renders a `json` value as a node",
    error: /TS2322 Type 'unknown' is not assignable to type 'ReactNode'/,
    cells: [
      "react/{aggregateField,unionPayloadField,operationParam,operationReturn}.json.*",
      "react/{workflowParam,queryProjection,workflowState}.json.*",
      "react/foldedProjection.json.{opt,list}",
      "react/{partField,valueObjectField}.json.{plain,opt}",
    ],
  },
  {
    issue: "#7864",
    what: "an optional enum's form holds an empty string its schema does not",
    error: /src\/pages\/.* TS2(?:322 .*(?:Resolver|"")|345 .*'TFieldValues')/,
    cells: ["react/*.enum.opt"],
  },
  {
    issue: "#7864",
    what: "a form over a required `File` starts it at null",
    error: /TS2(?:322 Type '(?:null'|Control<).*\{ url|345 .*'TFieldValues')/,
    cells: ["react/{valueObjectField,workflowParam}.File.plain"],
  },
  {
    issue: "#7864",
    what: "a link on a detail or instance page is given an absent id",
    error: /(?:detail|instances)\.tsx:\d+ TS2322 .*'undefined' is not assignable to type 'string'/,
    cells: ["react/{valueObjectField,workflowState}.id.opt"],
  },
];
