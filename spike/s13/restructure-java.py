#!/usr/bin/env python3
"""Scratch: flat generated Java project -> context-first packages (single Gradle project), Flyway per context.
usage: restructure-java.py <src project dir> <dst dir>"""
import os, re, sys, shutil, collections
src, dst = sys.argv[1], sys.argv[2]
if os.path.exists(dst): shutil.rmtree(dst)
shutil.copytree(src, dst, ignore=shutil.ignore_patterns("build", ".gradle", "src"))
BASE = "com.loom.api"
CTX = {"products": "Product", "orders": "Order", "customers": "Customer"}
def ctx_of(name):
    for c, a in CTX.items():
        if name.startswith(a) or name.startswith(c.capitalize()): return c
    if name.startswith("Money"): return "products"
    return None

def place(rel):
    p = rel; b = os.path.basename(p); n = b[:-5]
    if b == "_Namespace.java": return None
    if p == "Application.java": return (BASE, "")
    if p.startswith("domain/common/") or p == "domain/events/DomainEvent.java" or p == "domain/valueobjects/Money.java":
        return (f"{BASE}.kernel", "kernel")
    if p.startswith("domain/enums/") or p == "domain/events/OrderConfirmed.java":
        return (f"{BASE}.orders.published", "orders/published")
    if p.startswith("domain/ids/"):
        c = ctx_of(n); return (f"{BASE}.{c}.published", f"{c}/published")
    if p.startswith("domain/criteria/"):
        c = ctx_of(n); return (f"{BASE}.{c}.domain", f"{c}/domain")
    m = re.match(r"features/(\w+)/", p)
    if m:
        c = m[1]; a = CTX[c]
        if n in (a, "OrderLine") or n == a + "Repository": layer = "domain"
        elif n.endswith("JpaRepository") or n.endswith("RepositoryImpl"): layer = "db"
        elif n.endswith("Controller"): layer = "http"
        else: layer = "handlers"
        return (f"{BASE}.{c}.{layer}", f"{c}/{layer}")
    if p.startswith("application/workflows/"): return (f"{BASE}.orders.handlers", "orders/handlers")
    if p in ("api/OrdersWorkflowsController.java", "api/SalesApiRoutesController.java", "api/contract/ConfirmOrderRequest.java"):
        return (f"{BASE}.orders.http", "orders/http")
    if p.startswith(("api/", "config/", "infrastructure/")): return (f"{BASE}.platform", "platform")
    raise Exception("unplaced " + p)

root = os.path.join(src, "src/main/java/com/loom/api")
plan = {}
for r, _, fs in os.walk(root):
    for f in fs:
        rel = os.path.relpath(os.path.join(r, f), root)
        pl = place(rel)
        if pl: plan[rel] = pl
decl = re.compile(r"^(?:public\s+)?(?:final\s+|abstract\s+|sealed\s+|non-sealed\s+)*(?:class|record|interface|enum|@interface)\s+(\w+)", re.M)
types = collections.defaultdict(list)
for rel, (pkg, _) in plan.items():
    for t in decl.findall(open(os.path.join(root, rel)).read()): types[t].append(pkg)

def strip(code):
    return re.sub(r'//[^\n]*|/\*.*?\*/|"""(?:.|\n)*?"""|"(?:\\.|[^"\\\n])*"', ' ', code, flags=re.S)
def ctx_of_pkg(p):
    m = re.match(r"com\.loom\.api\.(products|orders|customers)\.", p or ""); return m[1] if m else None

def convert(code, pkg, rel):
    own = ctx_of_pkg(pkg)
    def pick(t):
        c = types[t]; o = [x for x in c if own and ctx_of_pkg(x) == own]
        return o[0] if o else c[0]
    # fully-qualified references inside code
    out = []
    for ln in code.split("\n"):
        if re.match(r"\s*(import|package)\b", ln): out.append(ln); continue
        def fq(mm):
            segs = mm.group(0).split(".")
            for i in range(3, len(segs)):
                if segs[i] in types and segs[i][0].isupper(): return ".".join([pick(segs[i]), segs[i]] + segs[i+1:])
            return mm.group(0)
        out.append(re.sub(r"\bcom\.loom\.api(?:\.\w+)+", fq, ln))
    code = "\n".join(out)
    code = re.sub(r"^import com\.loom\.api\.[\w.]+;\r?\n", "", code, flags=re.M)
    code = re.sub(r"^package [\w.]+;", f"package {pkg};", code, flags=re.M)
    toks = set(re.findall(r"\b[A-Za-z_]\w*\b", strip(code)))
    need = set()
    for t in toks:
        if t in types and pkg not in types[t] and not re.search(r"^import [\w.]+\." + t + ";", code, re.M): need.add(pick(t) + "." + t)
    imp = "".join(f"import {n};\n" for n in sorted(need))
    return re.sub(r"^(package [\w.]+;\n)", lambda m: m.group(1) + "\n" + imp, code, count=1, flags=re.M)

for rel, (pkg, d) in plan.items():
    code = open(os.path.join(root, rel)).read()
    out = os.path.join(dst, "src/main/java/com/loom/api", d, os.path.basename(rel))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, "w").write(convert(code, pkg, rel))
# tests
troot = os.path.join(src, "src/test/java/com/loom/api")
for r, _, fs in os.walk(troot):
    for f in fs:
        code = open(os.path.join(r, f)).read()
        out = os.path.join(dst, "src/test/java/com/loom/api/orders/domain", f); os.makedirs(os.path.dirname(out), exist_ok=True)
        open(out, "w").write(convert(code, f"{BASE}.orders.domain", f))
# resources: migrations per context
rs = os.path.join(src, "src/main/resources"); dr = os.path.join(dst, "src/main/resources")
shutil.copytree(rs, dr, ignore=shutil.ignore_patterns("migration"), dirs_exist_ok=True) if False else None
os.makedirs(dr, exist_ok=True)
for f in os.listdir(rs):
    if f != "db": shutil.copy(os.path.join(rs, f), dr)
for f in os.listdir(os.path.join(rs, "db/migration")):
    c = {"Catalog": "products", "Sales": "orders", "CustomerMgmt": "customers"}[re.search(r"__(\w+?)_Initial", f)[1]]
    os.makedirs(os.path.join(dr, "db/migration", c), exist_ok=True)
    shutil.copy(os.path.join(rs, "db/migration", f), os.path.join(dr, "db/migration", c, f))
print("done", len(plan))
