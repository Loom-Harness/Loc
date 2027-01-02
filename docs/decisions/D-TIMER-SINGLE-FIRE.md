# D-TIMER-SINGLE-FIRE — an `every:` timer fires once per period, claimed through one database row

**Reference:** [ch 13 § `timerSource` — time as an event source](../language-reference/13-workflows.md#timersource--time-as-an-event-source)

**Status:** owner ruling, 2026-11-09.

**Decision.** An `every:` timerSource fires once per period across every
replica of its owning deployable and across deployables that share its
storage, on all five backends and in the playground. The period is
`floor(epoch_ms / everyMs)`. Each backend polls at half the period, and each
poll runs one statement (`timerClaimSql`, `src/util/timer.ts`) against the
timer's row in `_timer`:

```sql
INSERT INTO _timer AS t (timer, last_period, fired_at)
VALUES ('<timer>', floor(extract(epoch from clock_timestamp()) * 1000 / <everyMs>)::bigint, clock_timestamp())
ON CONFLICT (timer) DO UPDATE SET last_period = EXCLUDED.last_period, fired_at = clock_timestamp()
WHERE t.last_period < EXCLUDED.last_period RETURNING t.last_period
```

On node the row holds the millisecond the period starts at (the number times
`<everyMs>`), so the claim still advances after the model gives the timer another
interval; the statement above is the frozen backends'. A build that stores the number, put
back after one that stores the millisecond, fires no more until the row is deleted.

Only the poll whose upsert advanced the row gets a row back, and only that
poll dispatches the tick. `_timer` is a companion table in the shared
`MigrationsIR` (`timerClaimTableShape`), added to the module whose context the
timer's event belongs to; on `persistence: mikroorm` it is also an entity.
A `cron:` timer on node uses the
same kind of claim, keyed on the scheduled time (UTC): the poll moves the
timer's mark in `_timer_runs` forward in the transaction that writes the tick's
delivery rows, so a tick is never claimed without its rows, one catch-up tick
follows downtime, and nothing but the delivery rule retries. The frozen
backends keep their ecosystem runners (Hangfire, procrastinate, JobRunr,
Oban).

**Semantics.**
- *Clock skew.* On node the period comes from the process's own clock, the one
  the test clock moves; the frozen backends read the database clock. The claim
  only advances `last_period`, so replicas whose clocks disagree still fire a
  period at most once.
- *A replica dies mid-tick.* The claim commits before the dispatch, so a
  replica that dies between the two loses that period's fire, and the next
  period fires normally. A failed dispatch is likewise not retried. A period
  fires at most once.
- *Missed periods* (every replica down, or a dispatch slower than a period)
  are skipped, not replayed: the claim always jumps to the current period.
  This keeps the earlier resume-at-next-tick behaviour.
- *Fire time.* A period fires on the first poll after its boundary, so up to
  half a period late.

**Why.** The transaction-scoped advisory lock it replaces only stopped two
replicas from firing *concurrently*; two replicas whose ticks were staggered
never contended and each fired every period (measured on node and Phoenix).
On the playground's single PGlite connection the lock's transaction also
deadlocked the tick's own writes, so the in-process mode skipped it. A
watermark row fixes both: a single autocommitted statement holds nothing
across the dispatch, and the conditional update is the only arbiter needed.
A lease row was rejected — it needs an expiry tuned against the period and a
renewal loop, and the per-period watermark already gives the guarantee.

**Enforced by:** `test/e2e/timer-single-fire-e2e.test.ts`
