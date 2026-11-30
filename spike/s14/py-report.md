**Spike S14 (Python/FastAPI): context-first output by hand (no branch, no PR).** RAN = executed in scratch; READ = from code or issue text.

**Model.** `examples/acme.ddd` with `deployable api` switched dotnet → python (3 contexts Products/Orders/Customers; `Orders` names `Product id`, so one cross-context edge). Generated 236 files. Local Postgres 16 (no compose). Layout follows ruling 208 (`<context>/{published,domain,db,http,handlers}`, no subdomain level, no contracts/views units).

**Tree (RAN, 42 non-empty modules).**
```
app/main.py                      host (imports every context's router)
app/platform/ settings.py events.py(dispatcher, post_commit)  db/{engine,migrate,transaction,wire}  http/{problem,security_headers,wire_models}  obs/*
app/kernel/  errors.py paging.py events.py(DomainEvent Protocol)
app/products/  published/ids.py  domain/{product,value_objects(Money),ports}  db/{schema,product_repository}  http/{product_routes,wire_models(Money)}
app/orders/    published/{ids,events}  domain/{order,value_objects(OrderStatus),ports}  db/{schema,order_repository}
               http/{order_routes,sales_api_routes}  handlers/{workflows_routes,list_orders_by_customer}
app/customers/ (products shape)
```
Each context's `schema.py` has its own `Base` with `MetaData(schema="<ctx>")`. Migrations stay one shared dir and `_migrations` (#5380 covered by S5).

**Compile / boot / e2e.** Baseline flat tree: `ruff check` clean, `mypy --strict` clean (39 files, 9 s) (RAN). Restructured: `ruff check --fix` (4 import-sort fixes), `mypy --strict app tests` clean on 65 files, `pytest` 1/1, `lint-imports` 10 kept / 0 broken (all RAN). Booted `uvicorn app.main:app` on Postgres 16: 3 migrations applied, `/health` ok. The generated `e2e/Acme.e2e.test.ts`: **5/5** with all three endpoints pointed at this app (3/5 with only `api` up, same as the node spike). `platform` as a package name worked under `uvicorn app.main:app`; it would shadow stdlib only if `app/` were on `sys.path` (e.g. `python app/x.py`), so the emitter should keep `python -m`/uvicorn entrypoints. NOT run: Docker build / check stage, `ruff format`, cross-context sibling read port (acme has none).

**Violations in today's flat output (importer counts from RAN grep; each is generated).**
| Construct | Importers | Effect |
|---|---|---|
| `db/schema.py`: one `Base`, 4 rows, 3 schemas | 3 repos | one mapping registry for all contexts |
| `domain/ids.py` | 12 | all contexts' ids in one module |
| `domain/events.py`: `DomainEvent = OrderConfirmed` alias; dispatcher typed on it; `post_commit` ContextVar | 12 | `db/transaction.py` (platform) imports `domain` for `post_commit`; `DomainEvent` stands for every context |
| `domain/value_objects.py` (`Money` Products + `OrderStatus` Orders) | 7 | |
| `http/wire_models.py` holds `Money` (a Products VO wire model) | 5 | platform module owns a context type |
| `http/*_routes.py`, `workflows_routes.py` build `XRepository(session, NoopDomainEventDispatcher())` | 5 | routes/handlers use concrete repos |
| `domain/repository_ports.py` | **0** | dead: nothing imports the ports |
| `http/problem.py:126-128` | n/a | platform names contexts in a string table (a string, not an import) |

**What the tooling enforces (import-linter 2.17, RAN with seeded mutations; revert by file copy).**
- Caught: `orders/domain → orders/db` (526: contract + layers both fire); `orders/domain → products/db` (519); `customers/http → products/db` (519). The first-run contracts also caught two real defects I then fixed: `domain → platform` for `DomainEvent` (moved the Protocol to `kernel/events.py`) and the layers order (`http > handlers > db > domain`).
- **Not caught, need a census:** (a) a `published` import the model does not name: `orders → customers.published.ids` passes, because 519's "only what the model names" is a property of the model, not the graph; (b) dynamic `importlib.import_module(...)`; (c) the sibling read port.
- Contracts must name only emitted units: a missing module is an error (`Module 'app.products.handlers' does not exist`), so the emitter must generate per-context contracts from the plan's non-empty units.

**Emitter touch points (READ).** `src/generator/python/index.ts` (28 `app.*` path refs, the file set, `pyproject.toml` incl. `[tool.importlinter]`), `emit/ids.ts`, `emit/events.ts` (per-context events, kernel Protocol), `emit/aggregate.ts`, `repository-builder.ts` + `repository-port-builder.ts` (own `Base`/schema per context), `routes-builder.ts`, `workflows-builder.ts` + `explicit-handlers-emit.ts` (split route from handler), `dispatch-builder.ts`, `py-symbols.ts` + `py-type-imports.ts` (import spelling: one place to change), `emit/http-models.ts` (Money wire model per context), `emit/migrations.ts` (`MIGRATIONS_DIR` depth; chain per #5380), `emit/tests.ts`/`seed.ts` (import paths), `scheduler`/`realtime`/`projections` builders.

**Plan facts #5379 must expose.** (1) `contextOf(decl)`; (2) unit of each declaration (`published/domain/db/http/handlers`); (3) non-empty units per context (drives file set and contract set); (4) `contextSurface(ctx)`: the `Context.Name` edges the model names (519's allow-list, shared with the census); (5) kernel-root declarations; (6) which contexts a handler/workflow reads repositories of; (7) hosted contexts per deployable; (8) event owner context (so `DomainEvent`/dispatcher types do not need a union).

**Suggested PR order (each ≤ 1 day).** 1. plan facts + census (python waiver). 2. `ids`/`events`/`value_objects`/`ports`/wire models per context, `kernel/events.py` + `platform/events.py` split (byte-identical wire). 3. per-context `Base`+`MetaData(schema)` and `db/` moves. 4. routes/handlers split + moves into `<ctx>/{http,handlers}`, `app/platform`, `app/kernel`. 5. generated `[tool.importlinter]` contracts + `lint-imports` in the compile tier and Docker check stage. 6. #5380 per-context chains.

---
_Generated by [Claude Code](https://claude.ai/code)_
