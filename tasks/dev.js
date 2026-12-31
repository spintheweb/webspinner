/**
 * @fileoverview Starts local development tasks for Webspinner.
 *
 * Launches file watchers for CSS merging, client JS minification, and syncing the WBOL schema.
 * Usage: `node tasks/dev.js`
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module tasks/dev
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { watch } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
// Import the merge-css watcher as a promise
import "./merge-css.js";
import { minifyClient } from "./minify.js";

const clientSourceDir = fileURLToPath(new URL("../stwScripts", import.meta.url));
let clientMinifyTimer;

await minifyClient();
watch(clientSourceDir, (_event, filename) => {
	if (!filename || !filename.toString().endsWith(".js")) return;
	if (clientMinifyTimer) clearTimeout(clientMinifyTimer);
	clientMinifyTimer = setTimeout(() => {
		clientMinifyTimer = undefined;
		void minifyClient().catch((error) => console.error("Client JS minification failed:", error));
	}, 200);
});
console.log(`Watching ${clientSourceDir} for JS changes...`);

const SCHEMA_FILES = [
	"wbol.xsd",
	"wbpl.ebnf",
	"wbll.ebnf",
	"wbpl-builtins.json",
	"wbll-catalog.json",
	"connectors.schema.json"
];
const schemaSourceDirectory = fileURLToPath(new URL("../../schemas", import.meta.url));
const schemaTargetDirectory = fileURLToPath(new URL("../public/schemas", import.meta.url));
let schemaCopyTimer;

async function copySchemas() {
	await mkdir(schemaTargetDirectory, { recursive: true });
	for (const file of SCHEMA_FILES) {
		await copyFile(`${schemaSourceDirectory}/${file}`, `${schemaTargetDirectory}/${file}`);
	}
	console.log(`Copied ${SCHEMA_FILES.length} schema artifacts to ${schemaTargetDirectory}`);
}

await copySchemas();
watch(schemaSourceDirectory, (_event, filename) => {
	const name = filename?.toString();
	if (!name || !SCHEMA_FILES.includes(name)) return;
	if (schemaCopyTimer) clearTimeout(schemaCopyTimer);
	schemaCopyTimer = setTimeout(() => {
		schemaCopyTimer = undefined;
		void copySchemas().catch((error) => console.error("Schema sync failed:", error));
	}, 200);
});
console.log(`Watching ${schemaSourceDirectory} for schema changes...`);

console.log("Development tasks started. Watching for changes...");
