/** The one capability whose stamp no create may skip: the row's tenant is set
 *  by `with currentTenant`, never dropped. */
export const UNIGNORABLE_STAMP_CAPABILITY = "tenantOwned";
