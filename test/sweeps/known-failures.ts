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
      "storage/embedded.File.list",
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
    what: "a folded money value object is parsed by a schema nothing imports",
    error: /host\/projections\.ts:\d+ TS2304 Cannot find name 'moneySchema'/,
    cells: ["type/foldedProjection.{voMoney,voNest}.opt"],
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
    issue: "#4321",
    what: "a MikroORM `File` property is a string",
    error: /repository\.ts:\d+ TS23(?:22|52) /,
    cells: ["storage/mikroorm.File.*"],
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
    error: /repository\.ts:\d+ TS(?:18004|2345|2353|2769) /,
    cells: ["storage/{embedded,mikroorm}.{vo,voMoney,voNest}.list"],
  },

  // ── Node: what an entry answers or receives ─────────────────────────────
  {
    issue: "#7444",
    what: "a hand-written handler's stub names a record nothing declares",
    error: /r-handler-impl\.ts:\d+ TS(?:2304|2552) /,
    cells: [
      "return/externHandler.{payload,payloadList,payloadOptionalOmitted,payloadHoldingValues}",
      "return/externHandler.aggregateResponse",
    ],
  },
  {
    issue: "#7784",
    what: "a hand-written handler cannot take a record, a union or an event",
    error: /TS18046 |on-handler-impl\.ts:\d+ TS2304 /,
    cells: ["return/externParam.*"],
  },
  {
    issue: "#7796",
    what: "an error's `type` field meets the union's tag",
    error: /TS2(?:300|717) .*[Pp]roperty 'type'|TS2300 Duplicate identifier 'type'/,
    cells: ["return/externHandler.errorWithTypeField"],
  },
  {
    issue: "#7785",
    what: "a workflow answers a record whose schemas it does not declare",
    error: /host\/workflows\.ts:\d+ TS2304 Cannot find name '\w+Schema'/,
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
    issue: "#7783",
    what: "a paged read's argument",
    error: /routes\.ts:\d+ TS2304 Cannot find name 'currentUser'/,
    cells: ["currentUser/pagedArgument"],
  },
  {
    issue: "#5746",
    what: "a paged read whose criterion reads it",
    error: /routes\.ts:\d+ TS2554 /,
    cells: ["currentUser/pagedCriterion"],
  },
  {
    issue: "#7791",
    what: "a projection that only selects it",
    error: /query-projections\.ts:\d+ TS2554 /,
    cells: ["currentUser/projectionSelect"],
  },
  {
    issue: "#7864",
    what: "a workflow that reads it only in an argument or its answer",
    error: /host\/workflows\.ts:\d+ TS2304 Cannot find name 'currentUser'/,
    cells: ["currentUser/{workflowBody,workflowReturn}"],
  },

  // ── Node: an author's name an emitter's own local takes ─────────────────
  {
    issue: "#7733",
    what: "the emitter's local and the author's binding meet in one function",
    error:
      /(?:routes|dispatch|workflows)\.ts:\d+ TS(?:2300|2339|2345|2349|2448|2451|2454|2698|7006|7022) /,
    cells: [
      "name/{workflowLet,workflowParam}.{body,deferredDispatcher,httpCtx,ownCopies,requestLog,requireJsonContentType}",
      "name/workflowLet.tx",
      "name/reactorLet.state",
      "name/commandHandlerLet.{parseIfMatch,recordDomainOperation,requestLog,tx}",
      "name/handlerParam.{deferredDispatcher,httpCtx,params,parseIfMatch,recordDomainOperation}",
      "name/handlerParam.{requestLog,requireJsonContentType,tx}",
      "name/queryHandlerLet.{httpCtx,params}",
      "name/listLet.httpCtx",
      "name/pagedHandlerParam.{hs,httpCtx,result}",
    ],
  },

  // ── Node on MikroORM: the behavioural corpus ───────────────────────────
  {
    issue: "#7799",
    what: "a folded projection exports a row type named like the entity it imports",
    error: /host\/projections\.ts:\d+ TS2440 .*Row'/,
    cells: [
      "corpus/{acronym-names,channels-broker-projection,channels-broker-relay-fold,delivered-event}",
      "corpus/{event-org,mask-reads,multitenancy,projection,projection-explicit-dispatcher}",
      "corpus/{projection-fold-initial-values,projection-fold-isolation,projection-fold-statements}",
      "corpus/{projection-implicit-sub,projection-valueobject-row,read-gates,shareable}",
    ],
  },
  {
    issue: "#7934",
    what: "a fold reads a seeded count off a row that types it nullable",
    error: /(?:host\/projections|routes)\.ts:\d+ TS18047 /,
    cells: ["corpus/{event-org,mask-reads,multitenancy,projection-fold-statements}"],
  },
  {
    issue: "#7794",
    what: "a value-object list is a required property of a row the insert does not give it",
    error: /repository\.ts:\d+ TS2345 .*RequiredEntityData</,
    cells: [
      "corpus/{contained-part-removal,datetime-wire,decimal-call-reductions,empty-list-ternary}",
      "corpus/{guarded-not-null,list-equality,money-ops,shadowed-runtime-names,vo-id-reference}",
      "corpus/{value-collections,value-collection-copy,value-collection-invariants}",
      "corpus/value-collection-op-param",
    ],
  },
  {
    issue: "#7934",
    what: "the membership lookup names its entity by a string",
    error: /host\/app\.ts:\d+ TS2345 .*'EntityName</,
    cells: [
      "corpus/{effective-permissions,registry-founded,support-cause,tenant-membership}",
      "corpus/{tenant-source,tenant-source-path}",
    ],
  },
  {
    issue: "#7934",
    what: "an aggregated money column is read from a row typed `unknown`",
    error: /host\/query-projections\.ts:\d+ TS2345 .*parameter of type 'Value'/,
    cells: [
      "corpus/{projection-agg-filters,projection-aggregation,projection-groupby}",
      "corpus/projection-tph-source",
    ],
  },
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
    issue: "#4321",
    what: "a `File` property is a string",
    error: /repository\.ts:\d+ TS23(?:22|52) .*url: string/,
    cells: ["corpus/file-download"],
  },
  {
    issue: "#7934",
    what: "a workflow answers its saga row through a cast the row class does not allow",
    error: /host\/workflows\.ts:\d+ TS2352 .*'HoldRow'/,
    cells: ["corpus/{workflow-expected-failure,workflow-tx-continuation}"],
  },
  {
    issue: "#7934",
    what: "a fresh saga row leaves out an optional state field",
    error: /host\/workflows\.ts:\d+ TS2345 .*'FulfilmentRow/,
    cells: ["corpus/projection-implicit-sub"],
  },
  {
    issue: "#7934",
    what: "a record handler writes its provenance rows through drizzle's `schema`",
    error: /dispatch\.ts:\d+ TS2(?:304 Cannot find name 'schema'|339 Property 'values')/,
    cells: ["corpus/provenance"],
  },
  {
    issue: "#7934",
    what: "an entity part's row class is named like a value object",
    error: /repository\.ts:\d+ TS2300 Duplicate identifier 'LineRow'/,
    cells: ["corpus/admitted-type-names"],
  },
  {
    issue: "#4213",
    what: "a field named `constructor` breaks the row class, and so all that reads it",
    error: /(?:host\/entities|lexicon\/keywords\.repository)\.ts:\d+ TS/,
    cells: ["corpus/target-reserved-words"],
  },

  // ── React on shadcn ─────────────────────────────────────────────────────
  {
    issue: "#7434",
    what: "a list or optional-group input reads a bare `control`",
    error: /TS2304 Cannot find name 'control'/,
    cells: [
      "react/{aggregateField,unionPayloadField,operationParam,operationReturn}.{File,bool,date,datetime,decimal,enum,guid,id,int,json,long,money,string}.list",
      "react/{workflowParam,foldedProjection,queryProjection,workflowState}.{File,bool,date,datetime,decimal,enum,guid,id,int,json,long,money,string}.list",
      "react/{partField,valueObjectField}.{File,bool,date,datetime,decimal,enum,guid,int,json,long,money,string}.list",
      "react/{aggregateField,partField,valueObjectField,unionPayloadField,operationParam}.{vo,voMoney,voNest}.opt",
      "react/{operationReturn,workflowParam,foldedProjection,queryProjection}.{vo,voMoney,voNest}.opt",
    ],
  },
  {
    issue: "#4008",
    what: "the api module names a success record it does not declare",
    error: /src\/api\/h\.ts:\d+ TS(?:2304|2552) Cannot find name 'OkResponse'/,
    cells: ["react/unionPayloadField.*.*"],
  },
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
    what: "the projections client names a schema it does not declare",
    error: /src\/api\/projections\.ts:\d+ TS2304 Cannot find name '\w+Schema'/,
    cells: ["react/queryProjection.{vo,voMoney,voNest}.*", "react/queryProjection.enum.list"],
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
