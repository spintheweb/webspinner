/**
 * @fileoverview Defines the form content element.
 *
 * Renders connector fields through the WBLL layout system and produces
 * regular or modal HTML forms according to the content section.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwForm
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";

class STWForm extends STWContent {
	icon = "rectangle-list";
	async render(_request, session, records) {
		const layout = this.getLayout(session, "l\\tf\\r".repeat(records.fields.length));
		
		let body = "";
		let hasEmbeddedContent = false;
		let hasFormFields = false;
		const placeholders = new Map(session.placeholders);
		const emptyInsert = !records.rows.length && /(?:\\[rnt]|^|[^A-Za-z0-9_])b\('[^;']*;\s*stwinsert(?:;|'\))/i.test(layout.wbll);
		for (const row of emptyInsert ? [{}] : records.rows) {
			records.fields.forEach((field) => {
				const value = row[field];
				placeholders.set(`@@${field.toLowerCase()}`, value === 0 ? "0" : value || "");
			});
			placeholders.set("@@stworigin", this.uuid);
			const rendered = await layout.render(records.fields, placeholders, session, "", this.uuid, true);
			if (emptyInsert && !rendered.settings.has("key")) continue;
			body += rendered.HTML;
			hasEmbeddedContent ||= rendered.hasEmbeddedContent;
			hasFormFields ||= rendered.formFields > 0;
		}
		if (body === "")
			return "";
		if (hasEmbeddedContent && !hasFormFields)
			return body;
		return `<form${["modal", "message"].includes(this.section) ? ` method="dialog"` : ""}>${body}<input type="hidden" name="stwOrigin" value="${this.uuid}"></form>`;
	}
}

registerElement("Form", STWForm);

export {
	STWForm
};
