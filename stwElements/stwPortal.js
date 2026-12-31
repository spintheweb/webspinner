/**
 * @fileoverview Defines the Spin the Web portal element and its singleton
 * lifecycle.
 *
 * Loads the main WBOL document, adds configured webbaselets, indexes portal
 * elements, resolves localized routes, serves pages, and exports the portal
 * back to WBOL.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwPortal
 * @requires ../stwComponents/stwResponse.js
 * @requires ../stwComponents/stwConfig.js
 * @requires ../stwComponents/stwWebbaselets.js
 * @requires ../stwComponents/stwWBOL.js
 * @requires ../stwComponents/stwWBOLExport.js
 * @requires ../stwComponents/stwWBOLSave.js
 * @requires ./stwArea.js
 * @requires ./stwElement.js
 * @requires ./stwIndex.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWArea } from "./stwArea.js";
import { decodeSlugSegment, STWElement, validateMainpage } from "./stwElement.js";
import { STWIndex } from "./stwIndex.js";
import { isResolvableId } from "../stwComponents/stwIds.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { debugLog, envGet, readBooleanSetting } from "../stwComponents/stwConfig.js";
import { registerWebbaselet, webbaseletPath } from "../stwComponents/stwWebbaselets.js";
import { WBOL, WBOL_SOURCE } from "../stwComponents/stwWBOL.js";
import { initializeWBOLExport, registerWBOLExportSource, exportWBOL, getWBOLExportSources } from "../stwComponents/stwWBOLExport.js";
import { initializeWebbaseSave, initializeWebbaseletSave } from "../stwComponents/stwWBOLSave.js";
import { readFileSync } from "node:fs";

// Accepts an array or a space- or comma-separated list, as submitted by forms.
function parseLanguages(value) {
	const langs = typeof value === "string" ? value.split(/[\s,]+/).filter(Boolean) : value;
	if (!Array.isArray(langs) ||
		langs.some((lang) => typeof lang !== "string" || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(lang)))
		throw new TypeError("langs must list at least one language tag, such as \"en it\"");
	return langs.length ? [...new Set(langs)] : ["en"];
}

class STWPortal extends STWElement {
	icon = "globe";
	static #instance;
	#webbaseletLoads = [];
	#hasWbolSource;
	static index = STWIndex;
	langs;
	connectors;
	mainpage;
	version;

	constructor(portal) {
		super(portal);
		for (const role of this.visibility.keys()) this.visibility.set(role, role === "root");
		this.visibility.set("root", true);
		this.langs = Array.isArray(portal.langs) && portal.langs.length ? portal.langs : ["en"];
		this.connectors = new Map(Object.entries(portal.connectors || {}));
		this.mainpage = portal.mainpage;
		this.version = portal.version || `v1.0.0 ${(new Date()).toISOString()}`;
		this.#hasWbolSource = Boolean(portal[WBOL_SOURCE]);
		STWIndex.set(this.uuid, this);
		initializeWBOLExport(this, portal);
	}
	toLocalizedJSON(session) {
		return {
			...super.toLocalizedJSON(session),
			langs: this.langs,
			connectors: Object.fromEntries(this.connectors),
			mainpage: this.mainpage,
			version: this.version
		};
	}
	/**
    * Loads webbase in memory if not loaded and return the singleton.
    *
    * @returns STWPortal Singleton
    */
	static get instance() {
		if (!STWPortal.#instance) {
			debugLog(`${(new Date()).toISOString()}: Loading webbase '${envGet("WEBBASE")}'...`);
			readBooleanSetting("ALLOW_DEV");
			const webbase = envGet("WEBBASE") || "./.data/webbase.wbol";
			const source = readFileSync(webbase, "utf8");
			const wbol = WBOL(source);
			STWPortal.#instance = new STWPortal(wbol);
			initializeWebbaseSave(STWPortal.#instance, webbase, source);
			STWPortal.#instance.#webbaseletLoads.push(STWPortal.#instance.addWebbaselet(webbaseletPath("common"), "common"));
			if (readBooleanSetting("ALLOW_DEV"))
				STWPortal.#instance.#webbaseletLoads.push(STWPortal.#instance.addWebbaselet(webbaseletPath("studio"), "studio"));
		}
		return STWPortal.#instance;
	}

	/**
    * Load Spin the Web Studio webbase, if it's already present, replace it.
    */
	addWebbaselet(filepath, kind) {
		debugLog(`${(new Date()).toISOString()}: Adding webbaselet '${filepath}'...`);
		try {
			const url = URL.parse(filepath || "");
			if (url && ["http:", "https:"].includes(url.protocol))
				return fetch(url).then((response) => {
					if (!response.ok) throw new Error(`Could not load webbaselet ${filepath}: HTTP ${response.status}`);
					return response.text();
				}).then((text) => load(WBOL(text))).catch((error) => {
					console.error(`${error.name}: ${error.message}`);
				});
			else {
				const source = filepath.trimStart().startsWith("<") ? filepath : readFileSync(filepath, "utf8");
				load(WBOL(source), filepath.trimStart().startsWith("<") ? "" : filepath, source);
			}
		} catch (error) {
			console.error(`${error.name}: ${error.message}`);
		}
		
		function load(webbaselet, path = "", source = "") {
			const loaded = STWPortal.index.get(webbaselet.uuid);
			if (loaded)
				STWPortal.#instance.remove(loaded.uuid);
			const area = new STWArea(webbaselet);
			area.parent = STWPortal.#instance;
			if (kind) registerWebbaselet(area, kind);
			STWPortal.index.set(area.uuid, area);
			STWPortal.#instance.children.push(area);
			registerWBOLExportSource(STWPortal.#instance, area, webbaselet, undefined, true, filepath);
			if (kind && path) initializeWebbaseletSave(STWPortal.#instance, area, kind, path, source);
		}
	}

	async readyWebbaselets() {
		await Promise.all(this.#webbaseletLoads);
	}
	/**
    * Remove the element uuid with all its descendent from the webbase
    *
    * @param uuid The UUID of the element to be removed
    */
	remove(uuid) {
		const element = STWPortal.index.get(uuid);
		if (!element || element === this) return;
		// Iterate over a copy: removing a child mutates element.children.
		for (const child of [...element.children]) this.remove(child.uuid);
		const siblings = element.parent?.children;
		const position = siblings ? siblings.indexOf(element) : -1;
		if (position >= 0) siblings.splice(position, 1);
		STWPortal.index.delete(uuid);
	}
	// Find the element given an uuid or permalink
	find(session, ref) {
		if (typeof ref !== "string" || !ref) return null;
		const target = ref.split(/[?#]/, 1)[0];
		const candidate = target.startsWith("/") ? target.slice(1) : target;
		if (isResolvableId(candidate, STWPortal.index)) {
			return STWPortal.index.get(candidate) || null;
		}
		if (target === "/") {
			return STWPortal.index.get(this.mainpage) || null;
		}
		return this.resolve(session, target)?.element || null;
	}
	resolve(session, ref) {
		if (typeof ref !== "string" || !ref) return null;
		// An instance-level find() (assigned by tests or embedders) takes over node lookup.
		if (this.find !== STWPortal.prototype.find)
			return resolveNode(this.find(session, ref));
		const targetRef = ref.split(/[?#]/, 1)[0];
		const candidate = targetRef.startsWith("/") ? targetRef.slice(1) : targetRef;
		if (isResolvableId(candidate, STWPortal.index))
			return resolveNode(STWPortal.index.get(candidate));
		if (targetRef === "/")
			return resolveNode(STWPortal.index.get(this.mainpage));
		const trail = this.recurseTrail(session, this.children, targetRef.split("/"), 1);
		if (!trail) return null;
		const leaf = trail[trail.length - 1];
		return buildResolution(trail, leaf.node, leaf.target);
	}
	recurseTrail(session, children, slugs, i = 1) {
		const segment = decodeSlugSegment(slugs[i] || "");
		if (!segment) return null;
		for (const child of children || []) {
			if (child.pathSegment(session) === segment) {
				const target = resolveShortcutTarget(child);
				if (!target) continue;
				const entry = { node: child, target };
				if (i + 1 === slugs.length) {
					return [entry];
				}
				const rest = this.recurseTrail(session, target.children, slugs, i + 1);
				if (rest) {
					return [entry, ...rest];
				}
			}
		}
		return null;
	}
	pathnameFor(session, element, currentTrail = null) {
		if (!element) return "";
		if ((element.type === "Area" || element.type === "Page") && element.ref) {
			return element.pathname(session);
		}
		// 1. Prefer an active shortcut mount in the current request trail
		if (Array.isArray(currentTrail) && currentTrail.length) {
			for (let idx = currentTrail.length - 1; idx >= 0; idx--) {
				const entry = currentTrail[idx];
				if (entry.node === entry.target) continue;
				const suffix = relativePathUnder(session, entry.target, element);
				if (suffix !== null) {
					const prefix = "/" + currentTrail.slice(0, idx + 1).map((item) => item.node.pathSegment(session)).join("/");
					return suffix.length ? `${prefix}/${suffix.join("/")}` : prefix;
				}
			}
		}
		// 2. Look up the most specific visible Area/Page shortcut in the portal
		let best = null;
		const scan = (nodes) => {
			for (const child of nodes || []) {
				if (!canHoldShortcuts(child)) continue;
				if ((child.type === "Area" || child.type === "Page") && child.ref) {
					const target = resolveShortcutTarget(child);
					if (target && (child.isVisible(session) & 1)) {
						const suffix = relativePathUnder(session, target, element);
						if (suffix !== null && (!best || suffix.length < best.suffix.length)) {
							best = { shortcut: child, suffix };
							if (suffix.length === 0) return;
						}
					}
					continue;
				}
				if (child.children?.length) scan(child.children);
			}
		};
		scan(this.children);
		if (best) {
			const prefix = best.shortcut.pathname(session);
			return best.suffix.length ? `${prefix}/${best.suffix.join("/")}` : prefix;
		}
		// 3. Canonical fallback
		return element.pathname(session);
	}
	serve(req, session) {
		const page = STWPortal.index.get(this.mainpage);
		if (page) return page.serve(req, session);
		return Promise.resolve(secureResponse(`Portal ${this.localize(session, "name")} home page not found`, {
			status: 404,
			statusText: "Not Found"
		}));
	}
	update(session, data) {
		const langs = data.langs === undefined ? this.langs : parseLanguages(data.langs);
		const mainpage = validateMainpage(data.mainpage, false);
		if (langs[0] !== this.langs[0] && this.#hasWbolSource) {
			const sources = getWBOLExportSources(this);
			const hasUntaggedText = node => {
				if ((node.localName || node.tagName) === "text" && !node.getAttribute("xml:lang")) return true;
				return Array.from(node.childNodes || []).some(child => child.nodeType === 1 && hasUntaggedText(child));
			};
			if ([sources.definition, ...sources.external.map(entry => entry.definition)]
				.some(definition => hasUntaggedText(definition[WBOL_SOURCE]))) {
				throw new TypeError("Set explicit xml:lang on untagged text before changing the webbase default language");
			}
		}
		super.update(session, data);
		this.langs = langs;
		if (data.connectors) this.connectors = new Map(Object.entries(data.connectors));
		if (mainpage !== undefined) this.mainpage = mainpage;
		this.version = data.version || this.version;
	}
	export() {
		return exportWBOL(this);
	}

	// Build a sitemap (see sitemaps.org) that includes the absolute URLs of visible portal pages,
	// following shortcut areas and pages to their mounted paths.
	sitemap(session) {
		const origin = String(session?.baseurl || "").replace(/\/+$/, "");
		const escapeXml = (text) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
		const entries = [];
		const visit = (node, parentPath, active) => {
			const target = resolveShortcutTarget(node);
			if (!target || active.has(target) || !(node.isVisible(session) & 1) || !(target.isVisible(session) & 1)) return;
			const path = `${parentPath}/${node.pathSegment(session)}`;
			if (target.type === "Page") {
				const lastmod = new Date(target.modified);
				entries.push(`<url><loc>${escapeXml(origin + encodeURI(path))}</loc>${Number.isNaN(lastmod.getTime()) ? "" : `<lastmod>${lastmod.toISOString().slice(0, 10)}</lastmod>`}<priority>0.5</priority></url>\n`);
			} else if (target.type === "Area") {
				const nested = new Set(active).add(target);
				for (const child of target.children) visit(child, path, nested);
			}
		};
		for (const child of this.children) visit(child, "", new Set());
		return Promise.resolve(secureResponse(
			`<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("")}</urlset>`,
			{ headers: { "Content-Type": "application/xml; charset=utf-8" } }
		));
	}

}

// Pages and areas never nest under contents, except Menus, which may hold pages and areas.
function canHoldShortcuts(element) {
	return element.type === "Area" || element.type === "Page" || element.type === "Menus";
}

function resolveNode(node) {
	if (!node) return null;
	const target = resolveShortcutTarget(node);
	return target ? buildResolution(buildCanonicalTrail(node, target), node, target) : null;
}

function resolveShortcutTarget(element) {
	if (!element) return null;
	if ((element.type === "Area" || element.type === "Page") && element.ref) {
		const target = STWPortal.index.get(element.ref);
		if (!target || target.type !== element.type || target.ref || target === element) return null;
		for (let ancestor = element.parent; ancestor; ancestor = ancestor.parent) {
			if (ancestor === target) return null;
		}
		return target;
	}
	return element;
}

function buildCanonicalTrail(element, leafTarget = element) {
	const trail = [];
	for (let node = element; node && node.parent; node = node.parent) {
		trail.unshift({ node, target: node === element ? leafTarget : node });
	}
	return trail;
}

function relativePathUnder(session, ancestor, element) {
	if (element === ancestor) return [];
	const segments = [];
	for (let cursor = element; cursor && cursor.parent; cursor = cursor.parent) {
		segments.unshift(cursor.pathSegment(session));
		if (cursor.parent === ancestor) return segments;
	}
	return null;
}

function buildResolution(trail, node, target) {
	const resolution = {
		node,
		target,
		element: target,
		trail,
		isVisible(session) {
			if (!target || !(target.isVisible(session) & 1)) return false;
			for (const entry of trail) {
				if (entry.node !== entry.target && !(entry.node.isVisible(session) & 1)) return false;
			}
			return true;
		},
		pathname(session) {
			if (!trail.length) return typeof node?.pathname === "function" ? node.pathname(session) : "";
			return "/" + trail.map((entry) => entry.node.pathSegment(session)).join("/");
		},
		resolveMainpage(session) {
			if (target.type !== "Area") return null;
			if (!resolution.isVisible(session)) return null;
			const mainpageId = node.mainpage || target.mainpage;
			const page = STWPortal.index.get(mainpageId);
			if (!page || page.type !== "Page") return null;
			const resolvedPage = resolveShortcutTarget(page);
			if (!resolvedPage) return null;
			const suffix = [];
			let cursor = page;
			let insideTarget = false;
			while (cursor && cursor.parent) {
				if (cursor === target) {
					insideTarget = true;
					break;
				}
				suffix.unshift({ node: cursor, target: cursor === page ? resolvedPage : cursor });
				cursor = cursor.parent;
			}
			const pageTrail = insideTarget ? [...trail, ...suffix] : buildCanonicalTrail(page, resolvedPage);
			return buildResolution(pageTrail, page, resolvedPage);
		}
	};
	return resolution;
}

export {
	STWPortal,
	resolveShortcutTarget
};
