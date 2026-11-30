# S13 spike: context-first layout by hand (.NET + Java)
Base commit: `f51343a1b69a1d2b89dd34a54de8eb93472580cf` (origin/main at spike time). Never merge; no PR. Generator untouched; generated output is restructured by script.

## Repro
1. `npm run build`; `bash scripts/sandbox-bootstrap.sh java dotnet; source /opt/loom-tc/env.sh`; local Postgres 16, user postgres / password `pg`, databases acme, acme2, acmej, acmej2.
2. .NET: `node bin/cli.js generate system examples/acme.ddd -o gen-net`; `python3 restructure-net.py gen-net/api ctx-net`; `python3 post-net.py ctx-net`; add `using Api.Platform;` to `ctx-net/Orders/Db/OrderRepository.cs`; delete `using Api.Orders.Domain;` in `Orders/Published/OrderConfirmed.cs` and `using Api.Customers.Published;` in `Orders/Domain/Order.cs` (script over-imports); `dotnet build ctx-net/Api.csproj -c Release`; `run-net.sh ctx-net acme2 8082`; in `gen-net/e2e`: `E2E_API_BASE=http://localhost:8082 npx vitest run`; `python3 census-net.py ctx-net`.
3. Java: generate `acme-java.ddd` (acme with deployable api on java) to `gen-java`; `python3 restructure-java.py gen-java/api ctx-java`; `python3 post-java.py ctx-java`; delete `import com.loom.api.orders.domain.Order;` in `customers/db/CustomerRepositoryImpl.java` and `products/db/ProductRepositoryImpl.java`; `gradle bootJar -x test`; `run-java.sh ctx-java/build/libs/api-0.1.0.jar acmej2 8091`; same e2e; `python3 census-java.py ctx-java/src/main/java`.
Applied by hand, not scripted: the scratch `/__spike/join` endpoint in `Host/Program.cs` that proved the shared transaction (see report-dotnet.md).

## RAN vs READ
RAN: both builds, boots, e2e 3/5 (= flat baseline), per-context migration histories, .NET shared-transaction commit/rollback, both censuses and 4 seeded mutants each, warm build timings.
READ: project/subproject-per-context enforcement, NetArchTest/ArchUnit, emitter touch points, plan facts. Not run: generated unit tests, Dapper, docker build, per-storage EMF.
Files: scripts; tree-*.txt (restructured projects); restructure-dotnet.diff (flat vs restructured .NET); report-*.md (the posted comments).
