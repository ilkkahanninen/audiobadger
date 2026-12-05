import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const api = `http://127.0.0.1:${process.env.PORT ?? 8420}`;

export default defineConfig({
  plugins: [svelte()],
  server: {
    host: true,
    proxy: {
      // xfwd lets the server tell phones (via the dev proxy) apart from the laptop.
      '/api': { target: api, xfwd: true },
      '/art': { target: api, xfwd: true },
      '/ws': { target: api, ws: true, xfwd: true },
    },
  },
});
