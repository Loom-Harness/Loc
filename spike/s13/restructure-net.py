#!/usr/bin/env python3
"""Scratch: restructure generated flat .NET tree -> context-first folders (one project) with one DbContext per context.
usage: restructure-net.py <src api dir> <dst dir>"""
import os, re, sys, shutil, collections

src, dst = sys.argv[1], sys.argv[2]
if os.path.exists(dst): shutil.rmtree(dst)
CTX = ["Products", "Orders", "Customers"]
OF = {"Product": "Products", "Order": "Orders", "OrderLine": "Orders", "Customer": "Customers"}

def ctx_of_name(n):
    for k in CTX:
        if n.startswith(k): return k
    for a, c in sorted(OF.items(), key=lambda x: -len(x[0])):
        if n.startswith(a): return c
    return None

def place(rel):
    """old relpath -> (newrel, namespace) or None to drop"""
    p = rel.replace("\\", "/")
    b = os.path.basename(p)
    if b == "_namespace.cs": return None
    if p.startswith("Domain/Common/"): return ("Kernel/" + b, "Api.Kernel")
    if p == "Domain/ValueObjects/Money.cs": return ("Kernel/Money.cs", "Api.Kernel")
    if p == "Domain/Events/IDomainEvent.cs": return ("Kernel/IDomainEvent.cs", "Api.Kernel")
    if p.startswith("Domain/Events/") or p.startswith("Domain/Enums/"):
        c = "Orders"  # OrderConfirmed, OrderStatus
        return (f"{c}/Published/{b}", f"Api.{c}.Published")
    if p.startswith("Domain/Ids/"):
        c = ctx_of_name(b[:-3]); return (f"{c}/Published/{b}", f"Api.{c}.Published")
    m = re.match(r"Domain/(Products|Orders|Customers)/", p)
    if m: return (f"{m[1]}/Domain/{b}", f"Api.{m[1]}.Domain")
    if p.startswith("Domain/Criteria/"):
        c = ctx_of_name(b); return (f"{c}/Domain/{b}", f"Api.{c}.Domain")
    m = re.match(r"Application/(Products|Orders|Customers)/(\w+)/", p)
    if m: return (f"{m[1]}/Handlers/{m[2]}/{b}", f"Api.{m[1]}.Handlers")
    if p.startswith("Application/Workflows/"): return (f"Orders/Handlers/Workflows/{b}", "Api.Orders.Handlers")
    if p.startswith("Application/Common/"): return ("Platform/Handlers/" + b, "Api.Platform")
    m = re.match(r"Infrastructure/Repositories/(\w+)Repository.cs", p)
    if m: c = OF[m[1]]; return (f"{c}/Db/{b}", f"Api.{c}.Db")
    m = re.match(r"Infrastructure/Persistence/Configurations/(\w+)Configuration.cs", p)
    if m: c = OF[m[1]]; return (f"{c}/Db/{b}", f"Api.{c}.Db")
    if p == "Infrastructure/Persistence/AppDbContext.cs": return "DBCTX"
    if p.startswith("Infrastructure/"): return ("Platform/Db/" + b, "Api.Platform")
    if p.startswith("Api/"):
        m = re.match(r"(Products|Orders|Customers|SalesApiRoutes)(Workflows)?Controller.cs", b)
        if m:
            c = "Orders" if m[1] == "SalesApiRoutes" else m[1]
            return (f"{c}/Http/{b}", f"Api.{c}.Http")
        return ("Platform/Http/" + b, "Api.Platform")
    if p.startswith(("Middleware/", "Observability/", "Serialization/")):
        return ("Platform/" + p, "Api.Platform")
    m = re.match(r"Migrations/\d+_(Catalog|Sales|CustomerMgmt)_Initial.cs", p)
    if m:
        c = {"Catalog": "Products", "Sales": "Orders", "CustomerMgmt": "Customers"}[m[1]]
        return (f"{c}/Db/Migrations/{b}", f"Api.{c}.Db.Migrations")
    if p == "Program.cs": return ("Host/Program.cs", None)
    return ("__keep__/" + p, None)

