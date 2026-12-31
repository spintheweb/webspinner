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
 * @license AGPL-3.0-or-later
 */
import { extname } from "node:path";
import { MIMEType } from "node:util";
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { STWConnectors } from "../stwComponents/stwConnectors.js";
import { WBPL } from "../stwComponents/stwWBPL.js";
import { readSettings } from "../stwComponents/stwWBLL.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { debugLog } from "../stwComponents/stwConfig.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";
import { dialogLabels, escapeAttribute } from "../stwComponents/stwDialogLabels.js";

const TEXT_EXTENSION_MIME = new Map([
	[".csv", "text/csv; charset=utf-8"],
	[".tsv", "text/tab-separated-values; charset=utf-8"],
	[".txt", "text/plain; charset=utf-8"],
	[".xml", "application/xml; charset=utf-8"],
	[".json", "application/json; charset=utf-8"],
	[".md", "text/markdown; charset=utf-8"],
	[".ics", "text/calendar; charset=utf-8"],
	[".yaml", "application/yaml; charset=utf-8"],
	[".yml", "application/yaml; charset=utf-8"],
	[".css", "text/css; charset=utf-8"],
	[".js", "text/javascript; charset=utf-8"],
	[".mjs", "text/javascript; charset=utf-8"],
	[".svg", "image/svg+xml"],
	[".html", "text/html; charset=utf-8"],
	[".htm", "text/html; charset=utf-8"]
]);

const DYNAMIC_DISALLOWED_MIMES = new Set(["text/html", "application/xhtml+xml", "image/svg+xml"]);

function extractLeadingSettings(layoutText) {
	const match = /^\s*\\s\('([^]*?)'\)(?:\r?\n)?/.exec(layoutText);
	if (!match) return { rawSettings: null, body: layoutText };
	return { rawSettings: match[1], body: layoutText.slice(match[0].length) };
}

function normalizeMime(rawMime, isDynamic = false) {
	let parsed;
	try {
		parsed = new MIMEType(String(rawMime).trim());
	} catch (error) {
		throw new TypeError("Invalid text content MIME type", { cause: error });
	}
	if (isDynamic && DYNAMIC_DISALLOWED_MIMES.has(parsed.essence)) {
		throw new TypeError(`Dynamic text MIME type "${parsed.essence}" is not allowed`);
	}
	const isTextLike = parsed.type === "text" ||
		parsed.essence === "application/json" ||
		parsed.essence === "application/xml" ||
		parsed.essence === "application/javascript" ||
		parsed.essence === "application/yaml" ||
		parsed.subtype.endsWith("+xml") ||
		parsed.subtype.endsWith("+json");
	if (isTextLike && !parsed.params.has("charset")) {
		parsed.params.set("charset", "utf-8");
	}
	return { contentType: parsed.toString(), essence: parsed.essence };
}

function buildContentDisposition(dispositionRaw, filenameRaw, fallbackFilename = "") {
	const sanitizeFilename = (raw) => (typeof raw === "string"
		? raw.replace(/[\r\n\0"]/g, "").split(/[/\\]/).pop()?.trim() ?? ""
		: "");
	const safeFilename = sanitizeFilename(filenameRaw);
	const safeFallback = sanitizeFilename(fallbackFilename);
	const safeDisposition = typeof dispositionRaw === "string"
		? dispositionRaw.replace(/[\r\n\0]/g, "").trim()
		: "";
	if (/^(inline|attachment)$/i.test(safeDisposition)) {
		const kind = safeDisposition.toLowerCase();
		const effectiveFilename = safeFilename || (kind === "attachment" ? safeFallback : "");
		return effectiveFilename ? `${kind}; filename="${effectiveFilename}"` : kind;
	}
	if (/^(?:inline|attachment)\s*;/i.test(safeDisposition)) {
		const kind = safeDisposition.slice(0, safeDisposition.indexOf(";")).trim().toLowerCase();
		const filenameMatch = /\bfilename\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]+))/i.exec(safeDisposition);
		const parsedFilename = filenameMatch ? sanitizeFilename(filenameMatch[1] ?? filenameMatch[2] ?? filenameMatch[3] ?? "") : safeFilename;
		const effectiveFilename = parsedFilename || (kind === "attachment" ? safeFallback : "");
		return effectiveFilename ? `${kind}; filename="${effectiveFilename}"` : kind;
	}
	if (safeFilename) {
		return `attachment; filename="${safeFilename}"`;
	}
	return "";
}

function escapeDelimitedCell(value, delimiter) {
	const text = value == null ? "" : String(value);
	if (text.includes(delimiter) || text.includes('"') || text.includes("\r") || text.includes("\n")) {
		return `"${text.replaceAll('"', '""')}"`;
	}
	return text;
}

function formatDelimited(records, delimiter) {
	if (!records?.fields?.length) {
		return records?.rows?.map((row) => row.value ?? "").join("\n") ?? "";
	}
	const lines = [records.fields.map((field) => escapeDelimitedCell(field, delimiter)).join(delimiter)];
	for (const row of records.rows ?? []) {
		lines.push(records.fields.map((field) => escapeDelimitedCell(row?.[field], delimiter)).join(delimiter));
	}
	return lines.join("\r\n");
}

