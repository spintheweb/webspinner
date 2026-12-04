/**
 * @fileoverview Defines the text content element.
 *
 * Executes the text content connector command, applies WBPL placeholders,
 * and serves localized text responses with the configured content type.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwText
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { STWConnectors } from "../stwComponents/stwConnectors.js";
import { WBPL } from "../stwComponents/stwWBPL.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { debugLog } from "../stwComponents/stwConfig.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";

class STWText extends STWContent {
	icon = "align-left";
	async serve(req, session, ref) {
		if (!(this.isVisible(session) & 1) || (ref && !(ref.isVisible(session) & 1))) {
			return new Promise((resolve) => resolve(secureResponse(null, { status: 204 })));
		}
		if (ref) {
			debugLog(
				`${(new Date()).toISOString()}: ${ref.uuid === this.uuid ? " \u25CF" : "\u2502\u2514"} ${this.pathname(session)}  Text@${this.section ? `${this.section}.${this.sequence}` : "embedded"} [${this.uuid}]`
			);
		} else {
			debugLog(
				`${(new Date()).toISOString()}: \u251C\u2500 ${this.pathname(session)}  Text@${this.section ? `${this.section}.${this.sequence}` : "embedded"} [${this.uuid}]`
			);
		}
		const data = {
			method: "PUT",
			pathname: this.pathname(session),
			id: this.uuid,
			section: (ref || this).section,
			sequence: (ref || this).sequence,
			body: await this.render(req, session, await STWConnectors.command(session, this), ref)
		};
		return new Promise((resolve) => resolve(secureResponse(JSON.stringify(data))));
	}

	async render(_request, session, records, ref) {
		const layoutValue = localizedValue(this.layout, session);
		let layoutText = typeof layoutValue === "string" ? layoutValue : layoutValue?.toString?.() ?? "";
		if (!layoutText) {
			if (this.contentType === "application/json") {
				return JSON.stringify(records ?? { rows: [] });
			} else if (this.contentType.startsWith("text/")) {
				return records?.rows?.map((row) => row.value).join("\n") ?? "";
			} else {
				return "";
			}
		} else {
			const effectiveSection = (ref || this).section;
			const isPromotedModal = Boolean(ref) && ["modal", "modeless"].includes(effectiveSection) && effectiveSection !== this.section;
			const heading = isPromotedModal
				? `<h1>${this.localize(session, "name") || "Text"} <i class="fa-light fa-xmark" onclick="this.closest('dialog').close()" style="float:right; cursor:pointer;"></i></h1>`
				: "";
			layoutText = `<article tabindex="0" id="${this.uuid}" data-sequence="${this.sequence}" class="${this.cssClass || "stwText"}">${heading}${layoutText}</article>`;
		}

		if (records?.rows?.length) {
			return records.rows.map((row) => {
				const mergedMap = new Map(session.placeholders);
				for (const [key, value] of Object.entries(row))
					mergedMap.set(`@@${key.toLowerCase()}`, String(value));
				return WBPL(layoutText, mergedMap);
			}).join("");
		}
		return WBPL(layoutText, new Map(session.placeholders));
	}
}

registerElement("Text", STWText);

export {
	STWText
};
