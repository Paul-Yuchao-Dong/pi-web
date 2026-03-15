import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [tailwindcss()],
	server: {
		proxy: {
			"/api": "http://localhost:8787",
		},
	},
	build: {
		target: "es2021",
	},
	optimizeDeps: {
		esbuildOptions: {
			target: "es2021",
		},
	},
});
