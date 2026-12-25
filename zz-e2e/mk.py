import sys
fw,design=sys.argv[1:3]
print('''system VGrid {
  subdomain Sales { context Orders has handlers {
    enum Tier { Bronze, Silver, Gold }
    valueObject Address { line1: string  line2: string?  city: string }
    valueObject Row { name: string  tier: Tier  sequence: int  spend: money  shipping: Address? tags: string[] file: File? }
    valueObject Venue { name: string address: Address rows: Row[] }
    aggregate Customer has crud { name: string  rows: Row[] }
  } }
  api SalesApi has routes(of: Sales)
  ui WebApp {
    framework: %s
    component Line(r: Row) { body: Card { r.name, Money { r.spend } } }
    page CustomerGrid {
      route: "/customers"
      title: "Customers"
      state { selectedIds: string[]  rows: Row[] one: Row? v: Venue? sp: money = 12.5 pageNum: int = 1 sortKey: string = "" sortDir: string = "asc" q: string = "" }
      action load() { rows := [Row("Ada", Gold, 1, money("10.50"), Address("1 Rd", null, "Oslo"), ["a"], null), Row("Bob", Bronze, 2, money("9.00"), null, [], null)] rows += Row("Cy", Gold, 1, money("10.50"), null, ["a"], null) one := Row("Cy", Gold, 1, money("10.50"), null, ["a"], null) }
      body: Stack {
        Heading { "Customers", level: 1 },
        Button { "Load", onClick: load },
        Text { `Selected: {selectedIds.length}` },
        DataGrid {
          Column { "Name", o => o.name, sortable: true, filterable: true },
          Column { "Sequence", o => o.sequence, sortable: true },
          Column { "Spend", o => o.spend, sortable: true },
          Column { "Tier", o => EnumBadge { o.tier } },
          rows: rows, selection: selectedIds, multiSort: true, columnVisibility: true, pageSize: 25, testid: "customer-data-grid"
        },
        Table { Column { "Name", r => r.name, sortable: true }, Column { "Spend", r => Money { r.spend } }, Column { "City", r => r.shipping.city }, Column { "Tier", r => EnumBadge { r.tier } }, rows: rows, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 2, filter: q },
        For { each: rows, r => Stack { Line { r: r }, For { each: r.tags, t => Text { t } }, Text { r.shipping.line2 } } },
        Text { one.name }, Text { one.shipping.city }, EnumBadge { one.tier }, Money { one.spend },
        Text { v.address.city }, For { each: v.rows, r => For { each: r.tags, t => Text { t } } }
      }
    }
  }
  storage primary { type: postgres }
  storage up { type: localDisk }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource files { for: Orders, kind: objectStore, use: up }
  deployable api { platform: node, contexts: [Orders], dataSources: [ordersState, files], serves: SalesApi, port: 3000 }
  deployable web { platform: web design: %s targets: api ui: WebApp port: 3003 }
}
language Domain { term Customer { plural: Customers } }''' % (fw,design))
