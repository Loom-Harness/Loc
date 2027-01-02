/// <reference lib="webworker" />
import { EmptyFileSystem } from "langium";
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  createConnection,
} from "vscode-languageserver/browser";
import { EditorOwnedDocumentsModule } from "../language/lsp/editor-owned-documents.js";
import { startServer } from "./server.js";

// Browser entry for the Loom language server.  Hosts the full Langium LSP
// server inside a web worker, talking to the editor over postMessage.  This
// is the playground counterpart to `main.ts` (Node) — every LSP capability
// registered in `ddd-module.ts` is served identically in both.

declare const self: DedicatedWorkerGlobalScope;

const connection = createConnection(new BrowserMessageReader(self), new BrowserMessageWriter(self));

// The editor is the server's only document source, so a document the editor
// closes leaves the workspace (see `EditorOwnedDocumentsModule`).
startServer(connection, EmptyFileSystem, { shared: EditorOwnedDocumentsModule });
