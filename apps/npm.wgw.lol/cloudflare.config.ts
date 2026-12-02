import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "vlt-npm-wgw-lol",
    compatibilityDate: "2026-08-24",
    entrypoint: "src/index.ts",
    domains: ["npm.wgw.lol"],
    workersDev: false,
    previewUrls: false,
    env: {
      ALLOWED_GITHUB_LOGIN: bindings.text("tunnckoCore"),
      // The deploy task passes the commit being deployed; local builds get "local".
      COMMIT_SHA: bindings.text(process.env.COMMIT_SHA ?? "local"),
      // VLT service tokens and the upstream registry live on the Worker; `.env` holds local values.
      VLT_READ_TOKEN: bindings.secret(),
      VLT_WRITE_TOKEN: bindings.secret(),
      VLT_UPSTREAM_URL: bindings.secret(),
    },
  },
});
