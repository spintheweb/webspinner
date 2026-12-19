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
 * @requires ../stwComponents/stwSession.js
 * @requires ../stwComponents/stwFactory.js
 * @requires ./stwElement.js
 * @requires ./stwPortal.js
 * @requires ../stwComponents/stwResponse.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWElement } from "./stwElement.js";
import { STWPortal } from "./stwPortal.js";
import { secureResponse } from "../stwComponents/stwResponse.js";

class STWArea extends STWElement {
	icon = "folder";
	mainpage;
	version;
	inheritContents;
	ref;

	constructor(area) {
		super(area);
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
			ref: this.ref
		};
	}

	update(session, data) {
		if (typeof data.ref === "string") {
			const nextRef = data.ref.trim();
			if (nextRef && this.children.length)
				throw new TypeError("An area with children cannot become a shortcut");
			this.ref = nextRef;
		}
		super.update(session, data);
		this.mainpage = data.mainpage || this.mainpage;
		this.version = data.version || this.version;
		if (data.inheritContents !== undefined)
			this.inheritContents = data.inheritContents !== false && data.inheritContents !== "false";
	}

	serve(req, session, resolved) {
		if (!(this.isVisible(session) & 1) || (resolved?.isVisible && !resolved.isVisible(session)))
			return secureResponse(null, { status: 302, headers: { Location: "/" } });
		if (this.ref) {
			const target = STWPortal.index.get(this.ref);
			if (!(target instanceof STWArea) || target.ref || !(target.isVisible(session) & 1))
				return secureResponse(null, { status: 302, headers: { Location: "/" } });
			const page = STWPortal.index.get(this.mainpage || target.mainpage);
			const pageResolved = resolved?.resolveMainpage?.(session) || resolved;
			return page?.serve(req, session, pageResolved) || new Promise((resolve) => {
				const response = secureResponse(`Area '${this.localize(session, "name")}' main page not found`, { status: 404, statusText: "Not Found" });
				resolve(response);
			});
		}
		const page = STWPortal.index.get(this.mainpage);
		const pageResolved = resolved?.resolveMainpage?.(session) || resolved;
		return page?.serve(req, session, pageResolved) || new Promise((resolve) => {
			const response = secureResponse(`Area '${this.localize(session, "name")}' main page not found`, { status: 404, statusText: "Not Found" });
			resolve(response);
		});
	}
}

registerElement("Area", STWArea);

export {
	STWArea
};
