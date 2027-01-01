// The grammar's own names; then `npm run langium:generate`.
import fs from "node:fs";
const p = "src/language/ddd.langium"; const t = fs.readFileSync(p, "utf8");
fs.writeFileSync(p, t.replaceAll("DataSourceKind", "ResourceKind").replaceAll("dataSourceRefs", "resourceRefs").replaceAll("`dataSource`/`Resource`", "`Resource`").replaceAll("dataSource", "resource"));
