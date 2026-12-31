/**
 * @fileoverview Identifies project webbaselets and enforces deployment access.
 *
 * @author Copilot
 * @module stwWebbaselets
 * @license AGPL-3.0-or-later
 */
import { join } from "node:path";
import { envGet } from "./stwConfig.js";
import { serializeSTWElement, snapshotSTWElement } from "../stwElements/stwElement.js";
import { linkedRoot } from "./stwLinkedWebbaselets.js";

const DEFAULT_WEBBASELETS_DIR = "./webbaselets";
const PROJECT_WEBBASELET_FILES = Object.freeze({
	common: "stwCommon.wbol",
	studio: "stwStudio.wbol"
});

function webbaseletPath(kind) {
	const filename = PROJECT_WEBBASELET_FILES[kind];
	if (!filename) throw new TypeError(`Unknown project webbaselet kind: ${kind}`);
	const base = (envGet("WEBBASELETS") || "").trim() || DEFAULT_WEBBASELETS_DIR;
	if (/^https?:\/\//i.test(base)) {
		return new URL(filename, base.endsWith("/") ? base : `${base}/`).href;
	}
	return join(base, filename);
}

const webbaselets = new WeakMap();
const loadedWebbaselets = new WeakMap();

function webbaseletSnapshot(element) {
	const definition = serializeSTWElement(element);
	const clean = (node, element) => {
		delete node.blocked;
		delete node.modified;
		delete node.icon;
		node.children = node.children.map((child, index) => {
			const runtime = element.children[index];
			if (linkedRoot(runtime)?.element === runtime) return { uuid: child.uuid, children: [] };
			clean(child, runtime);
			return child;
		});
	};
	clean(definition, element);
	return definition;
}

function registerWebbaselet(element, kind) {
	webbaselets.set(element, kind);
	if (element.parent) {
		const entries = (loadedWebbaselets.get(element.parent) || []).filter(entry => entry.kind !== kind);
		const baseline = webbaseletSnapshot(element);
		const elements = new Map();
		const collect = node => {
			elements.set(node.uuid, node);
			node.children.forEach(collect);
		};
		collect(baseline);
		entries.push({ element, kind, baseline, elements });
		loadedWebbaselets.set(element.parent, entries);
	}
}

function webbaseletEntry(element) {
	let root = element;
	while (root.parent && !webbaselets.has(root)) root = root.parent;
	return (loadedWebbaselets.get(root.parent) || []).find(item => item.element === root);
}

function isWebbaseletElementModified(element) {
	const baseline = webbaseletEntry(element)?.elements.get(element.uuid);
	if (!baseline) return true;
	const { children, ...fields } = baseline;
	return JSON.stringify(snapshotSTWElement(element)) !== JSON.stringify(fields);
}

function changedWebbaselets(portal) {
	return (loadedWebbaselets.get(portal) || [])
		.filter(({ element, baseline }) => element.parent !== portal ||
			!portal.children.includes(element) ||
			JSON.stringify(webbaseletSnapshot(element)) !== JSON.stringify(baseline))
		.map(({ kind }) => kind);
}

function markWebbaseletPersisted(element, locale, changes, reviewInvalidated = false) {
	const baseline = webbaseletEntry(element)?.elements.get(element.uuid);
	if (!baseline) return;
	const current = webbaseletSnapshot(element);
	if (reviewInvalidated) baseline.verified = current.verified;
	for (const field of Object.keys(changes)) {
		if (field === "query") baseline.query = current.query;
		else {
			baseline[field] ||= {};
			baseline[field][locale] = current[field]?.[locale];
		}
	}
}

function webbaseletKind(element) {
	for (let current = element; current; current = current.parent) {
		if (linkedRoot(current)?.element === current) return undefined;
		const kind = webbaselets.get(current);
		if (kind) return kind;
	}
	return undefined;
}

function isDeployed() {
	const value = envGet("DEPLOYED", "true").trim().toLowerCase();
	if (value !== "true" && value !== "false") throw new TypeError('DEPLOYED must be "true" or "false"');
	return value === "true";
}

function isProtectedWebbaselet(element) {
	const link = linkedRoot(element);
	if (link && !link.approved) return true;
	return isDeployed() && Boolean(webbaseletKind(element));
}

function canDevelopElement(session, element) {
	return session.roles.includes("developer") &&
		(Boolean(webbaseletKind(element)) || Boolean(element.isVisible(session, "developer") & 1));
}

export { webbaseletPath, registerWebbaselet, webbaseletKind, isWebbaseletElementModified, changedWebbaselets, markWebbaseletPersisted, isDeployed, isProtectedWebbaselet, canDevelopElement };
