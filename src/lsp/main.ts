import { NodeFileSystem } from "langium/node";
import { createConnection, ProposedFeatures } from "vscode-languageserver/node";
import { fsDesignPackInspector } from "../generator/_packs/loader-fs.js";
import { startServer } from "./server.js";

startServer(createConnection(ProposedFeatures.all), NodeFileSystem, {
  designPacks: fsDesignPackInspector,
});
