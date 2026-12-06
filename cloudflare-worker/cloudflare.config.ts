import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "google-docs-clone-api",
    compatibilityDate: "2026-12-06",
    entrypoint,
    env: {
      DOCUMENT_ROOMS: bindings.durableObject({
        worker: "google-docs-clone-api",
        exportName: "DocumentRoom",
      }),
    },
    exports: {
      DocumentRoom: exports.durableObject({ storage: "sqlite" }),
    },
    observability: { enabled: true },
  },
});
