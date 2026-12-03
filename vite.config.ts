import { defineConfig } from 'vite';

// base './' keeps all asset URLs relative so the build works under
// https://<user>.github.io/<repo>/ without hard-coding the repo name.
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
