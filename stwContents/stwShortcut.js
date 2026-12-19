/**
 * @fileoverview Defines the shortcut content element.
 *
 * Resolves a referenced content element from the shared index and delegates
 * serving to it when both shortcut and target are visible.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwShortcut
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { debugLog } from "../stwComponents/stwConfig.js";

class STWShortcut extends STWContent {
	icon = "arrow-up-right-from-square";
	ref;

	constructor(content) {
		super(content);
		this.ref = content.ref;
	}

	toLocalizedJSON(session) {
		return { ...super.toLocalizedJSON(session), ref: this.ref };
	}

	update(session, data) {
		super.update(session, data);
		if (typeof data.ref === "string") this.ref = data.ref;
	}

	serve(request, session, override) {
		const ref = STWIndex.get(this.ref);
		if (!(ref instanceof STWContent) || ref instanceof STWShortcut ||
			!(this.isVisible(session) & 1) || !(ref.isVisible(session) & 1))
			return new Promise((resolve) => resolve(secureResponse(null, { status: 204 })));

		const effectiveRef = override?.section
			? {
				uuid: this.uuid,
				section: override.section,
				sequence: this.sequence,
				cssClass: this.cssClass,
				isVisible: (s) => this.isVisible(s)
			}
			: this;
		debugLog(`${(new Date()).toISOString()}: \u251C\u252C ${this.type} (${this.pathname(session)}) @${effectiveRef.section}.${this.sequence} [${this.uuid}]`);
		return ref.serve(request, session, effectiveRef);
	}
}

registerElement("Shortcut", STWShortcut);

export {
	STWShortcut
};