function escapeXml(text) {
	return String(text)
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}

function toXmlTagName(name, fallback = "field") {
	let tag = String(name ?? "").replace(/[^A-Za-z0-9_.-]/g, "_");
	if (!tag) return fallback;
	if (/^[^A-Za-z_]/.test(tag)) tag = `_${tag}`;
	return tag;
}

function serializeXmlElement(tagName, value, indent) {
	const tag = toXmlTagName(tagName);
	if (value == null) return `${indent}<${tag}/>`;
	if (Array.isArray(value)) {
		if (!value.length) return `${indent}<${tag}/>`;
		const children = value.map((item) => serializeXmlElement("item", item, `${indent}\t`)).join("\n");
		return `${indent}<${tag}>\n${children}\n${indent}</${tag}>`;
	}
	if (typeof value === "object" && !(value instanceof Date)) {
		const entries = Object.entries(value);
		if (!entries.length) return `${indent}<${tag}/>`;
		const children = entries.map(([k, v]) => serializeXmlElement(k, v, `${indent}\t`)).join("\n");
		return `${indent}<${tag}>\n${children}\n${indent}</${tag}>`;
	}
	const text = value instanceof Date ? value.toISOString() : String(value);
	return `${indent}<${tag}>${escapeXml(text)}</${tag}>`;
}

