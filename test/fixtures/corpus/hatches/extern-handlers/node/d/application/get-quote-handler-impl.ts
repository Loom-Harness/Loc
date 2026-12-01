export interface GetQuoteCtx { repositories: Record<string, unknown> }
export async function getQuoteImpl(request: { sku: string }, _ctx: unknown): Promise<string> {
  return `quote:${request.sku}`;
}
