/**
 * Loads and tracks separately stored webbaselets referenced by WBOL.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WBOL, WBOL_SOURCE } from "./stwWBOL.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWFactory } from "./stwFactory.js";
import { snapshotSTWElement } from "../stwElements/stwElement.js";
import { exportWBOL, registerWBOLExportSource } from "./stwWBOLExport.js";
import { registerWebbaselet, webbaseletKind } from "./stwWebbaselets.js";

const links = new WeakMap();
const roots = new WeakMap();
const approvals = new WeakMap();
const digest = value => createHash("sha256").update(value).digest("hex");
const localName = node => node.localName || node.tagName;
const children = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
const isLink = node => localName(node) === "webbaselet" && node.hasAttribute("src");

class WebbaseletApprovalConflict extends Error {}

function linkedRoot(element) {
	for (let node = element; node; node = node.parent)
		if (roots.has(node)) return roots.get(node);
	return undefined;
}

function linkedEntries(portal) {
	return links.get(portal) || [];
}

function loadApprovals(portal, base) {
	const path = `${base}.forks.json`;
	let source;
	try {
		source = readFileSync(path, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	const values = source === undefined ? {} : JSON.parse(source);
	if (!values || typeof values !== "object" || Array.isArray(values) ||
		Object.values(values).some(value => typeof value !== "string"))
		throw new TypeError(`Invalid webbaselet approvals file: ${path}`);
	approvals.set(portal, { path, source, values });
}

function approveLinkedWebbaselet(portal, entry) {
	const state = approvals.get(portal);
	if (!state || !linkedEntries(portal).includes(entry) || !entry.element)
		throw new Error("Linked webbaselet is unavailable");
	const current = existsSync(state.path) ? readFileSync(state.path, "utf8") : undefined;
	if (current !== state.source) throw new WebbaseletApprovalConflict("Webbaselet approvals changed on disk; restart Webspinner");
	const values = { ...state.values, [entry.uuid]: entry.source };
	const source = JSON.stringify(values, null, "\t") + "\n";
	const temporary = join(dirname(state.path), `.stw-forks-${randomUUID()}.tmp`);
	try {
		writeFileSync(temporary, source, { flag: "wx" });
		const latest = existsSync(state.path) ? readFileSync(state.path, "utf8") : undefined;
		if (latest !== state.source) throw new WebbaseletApprovalConflict("Webbaselet approvals changed on disk; restart Webspinner");
		renameSync(temporary, state.path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
	state.values = values;
	state.source = source;
	entry.approved = true;
}

function linksUnder(portal, parent) {
	return linkedEntries(portal).filter(entry =>
		entry.element ? entry.element.parent === parent && parent.children.includes(entry.element) : entry.parent === parent);
}

function linkedReferenceSource(entry, parent, webbasePath) {
	const owner = linkedRoot(parent);
	if (entry.parent === parent || entry.owner === owner) return entry.node.getAttribute("src");
	if (/^https:\/\//i.test(entry.source)) return entry.source;
	if (owner && /^https:\/\//i.test(owner.source)) return pathToFileURL(entry.source).href;
	const parentPath = owner?.path || (owner ? join(owner.overrideDirectory, `${owner.uuid}.wbol`) : webbasePath);
	return relative(dirname(parentPath), entry.source).replaceAll("\\", "/");
}

function captureLinkedBaseline(entry) {
	const baseline = new Map();
	const collect = element => {
		baseline.set(element.uuid, JSON.stringify(snapshotSTWElement(element)));
		for (const child of element.children) {
			if (linkedRoot(child)?.element !== child) collect(child);
		}
	};
	collect(entry.element);
	entry.baseline = baseline;
}

function isLinkedElementModified(element) {
	const entry = linkedRoot(element);
	return !entry?.baseline?.has(element.uuid) ||
		entry.baseline.get(element.uuid) !== JSON.stringify(snapshotSTWElement(element));
}

function resolveSource(src, base) {
	if (!src) throw new TypeError("Linked webbaselet src is empty");
	if (/^https:\/\//i.test(src)) return new URL(src).href;
	if (/^file:/i.test(src)) return fileURLToPath(new URL(src));
	if (/^[a-z]:[\\/]/i.test(src)) return resolve(src);
	if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^[a-z]:[\\/]/i.test(src))
		throw new TypeError(`Unsupported webbaselet source: ${src}`);
	if (/^https:\/\//i.test(base)) {
		const url = new URL(src, base);
		if (url.protocol !== "https:") throw new TypeError(`Unsupported webbaselet source: ${src}`);
		return url.href;
	}
	if (isAbsolute(src)) return resolve(src);
	return resolve(dirname(base), src);
}

function localOverride(directory, uuid) {
	const matches = [];
	for (const name of readdirSync(directory)) {
		if (!name.toLowerCase().endsWith(".wbol")) continue;
		const path = join(directory, name);
		let definition;
		try {
			definition = WBOL(readFileSync(path, "utf8"));
		} catch (error) {
			console.warn(`Could not inspect local webbaselet ${path}: ${error.message}`);
			continue;
		}
		if (localName(definition[WBOL_SOURCE]) === "webbaselet" && definition.uuid === uuid)
			matches.push(path);
	}
	if (matches.length > 1) throw new Error(`Multiple local webbaselets have UUID ${uuid}: ${matches.join(", ")}`);
	return matches[0];
}

function validateDefinition(definition, expected) {
	if (localName(definition[WBOL_SOURCE]) !== "webbaselet" || definition.uuid !== expected)
		throw new Error(`Linked webbaselet UUID does not match ${expected}`);
	if (!definition.version || !Array.isArray(definition.langs) || !definition.langs.length)
		throw new Error(`Linked webbaselet ${expected} requires version and languages`);
	const ids = new Set();
	const visit = (item, parent) => {
		if (item.type === "LinkedWebbaselet") return;
		if (!item.uuid || ids.has(item.uuid) || STWIndex.has(item.uuid))
			throw new Error(`Duplicate or missing linked element UUID: ${item.uuid || "(missing)"}`);
		if (!STWFactory[item.subtype || item.type])
			throw new Error(`Unknown linked element type: ${item.subtype || item.type}`);
		if (!item.name || !Object.keys(item.name).length ||
			Object.keys(item.name).some(language => !item.slug?.[language]))
			throw new Error(`Linked element ${item.uuid} requires localized names and slugs`);
		if (parent && (parent.type === "Content" || parent.type === "Page" && item.type !== "Content"))
			throw new Error(`Invalid linked child ${item.uuid} under ${parent.uuid}`);
		ids.add(item.uuid);
		for (const child of item.children || []) visit(child, item);
	};
	visit(definition);
	return ids;
}

async function fetchHTTPS(source) {
	let url = new URL(source);
	for (let redirects = 0; redirects <= 5; redirects++) {
		if (url.protocol !== "https:") throw new Error(`Webbaselet redirect is not HTTPS: ${url.href}`);
		const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = response.headers.get("location");
			if (!location) throw new Error(`Webbaselet redirect has no location: ${url.href}`);
			await response.body?.cancel();
			url = new URL(location, url);
			continue;
		}
		if (!response.ok) throw new Error(`Unable to load ${url.href}: HTTP ${response.status}`);
		return response.text();
	}
	throw new Error(`Too many redirects for webbaselet: ${source}`);
}

async function loadLinkedWebbaselets(portal, definition, filePath, externalSources = []) {
	const entries = [];
	links.set(portal, entries);
	const base = resolve(filePath);
	loadApprovals(portal, base);
	const localDirectory = dirname(base);
	const usedSources = new Set([realpathSync(base)]);

	async function visit(node, parent, sourceBase, overrideDirectory) {
		const container = children(node).find(child => localName(child) === "children");
		if (!container) return;
		const items = children(container);
		for (let index = 0; index < items.length; index++) {
			const item = items[index];
			const uuid = item.getAttribute("uuid");
			if (!isLink(item)) {
				const child = parent.children.find(element => element.uuid === uuid);
				if (child) await visit(item, child, sourceBase, overrideDirectory);
				continue;
			}
			const entry = { uuid, src: item.getAttribute("src"), parent, owner: linkedRoot(parent), index, node: item, element: null, webbasePath: base, overrideDirectory };
			entries.push(entry);
			let allocated;
			try {
				if (!uuid || !entry.src || children(item).length)
					throw new Error("Linked webbaselet requires uuid and src and cannot contain elements");
				const source = resolveSource(entry.src, sourceBase);
				const remote = /^https:\/\//i.test(source);
				const override = remote ? localOverride(overrideDirectory, uuid) : null;
				const path = override ? realpathSync(override) : remote ? null : realpathSync(source);
				const sourceKey = path ? realpathSync(path) : source;
				if (usedSources.has(sourceKey)) throw new Error(`Recursive or duplicate webbaselet source: ${sourceKey}`);
				let text;
				if (path) {
					text = readFileSync(path, "utf8");
				} else text = await fetchHTTPS(source);
				const linked = WBOL(text);
				allocated = validateDefinition(linked, uuid);
				const element = new STWArea(linked);
				element.parent = parent;
				let insertAt = 0;
				for (const preceding of items.slice(0, index)) {
					const precedingIndex = parent.children.findIndex(child => child.uuid === preceding.getAttribute("uuid"));
					if (precedingIndex >= insertAt) insertAt = precedingIndex + 1;
				}
				parent.children.splice(insertAt, 0, element);
				STWIndex.set(element.uuid, element);
				Object.assign(entry, { element, definition: linked, source, path, sourceHash: path ? digest(text) : null,
					approved: approvals.get(portal).values[uuid] === source });
				roots.set(element, entry);
				usedSources.add(sourceKey);
				registerWBOLExportSource(portal, element, linked, linked[WBOL_SOURCE], true);
				await visit(linked[WBOL_SOURCE], element, remote ? source : path, path ? dirname(path) : overrideDirectory);
			} catch (error) {
				if (entry.element) {
					const index = parent.children.indexOf(entry.element);
					if (index !== -1) parent.children.splice(index, 1);
					roots.delete(entry.element);
					entry.element = null;
				}
				if (allocated) for (const id of allocated) STWIndex.delete(id);
				console.error(`Could not load linked webbaselet ${entry.src || "(missing source)"}: ${error.message}`);
			}
		}
	}

	await visit(definition[WBOL_SOURCE], portal, base, localDirectory);
	for (const source of externalSources) {
		if (!source.filePath || !source.element.parent?.children.includes(source.element)) continue;
		const remote = /^https?:\/\//i.test(source.filePath);
		const sourceBase = remote ? source.filePath : resolve(source.filePath);
		await visit(source.definition[WBOL_SOURCE], source.element, sourceBase,
			remote ? localDirectory : dirname(sourceBase));
		const kind = webbaseletKind(source.element);
		if (kind) registerWebbaselet(source.element, kind);
	}
	for (const entry of entries) {
		if (entry.element) {
			entry.saved = exportWBOL(portal, entry.element);
			captureLinkedBaseline(entry);
		}
	}
}

export { WebbaseletApprovalConflict, approveLinkedWebbaselet, captureLinkedBaseline, digest, isLink, isLinkedElementModified, linkedEntries, linkedReferenceSource, linkedRoot, linksUnder, loadLinkedWebbaselets };
