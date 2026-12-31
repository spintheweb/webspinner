/**
 * Static browser resource and plain-text content (CSS, JS, HTML templates,
 * JSON message catalogs, static prose/HTML) without connector or WBPL expansion.
 *
 * @module stwResource
 * @license AGPL-3.0-or-later
 */
import { extname } from "node:path";
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";

const RESOURCE_EXTENSION_MIME = new Map([
	[".css", "text/css; charset=utf-8"],
	[".js", "text/javascript; charset=utf-8"],
	[".mjs", "text/javascript; charset=utf-8"],
	[".json", "application/json; charset=utf-8"],
	[".html", "text/html; charset=utf-8"],
	[".htm", "text/html; charset=utf-8"],
	[".svg", "image/svg+xml"],
	[".xml", "application/xml; charset=utf-8"],
	[".txt", "text/plain; charset=utf-8"],
	[".md", "text/markdown; charset=utf-8"],
	[".csv", "text/csv; charset=utf-8"],
	[".tsv", "text/tab-separated-values; charset=utf-8"],
	[".yaml", "application/yaml; charset=utf-8"],
	[".yml", "application/yaml; charset=utf-8"],
	[".ics", "text/calendar; charset=utf-8"]
]);

function escapeHtml(text) {
	return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

class STWResource extends STWContent {
	icon = "file-code";

	resolveMime(session, resolved) {
		const slug = this.localize(session, "slug") || resolved?.node?.localize?.(session, "slug") || "";
		const ext = extname(slug).toLowerCase();
		const contentType = RESOURCE_EXTENSION_MIME.get(ext) || this.contentType || "text/html; charset=utf-8";
		return { ext, contentType };
	}

	serveResource(_request, session, resolved) {
		if (!(this.isVisible(session) & 1)) return secureResponse("Forbidden", { status: 403 });
		const body = localizedValue(this.layout, session, this.getLocalizationDefaultLanguage(session));
		if (typeof body !== "string") return secureResponse("Resource not found", { status: 404 });
		const { contentType } = this.resolveMime(session, resolved);
		return secureResponse(body, {
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff"
			}
		});
	}

	async serve(_request, session, ref) {
		if (!(this.isVisible(session) & 1) || (ref && !(ref.isVisible(session) & 1)))
			return secureResponse(null, { status: 204 });
		const { ext, contentType } = this.resolveMime(session);
		const effective = ref || this;
		const url = encodeURI(this.pathname(session));
		let body;
		if (ext === ".js" || ext === ".mjs") {
			body = `<article id="${this.uuid}" data-sequence="${effective.sequence}"><script src="${url}"></script></article>`;
		} else if (ext === ".css") {
			body = `<article id="${this.uuid}" data-sequence="${effective.sequence}"><link rel="stylesheet" href="${url}"></article>`;
		} else {
			const raw = localizedValue(this.layout, session, this.getLocalizationDefaultLanguage(session)) ?? "";
			const inner = contentType.startsWith("text/html") ? raw : `<pre>${escapeHtml(raw)}</pre>`;
			body = `<article tabindex="0" id="${this.uuid}" data-sequence="${effective.sequence}" class="${effective.cssClass || "stwResource"}">${inner}</article>`;
		}
		return secureResponse(JSON.stringify({
			method: "PUT",
			id: this.uuid,
			section: effective.section,
			sequence: effective.sequence,
			body
		}), { headers: { "Content-Type": "application/json" } });
	}
}

registerElement("Resource", STWResource);

export { STWResource };
