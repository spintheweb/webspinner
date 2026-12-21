/**
 * @fileoverview Saves the loaded webbase without overwriting external changes.
 *
 * @author Copilot
 * @module stwWBOLSave
 * @license AGPL-3.0-or-later
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { envGet } from "./stwConfig.js";
import { WBOL } from "./stwWBOL.js";
import { exportWBOL, initializeWBOLExport, replaceWBOLExportSource } from "./stwWBOLExport.js";
import { changedWebbaselets, isDeployed, registerWebbaselet } from "./stwWebbaselets.js";
import { captureLinkedBaseline, linkedEntries, linkedReferenceSource, linkedRoot } from "./stwLinkedWebbaselets.js";

const saves = new WeakMap();
const hash = data => createHash("sha256").update(data).digest("hex");

class WebbaseSaveConflict extends Error {}

function initializeWebbaseSave(portal, path, source) {
	saves.set(portal, { path: realpathSync(resolve(path)), hash: hash(source), downloaded: Boolean(envGet("PORTAL_URL")) });
}

const webbaseletSaves = new WeakMap();

function initializeWebbaseletSave(portal, element, kind, path, source) {
	const entries = (webbaseletSaves.get(portal) || []).filter(entry => entry.kind !== kind);
	entries.push({ element, kind, path: realpathSync(resolve(path)), hash: hash(source) });
	webbaseletSaves.set(portal, entries);
}

function belongsToPortal(element, portal) {
	for (let current = element; current !== portal; current = current.parent) {
		if (!current?.parent || !current.parent.children.includes(current)) return false;
	}
	return true;
}

function saveWebbase(portal) {
	const state = saves.get(portal);
	if (!state) throw new WebbaseSaveConflict("The webbase was not loaded from a local file");
	if (state.downloaded || envGet("PORTAL_URL")) throw new WebbaseSaveConflict("Downloaded webbases cannot be saved persistently");
	if (realpathSync(resolve(envGet("WEBBASE") || "./.data/webbase.wbol")) !== state.path)
		throw new WebbaseSaveConflict("The configured webbase file has changed");
	const changed = changedWebbaselets(portal);
	// When not deployed, changed project webbaselets save back to their own source files.
	const savable = isDeployed() ? [] : (webbaseletSaves.get(portal) || [])
		.filter(entry => entry.element.parent === portal && portal.children.includes(entry.element));
	const unsavable = changed.filter(kind => !savable.some(entry => entry.kind === kind));
	if (unsavable.length)
		throw new WebbaseSaveConflict(`Separately loaded webbaselets have unsaved changes: ${unsavable.join(", ")}`);
	const current = readFileSync(state.path);
	if (hash(current) !== state.hash) throw new WebbaseSaveConflict("The webbase file changed on disk; restart Webspinner before saving");
	const contents = portal.export();
	const definition = WBOL(contents);
	const entries = linkedEntries(portal).filter(entry => entry.element && belongsToPortal(entry.element, portal));
	const writes = [{ path: state.path, contents, previous: current, expected: state.hash }];
	const paths = new Map();
	const plannedPath = entry => {
		if (paths.has(entry)) return paths.get(entry);
		const owner = linkedRoot(entry.element.parent);
		const directory = owner ? dirname(plannedPath(owner)) : dirname(state.path);
		const remote = /^https:\/\//i.test(entry.source);
		const path = !remote ? entry.path : entry.path && dirname(entry.path) === directory
			? entry.path : join(directory, entry.path ? basename(entry.path) : `${entry.uuid}.wbol`);
		paths.set(entry, path);
		return path;
	};
	for (const entry of entries) {
		const linkedContents = exportWBOL(portal, entry.element);
		const path = plannedPath(entry);
		const relocated = entry.path && path !== entry.path;
		if (linkedContents === entry.saved && !relocated) continue;
		if (entry.path && (!existsSync(entry.path) || hash(readFileSync(entry.path)) !== entry.sourceHash))
			throw new WebbaseSaveConflict(`Linked webbaselet file changed: ${entry.path}`);
		const previous = existsSync(path) ? readFileSync(path) : null;
		if (relocated || !entry.path ? previous !== null : !previous || hash(previous) !== entry.sourceHash)
			throw new WebbaseSaveConflict(`Linked webbaselet file changed or already exists: ${path}`);
		writes.push({ path, contents: linkedContents, previous, expected: entry.sourceHash, entry, definition: WBOL(linkedContents, portal.langs[0]) });
	}
	for (const entry of savable.filter(entry => changed.includes(entry.kind))) {
		if (!existsSync(entry.path) || hash(readFileSync(entry.path)) !== entry.hash)
			throw new WebbaseSaveConflict(`Webbaselet file changed on disk; restart Webspinner before saving: ${entry.path}`);
		const webbaseletContents = exportWBOL(portal, entry.element);
		writes.push({ path: entry.path, contents: webbaseletContents, previous: readFileSync(entry.path), expected: entry.hash, webbaselet: entry, definition: WBOL(webbaseletContents, portal.langs[0]) });
	}
	if (new Set(writes.map(item => resolve(item.path))).size !== writes.length)
		throw new WebbaseSaveConflict("Multiple webbase sources resolve to the same file");
	const staged = [];
	const written = [];
	try {
		for (const item of writes) {
			const temporary = join(dirname(item.path), `.stw-webbase-${randomUUID()}.tmp`);
			staged.push({ ...item, temporary });
			writeFileSync(temporary, item.contents, { flag: "wx", ...(item.previous ? { mode: statSync(item.path).mode } : {}) });
		}
		for (const item of staged) {
			const existing = existsSync(item.path) ? readFileSync(item.path) : null;
			if (item.previous ? !existing || hash(existing) !== hash(item.previous) : existing !== null)
				throw new WebbaseSaveConflict(`Webbase source changed on disk: ${item.path}`);
		}
		for (const item of staged) {
			renameSync(item.temporary, item.path);
			written.push(item);
		}
	} catch (error) {
		const failures = [];
		for (const item of written.reverse()) {
			try {
				if (item.previous) writeFileSync(item.path, item.previous);
				else unlinkSync(item.path);
			} catch (rollbackError) {
				failures.push(`${item.path}: ${rollbackError.message}`);
			}
		}
		if (failures.length) throw new Error(`Webbase save failed: ${error.message}; rollback failed: ${failures.join("; ")}`, { cause: error });
		throw error;
	} finally {
		for (const item of staged) if (existsSync(item.temporary)) unlinkSync(item.temporary);
	}
	for (const item of writes) {
		if (item.webbaselet) {
			replaceWBOLExportSource(portal, item.webbaselet.element, item.definition);
			registerWebbaselet(item.webbaselet.element, item.webbaselet.kind);
			item.webbaselet.hash = hash(item.contents);
			continue;
		}
		if (!item.entry) continue;
		item.entry.path = item.path;
		item.entry.sourceHash = hash(item.contents);
		item.entry.definition = item.definition;
		replaceWBOLExportSource(portal, item.entry.element, item.definition);
	}
	for (const entry of entries) {
		const parent = entry.element.parent;
		entry.node.setAttribute("src", linkedReferenceSource(entry, parent, state.path));
		entry.parent = parent;
		entry.owner = linkedRoot(parent);
		entry.overrideDirectory = dirname(plannedPath(entry));
		entry.index = parent.children.indexOf(entry.element);
	}
	initializeWBOLExport(portal, definition);
	state.hash = hash(contents);
	for (const entry of entries) {
		entry.saved = exportWBOL(portal, entry.element);
		captureLinkedBaseline(entry);
	}
}

export { initializeWebbaseSave, initializeWebbaseletSave, saveWebbase, WebbaseSaveConflict };
