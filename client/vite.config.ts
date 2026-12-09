import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages(https://<user>.github.io/<repo>/)에서도 동작하도록 상대 경로로 빌드
  base: "./",
  server: { port: 5173, host: true },
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
});
