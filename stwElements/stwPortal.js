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
 * @requires ../stwComponents/stwSession.js
 * @requires ../stwComponents/stwResponse.js
 * @requires ../stwComponents/stwConfig.js
 * @requires ../stwComponents/stwWBOL.js
 * @requires ./stwArea.js
 * @requires ./stwElement.js
 * @requires ./stwIndex.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWArea } from "./stwArea.js";
import { STWElement } from "./stwElement.js";
import { STWIndex } from "./stwIndex.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { debugLog, envGet, readBooleanSetting } from "../stwComponents/stwConfig.js";
import { registerWebbaselet } from "../stwComponents/stwWebbaselets.js";
import { WBOL, WBOL_SOURCE } from "../stwComponents/stwWBOL.js";
import { initializeWBOLExport, registerWBOLExportSource, exportWBOL, getWBOLExportSources } from "../stwComponents/stwWBOLExport.js";
import { initializeWebbaseSave, initializeWebbaseletSave } from "../stwComponents/stwWBOLSave.js";
import { readFileSync } from "node:fs";

// Accepts an array or a space- or comma-separated list, as submitted by forms.
function parseLanguages(value) {
	const langs = typeof value === "string" ? value.split(/[\s,]+/).filter(Boolean) : value;
	if (!Array.isArray(langs) || !langs.length ||
		langs.some((lang) => typeof lang !== "string" || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(lang)))
		throw new TypeError("langs must list at least one language tag, such as \"en it\"");
	return [...new Set(langs)];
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
		this.langs = portal.langs || ["en"];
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
			if (!STWPortal.#instance)
				throw new Error(
					`Webbase '${webbase}' not found. Set WEBBASE="<path>" in the .env file or place the webbase in ${webbase}.`
				);
			STWPortal.#instance.#webbaseletLoads.push(STWPortal.#instance.addWebbaselet(envGet("COMMON_WEBBASELET") || "./webbaselets/stwCommon.wbol", "common"));
			if (readBooleanSetting("ALLOW_DEV"))
				STWPortal.#instance.#webbaseletLoads.push(STWPortal.#instance.addWebbaselet(envGet("STUDIO_WEBBASELET") || "./webbaselets/stwStudio.wbol", "studio"));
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
				}).then((text) => load(WBOL(text, this.langs[0]))).catch((error) => {
					console.error(`${error.name}: ${error.message}`);
				});
			else {
				const source = filepath.trimStart().startsWith("<") ? filepath : readFileSync(filepath, "utf8");
				load(WBOL(source, this.langs[0]), filepath.trimStart().startsWith("<") ? "" : filepath, source);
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
		element?.children.forEach((child, i) => {
			this.remove(child.uuid);
			STWPortal.index.delete(child.uuid);
			element.children.splice(i, 1);
		});
	}
	// Find the element given an uuid or permalink
	find(session, ref) {
		if (typeof ref !== "string" || !ref) return null;
		const target = ref.split(/[?#]/, 1)[0];
		const uuidMatch = target.match(/^\/?([xwapc][0-9a-zA-Z]{21,22})$/i);
		if (uuidMatch) {
			return STWPortal.index.get(uuidMatch[1]) || null;
		}
		if (target === "/") {
			return STWPortal.index.get(this.mainpage) || null;
		}
		return this.resolve(session, target)?.element || null;
	}
	resolve(session, ref) {
		if (typeof ref !== "string" || !ref) return null;
		if (Object.hasOwn(this, "find") && this.find !== STWPortal.prototype.find) {
			const node = this.find(session, ref);
			if (!node) return null;
			const target = resolveShortcutTarget(node);
			if (!target) return null;
			return buildResolution(buildCanonicalTrail(node, target), node, target);
		}
		const targetRef = ref.split(/[?#]/, 1)[0];
		const uuidMatch = targetRef.match(/^\/?([xwapc][0-9a-zA-Z]{21,22})$/i);
		if (uuidMatch) {
			const node = STWPortal.index.get(uuidMatch[1]);
			if (!node) return null;
			const target = resolveShortcutTarget(node);
			if (!target) return null;
			return buildResolution(buildCanonicalTrail(node, target), node, target);
		}
		if (targetRef === "/") {
			const mainpage = STWPortal.index.get(this.mainpage);
			if (!mainpage) return null;
			const target = resolveShortcutTarget(mainpage);
			if (!target) return null;
			return buildResolution(buildCanonicalTrail(mainpage, target), mainpage, target);
		}
		const trail = this.recurseTrail(session, this.children, targetRef.split("/"), 1);
		if (!trail) return null;
		const leaf = trail[trail.length - 1];
		return buildResolution(trail, leaf.node, leaf.target);
	}
	recurseTrail(session, children, slugs, i = 1) {
		for (const child of children || []) {
			if (child.localize(session, "slug") === slugs[i]) {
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
	recurse(session, children, slugs, i = 1) {
		const trail = this.recurseTrail(session, children, slugs, i);
		return trail ? trail[trail.length - 1].target : null;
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
					const prefix = "/" + currentTrail.slice(0, idx + 1).map((item) => item.node.localize(session, "slug")).join("/");
					return suffix.length ? `${prefix}/${suffix.join("/")}` : prefix;
				}
			}
		}
		// 2. Look up the most specific visible Area/Page shortcut in the portal
		let best = null;
		const scan = (nodes) => {
			for (const child of nodes || []) {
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
		return page?.serve(req, session) || new Promise((resolve2) => {
			const response = secureResponse(`Portal ${this.localize(session, "name")} home page not found`, {
				status: 404,
				statusText: "Not Found"
			});
			resolve2(response);
		});
	}
	update(session, data) {
		const langs = data.langs === undefined ? this.langs : parseLanguages(data.langs);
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
		this.mainpage = data.mainpage || this.mainpage;
		this.version = data.version || this.version;
	}
	export() {
		return exportWBOL(this);
	}

	// Build a sitemap (see sitemaps.org) that includes the URLs of visible portal pages
	sitemap(session) {
		let fragment = "";
		_url(this);
		return new Promise(
			(resolve2) => resolve2(
				secureResponse(
					`<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${fragment}</urlset>`
				)
			)
		);
		function _url(element) {
			if (element.type === "Area" && element.children.length > 0) {
				element.children.forEach((child) => _url(child));
			} else if (element.type === "Page" && element.isVisible(session) & 1) {
				fragment += `<url><loc>${element.pathname(session)}</loc><lastmod>${element.modified}</lastmod><priority>0.5</priority></url>\n`;
			}
		}
	}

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
		segments.unshift(cursor.localize(session, "slug"));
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
			return "/" + trail.map((entry) => entry.node.localize(session, "slug")).join("/");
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
