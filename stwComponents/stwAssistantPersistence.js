/**
 * @fileoverview Validates and persists assistant-proposed WBOL changes strictly
 * to the local webbase.wbol file.
 *
 * @author Copilot
 * @module stwAssistantPersistence
 * @license AGPL-3.0-or-later
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { envGet } from "./stwConfig.js";
import { isProtectedWebbaselet, markWebbaseletPersisted, webbaseletKind } from "./stwWebbaselets.js";
import { linkedRoot } from "./stwLinkedWebbaselets.js";
import { WBOL } from "./stwWBOL.js";
import { newId } from "./stwIds.js";
import { STWFactory } from "./stwFactory.js";
import { normalizeMetadata, normalizeSlug, serializeSTWElement, STWElement } from "../stwElements/stwElement.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWPage } from "../stwElements/stwPage.js";
import { STWContent } from "../stwElements/stwContent.js";
import { invalidateLanguageReview, localizedReviewSnapshot } from "./stwLanguageReview.js";

const localized = ["name", "slug", "metadata", "layout"];
const contentOnly = new Set(["query", "params", "cssClass", "layout", "section", "sequence"]);
const allowed = new Set([...localized, "query", "params", "cssClass", "section", "sequence"]);
const validSections = new Set(["header", "leftPanel", "main", "rightPanel", "footer", "modal", "modeless", "message"]);
const decimalPattern = /^-?\d+(?:\.\d+)?$/;
const hash = (value) => createHash("sha256").update(value).digest("hex");

class AssistantConflictError extends Error {}

function isWebbaseElement(element) {
	return Boolean(element) && !webbaseletKind(element) && !linkedRoot(element);
}

function children(element, name) {
	return Array.from(element.childNodes).filter((child) =>
		child.nodeType === 1 && (child.localName || child.tagName) === name);
}

function locate(element, uuid, matches) {
	if (element.nodeType !== 1) return;
	const tag = element.localName || element.tagName;
	if (tag === "webbaselet" && element.parentNode?.nodeType === 1 && element.hasAttribute("src")) return;
	if (["webbase", "webbaselet", "area", "page", "content"].includes(tag) && element.getAttribute("uuid") === uuid) {
		matches.push(element);
	}
	for (const child of Array.from(element.childNodes)) locate(child, uuid, matches);
}

function sourceFor(uuid, { webbaseOnly = false } = {}) {
	const webbaseConfigured = envGet("WEBBASE") || "./.data/webbase.wbol";
	if (webbaseOnly) {
		if (envGet("PORTAL_URL")) {
			throw new Error("The Webbase is downloaded on startup and cannot be saved persistently here");
		}
		if (/^https?:\/\//i.test(webbaseConfigured)) {
			throw new Error("The Webbase is remote and cannot be saved persistently here");
		}
		const path = resolve(webbaseConfigured);
		if (!existsSync(path)) {
			throw new Error("The local webbase.wbol source file was not found");
		}
		const source = readFileSync(path, "utf8");
		const document = new DOMParser({
			errorHandler: {
				warning: (message) => { throw new Error(message); },
				error: (message) => { throw new Error(message); },
				fatalError: (message) => { throw new Error(message); }
			}
		}).parseFromString(source, "application/xml");
		const nodes = [];
		locate(document.documentElement, uuid, nodes);
		if (nodes.length !== 1) {
			throw new Error(nodes.length
				? "The element UUID occurs multiple times in webbase.wbol"
				: "The element is not in webbase.wbol");
		}
		return { path, source, document, node: nodes[0] };
	}
	const matches = [];
	const paths = [...new Set([
		webbaseConfigured,
		envGet("COMMON_WEBBASELET") || "./webbaselets/stwCommon.wbol",
		envGet("STUDIO_WEBBASELET") || "./webbaselets/stwStudio.wbol"
	].filter((path) => !/^https?:\/\//i.test(path)).map((path) => resolve(path)))].filter(existsSync);
	for (const path of paths) {
		const source = readFileSync(path, "utf8");
		const document = new DOMParser({
			errorHandler: {
				warning: (message) => { throw new Error(message); },
				error: (message) => { throw new Error(message); },
				fatalError: (message) => { throw new Error(message); }
			}
		}).parseFromString(source, "application/xml");
		const nodes = [];
		locate(document.documentElement, uuid, nodes);
		for (const node of nodes) matches.push({ path, source, document, node });
	}
	if (matches.length !== 1) throw new Error(matches.length
		? "The element UUID occurs in multiple WBOL sources"
		: "The element has no configured local WBOL source");
	if (envGet("PORTAL_URL") && matches[0].path === resolve(webbaseConfigured)) {
		throw new Error("The Webbase is downloaded on startup and cannot be saved persistently here");
	}
	return matches[0];
}

function findDefinition(element, uuid) {
	if (element.uuid === uuid) return element;
	for (const child of element.children || []) {
		const found = findDefinition(child, uuid);
		if (found) return found;
	}
	return null;
}

function definitionValue(definition, field, locale) {
	if (field === "query") return definition.query || "";
	if (field === "params") return definition.params || "";
	if (field === "cssClass") return definition.class || "";
	if (field === "section") return definition.section || "";
	if (field === "sequence") return definition.sequence === undefined || definition.sequence === null ? "" : String(definition.sequence);
	return definition[field]?.[locale] || "";
}

function captureRevision(element, { webbaseOnly = false } = {}) {
	if (isProtectedWebbaselet(element)) throw new Error("Webbaselet is read-only");
	if (webbaseOnly && !isWebbaseElement(element)) throw new Error("Assistant only works on elements in webbase.wbol");
	const source = sourceFor(element.uuid, { webbaseOnly });
	return {
		path: source.path,
		sourceHash: hash(source.source),
		elementHash: hash(JSON.stringify(serializeSTWElement(element)))
	};
}

function validateChanges(element, locale, changes) {
	if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length ||
		Object.entries(changes).some(([field, value]) => !allowed.has(field) || typeof value !== "string" || value.length > 20000)) {
		throw new TypeError("Invalid change proposal");
	}
	if (!(element instanceof STWContent) && Object.keys(changes).some((field) => contentOnly.has(field))) {
		throw new TypeError("Only content elements have a section, sequence, query, params, cssClass, or layout");
	}
	if (element.type === "Portal" && "slug" in changes) {
		throw new TypeError("Portal elements do not have a slug");
	}
	if ("slug" in changes && (!changes.slug || changes.slug !== normalizeSlug(changes.slug))) {
		throw new TypeError("Slug must contain only lowercase letters, digits, underscores, hyphens or periods");
	}
	if ("section" in changes && changes.section !== "" && !validSections.has(changes.section)) {
		throw new TypeError("Section must be empty or one of: header, leftPanel, main, rightPanel, footer, modal, modeless, message");
	}
	if ("sequence" in changes && changes.sequence !== "" && !decimalPattern.test(changes.sequence)) {
		throw new TypeError("Sequence must be a valid decimal number or empty");
	}
	const definition = serializeSTWElement(element);
	definition.children = [];
	if (element instanceof STWContent) definition.class = element.cssClass;
	const shadow = element instanceof STWContent ? new element.constructor(definition) : new STWElement(definition);
	shadow.parent = element.parent;
	shadow.update({ placeholders: new Map([["@@stwlanguage", locale]]) }, changes);
	for (const field of ["name", "slug"]) {
		if (field in changes) shadow[field].set(locale, changes[field]);
	}
	return shadow;
}

function stampMetadata(changes) {
	if (!changes?.metadata?.trim()) return changes;
	const metadata = JSON.parse(normalizeMetadata(changes.metadata));
	return { ...changes, metadata: normalizeMetadata(JSON.stringify({ ...metadata, modified: new Date().toISOString() })) };
}

function childOrCreate(document, parent, name) {
	const existing = children(parent, name);
	if (existing.length > 1) throw new Error(`Multiple ${name} elements in source`);
	if (existing.length) return existing[0];
	const node = document.createElementNS(parent.namespaceURI, name);
	parent.appendChild(node);
	return node;
}

function writeLocalized(document, node, field, locale, value, defaultLanguage) {
	const container = childOrCreate(document, node, field === "slug" ? "name" : field);
	const matches = children(container, "text").filter((text) => (text.getAttribute("xml:lang") || defaultLanguage) === locale);
	if (matches.length > 1) throw new Error(`Duplicate ${field} locale in source`);
	const text = matches[0] || document.createElementNS(node.namespaceURI, "text");
	if (field === "metadata" && !value) {
		if (matches.length) container.removeChild(text);
		if (!children(container, "text").length) node.removeChild(container);
		return;
	}
	if (!matches.length) {
		text.setAttribute("xml:lang", locale);
		container.appendChild(text);
	}
	if (field === "slug") text.setAttribute("slug", value);
	else text.textContent = value;
}

function prepareEditPlan(element, locale, rawChanges, expectedElementHash = null, { webbaseOnly = false } = {}) {
	if (isProtectedWebbaselet(element)) throw new Error("Webbaselet is read-only");
	if (webbaseOnly && !isWebbaseElement(element)) throw new Error("Assistant only works on elements in webbase.wbol");
	if (expectedElementHash && hash(JSON.stringify(serializeSTWElement(element))) !== expectedElementHash) {
		throw new AssistantConflictError("The element or WBOL source changed since the proposal; request a new proposal");
	}
	const changes = stampMetadata(rawChanges);
	const shadow = validateChanges(element, locale, changes);
	let portal = element;
	while (portal.parent) portal = portal.parent;
	const reviewInvalidated = invalidateLanguageReview(shadow, portal, localizedReviewSnapshot(element));
	return {
		uuid: element.uuid,
		element,
		changes,
		shadow,
		reviewInvalidated,
		defaultLanguage: element.getLocalizationDefaultLanguage()
	};
}

function assertDomEditMatchesRunning(sourceParsed, { element, changes }, locale) {
	const definition = findDefinition(sourceParsed, element.uuid);
	if (!definition) throw new Error("Element not found in WBOL source");
	for (const field of Object.keys(changes)) {
		const current = field === "query"
			? element.query || ""
			: field === "params"
				? element.params || ""
				: field === "cssClass"
					? element.cssClass || ""
					: field === "section"
						? element.section || ""
						: field === "sequence"
							? (element.sequence === 0 ? "" : String(element.sequence ?? ""))
							: (() => {
								const value = element[field]?.get(locale);
								return typeof value === "string" ? value : value?.wbll || "";
							})();
		if (definitionValue(definition, field, locale) !== current) {
			throw new AssistantConflictError(`The running ${field} differs from its WBOL source; save or reload first`);
		}
	}
}

function applyEditToDomNode(document, node, changes, locale, defaultLanguage) {
	for (const [field, value] of Object.entries(changes)) {
		if (field === "query" || field === "params") {
			const query = children(node, "query");
			if (query.length !== 1) throw new Error("The source must contain exactly one query to edit it");
			if (field === "query") query[0].textContent = value;
			else if (value) query[0].setAttribute("parameters", value);
			else query[0].removeAttribute("parameters");
		} else if (field === "cssClass") {
			if (value) node.setAttribute("class", value);
			else node.removeAttribute("class");
		} else if (field === "section") {
			if (value) node.setAttribute("section", value);
			else node.removeAttribute("section");
		} else if (field === "sequence") {
			if (value !== "") node.setAttribute("sequence", value);
			else node.removeAttribute("sequence");
		} else {
			writeLocalized(document, node, field, locale, value, defaultLanguage);
		}
	}
}

function applyEditToRuntime({ element, changes, shadow, reviewInvalidated }, locale) {
	for (const field of Object.keys(changes)) {
		if (field === "query") element.query = shadow.query;
		else if (field === "params") element.params = shadow.params;
		else if (field === "cssClass") element.cssClass = shadow.cssClass;
		else if (field === "section") element.section = shadow.section;
		else if (field === "sequence") element.sequence = changes.sequence === "" ? 0 : shadow.sequence;
		else element[field] = shadow[field];
	}
	element.verified = shadow.verified;
	element.modified = Date.now();
	markWebbaseletPersisted(element, locale, changes, reviewInvalidated);
}

function applyPersistentChanges(element, locale, changes, revision, { webbaseOnly = false } = {}) {
	const plan = prepareEditPlan(element, locale, changes, revision.elementHash, { webbaseOnly });
	const source = sourceFor(element.uuid, { webbaseOnly });
	if (source.path !== revision.path || hash(source.source) !== revision.sourceHash) {
		throw new AssistantConflictError("The element or WBOL source changed since the proposal; request a new proposal");
	}
	assertDomEditMatchesRunning(WBOL(source.source), plan, locale);
	applyEditToDomNode(source.document, source.node, plan.changes, locale, plan.defaultLanguage);
	if (plan.reviewInvalidated)
		source.node.setAttribute("verified", "false");
	const xml = new XMLSerializer().serializeToString(source.document);
	const updated = findDefinition(WBOL(xml), element.uuid);
	if (!updated || Object.entries(plan.changes).some(([field, value]) => definitionValue(updated, field, locale) !== value)) {
		throw new Error("WBOL source did not round-trip the proposed changes");
	}
	const temporary = join(dirname(source.path), `.stw-assistant-${randomUUID()}.tmp`);
	try {
		writeFileSync(temporary, xml, { flag: "wx", mode: statSync(source.path).mode });
		if (hash(readFileSync(source.path, "utf8")) !== revision.sourceHash) throw new AssistantConflictError("WBOL source changed while saving");
		renameSync(temporary, source.path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
	applyEditToRuntime(plan, locale);
}

function loadWebbaseDocument() {
	const webbaseConfigured = envGet("WEBBASE") || "./.data/webbase.wbol";
	if (envGet("PORTAL_URL")) {
		throw new Error("The Webbase is downloaded on startup and cannot be saved persistently here");
	}
	if (/^https?:\/\//i.test(webbaseConfigured)) {
		throw new Error("The Webbase is remote and cannot be saved persistently here");
	}
	const path = resolve(webbaseConfigured);
	if (!existsSync(path)) {
		throw new Error("The local webbase.wbol source file was not found");
	}
	const source = readFileSync(path, "utf8");
	const document = new DOMParser({
		errorHandler: {
			warning: (message) => { throw new Error(message); },
			error: (message) => { throw new Error(message); },
			fatalError: (message) => { throw new Error(message); }
		}
	}).parseFromString(source, "application/xml");
	return { path, source, document };
}

function captureWebbaseRevision() {
	const { path, source } = loadWebbaseDocument();
	return { path, sourceHash: hash(source) };
}

function validateCreates(portal, locale, creates) {
	if (!Array.isArray(creates) || !creates.length || creates.length > 25) {
		throw new TypeError("Invalid element creation proposal");
	}
	const refIdToPlan = new Map();
	const plan = [];
	const usedUuids = new Set(STWIndex.keys());
	const allocateId = (prefix) => {
		let candidate = newId(prefix);
		while (usedUuids.has(candidate)) candidate = newId(prefix);
		usedUuids.add(candidate);
		return candidate;
	};

	for (const raw of creates) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("Invalid create item");
		const { type, name, slug } = raw;
		if (!["Area", "Page", "Content"].includes(type)) throw new TypeError(`Unsupported element type: ${type}`);
		if (typeof name !== "string" || !name.trim() || name.length > 500) throw new TypeError("Each created element requires a valid name");
		if (typeof slug !== "string" || !slug || slug !== normalizeSlug(slug)) {
			throw new TypeError("Slug must contain only lowercase letters, digits, underscores, hyphens or periods");
		}
		const parentRefId = typeof raw.parentRefId === "string" ? raw.parentRefId.trim() : "";
		const parentUuid = typeof raw.parentUuid === "string" ? raw.parentUuid.trim() : "";
		let parentKind;
		let resolvedParentUuid = parentUuid;
		let parentElement = null;
		if (parentRefId) {
			const parentPlan = refIdToPlan.get(parentRefId);
			if (!parentPlan) throw new TypeError(`Unknown parentRefId: ${parentRefId}`);
			parentKind = parentPlan.type;
			resolvedParentUuid = parentPlan.uuid;
		} else if (parentUuid) {
			parentElement = STWIndex.get(parentUuid);
			if (!parentElement || !isWebbaseElement(parentElement) || isProtectedWebbaselet(parentElement)) {
				throw new TypeError(`Parent element ${parentUuid} is not editable in webbase.wbol`);
			}
			parentKind = parentElement instanceof STWPortal ? "Portal"
				: parentElement instanceof STWArea ? "Area"
				: parentElement instanceof STWPage ? "Page"
				: "Content";
		} else {
			throw new TypeError("Each created element requires parentUuid or parentRefId");
		}
		const allowedParents = type === "Content" ? ["Portal", "Area", "Page"] : ["Portal", "Area"];
		if (!allowedParents.includes(parentKind)) {
			throw new TypeError(`Cannot create ${type} under ${parentKind}`);
		}

		const prefix = type === "Area" ? "a" : type === "Page" ? "p" : "c";
		const uuid = allocateId(prefix);
		const refId = typeof raw.refId === "string" && raw.refId.trim() ? raw.refId.trim() : "";
		if (refId && refIdToPlan.has(refId)) throw new TypeError(`Duplicate refId: ${refId}`);

		const subtype = type === "Content" ? (typeof raw.subtype === "string" && raw.subtype.trim() ? raw.subtype.trim() : "Text") : type;
		const Ctor = STWFactory[subtype];
		if (!Ctor || (type === "Content" && !(Ctor.prototype instanceof STWContent))) {
			throw new TypeError(`Unknown content subtype: ${subtype}`);
		}

		const metadata = typeof raw.metadata === "string" && raw.metadata.trim()
			? normalizeMetadata(JSON.stringify({ ...JSON.parse(normalizeMetadata(raw.metadata)), modified: new Date().toISOString() }))
			: "";

		const resolveRef = (val) => {
			if (typeof val !== "string") return "";
			const trimmed = val.trim();
			return refIdToPlan.has(trimmed) ? refIdToPlan.get(trimmed).uuid : trimmed;
		};

		const definition = {
			uuid,
			origin: portal.uuid,
			type,
			...(type === "Content" ? { subtype } : {}),
			name: { [locale]: name },
			slug: { [locale]: slug },
			...(metadata ? { metadata: { [locale]: metadata } } : {})
		};
		if (type === "Content") {
			if (typeof raw.section === "string") definition.section = raw.section;
			if (typeof raw.sequence === "string") definition.sequence = raw.sequence;
			if (typeof raw.cssClass === "string" && raw.cssClass) definition.class = raw.cssClass;
			if (typeof raw.connector === "string" && raw.connector) definition.connector = raw.connector;
			if (typeof raw.params === "string" && raw.params) definition.params = raw.params;
			if (typeof raw.query === "string" && raw.query) definition.query = raw.query;
			if (typeof raw.layout === "string" && raw.layout) definition.layout = { [locale]: raw.layout };
			if (typeof raw.ref === "string" && raw.ref) definition.ref = resolveRef(raw.ref);
			if (Array.isArray(raw.options) && raw.options.length) {
				definition.options = raw.options.map((opt) => ({
					name: { [locale]: String(opt.name || "") },
					...(opt.ref ? { ref: resolveRef(opt.ref) } : {}),
					...(opt.parameters ? { parameters: String(opt.parameters) } : {})
				}));
			}
		}

		// Instantiate shadow to validate WBLL layout and element constraints before touching disk.
		const previousIds = new Set(STWIndex.keys());
		let shadow;
		try {
			shadow = new Ctor(definition);
		} finally {
			for (const id of STWIndex.keys()) {
				if (!previousIds.has(id)) STWIndex.delete(id);
			}
		}

		const itemPlan = {
			uuid,
			refId,
			parentUuid: resolvedParentUuid,
			parentRefId,
			type,
			subtype,
			definition,
			shadow
		};
		if (refId) refIdToPlan.set(refId, itemPlan);
		plan.push(itemPlan);
	}
	return plan;
}

function buildWbolElementNode(document, ns, itemPlan, locale) {
	const { type, subtype, definition } = itemPlan;
	const tag = type.toLowerCase();
	const node = document.createElementNS(ns, tag);
	node.setAttribute("uuid", definition.uuid);
	node.setAttribute("origin", definition.origin);
	if (type === "Content") {
		node.setAttribute("type", subtype.toLowerCase());
		if (definition.section !== undefined) node.setAttribute("section", definition.section);
		if (definition.sequence !== undefined && definition.sequence !== "") node.setAttribute("sequence", definition.sequence);
		if (definition.class) node.setAttribute("class", definition.class);
		if (definition.ref) node.setAttribute("ref", definition.ref);
	}
	const nameEl = document.createElementNS(ns, "name");
	const nameText = document.createElementNS(ns, "text");
	nameText.setAttribute("xml:lang", locale);
	nameText.setAttribute("slug", definition.slug[locale]);
	nameText.textContent = definition.name[locale];
	nameEl.appendChild(nameText);
	node.appendChild(nameEl);

	if (type === "Content") {
		if (definition.connector || definition.query || definition.params) {
			const queryEl = document.createElementNS(ns, "query");
			if (definition.connector) queryEl.setAttribute("connector", definition.connector);
			if (definition.params) queryEl.setAttribute("parameters", definition.params);
			if (definition.query) queryEl.appendChild(document.createTextNode(definition.query));
			node.appendChild(queryEl);
		}
		if (definition.layout?.[locale]) {
			const layoutEl = document.createElementNS(ns, "layout");
			const layoutText = document.createElementNS(ns, "text");
			layoutText.setAttribute("xml:lang", locale);
			layoutText.appendChild(document.createTextNode(definition.layout[locale]));
			layoutEl.appendChild(layoutText);
			node.appendChild(layoutEl);
		}
		if (Array.isArray(definition.options) && definition.options.length) {
			const optionsEl = document.createElementNS(ns, "options");
			for (const opt of definition.options) {
				const optEl = document.createElementNS(ns, "option");
				if (opt.ref) optEl.setAttribute("ref", opt.ref);
				if (opt.parameters) optEl.setAttribute("parameters", opt.parameters);
				const optText = document.createElementNS(ns, "text");
				optText.setAttribute("xml:lang", locale);
				optText.textContent = opt.name[locale] || "";
				optEl.appendChild(optText);
				optionsEl.appendChild(optEl);
			}
			node.appendChild(optionsEl);
		}
	}
	if (definition.metadata?.[locale]) {
		const metaEl = document.createElementNS(ns, "metadata");
		const metaText = document.createElementNS(ns, "text");
		metaText.setAttribute("xml:lang", locale);
		metaText.textContent = definition.metadata[locale];
		metaEl.appendChild(metaText);
		node.appendChild(metaEl);
	}
	return node;
}

function applyPersistentCreates(portal, locale, creates, revision) {
	const plan = validateCreates(portal, locale, creates);
	const { path, source, document } = loadWebbaseDocument();
	if (path !== revision.path || hash(source) !== revision.sourceHash) {
		throw new AssistantConflictError("The WBOL source changed since the proposal; request a new proposal");
	}
	const ns = document.documentElement.namespaceURI;
	const createdDomNodes = new Map();
	for (const item of plan) {
		let parentNode = createdDomNodes.get(item.parentUuid);
		if (!parentNode) {
			const matches = [];
			locate(document.documentElement, item.parentUuid, matches);
			if (matches.length !== 1) throw new Error(`Parent element ${item.parentUuid} not found in webbase.wbol`);
			parentNode = matches[0];
		}
		const childrenContainer = childOrCreate(document, parentNode, "children");
		const newNode = buildWbolElementNode(document, ns, item, locale);
		childrenContainer.appendChild(newNode);
		createdDomNodes.set(item.uuid, newNode);
	}
	const xml = new XMLSerializer().serializeToString(document);
	const parsed = WBOL(xml);
	for (const item of plan) {
		if (!findDefinition(parsed, item.uuid)) {
			throw new Error(`WBOL source did not round-trip created element ${item.uuid}`);
		}
	}
	const temporary = join(dirname(path), `.stw-assistant-${randomUUID()}.tmp`);
	try {
		writeFileSync(temporary, xml, { flag: "wx", mode: statSync(path).mode });
		if (hash(readFileSync(path, "utf8")) !== revision.sourceHash) {
			throw new AssistantConflictError("WBOL source changed while saving");
		}
		renameSync(temporary, path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
	// Mount live elements into portal tree and STWIndex.
	for (const item of plan) {
		const parent = STWIndex.get(item.parentUuid);
		if (!parent) throw new Error(`Parent element ${item.parentUuid} is no longer mounted`);
		item.shadow.parent = parent;
		parent.children.push(item.shadow);
		STWIndex.set(item.uuid, item.shadow);
	}
	return plan.map((item) => item.shadow);
}

function validateMoves(portal, locale, moves, createPlan = []) {
	if (!Array.isArray(moves) || !moves.length || moves.length > 25) {
		throw new TypeError("Invalid element move proposal");
	}
	const refIdMap = new Map(createPlan.filter((item) => item.refId).map((item) => [item.refId, item]));
	const createParentMap = new Map(createPlan.map((item) => [item.uuid, item.parentUuid]));
	const seenUuids = new Set();
	const plan = [];

	for (const raw of moves) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("Invalid move item");
		const uuid = typeof raw.uuid === "string" ? raw.uuid.trim() : "";
		if (!uuid) throw new TypeError("Each moved element requires uuid");
		if (seenUuids.has(uuid)) throw new TypeError(`Duplicate move uuid: ${uuid}`);
		seenUuids.add(uuid);

		const element = STWIndex.get(uuid);
		if (!element || element instanceof STWPortal ||
			!(element instanceof STWArea || element instanceof STWPage || element instanceof STWContent) ||
			!isWebbaseElement(element) || isProtectedWebbaselet(element)) {
			throw new TypeError(`Moved element ${uuid} is not editable in webbase.wbol`);
		}
		const elKind = element instanceof STWArea ? "Area" : element instanceof STWPage ? "Page" : "Content";

		const parentRefId = typeof raw.parentRefId === "string" ? raw.parentRefId.trim() : "";
		const parentUuid = typeof raw.parentUuid === "string" ? raw.parentUuid.trim() : "";
		if ((!parentRefId && !parentUuid) || (parentRefId && parentUuid)) {
			throw new TypeError("Each moved element requires exactly one of parentUuid or parentRefId");
		}
		let targetParentUuid = parentUuid;
		let targetParentKind;
		let targetParentName = "";
		if (parentRefId) {
			const parentPlan = refIdMap.get(parentRefId);
			if (!parentPlan) throw new TypeError(`Unknown parentRefId: ${parentRefId}`);
			targetParentUuid = parentPlan.uuid;
			targetParentKind = parentPlan.type;
			targetParentName = parentPlan.definition.name?.[locale] || parentPlan.uuid;
		} else {
			const parentElement = STWIndex.get(parentUuid);
			if (!parentElement || !isWebbaseElement(parentElement) || isProtectedWebbaselet(parentElement)) {
				throw new TypeError(`Target parent ${parentUuid} is not editable in webbase.wbol`);
			}
			if ((parentElement instanceof STWArea || parentElement instanceof STWPage) && parentElement.ref) {
				throw new TypeError(`Target parent ${parentUuid} is a shortcut and cannot contain children`);
			}
			targetParentKind = parentElement instanceof STWPortal ? "Portal"
				: parentElement instanceof STWArea ? "Area"
				: parentElement instanceof STWPage ? "Page"
				: "Content";
			targetParentName = parentElement.name?.get(locale) || parentElement.name?.values().next().value || parentElement.uuid;
		}
		const allowedParents = elKind === "Content" ? ["Portal", "Area", "Page"] : ["Portal", "Area"];
		if (!allowedParents.includes(targetParentKind)) {
			throw new TypeError(`Cannot move ${elKind} under ${targetParentKind}`);
		}
		if (targetParentUuid === uuid) {
			throw new TypeError(`Cannot move element ${uuid} into itself`);
		}
		const moveItem = {
			uuid,
			element,
			type: elKind,
			targetParentUuid,
			targetParentRefId: parentRefId,
			targetParentName
		};
		if (raw.section !== undefined) {
			if (!(element instanceof STWContent)) throw new TypeError("Only content elements have a section");
			if (typeof raw.section !== "string" || (raw.section !== "" && !validSections.has(raw.section))) {
				throw new TypeError("Section must be empty or one of: header, leftPanel, main, rightPanel, footer, modal, modeless, message");
			}
			moveItem.section = raw.section;
		}
		if (raw.sequence !== undefined) {
			if (!(element instanceof STWContent)) throw new TypeError("Only content elements have a sequence");
			if (typeof raw.sequence !== "string" || (raw.sequence !== "" && !decimalPattern.test(raw.sequence))) {
				throw new TypeError("Sequence must be a valid decimal number or empty");
			}
			moveItem.sequence = raw.sequence;
		}
		plan.push(moveItem);
	}

	// Verify no move introduces an ancestor cycle across existing and planned parents.
	const plannedParentMap = new Map(plan.map((item) => [item.uuid, item.targetParentUuid]));
	for (const item of plan) {
		const visited = new Set([item.uuid]);
		let cursor = item.targetParentUuid;
		while (cursor) {
			if (visited.has(cursor)) {
				throw new TypeError(`Moving ${item.uuid} under ${item.targetParentUuid} would create a cycle`);
			}
			visited.add(cursor);
			if (plannedParentMap.has(cursor)) cursor = plannedParentMap.get(cursor);
			else if (createParentMap.has(cursor)) cursor = createParentMap.get(cursor);
			else cursor = STWIndex.get(cursor)?.parent?.uuid || "";
		}
	}

	return plan;
}

function applyPersistentProposal(portal, locale, { edits = [], creates = [], moves = [] } = {}, revision) {
	const createPlan = creates.length ? validateCreates(portal, locale, creates) : [];
	const movePlan = moves.length ? validateMoves(portal, locale, moves, createPlan) : [];
	const editPlans = edits.map((entry) => {
		const element = STWIndex.get(entry.uuid);
		if (!element) throw new Error(`Element ${entry.uuid} not found`);
		return prepareEditPlan(element, locale, entry.changes, entry.elementHash, { webbaseOnly: true });
	});
	if (!createPlan.length && !movePlan.length && !editPlans.length) {
		return { created: [], moved: [], edited: [] };
	}

	const { path, source, document } = loadWebbaseDocument();
	if (!revision || path !== revision.path || hash(source) !== revision.sourceHash) {
		throw new AssistantConflictError("The WBOL source changed since the proposal; request a new proposal");
	}
	if (editPlans.length) {
		const sourceParsed = WBOL(source);
		for (const editPlan of editPlans) assertDomEditMatchesRunning(sourceParsed, editPlan, locale);
	}

	const ns = document.documentElement.namespaceURI;
	const createdDomNodes = new Map();
	const locateSingle = (uuid) => {
		if (createdDomNodes.has(uuid)) return createdDomNodes.get(uuid);
		const matches = [];
		locate(document.documentElement, uuid, matches);
		if (matches.length !== 1) {
			throw new Error(matches.length
				? `The element UUID ${uuid} occurs multiple times in webbase.wbol`
				: `Element ${uuid} not found in webbase.wbol`);
		}
		return matches[0];
	};

	// 1. Creates
	for (const item of createPlan) {
		const parentNode = locateSingle(item.parentUuid);
		const childrenContainer = childOrCreate(document, parentNode, "children");
		const newNode = buildWbolElementNode(document, ns, item, locale);
		childrenContainer.appendChild(newNode);
		createdDomNodes.set(item.uuid, newNode);
	}

	// 2. Moves
	for (const move of movePlan) {
		const node = locateSingle(move.uuid);
		const parentNode = locateSingle(move.targetParentUuid);
		if (node.parentNode) node.parentNode.removeChild(node);
		const childrenContainer = childOrCreate(document, parentNode, "children");
		childrenContainer.appendChild(node);
		if (move.section !== undefined) {
			if (move.section) node.setAttribute("section", move.section);
			else node.removeAttribute("section");
		}
		if (move.sequence !== undefined) {
			if (move.sequence !== "") node.setAttribute("sequence", move.sequence);
			else node.removeAttribute("sequence");
		}
	}

	// 3. Edits
	for (const editPlan of editPlans) {
		const node = locateSingle(editPlan.uuid);
		applyEditToDomNode(document, node, editPlan.changes, locale, editPlan.defaultLanguage);
		if (editPlan.reviewInvalidated)
			node.setAttribute("verified", "false");
	}

	// Round-trip verify entire document before touching disk.
	const xml = new XMLSerializer().serializeToString(document);
	const parsed = WBOL(xml);
	for (const item of createPlan) {
		if (!findDefinition(parsed, item.uuid)) {
			throw new Error(`WBOL source did not round-trip created element ${item.uuid}`);
		}
	}
	const editedUuids = new Map(editPlans.map((ep) => [ep.uuid, ep.changes]));
	for (const move of movePlan) {
		const parentDef = findDefinition(parsed, move.targetParentUuid);
		const movedDef = (parentDef?.children || []).find((child) => child.uuid === move.uuid);
		if (!movedDef) throw new Error(`WBOL source did not round-trip moved element ${move.uuid}`);
		const sameEdit = editedUuids.get(move.uuid);
		if (move.section !== undefined && !("section" in (sameEdit || {})) && (movedDef.section || "") !== move.section) {
			throw new Error(`WBOL source did not round-trip moved section for ${move.uuid}`);
		}
		if (move.sequence !== undefined && !("sequence" in (sameEdit || {})) && definitionValue(movedDef, "sequence", locale) !== move.sequence) {
			throw new Error(`WBOL source did not round-trip moved sequence for ${move.uuid}`);
		}
	}
	for (const editPlan of editPlans) {
		const updated = findDefinition(parsed, editPlan.uuid);
		if (!updated || Object.entries(editPlan.changes).some(([field, value]) => definitionValue(updated, field, locale) !== value)) {
			throw new Error(`WBOL source did not round-trip proposed changes for ${editPlan.uuid}`);
		}
	}

	const temporary = join(dirname(path), `.stw-assistant-${randomUUID()}.tmp`);
	try {
		writeFileSync(temporary, xml, { flag: "wx", mode: statSync(path).mode });
		if (hash(readFileSync(path, "utf8")) !== revision.sourceHash) {
			throw new AssistantConflictError("WBOL source changed while saving");
		}
		renameSync(temporary, path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}

	// Apply to live in-memory portal tree and STWIndex in matching order.
	for (const item of createPlan) {
		const parent = STWIndex.get(item.parentUuid);
		if (!parent) throw new Error(`Parent element ${item.parentUuid} is no longer mounted`);
		item.shadow.parent = parent;
		parent.children.push(item.shadow);
		STWIndex.set(item.uuid, item.shadow);
	}
	for (const move of movePlan) {
		const newParent = STWIndex.get(move.targetParentUuid);
		if (!newParent) throw new Error(`Parent element ${move.targetParentUuid} is no longer mounted`);
		if (move.element.parent) {
			const idx = move.element.parent.children.indexOf(move.element);
			if (idx !== -1) move.element.parent.children.splice(idx, 1);
		}
		move.element.parent = newParent;
		newParent.children.push(move.element);
		if (move.section !== undefined) move.element.section = move.section;
		if (move.sequence !== undefined) move.element.sequence = move.sequence === "" ? 0 : move.sequence;
		move.element.modified = Date.now();
	}
	for (const editPlan of editPlans) {
		applyEditToRuntime(editPlan, locale);
	}

	return {
		created: createPlan.map((item) => item.shadow),
		moved: movePlan.map((item) => item.element),
		edited: editPlans.map((item) => item.element)
	};
}

export {
	applyPersistentChanges,
	applyPersistentCreates,
	applyPersistentProposal,
	AssistantConflictError,
	captureRevision,
	captureWebbaseRevision,
	isWebbaseElement,
	validateChanges,
	validateCreates,
	validateMoves
};
