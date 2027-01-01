# Acme — tables

Every table the migrations make, and whose rows it holds. The few an app makes for itself at its start (the migration ledgers, the seed marker, the timers) belong to no tenant and are not listed.

| Class | Meaning |
| --- | --- |
| tenant | every row belongs to a tenant |
| mixed | a row belongs to a tenant, or to none |
| none | no row belongs to a tenant: shared data, the tenants themselves, the app's own records |

_No backend with tables to list._
