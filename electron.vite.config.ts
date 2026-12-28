import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
    main: {},
    preload: {
        build: {
            // 沙箱中的预加载脚本需要单个 CommonJS 文件。
            externalizeDeps: false,
            rollupOptions: {
                output: {
                    format: "cjs",
                    entryFileNames: "index.cjs",
                },
            },
        },
    },
    renderer: {
        // 多维表格的关系图 Worker 会被 Vite 拆分，需使用支持分块的 ES 模块。
        worker: { format: "es" },
        optimizeDeps: { include: ["onnxruntime-web/wasm"] },
        plugins: [react(), tailwindcss()],
        base: "./",
        resolve: {
            alias: { "@": fileURLToPath(new URL("./src/renderer/src", import.meta.url)) },
        },
        server: {
            host: "127.0.0.1",
            port: 5173,
        },
        build: {
            minify: true,
            rollupOptions: {
                input: {
                    index: fileURLToPath(new URL("./src/renderer/index.html", import.meta.url)),
                    shot: fileURLToPath(new URL("./src/renderer/shot.html", import.meta.url)),
                },
            },
        },
    },
});
