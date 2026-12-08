// Per-file pins of the code-layout census (`code-layout-census.test.ts`):
// how many layout folders each emitter file still spells outside its
// backend's layout module.  A pin may only fall; lower it in the change that
// moves the spelling into the layout module, and delete it at 0.

export const LAYOUT_PINS: Readonly<
  Record<
    string,
    {
      deferred: string;
      reviewUntil: string;
      blockedBy: string;
      files: Readonly<Record<string, number>>;
    }
  >
> = {
  dotnet: {
    deferred:
      "the emitters still spell the flat layout; the context-first layout routes every path through the layout module",
    reviewUntil: "2027-04-30",
    blockedBy: "#5377",
    files: {
      "src/generator/dotnet/adapters/cqrs-style.ts": 7,
      "src/generator/dotnet/auth-emit.ts": 16,
      "src/generator/dotnet/bcl-collision.ts": 1,
      "src/generator/dotnet/context-scaffolding-emit.ts": 14,
      "src/generator/dotnet/cqrs/commands.ts": 14,
      "src/generator/dotnet/cqrs/controller.ts": 3,
      "src/generator/dotnet/cqrs/dtos.ts": 8,
      "src/generator/dotnet/cqrs/queries.ts": 17,
      "src/generator/dotnet/criteria-emit.ts": 8,
      "src/generator/dotnet/cs-symbols.ts": 6,
      "src/generator/dotnet/dto-mapping.ts": 3,
      "src/generator/dotnet/emit/api.ts": 25,
      "src/generator/dotnet/emit/audit-history.ts": 8,
      "src/generator/dotnet/emit/audit.ts": 8,
      "src/generator/dotnet/emit/auditable-interceptor.tpl.ts": 3,
      "src/generator/dotnet/emit/base-reader.ts": 13,
      "src/generator/dotnet/emit/by-id-cache.ts": 3,
      "src/generator/dotnet/emit/channels.ts": 9,
      "src/generator/dotnet/emit/common.ts": 9,
      "src/generator/dotnet/emit/consumer-inbox.ts": 7,
      "src/generator/dotnet/emit/cqrs.ts": 20,
      "src/generator/dotnet/emit/dapper-base-reader.ts": 5,
      "src/generator/dotnet/emit/dapper-migrations.ts": 3,
      "src/generator/dotnet/emit/dapper-session.ts": 4,
      "src/generator/dotnet/emit/dapper-workflow.ts": 30,
      "src/generator/dotnet/emit/dapper.ts": 21,
      "src/generator/dotnet/emit/document.ts": 6,
      "src/generator/dotnet/emit/domain-log.ts": 5,
      "src/generator/dotnet/emit/domain-service.ts": 11,
      "src/generator/dotnet/emit/dto.ts": 1,
      "src/generator/dotnet/emit/efcore.ts": 16,
      "src/generator/dotnet/emit/entity.ts": 11,
      "src/generator/dotnet/emit/enums-vos.ts": 5,
      "src/generator/dotnet/emit/event-store.ts": 5,
      "src/generator/dotnet/emit/events.ts": 6,
      "src/generator/dotnet/emit/extern.ts": 5,
      "src/generator/dotnet/emit/ids.ts": 2,
      "src/generator/dotnet/emit/integration-tests.ts": 8,
      "src/generator/dotnet/emit/join-entities.ts": 5,
      "src/generator/dotnet/emit/migrations.ts": 1,
      "src/generator/dotnet/emit/outbox.ts": 11,
      "src/generator/dotnet/emit/persistence-ports.ts": 3,
      "src/generator/dotnet/emit/program.ts": 62,
      "src/generator/dotnet/emit/provenance.ts": 3,
      "src/generator/dotnet/emit/realtime.ts": 15,
      "src/generator/dotnet/emit/repository.ts": 25,
      "src/generator/dotnet/emit/request-context-middleware.ts": 1,
      "src/generator/dotnet/emit/request-context.ts": 1,
      "src/generator/dotnet/emit/request-logging.ts": 2,
      "src/generator/dotnet/emit/seed.ts": 4,
      "src/generator/dotnet/emit/tests.ts": 7,
      "src/generator/dotnet/emit/timer.ts": 8,
      "src/generator/dotnet/entry-result-emit.ts": 4,
      "src/generator/dotnet/explicit-handlers-emit.ts": 50,
      "src/generator/dotnet/handler-history.ts": 1,
      "src/generator/dotnet/hatch-wrapper.ts": 5,
      "src/generator/dotnet/index.ts": 56,
      "src/generator/dotnet/projection-emit.ts": 31,
      "src/generator/dotnet/projection-state-emit.ts": 11,
      "src/generator/dotnet/query-projection-emit.ts": 45,
      "src/generator/dotnet/render-expr.ts": 5,
      "src/generator/dotnet/render-stmt.ts": 1,
      "src/generator/dotnet/spec-emit.ts": 7,
      "src/generator/dotnet/validator-emit.ts": 6,
      "src/generator/dotnet/wire-policy-cs.ts": 2,
      "src/generator/dotnet/workflow-emit.ts": 107,
      "src/generator/dotnet/workflow-eventsourced-emit.ts": 8,
      "src/generator/dotnet/workflow-state-emit.ts": 11,
      "src/generator/dotnet/workflow-steps-emit.ts": 3,
    },
  },
};
