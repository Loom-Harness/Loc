import os, re, shutil, sys
src,dst=sys.argv[1],sys.argv[2]
shutil.rmtree(dst,ignore_errors=True)
shutil.copytree(src,dst,ignore=shutil.ignore_patterns("_build","deps","node_modules"))
ren=[]  # (old, new) whole-module names
def add(o,n): ren.append((o,n))
for c,aggs in {"Orders":["Order","OrderLine","OrderChangeset"],"Products":["Product","Money","ProductChangeset"],"Customers":["Customer","CustomerChangeset"]}.items():
    for a in aggs: add(f"Api.{c}.{a}",f"Api.{c}.Domain.{a}")
add("Api.Orders.OrderRepository","Api.Orders.Db.OrderRepository")
add("Api.Products.ProductRepository","Api.Products.Db.ProductRepository")
add("Api.Customers.CustomerRepository","Api.Customers.Db.CustomerRepository")
add("Api.Orders.Retrievals.FindAllByOrdersByCustomer","Api.Orders.Db.Retrievals.FindAllByOrdersByCustomer")
add("Api.Orders.Events.OrderConfirmed","Api.Orders.Published.OrderConfirmed")
add("Api.Orders.Workflows.PlaceOrder","Api.Orders.Handlers.Workflows.PlaceOrder")
for m in ["Telemetry","RequestContext","LogFormatter","PostCommit"]: add(f"Api.{m}",f"Api.Platform.{m}")
for m in ["GuardError","MalformedIfMatchError","NotImplementedError"]: add(f"Api.{m}",f"Api.SharedKernel.{m}")
# web
orders_s=["AddLineOrderRequest","ConfirmOrderRequest","CreateOrderRequest","CreateOrderResponse","OrderLineResponse","OrderListResponse","OrderPaged","OrderResponse","OrderStatus","PlaceOrderRequest","UpdateOrderRequest"]
prod_s=["CreateProductRequest","CreateProductResponse","ProductListResponse","ProductPaged","ProductResponse","UpdateProductRequest","Money"]
cust_s=["CreateCustomerRequest","CreateCustomerResponse","CustomerListResponse","CustomerPaged","CustomerResponse","UpdateCustomerRequest"]
for c,l in (("Orders",orders_s),("Products",prod_s),("Customers",cust_s)):
    for s in l: add(f"ApiWeb.Api.Schemas.{s}",f"ApiWeb.{c}.Schemas.{s}")
add("ApiWeb.Api.Schemas.ProblemDetails","ApiWeb.Platform.Schemas.ProblemDetails")
add("ApiWeb.OrderController","ApiWeb.Orders.OrderController")
add("ApiWeb.WorkflowsController","ApiWeb.Orders.WorkflowsController")
add("ApiWeb.SalesApiRoutesController","ApiWeb.Orders.SalesApiRoutesController")
add("ApiWeb.ProductController","ApiWeb.Products.ProductController")
add("ApiWeb.CustomerController","ApiWeb.Customers.CustomerController")
for m in ["ProblemDetails","FaultHandler","BodyParser","SecurityHeaders","ErrorJSON","HealthController","MetricsController","NotFoundController","OpenapiController","TestResetController"]:
    add(f"ApiWeb.{m}",f"ApiWeb.Platform.{m}")
pairs=[(re.compile(r"(?<![A-Za-z0-9_.])"+re.escape(o)+r"(?![A-Za-z0-9_])"),n) for o,n in ren]
# files
def snake(s): return re.sub(r"(?<=[a-z0-9])([A-Z])",r"_\1",s).lower()
def path_of(mod):
    parts=mod.split("."); top=parts[0]
    return os.path.join("lib",snake(top),*[snake(p) for p in parts[1:]])+".ex"
for root,_,fs in os.walk(dst):
    for f in fs:
        p=os.path.join(root,f)
        if not (f.endswith((".ex",".exs",".eex")) or f=="server"): continue
        t=open(p).read(); n=t
        for rx,rep in pairs: n=rx.sub(rep,n)
        if n!=t: open(p,"w").write(n)
# move files by defmodule (only lib/*.ex with a single top defmodule)
moved=0
for root,_,fs in os.walk(os.path.join(dst,"lib")):
    for f in fs:
        p=os.path.join(root,f)
        m=re.search(r"^defmodule ([\w.]+)",open(p).read(),re.M)
        if not m: continue
        mod=m.group(1); newp=os.path.join(dst,path_of(mod))
        if os.path.abspath(newp)!=os.path.abspath(p):
            os.makedirs(os.path.dirname(newp),exist_ok=True); shutil.move(p,newp); moved+=1
print("moved",moved)
