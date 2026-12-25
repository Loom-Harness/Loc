import type { SlotRow } from "./name-slot-census.rows.js";
import { fx } from "./name-slot-census.rows.js";

// Declaration names and local binders: they introduce a name, so there is nothing to resolve.
export const ROWS_E: Record<string, SlotRow> = {
  "ActionDecl.name": {
    declares:
      "names the ActionDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "Adapter.name": {
    declares: "names the Adapter it declares; a declaration introduces a name, nothing to resolve",
  },
  "AdapterParam.name": {
    declares: "names the adapter setting it declares; its variable name derives from it",
  },
  "Aggregate.name": {
    declares:
      "names the Aggregate it declares; a declaration introduces a name, nothing to resolve",
  },
  "Api.name": {
    declares: "names the Api it declares; a declaration introduces a name, nothing to resolve",
  },
  "Area.name": {
    declares: "names the Area it declares; a declaration introduces a name, nothing to resolve",
  },
  "BoundedContext.name": {
    declares:
      "names the BoundedContext it declares; a declaration introduces a name, nothing to resolve",
  },
  "Capability.name": {
    declares:
      "names the Capability it declares; a declaration introduces a name, nothing to resolve",
  },
  "Channel.name": {
    declares: "names the Channel it declares; a declaration introduces a name, nothing to resolve",
  },
  "ChannelSource.name": {
    declares:
      "names the ChannelSource it declares; a declaration introduces a name, nothing to resolve",
  },
  "CommandHandler.name": {
    declares:
      "names the CommandHandler it declares; a declaration introduces a name, nothing to resolve",
  },
  "Component.name": {
    declares:
      "names the Component it declares; a declaration introduces a name, nothing to resolve",
  },
  "Containment.name": {
    declares:
      "names the Containment it declares; a declaration introduces a name, nothing to resolve",
  },
  "Create.name": {
    declares: "names the Create it declares; a declaration introduces a name, nothing to resolve",
  },
  "Criterion.alias": { binds: "the receiver alias of a criterion, scoped to its predicate" },
  "Criterion.name": {
    declares:
      "names the Criterion it declares; a declaration introduces a name, nothing to resolve",
  },
  "Deployable.name": {
    declares:
      "names the Deployable it declares; a declaration introduces a name, nothing to resolve",
  },
  "DerivedProp.name": {
    declares:
      "names the DerivedProp it declares; a declaration introduces a name, nothing to resolve",
  },
  "Destroy.name": {
    declares: "names the Destroy it declares; a declaration introduces a name, nothing to resolve",
  },
  "DomainService.name": {
    declares:
      "names the DomainService it declares; a declaration introduces a name, nothing to resolve",
  },
  "DomainServiceOperation.name": {
    declares:
      "names the DomainServiceOperation it declares; a declaration introduces a name, nothing to resolve",
  },
  "EntityPart.name": {
    declares:
      "names the EntityPart it declares; a declaration introduces a name, nothing to resolve",
  },
  "EnumDecl.name": {
    declares: "names the EnumDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "EnumValue.name": {
    declares:
      "names the EnumValue it declares; a declaration introduces a name, nothing to resolve",
  },
  "EventDecl.name": {
    declares:
      "names the EventDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "ExistsExpr.binding": { binds: "the element alias of `exists`, scoped to its predicate" },
  "ForStmt.var": { binds: "the loop variable, scoped to the loop body" },
  "FunctionDecl.name": {
    declares:
      "names the FunctionDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "IfLetStmt.var": { binds: "the pattern variable, scoped to the then-branch" },
  "Invariant.name": {
    declares:
      "names the Invariant it declares; a declaration introduces a name, nothing to resolve",
  },
  "Lambda.param": { binds: "the lambda parameter, scoped to its body" },
  "LanguageDecl.name": {
    declares: "the name of a language dictionary; it names the declaration, nothing to resolve",
  },
  "LanguageTerm.name": {
    declares:
      "the term being defined; a dictionary may name a word no declaration uses, so nothing to resolve",
  },
  "Layout.name": {
    declares: "names the Layout it declares; a declaration introduces a name, nothing to resolve",
  },
  "LetStmt.name": {
    declares: "names the LetStmt it declares; a declaration introduces a name, nothing to resolve",
  },
  "Migration.name": {
    declares: "the label of the Migration; it names the declaration, nothing to resolve",
  },
  "Operation.name": {
    declares:
      "names the Operation it declares; a declaration introduces a name, nothing to resolve",
  },
  "Page.name": {
    declares: "names the Page it declares; a declaration introduces a name, nothing to resolve",
  },
  "Parameter.name": {
    declares:
      "names the Parameter it declares; a declaration introduces a name, nothing to resolve",
  },
  "PayloadDecl.name": {
    declares:
      "names the PayloadDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "PermissionDecl.name": {
    declares:
      "names the PermissionDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "PolicyDecl.name": {
    declares:
      "names the PolicyDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "PolicyReadRule.binding": { binds: "the row binder of a read rule, scoped to its predicate" },
  "PortDecl.name": {
    declares: "names the PortDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "PortOperation.name": {
    declares:
      "names the PortOperation it declares; a declaration introduces a name, nothing to resolve",
  },
  "PreconditionStmt.name": {
    declares:
      "names the PreconditionStmt it declares; a declaration introduces a name, nothing to resolve",
  },
  "Projection.name": {
    declares:
      "names the Projection it declares; a declaration introduces a name, nothing to resolve",
  },
  "ProjectionJoin.alias": { binds: "the join alias, scoped to the projection query" },
  "ProjectionQueryClauses.sourceAlias": {
    binds: "the source alias, scoped to the projection query",
  },
  "Property.name": {
    declares: "names the Property it declares; a declaration introduces a name, nothing to resolve",
  },
  "QueryHandler.name": {
    declares:
      "names the QueryHandler it declares; a declaration introduces a name, nothing to resolve",
  },
  "Repository.name": {
    declares:
      "names the Repository it declares; a declaration introduces a name, nothing to resolve",
  },
  "Requirement.name": {
    declares:
      "the traceability id of the Requirement; it names the declaration, nothing to resolve",
  },
  "RoleDecl.name": {
    declares: "names the RoleDecl it declares; a declaration introduces a name, nothing to resolve",
  },
  "Resource.name": {
    declares: "names the Resource it declares; a declaration introduces a name, nothing to resolve",
  },
  "Retrieval.name": {
    declares:
      "names the Retrieval it declares; a declaration introduces a name, nothing to resolve",
  },
  "ServicePrincipal.name": {
    declares:
      "names the ServicePrincipal it declares; a declaration introduces a name, nothing to resolve",
  },
  "Solution.name": {
    declares: "the traceability id of the Solution; it names the declaration, nothing to resolve",
  },
  "StateField.name": {
    declares:
      "names the StateField it declares; a declaration introduces a name, nothing to resolve",
  },
  "StepStmt.name": {
    declares: "names the StepStmt it declares; a declaration introduces a name, nothing to resolve",
  },
  "Storage.name": {
    declares: "names the Storage it declares; a declaration introduces a name, nothing to resolve",
  },
  "Store.name": {
    declares: "names the Store it declares; a declaration introduces a name, nothing to resolve",
  },
  "Subdomain.name": {
    declares:
      "names the Subdomain it declares; a declaration introduces a name, nothing to resolve",
  },
  "System.name": {
    declares: "names the System it declares; a declaration introduces a name, nothing to resolve",
  },
  "TestBlock.name": {
    declares: "the label of the TestBlock; it names the declaration, nothing to resolve",
  },
  "TestCase.name": {
    declares: "the traceability id of the TestCase; it names the declaration, nothing to resolve",
  },
  "TestE2E.name": {
    declares: "the label of the TestE2E; it names the declaration, nothing to resolve",
  },
  "TimerSource.name": {
    declares:
      "names the TimerSource it declares; a declaration introduces a name, nothing to resolve",
  },
  "Ui.name": {
    declares: "names the Ui it declares; a declaration introduces a name, nothing to resolve",
  },
  "UseProp.name": {
    declares:
      "names the page-local handle it declares; a declaration introduces a name, nothing to resolve",
  },
  "UiApiParam.name": {
    declares:
      "names the UiApiParam it declares; a declaration introduces a name, nothing to resolve",
  },
  "UiApiParam.api": {
    free: "a removed form, refused whole by loom.removed-ui-api-param; the api is only quoted in the message",
  },
  "UiChannelParam.channel": {
    free: "a removed form, refused whole by loom.removed-ui-channel; the name is never read",
  },
  "UiChannelParam.context": {
    free: "a removed form, refused whole by loom.removed-ui-channel; the context is only quoted in the message",
  },
  "UiChannelParam.name": {
    declares:
      "names the UiChannelParam it declares; a declaration introduces a name, nothing to resolve",
  },
  "UiFunction.name": {
    declares:
      "names the UiFunction it declares; a declaration introduces a name, nothing to resolve",
  },
  "UiReadModelUpdate.bind": {
    binds: "the row key of an `on … .updated` handler, scoped to its body",
  },
  "UiNotification.bind": { binds: "the event binder of an `on` handler, scoped to its body" },
  "UserField.name": {
    declares:
      "names the UserField it declares; a declaration introduces a name, nothing to resolve",
  },
  "ValueObject.name": {
    declares:
      "names the ValueObject it declares; a declaration introduces a name, nothing to resolve",
  },
  "TestAdvance.verb": {
    resolves: "loom.test-duration-verb",
    fixture: fx(
      `system S {
  subdomain D { context C has handlers { aggregate Note is optimisticallyConcurrent, has crud { text: string } } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
  test e2e "t" against d { wait 1d  let n = api.notes.create({ text: "a" }) }
}
language D { term Note { plural: Notes } }`,
      "wait",
    ),
  },
  "TestFailSend.verb": {
    resolves: "loom.settle-send-verb",
    fixture: fx(
      `system S {
  subdomain D { context C has handlers {
    aggregate Note is optimisticallyConcurrent, has crud { text: string }
    event Marked { note: Note id }
    command Stamp { note: Note id }
    commandHandler StampHandler(cmd: Stamp) { let n = Note.get(cmd.note) }
    workflow Stamping { note: Note id  create(e: Marked) by e.note { send Stamp { note: e.note } } }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
  test e2e "t" against d { drop send Stamp }
}`,
      "drop",
    ),
  },
  "VariantArm.binding": { binds: "the variant payload binder, scoped to the arm" },
  "VariantStmtArm.binding": { binds: "the variant payload binder, scoped to the arm" },
  "Workflow.name": {
    declares: "names the Workflow it declares; a declaration introduces a name, nothing to resolve",
  },
  "WorkflowCreateDecl.name": {
    declares:
      "names the WorkflowCreateDecl it declares; a declaration introduces a name, nothing to resolve",
  },
};
