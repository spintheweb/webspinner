/**
 * @fileoverview Serves connector results as HTTP API resources.
 *
 * @author Gemini
 * @module stwAPI
 * @license AGPL-3.0-or-later
 */
import { Readable } from "node:stream";
import { MIMEType } from "node:util";
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWConnectors } from "../stwComponents/stwConnectors.js";
import { FS_STREAM_SOURCE, FsConnectorError } from "../stwComponents/stwFsConnector.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { STWContent } from "../stwElements/stwContent.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWShortcut } from "./stwShortcut.js";

const DISALLOWED_INLINE_MIMES = new Set(["text/html", "application/xhtml+xml", "image/svg+xml"]);

function sanitizeDispositionFilename(raw) {
	if (typeof raw !== "string") return "";
	return raw.replace(/[\r\n\0"]/g, "").split(/[/\\]/).pop()?.trim() ?? "";
}

function buildContentDisposition(dispositionRaw, filenameRaw, mimeEssence) {
	const safeFilename = sanitizeDispositionFilename(filenameRaw);
	const rawKind = typeof dispositionRaw === "string" ? dispositionRaw.trim().toLowerCase() : "";
	let kind = rawKind === "inline" || rawKind === "attachment"
		? rawKind
		: (safeFilename ? "attachment" : "");
	if (!kind) return "";
	if (kind === "inline" && DISALLOWED_INLINE_MIMES.has(mimeEssence)) {
		kind = "attachment";
	}
	if (!safeFilename) return kind;
	if (/^[\x20-\x7e]+$/.test(safeFilename)) {
		return `${kind}; filename="${safeFilename}"`;
	}
	const asciiFallback = safeFilename.replace(/[^\x20-\x7e]/g, "_");
	const encoded = encodeURIComponent(safeFilename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	return `${kind}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function parseByteRange(rangeHeader, size) {
	if (typeof rangeHeader !== "string" || !rangeHeader.trim()) return { kind: "none" };
	const trimmed = rangeHeader.trim();
	if (!/^bytes=/i.test(trimmed) || trimmed.includes(",")) return { kind: "none" };
	const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
	if (!match) return { kind: "unsatisfiable" };
	const [, startStr, endStr] = match;
	if (!startStr && !endStr) return { kind: "unsatisfiable" };
	if (size <= 0) return { kind: "unsatisfiable" };
	if (!startStr) {
		const suffix = Number(endStr);
		if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
		return { kind: "range", start: Math.max(0, size - suffix), end: size - 1 };
	}
	const start = Number(startStr);
	if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" };
	if (!endStr) {
		return { kind: "range", start, end: size - 1 };
	}
	const end = Number(endStr);
	if (!Number.isSafeInteger(end) || end < start) return { kind: "unsatisfiable" };
	return { kind: "range", start, end: Math.min(end, size - 1) };
}

class STWAPI extends STWContent {
	icon = "server";

	async serveResource(request, session, ref) {
		if (!(this.isVisible(session) & 1) || (ref && !(ref.isVisible(session) & 1)))
			return secureResponse("Forbidden", { status: 403 });
		if (!this.connector)
			throw new Error("API content requires a connector");

		try {
			const records = await STWConnectors.withContent(this, () => STWConnectors.command(session, this));
			return this.#responseFromRecords(records, request);
		} catch (error) {
			if (error instanceof FsConnectorError) {
				return secureResponse(error.message, {
					status: error.status,
					headers: {
						"Content-Type": "text/plain; charset=utf-8",
						"Cache-Control": "private, no-store"
					}
				});
			}
			throw error;
		}
	}

	async render(_request, _session, records) {
		const first = records?.rows?.length === 1 ? records.rows[0] : null;
		if (first?.encoding === "stream" && typeof first?.[FS_STREAM_SOURCE]?.openStream === "function") {
			const meta = JSON.stringify({
				filename: first.filename ?? "",
				mime: first.mime ?? "",
				size: first.size ?? 0,
				mtime: first.mtime ?? "",
				disposition: first.disposition ?? "attachment"
			}, null, 2);
			return `<pre>${meta.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</pre>`;
		}
		const response = this.#responseFromRecords(records);
		const text = await response.text();
		return text ? `<pre>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</pre>` : "";
	}

	#responseFromRecords({ rows }, request) {
		if (!this.connector)
			throw new Error("API content requires a connector");
		if (!Array.isArray(rows))
			throw new TypeError("API connector must return a recordset");
		if (!rows.length)
			return secureResponse(null, { status: 200 });
		if (rows.length !== 1)
			throw new Error("API connector must return at most one record");

		const record = rows[0];
		if (!record || typeof record !== "object" || Array.isArray(record))
			throw new TypeError("API connector must return a record");
		if (typeof record.mime !== "string" || !record.mime.trim())
			throw new TypeError("API record requires a MIME type");
		let parsedMime;
		try {
			parsedMime = new MIMEType(record.mime);
		} catch (error) {
			throw new TypeError("API record contains an invalid MIME type", { cause: error });
		}
		const mime = parsedMime.toString();

		const encoding = record.encoding === undefined ? "utf8" : record.encoding;
		if (encoding === "stream") {
			const source = record[FS_STREAM_SOURCE];
			if (!source || typeof source.openStream !== "function" || !Number.isInteger(source.size) || source.size < 0) {
				throw new TypeError("Unsupported API content encoding: stream");
			}
			const disposition = buildContentDisposition(record.disposition || "attachment", record.filename, parsedMime.essence);
			const headers = {
				"Content-Type": mime,
				"Cache-Control": "private, no-store",
				"Accept-Ranges": "bytes",
				...(disposition ? { "Content-Disposition": disposition } : {}),
				...(Number.isFinite(source.mtimeMs) ? { "Last-Modified": new Date(source.mtimeMs).toUTCString() } : {})
			};
			const range = parseByteRange(request?.headers?.get("range"), source.size);
			if (range.kind === "unsatisfiable") {
				return secureResponse(null, {
					status: 416,
					headers: {
						"Content-Range": `bytes */${source.size}`,
						"Cache-Control": "private, no-store"
					}
				});
			}
			if (range.kind === "range") {
				const stream = source.openStream({ start: range.start, end: range.end });
				return secureResponse(Readable.toWeb(stream), {
					status: 206,
					headers: {
						...headers,
						"Content-Range": `bytes ${range.start}-${range.end}/${source.size}`,
						"Content-Length": String(range.end - range.start + 1)
					}
				});
			}
			if (source.size === 0) {
				return secureResponse(null, {
					status: 200,
					headers: {
						...headers,
						"Content-Length": "0"
					}
				});
			}
			const stream = source.openStream();
			return secureResponse(Readable.toWeb(stream), {
				status: 200,
				headers: {
					...headers,
					"Content-Length": String(source.size)
				}
			});
		}

		if (typeof record.content !== "string")
			throw new TypeError("API record content must be a string");

		let body;
		if (encoding === "utf8") {
			body = record.content;
		} else if (encoding === "base64") {
			if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.content))
				throw new TypeError("API record contains invalid Base64 content");
			body = Buffer.from(record.content, "base64");
			if (body.toString("base64") !== record.content)
				throw new TypeError("API record contains invalid Base64 content");
		} else {
			throw new TypeError(`Unsupported API content encoding: ${encoding}`);
		}
		const disposition = (record.disposition !== undefined || record.filename !== undefined)
			? buildContentDisposition(record.disposition, record.filename, parsedMime.essence)
			: "";
		return secureResponse(body, {
			status: 200,
			headers: {
				"Content-Type": mime,
				...(disposition ? { "Content-Disposition": disposition } : {})
			}
		});
	}
}

function resolveAPIContent(content) {
	if (content instanceof STWAPI) return content;
	if (content instanceof STWShortcut) {
		const target = STWIndex.get(content.ref);
		if (target instanceof STWAPI) return target;
	}
	return null;
}

registerElement("Api", STWAPI);

export { STWAPI, resolveAPIContent };
