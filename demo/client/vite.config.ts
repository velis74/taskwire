import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// Set in GitHub Codespaces, where the page is served from `<codespace>-5174.<domain>`.
const forwardingDomain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
// Set in the dev container, where `localhost` resolves to `::1` only and `demo.py` prints `127.0.0.1`.
const listenOnAllInterfaces = Boolean(process.env.TASKWIRE_DEMO_VITE_HOST);
// The ports `demo.py` uses unless set; the browser e2e suite sets both.
const clientPort = Number(process.env.TASKWIRE_DEMO_CLIENT_PORT ?? 5174);
const serverPort = Number(process.env.TASKWIRE_DEMO_PORT ?? 8030);

// every vuetify/components/<Name> entry point
const vuetifyComponentsDir = join(dirname(createRequire(import.meta.url).resolve('vuetify')), 'components');
const vuetifyComponentEntries = readdirSync(vuetifyComponentsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `vuetify/components/${entry.name}`);

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      // `taskwire` is the root of this npm workspace and npm links only workspace members into
      // `node_modules`, so the package specifiers are resolved to the sources here.
      'taskwire/muxws': fileURLToPath(new URL('../../vue/muxws.ts', import.meta.url)),
      'taskwire/vue': fileURLToPath(new URL('../../vue/vue.ts', import.meta.url)),
      'taskwire/vuetify': fileURLToPath(new URL('../../vue/vuetify.ts', import.meta.url)),
      taskwire: fileURLToPath(new URL('../../vue/index.ts', import.meta.url)),
    },
  },
  optimizeDeps: {
    // all of Vuetify in one pre-bundle: a module served outside it has its own overlay stack in dev, and a menu
    // opened in a dialog then renders behind the dialog
    include: ['vuetify', 'vuetify/components', 'vuetify/directives', ...vuetifyComponentEntries],
  },
  server: {
    port: clientPort,
    // demo.py prints the port; fail instead of moving to another one.
    strictPort: true,
    ...((listenOnAllInterfaces || forwardingDomain) && { host: true }),
    allowedHosts: forwardingDomain ? [`.${forwardingDomain}`] : undefined,
    proxy: {
      // One origin for both halves: no CORS, and the session cookie is first-party.
      '/taskwire': { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      '/demo': { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      // A `SameSite=lax` cookie is not sent on a cross-site WebSocket upgrade, so the socket is proxied too.
      '/ws': { target: `ws://127.0.0.1:${serverPort}`, ws: true, changeOrigin: false },
    },
  },
});
