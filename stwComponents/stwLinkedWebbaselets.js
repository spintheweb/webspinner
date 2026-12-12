/**
 * @fileoverview Loads and tracks separately stored webbaselets referenced by WBOL.
 *
 * Linked webbaselets are attached exclusively at the portal root via HTTPS URLs
 * (with optional approved local override files alongside the main webbase).
 *
 * @author Gemini
 * @module stwLinkedWebbaselets
 * @license Apache-2.0
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DOMParser } from "@xmldom/xmldom";
import { WBOL, WBOL_SOURCE } from "./stwWBOL.js";
import { envGet } from "./stwConfig.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWFactory } from "./stwFactory.js";
import { snapshotSTWElement } from "../stwElements/stwElement.js";
import { exportWBOL, registerWBOLExportSource } from "./stwWBOLExport.js";

const MAX_LINKED_SIZE = 2 * 1024 * 1024;
const links = new WeakMap();
const roots = new WeakMap();
const approvals = new WeakMap();
const digest = value => createHash("sha256").update(value).digest("hex");
const localName = node => node.localName || node.tagName;
const children = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
const isLink = node => localName(node) === "webbaselet" && node.hasAttribute("src");

class WebbaseletApprovalConflict extends Error {}
class LinkedWebbaseletConflictError extends Error {}

function linkedRoot(element) {
	for (let node = element; node; node = node.parent)
		if (roots.has(node)) return roots.get(node);
	return undefined;
}

function linkedEntries(portal) {
	return links.get(portal) || [];
}

function isPrivateOrLoopbackHost(hostname) {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (!host) return true;
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))
		return true;
	if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) return true;
	const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (ipv4) {
		const [, a, b, c, d] = ipv4.map(Number);
		if ([a, b, c, d].some(octet => octet < 0 || octet > 255)) return true;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		return false;
	}
	if (host.includes(":")) {
		const bare = host.split("%", 1)[0];
		if (bare === "::" || bare === "::1") return true;
		if (bare.startsWith("::ffff:")) {
			const mapped = bare.slice("::ffff:".length);
			if (isPrivateOrLoopbackHost(mapped)) return true;
			const hexMapped = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
			if (hexMapped) {
				const hi = parseInt(hexMapped[1], 16), lo = parseInt(hexMapped[2], 16);
				const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
				return isPrivateOrLoopbackHost(dotted);
			}
		}
		const firstHextet = bare.split(":", 1)[0];
		if (/^f[cd]/i.test(firstHextet) || /^fe[89ab]/i.test(firstHextet)) return true;
	}
	return false;
}

function assertSafeHttpsUrl(raw) {
	if (typeof raw !== "string" || !raw.trim())
		throw new TypeError("Webbaselet link must be a non-empty HTTPS URL");
	let parsed;
	try {
		parsed = new URL(raw.trim());
	} catch {
		throw new TypeError(`Invalid webbaselet URL: ${raw}`);
	}
	if (parsed.protocol !== "https:")
		throw new TypeError(`Linked webbaselets must use HTTPS URLs: ${raw}`);
	if (parsed.username || parsed.password)
		throw new TypeError("Linked webbaselet URL must not include credentials");
	if (isPrivateOrLoopbackHost(parsed.hostname))
		throw new TypeError(`Blocked private or loopback webbaselet host: ${parsed.hostname}`);
	return parsed.href;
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

function localOverride(directory, uuid) {
	if (!directory || !existsSync(directory)) return undefined;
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

function validateDefinition(definition, expected = null) {
	if (localName(definition[WBOL_SOURCE]) !== "webbaselet")
		throw new TypeError("Linked resource must be a <webbaselet> document");
	if (expected) {
		if (definition.uuid !== expected)
			throw new Error(`Linked webbaselet UUID does not match ${expected}`);
	} else if (!/^a[0-9A-Za-z]+$/.test(definition.uuid || "")) {
		throw new TypeError(`Invalid webbaselet UUID: ${definition.uuid || "(missing)"}`);
	}
	if (!definition.version || !Array.isArray(definition.langs) || !definition.langs.length)
		throw new TypeError(`Linked webbaselet ${definition.uuid} requires version and languages`);
	const ids = new Set();
	const visit = (item, parent) => {
		if (item.type === "LinkedWebbaselet")
			throw new TypeError("Linked webbaselets can only be attached at the portal root");
		if (!item.uuid || ids.has(item.uuid) || STWIndex.has(item.uuid))
			throw new Error(`Duplicate or missing linked element UUID: ${item.uuid || "(missing)"}`);
		if (!STWFactory[item.subtype || item.type])
			throw new Error(`Unknown linked element type: ${item.subtype || item.type}`);
		if (!item.name || !Object.keys(item.name).length)
			throw new Error(`Linked element ${item.uuid} requires localized names`);
		if (parent && (parent.type === "Content" || parent.type === "Page" && item.type !== "Content"))
			throw new Error(`Invalid linked child ${item.uuid} under ${parent.uuid}`);
		ids.add(item.uuid);
		for (const child of item.children || []) visit(child, item);
	};
	visit(definition);
	return ids;
}

async function fetchHTTPS(source) {
	let url = new URL(assertSafeHttpsUrl(source));
	for (let redirects = 0; redirects <= 5; redirects++) {
		assertSafeHttpsUrl(url.href);
		const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = response.headers.get("location");
			if (!location) throw new Error(`Webbaselet redirect has no location: ${url.href}`);
			await response.body?.cancel();
			url = new URL(assertSafeHttpsUrl(new URL(location, url).href));
			continue;
		}
		if (!response.ok) throw new Error(`Unable to load ${url.href}: HTTP ${response.status}`);
		const contentLength = Number(response.headers?.get?.("content-length") || 0);
		if (Number.isFinite(contentLength) && contentLength > MAX_LINKED_SIZE) {
			await response.body?.cancel();
			throw new TypeError(`Linked webbaselet exceeds ${MAX_LINKED_SIZE} byte limit`);
		}
		const text = await response.text();
		if (Buffer.byteLength(text, "utf8") > MAX_LINKED_SIZE)
			throw new TypeError(`Linked webbaselet exceeds ${MAX_LINKED_SIZE} byte limit`);
		return text;
	}
	throw new Error(`Too many redirects for webbaselet: ${source}`);
}

function rejectNestedLinks(node, contextLabel) {
	const container = children(node).find(child => localName(child) === "children");
	if (!container) return;
	for (const item of children(container)) {
		if (isLink(item)) {
			console.error(`Could not load linked webbaselet ${item.getAttribute("src") || "(missing source)"}: Linked webbaselets can only be attached at the portal root (${contextLabel})`);
			continue;
		}
		rejectNestedLinks(item, contextLabel);
	}
}

async function loadLinkedWebbaselets(portal, definition, filePath, _externalSources = []) {
	const entries = [];
	links.set(portal, entries);
	const base = resolve(filePath);
	loadApprovals(portal, base);
	const localDirectory = dirname(base);
	const usedSources = new Set([realpathSync(base)]);

	const rootContainer = children(definition[WBOL_SOURCE]).find(child => localName(child) === "children");
	if (rootContainer) {
		const items = children(rootContainer);
		for (let index = 0; index < items.length; index++) {
			const item = items[index];
			const uuid = item.getAttribute("uuid");
			if (!isLink(item)) {
				rejectNestedLinks(item, uuid || "area");
				continue;
			}
			const entry = { uuid, src: item.getAttribute("src"), parent: portal, owner: undefined, index, node: item, element: null, webbasePath: base, overrideDirectory: localDirectory };
			entries.push(entry);
			let allocated;
			try {
				if (!uuid || !entry.src || children(item).length)
					throw new Error("Linked webbaselet requires uuid and src and cannot contain elements");
				const source = assertSafeHttpsUrl(entry.src);
				const override = localOverride(localDirectory, uuid);
				const path = override ? realpathSync(override) : null;
				const sourceKey = path || source;
				if (usedSources.has(sourceKey)) throw new Error(`Recursive or duplicate webbaselet source: ${sourceKey}`);
				const text = path ? readFileSync(path, "utf8") : await fetchHTTPS(source);
				const linked = WBOL(text);
				allocated = validateDefinition(linked, uuid);
				const element = new STWArea(linked);
				element.parent = portal;
				let insertAt = 0;
				for (const preceding of items.slice(0, index)) {
					const precedingIndex = portal.children.findIndex(child => child.uuid === preceding.getAttribute("uuid"));
					if (precedingIndex >= insertAt) insertAt = precedingIndex + 1;
				}
				portal.children.splice(insertAt, 0, element);
				STWIndex.set(element.uuid, element);
				Object.assign(entry, {
					element,
					definition: linked,
					source,
					path,
					sourceHash: path ? digest(text) : null,
					approved: approvals.get(portal).values[uuid] === source
				});
				roots.set(element, entry);
				usedSources.add(sourceKey);
				registerWBOLExportSource(portal, element, linked, linked[WBOL_SOURCE], true);
			} catch (error) {
				if (entry.element) {
					const pos = portal.children.indexOf(entry.element);
					if (pos !== -1) portal.children.splice(pos, 1);
					roots.delete(entry.element);
					entry.element = null;
				}
				if (allocated) for (const id of allocated) STWIndex.delete(id);
				console.error(`Could not load linked webbaselet ${entry.src || "(missing source)"}: ${error.message}`);
			}
		}
	}
	for (const entry of entries) {
		if (entry.element) {
			entry.saved = exportWBOL(portal, entry.element);
			captureLinkedBaseline(entry);
		}
	}
}

async function attachLinkedWebbaselet(portal, src) {
	const source = assertSafeHttpsUrl(src);
	let entries = links.get(portal);
	if (!entries) {
		entries = [];
		links.set(portal, entries);
	}
	if (entries.some(entry => entry.source === source || entry.src === source))
		throw new LinkedWebbaseletConflictError(`Webbaselet is already linked: ${source}`);

	const webbasePath = entries.find(entry => entry.webbasePath)?.webbasePath || resolve(envGet("WEBBASE") || "./.data/webbase.wbol");
	const overrideDirectory = dirname(webbasePath);
	if (!approvals.has(portal)) {
		try {
			loadApprovals(portal, webbasePath);
		} catch {
			approvals.set(portal, { path: `${webbasePath}.forks.json`, source: undefined, values: {} });
		}
	}

	const text = await fetchHTTPS(source);
	const linked = WBOL(text);
	const allocated = validateDefinition(linked);
	if (entries.some(entry => entry.uuid === linked.uuid)) {
		for (const id of allocated) STWIndex.delete(id);
		throw new LinkedWebbaseletConflictError(`A webbaselet link with UUID ${linked.uuid} already exists`);
	}

	let element;
	try {
		element = new STWArea(linked);
		element.parent = portal;
		portal.children.push(element);
		STWIndex.set(element.uuid, element);
		const doc = new DOMParser().parseFromString(
			`<webbaselet xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="${element.uuid}" src=""/>`,
			"text/xml"
		);
		const node = doc.documentElement;
		node.setAttribute("src", source);
		const entry = {
			uuid: element.uuid,
			src: source,
			parent: portal,
			owner: undefined,
			index: portal.children.length - 1,
			node,
			element,
			definition: linked,
			source,
			path: null,
			sourceHash: null,
			approved: approvals.get(portal)?.values?.[element.uuid] === source,
			webbasePath,
			overrideDirectory
		};
		entries.push(entry);
		roots.set(element, entry);
		registerWBOLExportSource(portal, element, linked, linked[WBOL_SOURCE], true);
		entry.saved = exportWBOL(portal, element);
		captureLinkedBaseline(entry);
		return entry;
	} catch (error) {
		if (element) {
			const pos = portal.children.indexOf(element);
			if (pos !== -1) portal.children.splice(pos, 1);
			roots.delete(element);
		}
		const idx = entries.findIndex(item => item.element === element);
		if (idx !== -1) entries.splice(idx, 1);
		for (const id of allocated) STWIndex.delete(id);
		throw error;
	}
}

function unlinkLinkedWebbaselet(portal, element) {
	if (!element) return;
	roots.delete(element);
	const entries = links.get(portal);
	if (entries) {
		const idx = entries.findIndex(entry => entry.element === element);
		if (idx !== -1) entries.splice(idx, 1);
	}
}

export {
	LinkedWebbaseletConflictError,
	WebbaseletApprovalConflict,
	approveLinkedWebbaselet,
	assertSafeHttpsUrl,
	attachLinkedWebbaselet,
	captureLinkedBaseline,
	digest,
	isLink,
	isLinkedElementModified,
	linkedEntries,
	linkedReferenceSource,
	linkedRoot,
	linksUnder,
	loadLinkedWebbaselets,
	unlinkLinkedWebbaselet
};
