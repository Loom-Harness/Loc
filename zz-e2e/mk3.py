import sys
fw,design=sys.argv[1:3]
plat = fw if fw in("feliz","flutter") else "web"
R='''[Row("delta", Gold, 1, money("10.50"), Address("1 Rd", null, "Oslo"), ["a"]), Row("alpha", Bronze, 2, money("9.00"), null, []), Row("echo", Bronze, 2, money("100.00"), null, [])]'''
print('''system VGrid {
  subdomain Sales { context Orders has handlers {
    enum Tier { Bronze, Silver, Gold }
    valueObject Address { line1: string  line2: string?  city: string }
    valueObject Row { name: string  tier: Tier  sequence: int  spend: money  shipping: Address? tags: string[] }
    aggregate Customer has crud { name: string }
  } }
  api SalesApi has routes(of: Sales)
  ui WebApp {
    %s
    component Line(r: Row) { body: Card { r.name, Money { r.spend } } }
    component RowBox(rows: Row[]) { state { sel: string[] } body: Stack { Text { `Sel: {sel.length}` }, DataGrid { Column { "Name", o => o.name, sortable: true }, rows: rows, selection: sel, pageSize: 25, testid: "comp-grid" } } }
    page CustomerGrid {
      route: "/customers"
      title: "Customers"
      state { selectedIds: string[]  pageNum: int = 1 sortKey: string = "" sortDir: string = "asc" q: string = "" }
      body: Stack {
        DataGrid {
          Column { "Name", o => o.name, sortable: true, filterable: true },
          Column { "Sequence", o => o.sequence, sortable: true },
          Column { "Spend", o => o.spend, sortable: true },
          Column { "Tier", o => EnumBadge { o.tier } },
          rows: %s, selection: selectedIds, multiSort: true, columnVisibility: true, pageSize: 25, testid: "customer-data-grid"
        },
        Table { Column { "Name", r => r.name, sortable: true }, Column { "Spend", r => Money { r.spend } }, Column { "City", r => r.shipping.city }, Column { "Tier", r => EnumBadge { r.tier } }, rows: %s, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 2, filter: q },
        For { each: %s, r => Stack { Line { r: r }, For { each: r.tags, tag => Text { tag } }, Text { r.shipping.line2 } } },
        RowBox { rows: %s }
      }
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
  deployable web { platform: %s %s targets: api ui: WebApp port: 3003 }
}
language Domain { term Customer { plural: Customers } }''' % ("framework: "+fw if fw!="feliz" else "",R,R,R,R,plat,"" if design=="-" else "design: "+design))