function formatXml(records) {
	const rows = records?.rows ?? [];
	const fields = records?.fields ?? [];
	if (rows.length > 0 && fields.length === 1 && fields[0].toLowerCase() === "value" &&
		rows.every((row) => typeof row?.value === "string" && row.value.trim().startsWith("<"))) {
		return rows.map((row) => row.value).join("\n");
	}
	if (!rows.length) {
		return '<?xml version="1.0" encoding="UTF-8"?>\n<rows/>';
	}
	const body = rows.map((row) => {
		const keys = fields.length ? fields : Object.keys(row || {});
		if (!keys.length) return "\t<row/>";
		const cells = keys.map((key) => serializeXmlElement(key, row?.[key], "\t\t")).join("\n");
		return `\t<row>\n${cells}\n\t</row>`;
	}).join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n${body}\n</rows>`;
}

function escapeHtml(text) {
	return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

class STWText extends STWContent {
	icon = "align-left";

	resolveTextMeta(session, resolved) {
		const layoutValue = localizedValue(this.layout, session, this.getLocalizationDefaultLanguage(session));
		const layoutText = typeof layoutValue === "string" ? layoutValue : layoutValue?.toString?.() ?? "";
		const { rawSettings, body } = extractLeadingSettings(layoutText);

		let isDynamicMime = false;
		const settings = new Map();
		if (rawSettings !== null) {
			const rawMap = readSettings(rawSettings);
			for (const [k, v] of rawMap) {
				const lk = k.toLowerCase();
				if ((lk === "mime" || lk === "contenttype" || lk === "content-type") && typeof v === "string" && v.includes("@")) {
					isDynamicMime = true;
				}
			}
			const expanded = WBPL(rawSettings, session.placeholders);
			for (const [k, v] of readSettings(expanded)) {
				settings.set(k.toLowerCase(), v);
			}
		}

		const slug = this.localize(session, "slug") || resolved?.node?.localize?.(session, "slug") || "";
		const explicitMime = settings.get("mime") ?? settings.get("contenttype") ?? settings.get("content-type");
		let mimeInfo;
		if (typeof explicitMime === "string" && explicitMime.trim()) {
			mimeInfo = normalizeMime(explicitMime, isDynamicMime);
		} else {
			const ext = extname(slug).toLowerCase();
			const extMime = TEXT_EXTENSION_MIME.get(ext);
			if (extMime) {
				mimeInfo = normalizeMime(extMime, false);
			} else {
				try {
					const parsed = new MIMEType(this.contentType || "text/html; charset=utf-8");
					mimeInfo = { contentType: parsed.toString(), essence: parsed.essence };
				} catch {
					mimeInfo = { contentType: "text/html; charset=utf-8", essence: "text/html" };
				}
			}
		}

		const contentDisposition = buildContentDisposition(settings.get("disposition"), settings.get("filename"), slug);
		const header = typeof settings.get("header") === "string" ? settings.get("header") : "";
		const footer = typeof settings.get("footer") === "string" ? settings.get("footer") : "";
		const isResource = mimeInfo.essence !== "text/html" || Boolean(contentDisposition);

		return {
			bodyTemplate: body,
			contentType: mimeInfo.contentType,
			essence: mimeInfo.essence,
			contentDisposition,
			header,
			footer,
			isResource
		};
	}

	isResource(session, resolved) {
		try {
			return this.resolveTextMeta(session, resolved).isResource;
		} catch (error) {
			if (error instanceof TypeError) return true;
			throw error;
		}
	}

	renderRawBody(session, records, meta) {
		if (!meta.bodyTemplate) {
			if (meta.essence === "application/json") {
				return JSON.stringify(records ?? { rows: [] });
			}
			if ((meta.essence === "text/csv" || meta.essence === "text/tab-separated-values") && records?.fields?.length) {
				return formatDelimited(records, meta.essence === "text/tab-separated-values" ? "\t" : ",");
			}
			if (meta.essence === "application/xml" || meta.essence === "text/xml" || meta.essence.endsWith("+xml")) {
				return formatXml(records);
			}
			if (meta.essence.startsWith("text/")) {
				return records?.rows?.map((row) => row.value ?? "").join("\n") ?? "";
			}
			return "";
		}
		if (records?.rows?.length) {
			const rowsText = records.rows.map((row) => {
				const mergedMap = new Map(session.placeholders);
				for (const [key, value] of Object.entries(row))
					mergedMap.set(`@@${key.toLowerCase()}`, value == null ? "" : String(value));
				return WBPL(meta.bodyTemplate, mergedMap);
			}).join("");
			return `${meta.header}${rowsText}${meta.footer}`;
		}
		if (this.connector) {
			return `${meta.header}${meta.footer}`;
		}
		return `${meta.header}${WBPL(meta.bodyTemplate, new Map(session.placeholders))}${meta.footer}`;
	}

	async serveResource(_request, session, resolved) {
		if (!(this.isVisible(session) & 1) || (resolved && !resolved.isVisible(session))) {
			return secureResponse("Forbidden", { status: 403 });
		}
		const meta = this.resolveTextMeta(session, resolved);
		const records = await STWConnectors.withContent(this, () => STWConnectors.command(session, this));
		const body = this.renderRawBody(session, records, meta);
		return secureResponse(body, {
			status: 200,
			headers: {
				"Content-Type": meta.contentType,
				"Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff",
				...(meta.contentDisposition ? { "Content-Disposition": meta.contentDisposition } : {})
			}
		});
	}

	async serve(req, session, ref) {
		if (!(this.isVisible(session) & 1) || (ref && !(ref.isVisible(session) & 1))) {
			return secureResponse(null, { status: 204 });
		}
		const effective = ref || this;
		if (ref) {
			debugLog(
				`${(new Date()).toISOString()}: ${ref.uuid === this.uuid ? " \u25CF" : "\u2502\u2514"} ${this.pathname(session)}  Text@${effective.section ? `${effective.section}.${effective.sequence}` : "embedded"} [${this.uuid}]`
			);
		} else {
			debugLog(
				`${(new Date()).toISOString()}: \u251C\u2500 ${this.pathname(session)}  Text@${this.section ? `${this.section}.${this.sequence}` : "embedded"} [${this.uuid}]`
			);
		}
		try {
			const records = await STWConnectors.withContent(this, () => STWConnectors.command(session, this));
			const data = {
				method: "PUT",
				pathname: this.pathname(session),
				id: this.uuid,
				section: effective.section,
				sequence: effective.sequence,
				body: await this.render(req, session, records, ref)
			};
			return secureResponse(JSON.stringify(data));
		} catch (error) {
			return this.errorResponse(error, session, ref);
		}
	}

	async render(_request, session, records, ref) {
		const meta = this.resolveTextMeta(session);
		if (!meta.bodyTemplate) {
			return this.renderRawBody(session, records, meta);
		}
		const effective = ref || this;
		const effectiveSection = effective.section;
		const isPromotedModal = Boolean(ref) && ["modal", "modeless", "message"].includes(effectiveSection) && effectiveSection !== this.section;
		let heading = "";
		if (isPromotedModal) {
			const labels = dialogLabels(session, this);
			const closeLabelAttrs = labels.close ? ` title="${escapeAttribute(labels.close)}" aria-label="${escapeAttribute(labels.close)}"` : "";
			heading = `<h1>${this.localize(session, "name") || "Text"} <i class="fa-light fa-xmark" role="button" tabindex="0"${closeLabelAttrs} onclick="this.closest('dialog').close()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.closest('dialog').close()}" style="float:right; cursor:pointer;"></i></h1>`;
		}
		const pathnameAttr = ` data-stw-pathname="${escapeAttribute(this.pathname(session))}"`;
		if (meta.essence !== "text/html") {
			const raw = this.renderRawBody(session, records, meta);
			return `<article tabindex="0" id="${this.uuid}" data-sequence="${effective.sequence}"${pathnameAttr} class="${effective.cssClass || "stwText"}">${heading}<pre>${escapeHtml(raw)}</pre></article>`;
		}
		const layoutText = `<article tabindex="0" id="${this.uuid}" data-sequence="${effective.sequence}"${pathnameAttr} class="${effective.cssClass || "stwText"}">${heading}${meta.bodyTemplate}</article>`;

		if (records?.rows?.length) {
			return records.rows.map((row) => {
				const mergedMap = new Map(session.placeholders);
				for (const [key, value] of Object.entries(row))
					mergedMap.set(`@@${key.toLowerCase()}`, value == null ? "" : String(value));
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
