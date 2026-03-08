import { readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const packageRoot = resolve(
	process.cwd(),
	"node_modules",
	"@mariozechner",
	"pi-web-ui",
);
const packageTsconfigPath = resolve(packageRoot, "tsconfig.json");
const packageBuildTsconfigPath = resolve(packageRoot, "tsconfig.build.json");
const packageChatPanelDistPath = resolve(packageRoot, "dist", "ChatPanel.js");
const viteCachePath = resolve(process.cwd(), "node_modules", ".vite");
const vitePiWebUiCachePath = resolve(viteCachePath, "deps", "@mariozechner_pi-web-ui.js");

async function replaceInFile(path, from, to) {
	const source = await readFile(path, "utf8");

	if (source.includes(to)) {
		return { changed: false, source };
	}

	if (!source.includes(from)) {
		return { changed: false, source };
	}

	const patched = source.replace(from, to);
	await writeFile(path, patched, "utf8");
	return { changed: true, source: patched };
}

function runTscBuild() {
	const tscPath =
		process.platform === "win32"
			? resolve(process.cwd(), "node_modules", ".bin", "tsc.exe")
			: resolve(process.cwd(), "node_modules", ".bin", "tsc");

	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(tscPath, ["-p", packageBuildTsconfigPath], {
			stdio: "inherit",
		});

		child.on("error", rejectPromise);
		child.on("exit", (code) => {
			if (code === 0) {
				resolvePromise();
				return;
			}
			rejectPromise(new Error(`tsc exited with code ${code}`));
		});
	});
}

async function patchPiWebUiTsconfig() {
	try {
		const tsconfigPatch = await replaceInFile(
			packageTsconfigPath,
			'"extends": "../../tsconfig.base.json"',
			'"extends": "./tsconfig.build.json"',
		);
		const buildTsconfigPatch = await replaceInFile(
			packageBuildTsconfigPath,
			'"target": "ES2022"',
			'"target": "ES2021"',
		);
		const distSource = await readFile(packageChatPanelDistPath, "utf8");
		const needsRebuild = /(^|\r?\n)\s*windowWidth = 0;\r?\n\s*resizeHandler =/m.test(distSource);
		let hasStaleViteCache = false;

		try {
			const viteCacheSource = await readFile(vitePiWebUiCachePath, "utf8");
			hasStaleViteCache = /(^|\r?\n)\s*windowWidth = 0;\r?\n\s*resizeHandler =/m.test(viteCacheSource);
		} catch (error) {
			if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
				throw error;
			}
		}

		if (tsconfigPatch.changed) {
			console.log("Applied pi-web-ui tsconfig patch");
		}

		if (buildTsconfigPatch.changed) {
			console.log("Applied pi-web-ui build target patch");
		}

		if (buildTsconfigPatch.changed || needsRebuild) {
			await runTscBuild();
			await rm(viteCachePath, { force: true, recursive: true });
			console.log("Rebuilt pi-web-ui and cleared Vite cache");
			return;
		}

		if (hasStaleViteCache) {
			await rm(viteCachePath, { force: true, recursive: true });
			console.log("Cleared stale Vite cache");
			return;
		}

		console.log("pi-web-ui local patches already applied");
	} catch (error) {
		if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
			console.log("pi-web-ui not installed yet, skipping local patches");
			return;
		}

		throw error;
	}
}

await patchPiWebUiTsconfig();