files = []
for r, _, fs in os.walk(src):
    for f in fs:
        full = os.path.join(r, f); rel = os.path.relpath(full, src)
        files.append((rel, full))

plan = {}
for rel, full in files:
    if not rel.endswith(".cs") or rel.startswith("Tests/") or rel.startswith(("obj/", "bin/")):
        plan[rel] = ("__keep__/" + rel, None); continue
    pl = place(rel)
    if pl is None: continue
    plan[rel] = pl

# type -> [(ns, file)]
decl = re.compile(r"^\s*(?:public|internal)?\s*(?:sealed |abstract |static |partial |readonly )*(?:class|record struct|record|struct|enum|interface)\s+(\w+)", re.M)
types = collections.defaultdict(list)
for rel, pl in plan.items():
    if pl == "DBCTX" or pl[1] is None or pl[0].startswith("__keep__"): continue
    for t in decl.findall(open(os.path.join(src, rel)).read()):
        types[t].append(pl[1])
        if t.endswith("Attribute"): types[t[:-9]].append(pl[1])
# per-context DbContext types
for c in CTX: types[f"{c}DbContext"].append(f"Api.{c}.Db")

def strip(code):
    return re.sub(r'//[^\n]*|/\*.*?\*/|@"(?:[^"]|"")*"|"(?:\\.|[^"\\\n])*"', ' ', code, flags=re.S)

def ctx_of_ns(ns):
    m = re.match(r"Api\.(Products|Orders|Customers)\.", ns or "")
    return m[1] if m else None

out_info = {}
for rel, pl in plan.items():
    if pl == "DBCTX": continue
    newrel, ns = pl
    if not rel.endswith(".cs") or newrel.startswith("__keep__"):
        dstp = os.path.join(dst, newrel.replace("__keep__/", "")); os.makedirs(os.path.dirname(dstp), exist_ok=True)
        shutil.copy(os.path.join(src, rel), dstp); continue
    code = open(os.path.join(src, rel), encoding="utf-8").read()
    # fully-qualified refs Api.X.Y.Type -> new ns
    def fq(m):
        t = m.group(2)
        cands = types.get(t)
        if not cands: return m.group(0)
        own = ctx_of_ns(ns)
        pick = next((c for c in cands if ctx_of_ns(c) == own and own), cands[0])
        return (m.group(1) or "") + pick + "." + t
    code2 = re.sub(r"^(?!\s*(?:using|namespace)\b)(.*)$", lambda m: re.sub(r"(global::)?\bApi\.(?:[A-Z]\w*\.)+(\w+)", lambda mm: fq(mm) if False else mm.group(0), m.group(0)), code, flags=re.M)
    def fq2(mm):
        full = mm.group(0)
        g = mm.group(1) or ""
        segs = full[len(g):].split(".")
        for i in range(1, len(segs)):
            t = segs[i]
            if t in types and t[0].isupper():
                cands = types[t]; own = ctx_of_ns(ns)
                pick = next((c for c in cands if own and ctx_of_ns(c) == own), cands[0])
                return g + ".".join([pick, t] + segs[i+1:])
        return full
    lines_out = []
    for ln in code.split("\n"):
        if re.match(r"\s*(using|namespace)\b", ln):
            lines_out.append(ln); continue
        lines_out.append(re.sub(r"(global::)?\bApi(?:\.\w+)+", fq2, ln))
    code = "\n".join(lines_out)
    mrepo = re.match(r"(Products|Orders|Customers)/Db/\w+Repository.cs", newrel)
    if mrepo: code = code.replace("AppDbContext", mrepo[1] + "DbContext")
    # drop old Api usings and namespace line
    code = re.sub(r"^using Api\.[\w.]+;\r?\n", "", code, flags=re.M)
    if ns is None:  # Program.cs: usings only
        pass
    body = strip(code)
    toks = set(re.findall(r"\b[A-Za-z_]\w*\b", body))
    need = set()
    own = ctx_of_ns(ns)
    ambiguous = []
    for t in toks:
        if t not in types: continue
        cands = types[t]
        if ns in cands: continue
        pick = [c for c in cands if own and ctx_of_ns(c) == own]
        if pick: need.add(pick[0]); continue
        if len(cands) == 1: need.add(cands[0])
        else: ambiguous.append((t, cands))
    if ambiguous: print("AMBIG", rel, ambiguous)
    if ns:
        code = re.sub(r"^namespace [\w.]+;", f"namespace {ns};", code, flags=re.M)
        code = re.sub(r"^namespace Api\.[\w.]+\s*\n\{", f"namespace {ns}\n{{", code, flags=re.M)
    usings = "".join(f"using {n};\n" for n in sorted(need))
    # insert after header comment line
    parts = code.split("\n", 1)
    if parts[0].startswith("//"): code = parts[0] + "\n" + usings + parts[1]
    else: code = usings + code
    dstp = os.path.join(dst, newrel); os.makedirs(os.path.dirname(dstp), exist_ok=True)
    open(dstp, "w", encoding="utf-8").write(code)

