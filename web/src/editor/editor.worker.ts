// Monaco's core editor worker, behind a module of our own: a `?worker` import
// of the package path breaks the dev server's dependency optimizer.
import "monaco-editor/esm/vs/editor/editor.worker.js";
