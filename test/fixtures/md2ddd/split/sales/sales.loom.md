# Sales

## `subdomain Sales`

### `context Orders`

#### `aggregate Order with crudish`

| Field | Type | Description |
|---|---|---|
| `code` | `string` | The order's code |
| `qty` | `int` | How many |

- `invariant positive: qty > 0`