# per-context DbContext + module
tmpl = open(os.path.join(src, "Infrastructure/Persistence/AppDbContext.cs"), encoding="utf-8").read()
AGG = {"Products": "Product", "Orders": "Order", "Customers": "Customer"}
for c in CTX:
    t = tmpl.replace("AppDbContext", f"{c}DbContext")
    t = re.sub(r"using Api\.[\w.]+;\n", "", t)
    t = t.replace("namespace Api.Infrastructure.Persistence;", f"namespace Api.{c}.Db;")
    a = AGG[c]
    t = re.sub(r"    public DbSet<.*?\n(?=    protected override void OnModelCreating)", f"    public DbSet<{a}> {c} => Set<{a}>();\n", t, flags=re.S)
    t = re.sub(r"        modelBuilder\.ApplyConfiguration[^\n]*\n", "", t)
    t = t.replace("    protected override void OnModelCreating(ModelBuilder modelBuilder)\n    {\n",
                  f"    protected override void OnModelCreating(ModelBuilder modelBuilder)\n    {{\n        modelBuilder.HasDefaultSchema(\"{c.lower()}\");\n        modelBuilder.ApplyConfiguration(new {a}Configuration());\n")
    t = f"using Api.{c}.Domain;\n" + t
    os.makedirs(os.path.join(dst, c, "Db"), exist_ok=True)
    open(os.path.join(dst, c, "Db", f"{c}DbContext.cs"), "w").write(t)
    # migrations: AppDbContext -> per ctx
    mdir = os.path.join(dst, c, "Db", "Migrations")
    for f in os.listdir(mdir):
        p = os.path.join(mdir, f); s = open(p).read()
        s = s.replace("global::Api.Infrastructure.Persistence.AppDbContext", f"global::Api.{c}.Db.{c}DbContext")
        open(p, "w").write(s)
    # module
    mod = f"""// Auto-generated.  Per-context registration: the only place that knows this context's db wiring.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Api.Platform;
using Api.{c}.Domain;
using Api.{c}.Db;

namespace Api.{c};

public static class {c}Module
{{
    public static IServiceCollection Add{c}Module(this IServiceCollection services)
    {{
        services.AddDbContext<{c}DbContext>((sp, o) => o.UseNpgsql(sp.GetRequiredService<StorageSession>().Connection,
            n => n.MigrationsHistoryTable("__EFMigrationsHistory", "{c.lower()}")));
        services.AddScoped<I{a}Repository, {a}Repository>();
        return services;
    }}
}}
"""
    open(os.path.join(dst, c, f"{c}Module.cs"), "w").write(mod)

# platform StorageSession
open(os.path.join(dst, "Platform/Db/StorageSession.cs"), "w").write("""// Auto-generated.  One per storage per DI scope: every context's DbContext on this storage shares this connection.
using System.Data.Common;
using Npgsql;
namespace Api.Platform;

public sealed class StorageSession : IDisposable, IAsyncDisposable
{
    public StorageSession(NpgsqlDataSource source) { Connection = source.CreateConnection(); }
    public DbConnection Connection { get; }
    public void Dispose() => Connection.Dispose();
    public ValueTask DisposeAsync() => Connection.DisposeAsync();
}
""")
print("done")
