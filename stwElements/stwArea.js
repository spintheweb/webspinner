/**
 * @fileoverview Defines the Spin the Web area element.
 *
 * Stores area metadata, serializes and updates its main page and version,
 * delegates requests to the portal's indexed main page, and registers the
 * element as `Area`.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwArea
 * @requires ../stwComponents/stwFactory.js
 * @requires ./stwElement.js
 * @requires ./stwIndex.js
 * @requires ../stwComponents/stwResponse.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWElement, validateMainpage } from "./stwElement.js";
import { STWIndex } from "./stwIndex.js";
import { secureResponse } from "../stwComponents/stwResponse.js";

class STWArea extends STWElement {
	icon = "folder";
	mainpage;
	version;
	inheritContents;
	ref;
	langs;

	constructor(area) {
		super(area);
		this.langs = Array.isArray(area.langs) && area.langs.length ? area.langs : undefined;
		this.mainpage = area.mainpage;
		this.version = area.version || `v1.0.0 ${(new Date()).toISOString()}`;
		this.inheritContents = area.inheritContents !== false && area.inheritContents !== "false";
		this.ref = typeof area.ref === "string" ? area.ref.trim() : "";
		if (this.ref && this.children.length)
			throw new TypeError("Shortcut areas cannot contain children");
	}

	toLocalizedJSON(session) {
		return {
			...super.toLocalizedJSON(session),
			mainpage: this.mainpage,
			version: this.version,
			inheritContents: this.inheritContents,
			...(this.langs ? { langs: this.langs } : {}),
			ref: this.ref
		};
	}

	update(session, data) {
		let nextRef;
		if (typeof data.ref === "string") {
			nextRef = data.ref.trim();
			if (nextRef && this.children.length)
				throw new TypeError("An area with children cannot become a shortcut");
		}
		const mainpage = validateMainpage(data.mainpage, true);
		super.update(session, data);
		if (nextRef !== undefined) this.ref = nextRef;
		if (mainpage !== undefined) this.mainpage = mainpage;
		this.version = data.version || this.version;
		if (data.inheritContents !== undefined)
			this.inheritContents = data.inheritContents !== false && data.inheritContents !== "false";
	}

	serve(req, session, resolved) {
		if (!(this.isVisible(session) & 1) || (resolved?.isVisible && !resolved.isVisible(session)))
			return secureResponse(null, { status: 302, headers: { Location: "/" } });
		let mainpage = this.mainpage;
		if (this.ref) {
			const target = STWIndex.get(this.ref);
			if (!(target instanceof STWArea) || target.ref || !(target.isVisible(session) & 1))
				return secureResponse(null, { status: 302, headers: { Location: "/" } });
			mainpage ||= target.mainpage;
		}
		const page = STWIndex.get(mainpage);
		if (!page)
			return Promise.resolve(secureResponse(`Area '${this.localize(session, "name")}' main page not found`, { status: 404, statusText: "Not Found" }));
		return page.serve(req, session, resolved?.resolveMainpage?.(session) || resolved);
	}
}

registerElement("Area", STWArea);

export {
	STWArea
};
