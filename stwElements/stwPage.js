/**
 * @fileoverview Defines the Spin the Web page element.
 *
 * Resolves visible page and ancestor-area contents, serves the configured
 * page template, updates template data, and registers the element as `Page`.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwPage
 * @requires ../stwComponents/stwNode.js
 * @requires ../stwComponents/stwFactory.js
 * @requires ../stwComponents/stwConfig.js
 * @requires ../stwComponents/stwResponse.js
 * @requires ./stwElement.js
 * @requires ./stwIndex.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { serveFile } from "../stwComponents/stwNode.js";
import { registerElement } from "../stwComponents/stwFactory.js";
import { debugLog } from "../stwComponents/stwConfig.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { STWElement } from "./stwElement.js";
import { STWIndex } from "./stwIndex.js";

const NON_PAGE_SECTIONS = new Set(["modal", "modeless", "message"]);
const BUNDLE_RESOURCES = new Map([
	["style.css", "styles"],
	["templates.html", "templates"],
	["messages.json", "messages"],
	["script.js", "scripts"]
]);

function numericSequence(sequence) {
	const value = Number(sequence);
	return Number.isFinite(value) ? value : 0;
}

function isContentVisible(content, session) {
	if (!(content.isVisible(session) & 1)) return false;
	if (content.type === "Shortcut") {
		const target = STWIndex.get(content.ref);
		return Boolean(target && target.type !== "Shortcut" && target.isContent && (target.isVisible(session) & 1));
	}
	return true;
}

function selectSectionedContents(element, session) {
	const groups = new Map();
	for (const content of element.children) {
		if (!content.section || NON_PAGE_SECTIONS.has(content.section)) continue;
		const sequence = numericSequence(content.sequence);
		const key = `${content.section}\0${Math.trunc(sequence) || 0}`;
		let group = groups.get(key);
		if (!group) {
			group = [];
			groups.set(key, group);
		}
		group.push({ content, sequence });
	}
	const selected = [];
	for (const group of groups.values()) {
		group.sort((a, b) => a.sequence - b.sequence);
		const firstVisible = group.find((entry) => isContentVisible(entry.content, session));
		if (firstVisible) selected.push(firstVisible.content.uuid);
	}
	return selected;
}

function collectElementChain(page, trail) {
	const chain = [page];
	if (Array.isArray(trail) && trail.length) {
		let stopped = false;
		for (let i = trail.length - 2; i >= 0; i--) {
			const { node, target } = trail[i];
			if (node !== target) {
				chain.push(target);
				if (target.inheritContents === false) { stopped = true; break; }
				chain.push(node);
				if (node.inheritContents === false) { stopped = true; break; }
			} else {
				chain.push(node);
				if (node.inheritContents === false) { stopped = true; break; }
			}
		}
		if (!stopped) {
			for (let ancestor = trail[0].node.parent; ancestor; ancestor = ancestor.parent) {
				chain.push(ancestor);
				if (ancestor.inheritContents === false) break;
			}
		}
	} else {
		for (let ancestor = page.parent; ancestor; ancestor = ancestor.parent) {
			chain.push(ancestor);
			if (ancestor.inheritContents === false) break;
		}
	}
	return chain;
}

class STWPage extends STWElement {
	icon = "file-lines";
	template;
	ref;

	constructor(page) {
		super(page);
		this.ref = typeof page.ref === "string" ? page.ref.trim() : "";
		this.template = page.template || (this.ref ? "" : "index.html");
		if (this.ref && this.children.length)
			throw new TypeError("Shortcut pages cannot contain children");
	}

	toLocalizedJSON(session) {
		return {
			...super.toLocalizedJSON(session),
			template: this.template,
			ref: this.ref
		};
	}

	/**
    * Given a page, determine its visible, sectioned contents and those of its ancestors.
    * Unsectioned contents are loaded only when embedded or explicitly requested.
    * Within each element and section, sibling contents sharing the same integer sequence
    * (including 0) are grouped numerically and only the first RBV-visible content per group
    * is returned.
    * An area with inheritContents=false includes its own direct contents but stops
    * content collection before its parent.
    * 
    * @param session The current session
    * @returns String array of contents ids
    */
	contents(session, recurse = true, trail = null) {
		if (!(this.isVisible(session) & 1)) return [];
		if (Array.isArray(trail) && trail.length) {
			for (const entry of trail) {
				if (entry.node !== entry.target && !(entry.node.isVisible(session) & 1)) return [];
			}
		}
		const contents = selectSectionedContents(this, session);
		if (recurse) {
			if (Array.isArray(trail) && trail.length) {
				const pushSectioned = (element) => contents.push(...selectSectionedContents(element, session));
				let stopped = false;
				for (let i = trail.length - 2; i >= 0; i--) {
					const { node, target } = trail[i];
					if (node !== target) {
						pushSectioned(target);
						if (target.inheritContents === false) { stopped = true; break; }
						pushSectioned(node);
						if (node.inheritContents === false) { stopped = true; break; }
					} else {
						pushSectioned(node);
						if (node.inheritContents === false) { stopped = true; break; }
					}
				}
				if (!stopped) {
					for (let ancestor = trail[0].node.parent; ancestor; ancestor = ancestor.parent) {
						pushSectioned(ancestor);
						if (ancestor.inheritContents === false) break;
					}
				}
			} else {
				climb(this.parent, contents);
			}
		}
		return contents;
		function climb(element, contents2) {
			if (element) {
				contents2.push(...selectSectionedContents(element, session));
				if (element.inheritContents !== false)
					climb(element.parent, contents2);
			}
		}
	}

	/**
	 * Resolves conventional unsectioned bundle resources (`style.css`, `templates.html`,
	 * `messages.json`, `script.js`) along the page's ancestor chain in deterministic
	 * outermost-to-innermost order (Portal -> outer Areas -> inner Areas -> Page),
	 * respecting RBV and `inheritContents=false`.
	 *
	 * @param session The current session
	 * @param trail Optional shortcut resolution trail
	 * @returns Object with `styles`, `templates`, `messages`, `scripts` URL arrays, or null if empty
	 */
	resources(session, trail = null) {
		if (!(this.isVisible(session) & 1)) return null;
		if (Array.isArray(trail) && trail.length) {
			for (const entry of trail) {
				if (entry.node !== entry.target && !(entry.node.isVisible(session) & 1)) return null;
			}
		}
		const buckets = { styles: [], templates: [], messages: [], scripts: [] };
		const seen = new Set();
		const chain = collectElementChain(this, trail).reverse();
		for (const container of chain) {
			for (const child of container.children || []) {
				if (child.section || !child.isContent) continue;
				if (!isContentVisible(child, session)) continue;
				const target = child.type === "Shortcut" ? STWIndex.get(child.ref) : child;
				if (!target || target.type !== "Resource" || seen.has(target.uuid)) continue;
				const slug = String(child.localize(session, "slug") || "").trim().toLowerCase();
				const bucket = BUNDLE_RESOURCES.get(slug);
				if (!bucket) continue;
				seen.add(target.uuid);
				buckets[bucket].push(encodeURI(child.pathname(session)));
			}
		}
		const hasAny = buckets.styles.length || buckets.templates.length || buckets.messages.length || buckets.scripts.length;
		return hasAny ? buckets : null;
	}

	/**
    * Resolve a {@linkcode Response} with the requested page
    * 
    * @param req The server request context
    * @param session The current session
    * @returns - A response for the request
    */
	async serve(req, session, resolved) {
		if (this.ref) {
			const target = STWIndex.get(this.ref);
			if (!(target instanceof STWPage) || target.ref || !(this.isVisible(session) & 1) || !(target.isVisible(session) & 1))
				return secureResponse(null, { status: 302, headers: { Location: "/" } });
			return target.serve(req, session, { ...resolved, shortcutNode: this });
		}
		if (!(this.isVisible(session) & 1) || (resolved?.isVisible && !resolved.isVisible(session)))
			return secureResponse(null, { status: 302, headers: { Location: "/" } });
		const mountedPath = resolved?.pathname ? resolved.pathname(session) : this.pathname(session);
		const template = resolved?.shortcutNode?.template || resolved?.node?.template || this.template || "index.html";
		debugLog(`${(new Date()).toISOString()}: ${this.type} (${mountedPath}) [${this.uuid}]`);
		const response = await serveFile(req, `./public/${template}`);
		if (/^\/stws(?:\/|$)/.test(mountedPath) || /^\/stws(?:\/|$)/.test(this.pathname(session)))
			response.headers.append("Content-Security-Policy", "frame-ancestors 'none'");
		return response;
	}

	update(session, data) {
		let nextRef;
		if (typeof data.ref === "string") {
			nextRef = data.ref.trim();
			if (nextRef && this.children.length)
				throw new TypeError("A page with children cannot become a shortcut");
		}
		super.update(session, data);
		if (nextRef !== undefined) this.ref = nextRef;
		if (typeof data.template === "string")
			this.template = data.template.trim() || (this.ref ? "" : "index.html");
	}
}

registerElement("Page", STWPage);

export {
	STWPage
};
