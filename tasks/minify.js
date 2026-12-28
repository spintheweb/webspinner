/**
 * @fileoverview Minifies the browser client script into `public/scripts/stwClient.js`.
 *
 * Uses esbuild to minify `./stwScripts/stwClient.js` into `./public/scripts/stwClient.js`.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module tasks/minify
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const sourceDir = fileURLToPath(new URL("../stwScripts", import.meta.url));
const targetDir = fileURLToPath(new URL("../public/scripts", import.meta.url));

export async function minifyClient() {
	for (const name of ["stwClient"]) {
		const inputJs = await readFile(`${sourceDir}/${name}.js`, "utf8");
		const result = await transform(inputJs, { minify: true, loader: "js" });
		const outputPath = `${targetDir}/${name}.js`;
		await mkdir(dirname(outputPath), { recursive: true });
		await writeFile(outputPath, result.code);
	}
	console.log("Client-side JS minified successfully!");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	await minifyClient();
}
