/** The names the generated dotnet runtime declares for itself. */
export const DOTNET_RUNTIME = {
  /** Program.cs local holding the dev-only test-reset token. */
  testResetToken: "testResetToken",
  /** Program.cs local holding the port the server listens on. */
  listenPort: "listenPort",
  /** Program.cs local holding the hosting environment name. */
  appEnv: "appEnv",
  /** Program.cs local: whether Strict-Transport-Security is sent. */
  secureTransport: "secureTransport",
  /** Program.cs local function retrying the first database connect. */
  waitForDatabase: "WaitForDatabaseAsync",
  /** The `ConsoleFormatter` writing the shared JSON log envelope. */
  jsonLineFormatter: "JsonLineFormatter",
  /** The CloudEvents envelope record member holding the channel name. */
  envelopeChannel: "Channel",
  /** The envelope member holding kafka's partition key. */
  envelopePartitionKey: "PartitionKey",
  /** The local `ChannelEnvelopes.ForData` computes the partition key into. */
  partitionKeyLocal: "partitionKey",
  /** The Dapper repositories' and stores' private static mapping a read row to
   *  its domain object.  `Create` is a name no domain type may take
   *  (`loom.reserved-type-name`); a domain type named like any other method of
   *  the class is spelled `global::` where it is a static member's receiver
   *  (`layerClashAliases`). */
  rowMapper: "Create",
  /** The Dapper repositories' and stores' private nested class a query reads
   *  a row into.  The model's types are spelled bare inside that class, and a
   *  nested type hides a domain type of its name in every position, so it
   *  takes a name no derived C# name has: a part's row class is
   *  `__<Part>Row` beside it, and `__Row` itself is refused as a type name
   *  (`loom.reserved-type-name`). */
  rowClass: "__Row",
} as const;
