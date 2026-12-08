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
  java: {
    deferred:
      "the emitters still spell the flat layout; the context-first layout routes every path through the layout module",
    reviewUntil: "2027-04-30",
    blockedBy: "#5377",
    files: {
      "src/generator/java/codec-spelling.ts": 1,
      "src/generator/java/emit/api.ts": 23,
      "src/generator/java/emit/audit-history.ts": 1,
      "src/generator/java/emit/audit.ts": 2,
      "src/generator/java/emit/auth.ts": 9,
      "src/generator/java/emit/base-read.ts": 4,
      "src/generator/java/emit/by-id-cache.ts": 1,
      "src/generator/java/emit/channels.ts": 12,
      "src/generator/java/emit/common.ts": 14,
      "src/generator/java/emit/criteria.ts": 3,
      "src/generator/java/emit/dispatch.ts": 12,
      "src/generator/java/emit/document-store.ts": 6,
      "src/generator/java/emit/domain-service.ts": 8,
      "src/generator/java/emit/dto.ts": 13,
      "src/generator/java/emit/empty-body-filter.ts": 1,
      "src/generator/java/emit/entity.ts": 10,
      "src/generator/java/emit/enums-vos.ts": 7,
      "src/generator/java/emit/event-store.ts": 6,
      "src/generator/java/emit/events.ts": 4,
      "src/generator/java/emit/extern.ts": 5,
      "src/generator/java/emit/ids.ts": 2,
      "src/generator/java/emit/integration-tests.ts": 4,
      "src/generator/java/emit/jpa-auditing-config.ts": 1,
      "src/generator/java/emit/metrics.ts": 1,
      "src/generator/java/emit/observability.ts": 4,
      "src/generator/java/emit/openapi-docs.ts": 3,
      "src/generator/java/emit/program.ts": 8,
      "src/generator/java/emit/projection-reads.ts": 7,
      "src/generator/java/emit/projection-state.ts": 6,
      "src/generator/java/emit/provenance.ts": 7,
      "src/generator/java/emit/query-projection-reads.ts": 14,
      "src/generator/java/emit/realtime.ts": 14,
      "src/generator/java/emit/repository.ts": 14,
      "src/generator/java/emit/request-context.ts": 3,
      "src/generator/java/emit/scheduler.ts": 8,
      "src/generator/java/emit/security-headers-filter.ts": 1,
      "src/generator/java/emit/seed.ts": 4,
      "src/generator/java/emit/service.ts": 12,
      "src/generator/java/emit/tests.ts": 7,
      "src/generator/java/emit/unions.ts": 4,
      "src/generator/java/emit/validator.ts": 3,
      "src/generator/java/emit/wire.ts": 3,
      "src/generator/java/emit/workflow-eventsourced.ts": 4,
      "src/generator/java/emit/workflow-instances.ts": 8,
      "src/generator/java/emit/workflow-state.ts": 3,
      "src/generator/java/emit/workflow-steps.ts": 2,
      "src/generator/java/emit/workflow.ts": 19,
      "src/generator/java/explicit-handlers-emit.ts": 28,
      "src/generator/java/hatch-wrapper.ts": 4,
      "src/generator/java/index.ts": 6,
    },
  },
};
