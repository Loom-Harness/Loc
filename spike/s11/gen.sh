#!/bin/bash
# $1 name, $2 handler decl line(s)
cat > $1.ddd <<DDD
system S {
  subdomain Sales {
    context Sales {
      aggregate Order { code: string }
      repository Orders for Order { }
      command PlaceOrder { code: string }
      $2
    }
  }
  api SalesApi from Sales {
    route POST "/orders" send Sales.PlaceOrder
  }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 4000 }
}
DDD
echo "=== $1"; node "$(git rev-parse --show-toplevel)/bin/cli.js" parse $1.ddd 2>&1 | grep -v '^$' | head -6
