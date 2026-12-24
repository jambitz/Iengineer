// Bootstrap that lets the TypeScript worker run under a TS runtime.
//
// Node's worker threads do not inherit the parent's TypeScript loader, so loading
// `live-worker.ts` directly fails with ERR_UNKNOWN_FILE_EXTENSION. We register
// tsx's loader here (before the dynamic import) so the real worker entry loads.
import { register } from "tsx/esm/api";

register();

await import("./live-worker.ts");
