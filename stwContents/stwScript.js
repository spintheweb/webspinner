/**
 * Browser script and stylesheet contents.
 *
 * @author Gemini
 * @module stwScript
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";

class STWClientResource extends STWContent {
	resourceType;
	resourceTag;

	serveResource(_request, session) {
		if (!(this.isVisible(session) & 1)) return secureResponse("Forbidden", { status: 403 });
		const body = localizedValue(this.layout, session);
		if (typeof body !== "string") return secureResponse("Resource not found", { status: 404 });
		return secureResponse(body, {
			headers: {
				"Content-Type": this.resourceType,
				"Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff"
			}
		});
	}

	async serve(_request, session, ref) {
		if (!(this.isVisible(session) & 1) || (ref && !(ref.isVisible(session) & 1)))
			return secureResponse(null, { status: 204 });
		const url = encodeURI(this.pathname(session));
		const resource = this.resourceTag === "script"
			? `<script src="${url}"></script>`
			: `<link rel="stylesheet" href="${url}">`;
		return secureResponse(JSON.stringify({
			method: "PUT",
			id: this.uuid,
			section: (ref || this).section,
			sequence: (ref || this).sequence,
			body: `<article id="${this.uuid}" data-sequence="${this.sequence}">${resource}</article>`
		}), { headers: { "Content-Type": "application/json" } });
	}
}

class STWScript extends STWClientResource {
	icon = "code";
	resourceType = "text/javascript; charset=utf-8";
	resourceTag = "script";
}

class STWStyle extends STWClientResource {
	icon = "palette";
	resourceType = "text/css; charset=utf-8";
	resourceTag = "style";
}

registerElement("Script", STWScript);
registerElement("Clientside", STWScript);
registerElement("Style", STWStyle);

export { STWScript, STWStyle };
