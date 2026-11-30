import os, re, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
shutil.rmtree(dst, ignore_errors=True)
shutil.copytree(src, dst)
A = os.path.join(dst, "app")
# module -> new module (whole-file moves)
MOVE = {
 "app.settings":"app.platform.settings",
 "app.db.engine":"app.platform.db.engine","app.db.migrate":"app.platform.db.migrate",
 "app.db.transaction":"app.platform.db.transaction","app.db.wire":"app.platform.db.wire",
 "app.obs.log":"app.platform.obs.log","app.obs.metrics":"app.platform.obs.metrics",
 "app.obs.middleware":"app.platform.obs.middleware","app.obs.tracing":"app.platform.obs.tracing",
 "app.http.problem":"app.platform.http.problem","app.http.security_headers":"app.platform.http.security_headers",
 "app.http.wire_models":"app.platform.http.wire_models",
 "app.domain.errors":"app.kernel.errors","app.domain.paging":"app.kernel.paging",
 "app.domain.product":"app.products.domain.product","app.domain.order":"app.orders.domain.order",
 "app.domain.customer":"app.customers.domain.customer",
 "app.db.repositories.product_repository":"app.products.db.product_repository",
 "app.db.repositories.order_repository":"app.orders.db.order_repository",
 "app.db.repositories.customer_repository":"app.customers.db.customer_repository",
 "app.http.product_routes":"app.products.http.product_routes",
 "app.http.order_routes":"app.orders.http.order_routes",
 "app.http.sales_api_routes":"app.orders.http.sales_api_routes",
 "app.http.customer_routes":"app.customers.http.customer_routes",
 "app.http.workflows_routes":"app.orders.handlers.workflows_routes",
 "app.application.list_orders_by_customer":"app.orders.handlers.list_orders_by_customer",
}
# name-level splits: (old module, name) -> new module
NAME = {}
for n in ["DomainEvent","DomainEventDispatcher","NoopDomainEventDispatcher","post_commit","PostCommitDispatcher"]:
    NAME[("app.domain.events",n)]="app.platform.events"
NAME[("app.domain.events","OrderConfirmed")]="app.orders.published.events"
for n in ["ProductId","new_product_id"]: NAME[("app.domain.ids",n)]="app.products.published.ids"
for n in ["OrderId","OrderLineId","new_order_id","new_order_line_id"]: NAME[("app.domain.ids",n)]="app.orders.published.ids"
for n in ["CustomerId","new_customer_id"]: NAME[("app.domain.ids",n)]="app.customers.published.ids"
NAME[("app.domain.value_objects","Money")]="app.products.domain.value_objects"
NAME[("app.domain.value_objects","OrderStatus")]="app.orders.domain.value_objects"
for n in ["ProductRow"]: NAME[("app.db.schema",n)]="app.products.db.schema"
for n in ["OrderRow","OrderLineRow"]: NAME[("app.db.schema",n)]="app.orders.db.schema"
for n in ["CustomerRow"]: NAME[("app.db.schema",n)]="app.customers.db.schema"
NAME[("app.http.wire_models","Money")]="app.products.http.wire_models"

def rewrite(text):
    def sub(m):
        mod, names = m.group(1), m.group(2)
        names=names.strip()
        if names.startswith("("): names=names[1:-1]
        items=[x.strip() for x in names.replace("\n"," ").split(",") if x.strip()]
        if mod in MOVE and not any((mod,i.split(" as ")[0]) in NAME for i in items):
            return f"from {MOVE[mod]} import {', '.join(items)}\n"
        groups={}
        for i in items:
            base=i.split(" as ")[0]
            tgt=NAME.get((mod,base), MOVE.get(mod))
            if tgt is None: tgt=mod
            groups.setdefault(tgt,[]).append(i)
        return "".join(f"from {t} import {', '.join(v)}\n" for t,v in groups.items())
    return re.sub(r"^from (app\.[\w.]+) import (\([^)]*\)|[^\n]*)\n", sub, text, flags=re.M)

files=[]
for r,_,fs in os.walk(A):
    for f in fs:
        if f.endswith(".py"): files.append(os.path.join(r,f))
for f in files:
    t=open(f).read(); open(f,"w").write(rewrite(t))
# physical moves
phys={m.replace(".","/")+".py":n.replace(".","/")+".py" for m,n in MOVE.items()}
for old,new in phys.items():
    o=os.path.join(dst,old); n=os.path.join(dst,new)
    os.makedirs(os.path.dirname(n),exist_ok=True); shutil.move(o,n)
