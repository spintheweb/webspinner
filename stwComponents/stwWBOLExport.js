/**
 * @fileoverview Serializes a portal against its original WBOL source.
 *
 * @author Copilot
 * @module stwWBOLExport
 * @license AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { elementMatchesBaseline, snapshotSTWElement } from "../stwElements/stwElement.js";
import { webbaseletKind, isWebbaseletElementModified } from "./stwWebbaselets.js";
import { WBOL_SOURCE } from "./stwWBOL.js";
import { newId } from "./stwIds.js";
import { isLink, isLinkedElementModified, linkedReferenceSource, linkedRoot, linksUnder } from "./stwLinkedWebbaselets.js";

const states = new WeakMap();
const namespace = "https://spintheweb.org/schemas/wbol.xsd";

function initializeWBOLExport(portal, definition) {
	const externalSources = states.get(portal)?.externalSources || [];
	const source = definition[WBOL_SOURCE];
	const nodes = new Map();
	let sourceError;
	if (source) {
		const visit = node => {
			if (isLink(node)) return;
			const uuid = node.getAttribute("uuid");
			if (!uuid) {
				sourceError ||= "WBOL source contains an element without a UUID";
				return;
			}
			if (nodes.has(uuid)) {
				sourceError ||= `Duplicate WBOL UUID: ${uuid}`;
				return;
			}
			nodes.set(uuid, node);
			for (const container of Array.from(node.childNodes).filter(child =>
				child.nodeType === 1 && (child.localName || child.tagName) === "children")) {
				for (const item of Array.from(container.childNodes).filter(child => child.nodeType === 1)) visit(item);
			}
		};
		visit(source);
	}
	const baseline = new Map();
	const collect = element => {
		baseline.set(element.uuid, snapshotSTWElement(element));
		element.children.forEach(collect);
	};
	collect(portal);
	const missing = [...nodes.keys()].filter(uuid => !baseline.has(uuid));
	states.set(portal, { source, nodes, baseline, sourceBaseline: new Map(baseline), missing, sourceError, externalSources, sourceMissing: new Map(), fragmentSizesCache: null });
	for (const { element, definition: external } of externalSources) {
		if (element.parent?.children.includes(element) && !nodes.has(element.uuid))
			registerWBOLExportSource(portal, element, external);
	}
}

function registerWBOLExportSource(portal, root, definition, sourceNode = definition[WBOL_SOURCE], external = false, filePath) {
	const state = states.get(portal);
	const source = sourceNode;
	if (!state || !source) throw new Error("WBOL source is unavailable");
	state.fragmentSizesCache = null;
	if (external) state.externalSources.push({ element: root, definition, filePath });
	const visit = (element, node) => {
		state.nodes.set(element.uuid, node);
		state.sourceBaseline.set(element.uuid, snapshotSTWElement(element));
		const containers = Array.from(node.childNodes).filter(child =>
			child.nodeType === 1 && (child.localName || child.tagName) === "children");
		const nodes = containers.flatMap(container => Array.from(container.childNodes).filter(child => child.nodeType === 1 && !isLink(child)));
		const byId = new Map(nodes.map(child => [child.getAttribute("uuid"), child]));
		const loadedIds = new Set(element.children.map(child => child.uuid));
		state.sourceMissing.set(element.uuid, nodes.filter(child => !loadedIds.has(child.getAttribute("uuid")))
			.map(child => child.getAttribute("uuid") || "(missing UUID)"));
		for (const child of element.children) {
			if (linkedRoot(child)?.element === child) continue;
			const sourceChild = byId.get(child.uuid);
			if (!sourceChild) throw new Error(`WBOL source is missing element ${child.uuid}`);
			visit(child, sourceChild);
		}
	};
	visit(root, source);
}

function getWBOLExportSources(portal) {
	const state = states.get(portal);
	if (!state?.source) throw new Error("WBOL source is unavailable");
	return { definition: { [WBOL_SOURCE]: state.source }, external: [...state.externalSources] };
}

function replaceWBOLExportSource(portal, element, definition) {
	const state = states.get(portal);
	const entry = state?.externalSources.find(source => source.element === element);
	if (!entry) throw new Error(`WBOL source is unavailable for ${element.uuid}`);
	entry.definition = definition;
	state.fragmentSizesCache = null;
}

function getWBOLOrigin(portal, element) {
	const state = states.get(portal);
	if (!state) throw new Error("WBOL export was not initialized");
	for (let current = element; current && current !== portal; current = current.parent) {
		const node = state.nodes.get(current.uuid);
		if (node && (node.localName || node.tagName) === "webbaselet") return current.uuid;
	}
	return portal.uuid;
}

function isWBOLModified(portal, element) {
	if (webbaseletKind(element)) return isWebbaseletElementModified(element);
	if (linkedRoot(element)) return isLinkedElementModified(element);
	const state = states.get(portal);
	if (!state) throw new Error("WBOL export was not initialized");
	const baseline = state.baseline.get(element.uuid);
	return !baseline || !elementMatchesBaseline(element, baseline);
}

function cloneElementWithoutChildren(original) {
	const clone = original.cloneNode(false);
	for (let child = original.firstChild; child; child = child.nextSibling) {
		if (child.nodeType === 1 && (child.localName || child.tagName) === "children") {
			const childContainer = child.cloneNode(false);
			for (let grand = child.firstChild; grand; grand = grand.nextSibling) {
				if (grand.nodeType !== 1) childContainer.appendChild(grand.cloneNode(true));
			}
			clone.appendChild(childContainer);
		} else {
			clone.appendChild(child.cloneNode(true));
		}
	}
	return clone;
}

function buildExportContext(portal, selected = portal, includeWebbaselets = false, collectTarget = selected) {
	const state = states.get(portal);
	if (!state) throw new Error("WBOL export was not initialized");
	if (!state.source) throw new Error("WBOL export requires the original webbase source");
	if ((state.source.localName || state.source.tagName) !== "webbase")
		throw new Error("WBOL export requires a webbase source");
	if (state.sourceError) throw new Error(state.sourceError);
	if (state.missing.length) throw new Error(`WBOL source contains elements not loaded into the webbase: ${state.missing.join(", ")}`);
	const document = state.source.ownerDocument;
	const selectedIds = new Set();
	const collectSelectedIds = element => {
		const missing = state.sourceMissing.get(element.uuid);
		if (missing?.length) throw new Error(`WBOL source contains elements not loaded into the webbase: ${missing.join(", ")}`);
		selectedIds.add(element.uuid);
		element.children.filter(child => linkedRoot(child)?.element !== child &&
			(selected !== portal || includeWebbaselets || !webbaseletKind(child)))
			.forEach(collectSelectedIds);
	};
	collectSelectedIds(collectTarget);
	const changed = (current, baseline, key) =>
		!baseline || JSON.stringify(current[key]) !== JSON.stringify(baseline[key]);
	const elements = (node, name) => Array.from(node.childNodes).filter(child =>
		child.nodeType === 1 && (child.localName || child.tagName) === name);
	const child = (node, name) => {
		const found = elements(node, name);
		if (found.length > 1) throw new Error(`Duplicate ${name} in WBOL source`);
		if (found.length) return found[0];
		const created = document.createElementNS(namespace, name);
		node.appendChild(created);
		return created;
	};
	const clear = node => {
		while (node.firstChild) node.removeChild(node.firstChild);
	};
	const languagesFor = element => {
		for (let current = element; current; current = current.parent) {
			if (Array.isArray(current.langs) && current.langs.length)
				return [...current.langs];
		}
		return portal.langs?.length ? [...portal.langs] : ["en"];
	};
	const attribute = (node, name, value) => {
		if (value === undefined || value === null || value === "") node.removeAttribute(name);
		else node.setAttribute(name, String(value));
	};
	const localized = (node, tag, values) => {
		const existing = elements(node, tag);
		if (!values || Object.keys(values).length === 0) {
			existing.forEach(item => node.removeChild(item));
			return;
		}
		const container = child(node, tag);
		clear(container);
		for (const [language, value] of Object.entries(values)) {
			const text = document.createElementNS(namespace, "text");
			text.setAttribute("xml:lang", language);
			text.appendChild(document.createTextNode(String(value)));
			container.appendChild(text);
		}
	};
	const options = (parent, values) => {
		for (const option of values) {
			const node = document.createElementNS(namespace, "option");
			attribute(node, "ref", option.ref);
			attribute(node, "parameters", option.parameters);
			for (const [language, value] of Object.entries(option.name || {})) {
				const text = document.createElementNS(namespace, "text");
				text.setAttribute("xml:lang", language);
				text.appendChild(document.createTextNode(String(value)));
				node.appendChild(text);
			}
			if (Object.keys(option.visibility || {}).length) {
				const visibility = child(node, "visibility");
				for (const [role, visible] of Object.entries(option.visibility)) {
					const item = document.createElementNS(namespace, "role");
					item.setAttribute("id", role);
					item.setAttribute("visibility", String(visible));
					visibility.appendChild(item);
				}
			}
			if (option.options?.length) options(child(node, "options"), option.options);
			parent.appendChild(node);
		}
	};
	function render(element, origin, root = false) {
		const original = root ? state.source : state.nodes.get(element.uuid);
		const previous = original ? state.sourceBaseline.get(element.uuid) : undefined;
		const unchanged = Boolean(original && previous && elementMatchesBaseline(element, previous));
		const elementType = element.isContent ? "Content" : element.type;
		const kind = root ? "webbase" : elementType === "Area" ? "area" :
			elementType === "Page" ? "page" : elementType === "Content" ? "content" : null;
		if (!kind) throw new TypeError(`Unsupported WBOL element type: ${elementType}`);
		const node = original ? cloneElementWithoutChildren(original) : document.createElementNS(namespace, kind);
		if (original && !root && !["webbaselet", kind].includes(node.localName || node.tagName))
			throw new Error(`WBOL source type mismatch for ${element.uuid}`);
		if (!original) {
			node.setAttribute("uuid", element.uuid);
			if (!root) node.setAttribute("origin", origin);
			else node.setAttribute("xmlns", namespace);
		}
		if (!root && (!node.getAttribute("origin") ||
			selected !== portal && !selectedIds.has(node.getAttribute("origin"))))
			node.setAttribute("origin", origin);
		if (!root && (node.localName || node.tagName) === "webbaselet") node.removeAttribute("langs");
		if (unchanged) {
			if (root) {
				for (const container of elements(node, "name")) {
					for (const text of elements(container, "text")) text.removeAttribute("slug");
				}
			}
		} else {
			const current = snapshotSTWElement(element);
			const nameChanged = changed(current, previous, "name");
			const slugChanged = !root && changed(current, previous, "slug");
			if (nameChanged || slugChanged) {
				const container = child(node, "name");
				const defaultLanguage = element.getLocalizationDefaultLanguage() || portal.langs?.[0] || "en";
				const old = new Map(elements(container, "text").map(text => [text.getAttribute("xml:lang") || defaultLanguage, text]));
				const languages = root
					? new Set(Object.keys(current.name || {}))
					: new Set([...Object.keys(current.name || {}), ...Object.keys(current.slug || {})]);
				clear(container);
				for (const language of languages) {
					const text = old.get(language)?.cloneNode(true) || document.createElementNS(namespace, "text");
					text.setAttribute("xml:lang", language);
					if (root) text.removeAttribute("slug");
					else attribute(text, "slug", current.slug?.[language]);
					clear(text);
					text.appendChild(document.createTextNode(String(current.name?.[language] ?? "")));
					container.appendChild(text);
				}
			} else if (root) {
				for (const container of elements(node, "name")) {
					for (const text of elements(container, "text")) text.removeAttribute("slug");
				}
			}
			if (changed(current, previous, "metadata")) localized(node, "metadata", current.metadata);
			if (changed(current, previous, "visibility")) {
				const container = child(node, "visibility");
				clear(container);
				for (const [role, visible] of Object.entries(current.visibility || {})) {
					const item = document.createElementNS(namespace, "role");
					item.setAttribute("id", role);
					if (!root) item.setAttribute("visibility", String(visible));
					container.appendChild(item);
				}
				if (!container.hasChildNodes()) node.removeChild(container);
			}
			for (const [key, attr] of [
				["mainpage", "mainpage"], ["template", "template"], ["inheritContents", "inheritContents"],
				["section", "section"], ["sequence", "sequence"], ["cssClass", "class"],
				["ref", "ref"], ["verified", "verified"]
			]) {
				if (changed(current, previous, key)) attribute(node, attr, current[key]);
			}
			if (previous && changed(current, previous, "version")) attribute(node, "version", current.version);
			if (changed(current, previous, "extra") && current.extra !== undefined)
				throw new Error(`Cannot export runtime-only extra data for ${element.uuid}`);
			if (changed(current, previous, "stateful") && (previous || current.stateful))
				attribute(node, "stateful", current.stateful);
			if (changed(current, previous, "contentType") && (previous || current.contentType !== "text/html; charset=utf-8"))
				attribute(node, "contentType", current.contentType);
			if (root && changed(current, previous, "langs")) attribute(node, "langs", current.langs?.join(" "));
			if (current.type === "Content") {
				if (changed(current, previous, "subtype")) attribute(node, "type", current.subtype?.toLowerCase());
				if (["connector", "params", "query"].some(key => changed(current, previous, key))) {
					const query = child(node, "query");
					attribute(query, "connector", current.connector);
					attribute(query, "parameters", current.params);
					clear(query);
					query.appendChild(document.createTextNode(String(current.query || "")));
				}
				if (changed(current, previous, "layout")) localized(node, "layout", current.layout);
				if (changed(current, previous, "options")) {
					const existing = elements(node, "options");
					if (existing.some(container => elements(container, "option").some(option =>
						elements(option, "options").length)) &&
						previous?.options?.some(option => !("options" in option))) {
						throw new Error(`Cannot safely update nested options for ${element.uuid}`);
					}
					if (Array.isArray(current.options)) {
						const container = child(node, "options");
						clear(container);
						options(container, current.options);
					} else existing.forEach(item => node.removeChild(item));
				}
			}
			if (root && changed(current, previous, "connectors")) {
				const container = child(node, "connectors");
				const old = new Map(elements(container, "connector").map(item => [item.getAttribute("id"), item]));
				clear(container);
				for (const [id, value] of Object.entries(current.connectors || {})) {
					const source = old.get(id);
					const item = source ? source.cloneNode(true) : document.createElementNS(namespace, "connector");
					item.setAttribute("id", id);
					if (!item.getAttribute("queryLanguage")) item.setAttribute("queryLanguage", "sql");
					item.setAttribute("connection-string", String(value));
					container.appendChild(item);
				}
				if (!container.hasChildNodes()) node.removeChild(container);
			}
		}
		const ownChildren = element.children.filter(item => selected !== portal || includeWebbaselets || !webbaseletKind(item));
		const childContainers = elements(node, "children");
		if (childContainers.length > 1) throw new Error(`Duplicate children in WBOL element ${element.uuid}`);
		if (ownChildren.length || root || childContainers.length) {
			const container = child(node, "children");
			for (const item of Array.from(container.childNodes))
				if (item.nodeType === 1) container.removeChild(item);
			const childOrigin = (node.localName || node.tagName) === "webbaselet" ? element.uuid : origin;
			const missingLinks = linksUnder(portal, element).filter(entry => !entry.element).sort((a, b) => a.index - b.index);
			const pending = [...ownChildren];
			for (const entry of missingLinks) pending.splice(Math.min(entry.index, pending.length), 0, entry);
			for (const item of pending) {
				const link = item.element === null ? item : linkedRoot(item);
				if (link && (item.element === null || link.element === item)) {
					const reference = link.node.cloneNode(true);
					if (link.element) reference.setAttribute("src", linkedReferenceSource(link, element, link.webbasePath));
					container.appendChild(reference);
				} else
					container.appendChild(render(item, childOrigin));
			}
		}
		return node;
	}
	return { document, render, child, languagesFor };
}

function buildExportDocument(portal, selected = portal, includeWebbaselets = false) {
	const { document, render, child, languagesFor } = buildExportContext(portal, selected, includeWebbaselets);
	const result = document.cloneNode(false);
	for (let node = document.firstChild; node; node = node.nextSibling) {
		if (node !== document.documentElement) result.appendChild(node.cloneNode(true));
	}
	let root;
	if (selected === portal) {
		root = render(portal, portal.uuid, true);
	} else if (selected.type === "Area") {
		const area = render(selected, selected.uuid);
		root = document.createElementNS(namespace, "webbaselet");
		for (const attr of Array.from(area.attributes)) root.setAttribute(attr.name, attr.value);
		while (area.firstChild) root.appendChild(area.firstChild);
		root.removeAttribute("origin");
		root.setAttribute("xmlns", namespace);
		root.setAttribute("langs", languagesFor(selected).join(" "));
		root.setAttribute("version", selected.version || "1.0");
	} else {
		const id = newId("a");
		root = document.createElementNS(namespace, "webbaselet");
		root.setAttribute("xmlns", namespace);
		root.setAttribute("uuid", id);
		root.setAttribute("langs", languagesFor(selected).join(" "));
		root.setAttribute("version", "1.0");
		const names = child(root, "name");
		for (const [language, name] of selected.name) {
			const text = document.createElementNS(namespace, "text");
			text.setAttribute("xml:lang", language);
			text.setAttribute("slug", selected.slug.get(language) || "element");
			text.appendChild(document.createTextNode(name));
			names.appendChild(text);
		}
		child(root, "children").appendChild(render(selected, id));
	}
	result.appendChild(root);
	const declaration = Array.from(result.childNodes).find(node => node.nodeType === 7 && node.target === "xml");
	if (declaration)
		declaration.data = declaration.data.replace(/encoding\s*=\s*(['"]).*?\1/i, 'encoding="UTF-8"');
	return result;
}

function exportWBOL(portal, selected = portal, includeWebbaselets = false) {
	return new XMLSerializer().serializeToString(buildExportDocument(portal, selected, includeWebbaselets));
}

function fragmentSizesFingerprint(portal, state) {
	const digest = createHash("sha256");
	const feed = value => digest.update(String(value ?? "")).update("\0");
	const feedMap = map => {
		if (!(map instanceof Map)) {
			feed("no-map");
			return;
		}
		feed(map.size);
		for (const [k, v] of map) {
			feed(k);
			feed(v && typeof v === "object" && typeof v.wbll === "string" ? v.wbll : v);
		}
	};
	const visit = element => {
		feed(element.uuid);
		feed(element.type);
		feed(element.subtype);
		feed(element.modified);
		feed(element.verified);
		feed(element.children.length);
		feed(element.cssClass);
		feed(element.section);
		feed(element.sequence);
		feed(element.connector);
		feed(element.query);
		feed(element.params);
		feed(element.stateful);
		feed(element.contentType);
		feed(element.ref);
		feed(element.template);
		feed(element.mainpage);
		feed(element.version);
		feed(element.inheritContents);
		feed(Array.isArray(element.langs) ? element.langs.join(",") : "");
		feed(element.extra !== undefined);
		feed(webbaseletKind(element));
		const link = linkedRoot(element);
		feed(link?.element === element ? `${link.source}|${link.path}` : "");
		feedMap(element.name);
		feedMap(element.slug);
		feedMap(element.metadata);
		feedMap(element.visibility);
		feedMap(element.layout);
		feedMap(element.connectors);
		feed(element.options ? JSON.stringify(element.options, (_k, v) => v instanceof Map ? Object.fromEntries(v) : v) : "");
		for (const child of element.children) visit(child);
	};
	feed(state.externalSources.length);
	visit(portal);
	return digest.digest("hex");
}

function measureXmlTree(rootNode, sizes = null, initialNamespaces = new Map()) {
	const serializer = new XMLSerializer();
	const measure = (node, namespaces) => {
		const children = Array.from(node.childNodes || []);
		if (node.nodeType !== 1) return Buffer.byteLength(serializer.serializeToString(node), "utf8");
		const shell = serializer.serializeToString(node.cloneNode(false));
		const prefix = node.prefix || "";
		const namespaceAttribute = prefix ? `xmlns:${prefix}` : "xmlns";
		const hasNamespaceAttribute = node.hasAttribute(namespaceAttribute);
		const inheritedNamespace = namespaces.get(prefix);
		const escapedNamespace = String(node.namespaceURI || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;");
		const normalizedShell = !hasNamespaceAttribute && inheritedNamespace === node.namespaceURI && node.namespaceURI
			? shell.replace(` ${namespaceAttribute}="${escapedNamespace}"`, "")
			: shell;
		let size = Buffer.byteLength(normalizedShell, "utf8");
		if (children.length) {
			const openingTag = normalizedShell.slice(0, normalizedShell.indexOf(">") + 1);
			const opening = openingTag.endsWith("/>") ? `${openingTag.slice(0, -2)}>` : openingTag;
			const childNamespaces = new Map(namespaces);
			for (const attribute of Array.from(node.attributes)) {
				if (attribute.name === "xmlns") childNamespaces.set("", attribute.value);
				else if (attribute.name.startsWith("xmlns:"))
					childNamespaces.set(attribute.name.slice(6), attribute.value);
			}
			if (node.namespaceURI && !hasNamespaceAttribute) childNamespaces.set(prefix, node.namespaceURI);
			size = Buffer.byteLength(opening, "utf8") +
				Buffer.byteLength(`</${node.nodeName}>`, "utf8") +
				children.reduce((total, child) => total + measure(child, childNamespaces), 0);
		}
		if (sizes) {
			const uuid = node.getAttribute("uuid");
			if (uuid) sizes.set(uuid, size);
		}
		return size;
	};
	return measure(rootNode, initialNamespaces);
}

function canMeasureWBOL(portal, root = portal) {
	const state = states.get(portal);
	if (!state?.source || state.sourceError || state.missing.length) return false;
	const hasMissingSourceElements = element =>
		Boolean(state.sourceMissing.get(element.uuid)?.length) ||
		element.children.some(hasMissingSourceElements);
	if (hasMissingSourceElements(root)) return false;
	const hasRuntimeOnlyData = element =>
		element.extra !== undefined || element.children.some(hasRuntimeOnlyData);
	if (hasRuntimeOnlyData(root)) return false;
	return true;
}

function getWBOLFragmentSizes(portal) {
	if (!canMeasureWBOL(portal, portal)) return null;
	const state = states.get(portal);
	const fingerprint = fragmentSizesFingerprint(portal, state);
	if (state.fragmentSizesCache?.fingerprint === fingerprint)
		return state.fragmentSizesCache.sizes;
	const sizes = new Map();
	const measureDocument = doc => {
		if (!doc?.documentElement) throw new Error("WBOL export produced no document element");
		measureXmlTree(doc.documentElement, sizes, new Map());
	};
	measureDocument(buildExportDocument(portal, portal, true));
	const visitLinkedRoots = element => {
		if (linkedRoot(element)?.element === element)
			measureDocument(buildExportDocument(portal, element, true));
		element.children.forEach(visitLinkedRoots);
	};
	visitLinkedRoots(portal);
	state.fragmentSizesCache = { fingerprint, sizes };
	return sizes;
}

function getWBOLElementFragmentSize(portal, element) {
	if (!element || !canMeasureWBOL(portal, element)) return null;
	if (element === portal) return getWBOLFragmentSizes(portal)?.get(portal.uuid) ?? null;
	if (linkedRoot(element)?.element === element) {
		const doc = buildExportDocument(portal, element, true);
		return doc?.documentElement ? measureXmlTree(doc.documentElement, null, new Map()) : null;
	}
	const { render } = buildExportContext(portal, portal, true, element);
	const origin = getWBOLOrigin(portal, element);
	const node = render(element, origin, false);
	return measureXmlTree(node, null, new Map([["", namespace]]));
}

export { initializeWBOLExport, registerWBOLExportSource, replaceWBOLExportSource, getWBOLExportSources, getWBOLOrigin, exportWBOL, getWBOLFragmentSizes, getWBOLElementFragmentSize, isWBOLModified };
