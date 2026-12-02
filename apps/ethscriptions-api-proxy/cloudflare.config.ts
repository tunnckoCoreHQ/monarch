import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "ethscriptions-api-proxy",
    compatibilityDate: "2026-08-24",
    entrypoint: "src/index.ts",
    domains: ["ethscriptions.wgw.lol"],
    workersDev: false,
    previewUrls: false,
    env: {
      // The deploy task passes the commit being deployed; local builds get "local".
      COMMIT_SHA: bindings.text(process.env.COMMIT_SHA ?? "local"),
    },
  },
});
