/**
 * @fileoverview Defines the HTML image-map content element.
 *
 * Renders responsive `<img usemap>` + `<map><area></map>` elements backed by a
 * synchronized SVG highlight overlay from connector records. Supports view-mode
 * WBLL navigation (`a(...)p(...)f(...)`), modal embed loading (`o(...)`), and
 * rich dialog fallbacks, plus interactive SVG shape creation and handle-based
 * editing when `mode="edit"` (defaulting to `view`), `key`, and CUD action
 * buttons (`stwinsert`, `stwupdate`, `stwdelete`) are configured.
 *
 * @author Gemini
 * @version 1.0.0
 * @module stwImagemap
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { parseSettingBoolean } from "../stwComponents/stwWBLL.js";

const VALID_SHAPES = new Set(["rect", "circle", "poly", "default"]);

function escapeAttr(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function escapeRegExp(value) {
	return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodeHtmlEntities(value) {
	return String(value ?? "")
		.replaceAll("&amp;", "&")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&apos;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">");
}

function isSafeImageSrc(src) {
	if (typeof src !== "string") return false;
	const trimmed = src.trim();
	if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
	const colonIndex = trimmed.indexOf(":");
	const slashIndex = trimmed.indexOf("/");
	const queryIndex = trimmed.indexOf("?");
	const hashIndex = trimmed.indexOf("#");
	if (colonIndex !== -1 && (slashIndex === -1 || colonIndex < slashIndex) && (queryIndex === -1 || colonIndex < queryIndex) && (hashIndex === -1 || colonIndex < hashIndex)) {
		const lower = trimmed.toLowerCase();
		if (lower.startsWith("http://") || lower.startsWith("https://")) return true;
		if (lower.startsWith("data:image/")) return true;
		return false;
	}
	return true;
}

function parseNumericList(rawCoords, errorAt) {
	const items = Array.isArray(rawCoords)
		? rawCoords
		: typeof rawCoords === "string"
			? rawCoords.trim() === "" ? [] : rawCoords.split(",").map((part) => part.trim())
			: null;
	if (!items) throw errorAt("coordinates must be numeric");
	const nums = [];
	for (const item of items) {
		if (item === "" || item === null || item === undefined || typeof item === "boolean") {
			throw errorAt("empty or non-numeric coordinate");
		}
		const n = Number(item);
		if (!Number.isFinite(n)) {
			throw errorAt(`non-numeric coordinate "${item}"`);
		}
		nums.push(n);
	}
	return nums;
}

function validateAndNormalizeCoords(shape, rawCoords, errorAt) {
	const nums = parseNumericList(rawCoords, errorAt);
	if (shape === "default") {
		if (nums.length > 0) throw errorAt("default shape takes no coordinates");
		return [];
	}
	if (shape === "rect") {
		if (nums.length !== 4) throw errorAt("rect requires 4 coordinates (x1,y1,x2,y2)");
		const [x1, y1, x2, y2] = nums;
		if (x1 === x2 || y1 === y2) throw errorAt("rect requires non-zero width and height");
		return [
			Math.round(Math.min(x1, x2)),
			Math.round(Math.min(y1, y2)),
			Math.round(Math.max(x1, x2)),
			Math.round(Math.max(y1, y2))
		];
	}
	if (shape === "circle") {
		if (nums.length !== 3) throw errorAt("circle requires 3 coordinates (cx,cy,r)");
		const [cx, cy, r] = nums;
		if (r <= 0) throw errorAt("circle radius must be greater than 0");
		return [Math.round(cx), Math.round(cy), Math.round(r)];
	}
	if (shape === "poly") {
		if (nums.length < 6 || nums.length % 2 !== 0) {
			throw errorAt("poly requires an even number of at least 6 coordinates");
		}
		return nums.map((n) => Math.round(n));
	}
	throw errorAt(`unsupported shape "${shape}"`);
}

function formatAreaDescriptor(shape, coords = []) {
	const normalizedShape = String(shape ?? "").trim().toLowerCase();
	if (!VALID_SHAPES.has(normalizedShape)) {
		throw new Error(`Unsupported imagemap area shape: ${shape}`);
	}
	const errorAt = (reason) => new Error(`Invalid imagemap ${normalizedShape} descriptor: ${reason}`);
	const normalizedCoords = validateAndNormalizeCoords(normalizedShape, coords, errorAt);
	if (normalizedShape === "default") return "default";
	return `${normalizedShape}:${normalizedCoords.join(",")}`;
}

function parseAreaDescriptor(rawValue, rowIndex = 0, fieldName = "area") {
	const errorAt = (reason) => new Error(`Invalid imagemap area descriptor in record ${rowIndex + 1}, field ${fieldName}: ${reason}`);

	let candidate = rawValue;
	if (typeof candidate === "string") {
		const trimmed = candidate.trim();
		if (!trimmed) throw errorAt("expected an area descriptor");
		if (trimmed.startsWith("{")) {
			try {
				candidate = JSON.parse(trimmed);
			} catch {
				throw errorAt("invalid JSON area descriptor");
			}
		}
	}

	if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
		const shape = String(candidate.shape ?? candidate.type ?? "").trim().toLowerCase();
		if (!VALID_SHAPES.has(shape)) throw errorAt(`unsupported shape "${shape}"`);
		const coords = validateAndNormalizeCoords(shape, candidate.coords ?? [], errorAt);
		return {
			shape,
			coords,
			descriptor: shape === "default" ? "default" : `${shape}:${coords.join(",")}`
		};
	}

	if (typeof candidate !== "string") {
		throw errorAt("expected an area descriptor string or object");
	}
	const text = candidate.trim();

	const areaTagMatch = /^<area\b([^>]*)\/?>$/i.exec(text);
	if (areaTagMatch) {
		const attrs = areaTagMatch[1];
		const shapeMatch = /\bshape\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
		const coordsMatch = /\bcoords\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
		const shape = (shapeMatch ? (shapeMatch[1] ?? shapeMatch[2] ?? "") : "rect").trim().toLowerCase() || "rect";
		if (!VALID_SHAPES.has(shape)) throw errorAt(`unsupported shape "${shape}"`);
		const rawCoords = coordsMatch ? (coordsMatch[1] ?? coordsMatch[2] ?? "") : "";
		const coords = validateAndNormalizeCoords(shape, rawCoords, errorAt);
		return {
			shape,
			coords,
			descriptor: shape === "default" ? "default" : `${shape}:${coords.join(",")}`
		};
	}

	if (/^default$/i.test(text)) {
		return { shape: "default", coords: [], descriptor: "default" };
	}

	const compactMatch = /^([a-z]+)\s*:\s*([\s\S]*)$/i.exec(text);
	if (!compactMatch) {
		throw errorAt('expected compact descriptor such as "rect:x1,y1,x2,y2", "circle:cx,cy,r", "poly:x1,y1,..." or "default"');
	}
	const shape = compactMatch[1].toLowerCase();
	if (!VALID_SHAPES.has(shape)) throw errorAt(`unsupported shape "${shape}"`);
	const coords = validateAndNormalizeCoords(shape, compactMatch[2], errorAt);
	return {
		shape,
		coords,
		descriptor: shape === "default" ? "default" : `${shape}:${coords.join(",")}`
	};
}

function extractSingleLink(html) {
	const trimmed = String(html ?? "").trim();
	const match = /^<a\b([^>]*)>([\s\S]*?)<\/a>$/i.exec(trimmed);
	if (!match) return null;
	const attrs = match[1];
	const hrefMatch = /\bhref="([^"]*)"/i.exec(attrs);
	if (!hrefMatch) return null;
	const targetMatch = /\btarget="([^"]*)"/i.exec(attrs);
	const titleMatch = /\btitle="([^"]*)"/i.exec(attrs);
	const label = decodeHtmlEntities(match[2].replace(/<[^>]*>/g, "")).trim();
	return {
		href: decodeHtmlEntities(hrefMatch[1]),
		target: targetMatch ? decodeHtmlEntities(targetMatch[1]) : "",
		title: titleMatch ? decodeHtmlEntities(titleMatch[1]) : "",
		label
	};
}

function extractSingleEmbed(html) {
	const trimmed = String(html ?? "").trim();
	const match = /^<article\b([^>]*)>\s*<\/article>$/i.exec(trimmed);
	if (!match) return null;
	const hrefMatch = /\bhref="([^"]+)"/i.exec(match[1]);
	if (!hrefMatch) return null;
	return decodeHtmlEntities(hrefMatch[1]);
}

function detectActionTokens(html) {
	const source = String(html ?? "");
	const hasTokens = source.includes("data-stw-action-token");
	return {
		insert: hasTokens && source.includes('value="stwinsert"'),
		update: hasTokens && source.includes('value="stwupdate"'),
		delete: hasTokens && source.includes('value="stwdelete"')
	};
}

class STWImagemap extends STWContent {
	icon = "image";

	async render(_request, session, records, placeholders = session.placeholders) {
		const fields = Array.isArray(records?.fields) ? records.fields : [];
		const rows = Array.isArray(records?.rows) ? records.rows : [];
		const layout = this.getLayout(session);

		const probePlaceholders = new Map(placeholders);
		probePlaceholders.set("@@stworigin", this.uuid);
		if (rows.length) {
			for (const name of fields) {
				const value = rows[0][name];
				probePlaceholders.set(`@@${name.toLowerCase()}`, value === 0 ? "0" : String(value ?? ""));
			}
		}
		const probe = await layout.render(fields, probePlaceholders, session, "", this.uuid);
		const settings = probe.settings;

		const src = String(settings.get("src") ?? "").trim();
		if (!src) {
			throw new Error("Imagemap requires an image URL in the src setting");
		}
		if (!isSafeImageSrc(src)) {
			throw new Error(`Unsafe Imagemap image URL in the src setting: ${src}`);
		}
		const alt = String(settings.get("alt") ?? settings.get("caption") ?? "").trim();

		const fieldRaw = settings.get("field");
		const fieldSetting = typeof fieldRaw === "string" ? fieldRaw.trim() : "";
		if (fieldSetting && fieldSetting.toLowerCase().startsWith("stw")) {
			throw new Error(`Imagemap area field cannot use the reserved stw prefix: ${fieldSetting}`);
		}
		const areaFieldName = fieldSetting
			? fields.find((name) => name.toLowerCase() === fieldSetting.toLowerCase()) || ""
			: "";
		if (rows.length) {
			if (!fieldSetting) {
				throw new Error("Imagemap requires an area definition field in the field setting");
			}
			if (!areaFieldName) {
				throw new Error(`Imagemap area field not found: ${fieldSetting}`);
			}
		} else if (fieldSetting && fields.length && !areaFieldName) {
			throw new Error(`Imagemap area field not found: ${fieldSetting}`);
		}
		const effectiveAreaField = areaFieldName || fieldSetting;

		const keyRaw = settings.get("key");
		const keySetting = typeof keyRaw === "string" ? keyRaw.trim() : "";
		const keyFieldName = keySetting
			? (fields.find((name) => name.toLowerCase() === keySetting.toLowerCase()) || keySetting)
			: "";

		const disabled = (settings.has("disabled") && parseSettingBoolean(settings.get("disabled")))
			|| (settings.has("enabled") && !parseSettingBoolean(settings.get("enabled")));
		const rawMode = String(settings.get("mode") ?? "view").trim().toLowerCase();
		if (!["view", "edit"].includes(rawMode)) {
			throw new Error(`Unsupported Imagemap mode: ${rawMode}`);
		}

		let canInsert = false;
		let canUpdate = false;
		let canDelete = false;
		const mergeTokens = (html) => {
			const tokens = detectActionTokens(html);
			if (tokens.insert) canInsert = true;
			if (tokens.update) canUpdate = true;
			if (tokens.delete) canDelete = true;
		};
		mergeTokens(probe.HTML);

		const wrapActionHtml = (html, keyValue = "", areaDescriptor = "") => {
			if (!html || !html.includes("data-stw-action-token")) return html;
			const missingInputs = [];
			if (keyFieldName && !new RegExp(`\\bname=["']?${escapeRegExp(keyFieldName)}["']?`, "i").test(html)) {
				missingInputs.push(`<input type="hidden" name="${escapeAttr(keyFieldName)}" value="${escapeAttr(keyValue)}">`);
			}
			if (effectiveAreaField && !new RegExp(`\\bname=["']?${escapeRegExp(effectiveAreaField)}["']?`, "i").test(html)) {
				missingInputs.push(`<input type="hidden" name="${escapeAttr(effectiveAreaField)}" value="${escapeAttr(areaDescriptor)}">`);
			}
			const hiddenHtml = missingInputs.join("");
			if (!/<form\b/i.test(html)) {
				return `<form id="stwFA${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}">${hiddenHtml}${html}</form>`;
			}
			if (hiddenHtml) {
				return html.replace(/<form\b[^>]*>/i, (openTag) => `${openTag}${hiddenHtml}`);
			}
			return html;
		};

		const areas = [];
		for (const [index, row] of rows.entries()) {
			const parsed = parseAreaDescriptor(row[areaFieldName], index, areaFieldName);
			const rowPlaceholders = new Map(placeholders);
			rowPlaceholders.set("@@stworigin", this.uuid);
			for (const name of fields) {
				const value = row[name];
				rowPlaceholders.set(`@@${name.toLowerCase()}`, value === 0 ? "0" : String(value ?? ""));
			}
			const rendered = await layout.render(fields, rowPlaceholders, session, "", this.uuid);
			const rawHTML = rendered.HTML || "";
			mergeTokens(rawHTML);

			const keyValue = keyFieldName && row[keyFieldName] !== undefined && row[keyFieldName] !== null
				? String(row[keyFieldName])
				: "";
			const wrappedHTML = wrapActionHtml(rawHTML, keyValue, parsed.descriptor);
			const link = extractSingleLink(rawHTML);
			const embedHref = extractSingleEmbed(rawHTML);
			const isPlainText = rawHTML.trim()
				&& !rawHTML.includes("data-stw-action-token")
				&& !/<form\b|<input\b|<button\b|<article\b/i.test(rawHTML);
			const plainText = isPlainText
				? decodeHtmlEntities(rawHTML.replace(/<[^>]*>/g, "")).trim()
				: "";
			const label = link?.label || link?.title || plainText || keyValue || `Area ${index + 1}`;
			const title = link?.title || label;

			areas.push({
				index,
				key: keyValue,
				shape: parsed.shape,
				coords: parsed.coords,
				descriptor: parsed.descriptor,
				label,
				title,
				href: link?.href || "",
				target: link?.target || "",
				embedHref: embedHref || "",
				HTML: wrappedHTML
			});
		}

		const hasCud = canInsert || canUpdate || canDelete;
		const editMode = !disabled && rawMode === "edit" && Boolean(keySetting) && hasCud;
		const editable = {
			insert: editMode && canInsert,
			update: editMode && canUpdate,
			delete: editMode && canDelete
		};

		let insertHTML = "";
		if (editable.insert) {
			const blankPlaceholders = new Map(placeholders);
			blankPlaceholders.set("@@stworigin", this.uuid);
			for (const name of fields) {
				blankPlaceholders.set(`@@${name.toLowerCase()}`, "");
			}
			const renderedInsert = await layout.render(fields, blankPlaceholders, session, "", this.uuid);
			insertHTML = wrapActionHtml(renderedInsert.HTML || "", "", "");
		}

		const mapName = `stwMap${this.uuid}`;
		const areaTags = areas.map((area) => {
			const attrs = [
				`shape="${area.shape}"`
			];
			if (area.shape !== "default") {
				attrs.push(`coords="${area.coords.join(",")}"`);
			}
			attrs.push(`alt="${escapeAttr(area.label)}"`);
			attrs.push(`title="${escapeAttr(area.title)}"`);
			attrs.push(`data-stw-area-index="${area.index}"`);
			if (!editMode) {
				if (area.href) {
					attrs.push(`href="${escapeAttr(area.href)}"`);
					if (area.target) {
						attrs.push(`target="${escapeAttr(area.target)}"`);
						if (area.target === "_blank") attrs.push(`rel="noopener"`);
					}
				} else if (area.embedHref || area.HTML) {
					attrs.push(`href="#"`);
				}
			}
			return `<area ${attrs.join(" ")}>`;
		}).join("");

		const payload = {
			uuid: this.uuid,
			mode: editMode ? "edit" : "view",
			src,
			alt,
			field: effectiveAreaField,
			key: keyFieldName,
			editMode,
			editable,
			insertHTML,
			areas
		};
		const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");

		return `<div id="Imagemap${this.uuid}" class="stwImagemapHost${editMode ? " stwImagemapEditable" : ""}" data-stw-imagemap="${encoded}"${editMode ? ' data-tool="select"' : ""}>
${editMode ? '<div class="stwImagemapToolbar" role="toolbar" aria-label="Image map editor"></div>' : ""}
<div class="stwImagemapStage">
<img class="stwImagemapImg" src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" usemap="#${mapName}" draggable="false">
<svg class="stwImagemapOverlay" aria-hidden="true"></svg>
<map name="${mapName}">${areaTags}</map>
</div>
<dialog class="stwImagemapDialog"><header class="stwImagemapDialogHeader"><strong class="stwImagemapDialogTitle"></strong><button type="button" class="stwImagemapDialogClose" aria-label="Close">&times;</button></header><div class="stwImagemapDialogBody"></div></dialog>
<script name="STWImagemap" onload="fnSTWImagemap(this)">
function fnSTWImagemap(script) {
	const NS = "http://www.w3.org/2000/svg";
	const root = script.parentElement;
	const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(root.dataset.stwImagemap), c => c.charCodeAt(0))));
	const img = root.querySelector("img.stwImagemapImg");
	const svg = root.querySelector("svg.stwImagemapOverlay");
	const map = root.querySelector("map");
	const toolbar = root.querySelector(".stwImagemapToolbar");
	const dialog = root.querySelector("dialog.stwImagemapDialog");
	const dialogTitle = dialog.querySelector(".stwImagemapDialogTitle");
	const dialogBody = dialog.querySelector(".stwImagemapDialogBody");
	const dialogClose = dialog.querySelector(".stwImagemapDialogClose");

	let tool = "select";
	let selectedIndex = -1;
	let draft = null;
	let dragHandle = null;
	let pendingCancel = null;
	let resizeObserver = null;
	let bodyObserver = null;

	const getAreasElements = () => map.querySelectorAll ? [...map.querySelectorAll("area")] : [...(map.children || [])];

	const getNaturalSize = () => ({
		w: Number(img.naturalWidth || img.width || 0),
		h: Number(img.naturalHeight || img.height || 0)
	});

	const getRenderedSize = (natural) => {
		const rect = typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : null;
		return {
			w: Number(img.clientWidth || rect?.width || natural.w || 0),
			h: Number(img.clientHeight || rect?.height || natural.h || 0)
		};
	};

	const svgEl = (tag, attrs = {}) => {
		const el = document.createElementNS(NS, tag);
		for (const [k, v] of Object.entries(attrs)) {
			if (v !== undefined && v !== null && v !== "") el.setAttribute(k, String(v));
		}
		return el;
	};

	const setClasses = (el, className) => {
		if (el.setAttribute) el.setAttribute("class", className);
		el.className = className;
	};

	const formatDescriptor = (shape, coords = []) => {
		if (shape === "default") return "default";
		if (shape === "rect") {
			const x1 = Math.round(Math.min(coords[0], coords[2]));
			const y1 = Math.round(Math.min(coords[1], coords[3]));
			const x2 = Math.round(Math.max(coords[0], coords[2]));
			const y2 = Math.round(Math.max(coords[1], coords[3]));
			return \`rect:\${x1},\${y1},\${x2},\${y2}\`;
		}
		if (shape === "circle") {
			const cx = Math.round(coords[0]);
			const cy = Math.round(coords[1]);
			const r = Math.max(1, Math.round(coords[2]));
			return \`circle:\${cx},\${cy},\${r}\`;
		}
		if (shape === "poly") {
			return \`poly:\${coords.map(n => Math.round(n)).join(",")}\`;
		}
		return "";
	};

	const normalizeAreaCoords = (shape, coords) => {
		if (shape === "rect") {
			return [
				Math.round(Math.min(coords[0], coords[2])),
				Math.round(Math.min(coords[1], coords[3])),
				Math.round(Math.max(coords[0], coords[2])),
				Math.round(Math.max(coords[1], coords[3]))
			];
		}
		if (shape === "circle") {
			return [Math.round(coords[0]), Math.round(coords[1]), Math.max(1, Math.round(coords[2]))];
		}
		if (shape === "poly") {
			return coords.map(n => Math.round(n));
		}
		return [];
	};

	const syncScale = () => {
		const natural = getNaturalSize();
		if (natural.w <= 0 || natural.h <= 0) return;
		svg.setAttribute("viewBox", \`0 0 \${natural.w} \${natural.h}\`);
		const rendered = getRenderedSize(natural);
		const sx = rendered.w > 0 ? rendered.w / natural.w : 1;
		const sy = rendered.h > 0 ? rendered.h / natural.h : 1;
		const sr = (sx + sy) / 2;
		const areaEls = getAreasElements();
		for (let i = 0; i < data.areas.length; i++) {
			const area = data.areas[i];
			const el = areaEls[i];
			if (!el) continue;
			if (area.shape === "default") {
				el.removeAttribute?.("coords");
				continue;
			}
			const c = area.coords || [];
			let scaled = [];
			if (area.shape === "rect" && c.length === 4) {
				scaled = [Math.round(c[0] * sx), Math.round(c[1] * sy), Math.round(c[2] * sx), Math.round(c[3] * sy)];
			} else if (area.shape === "circle" && c.length === 3) {
				scaled = [Math.round(c[0] * sx), Math.round(c[1] * sy), Math.max(1, Math.round(c[2] * sr))];
			} else if (area.shape === "poly" && c.length >= 6) {
				scaled = c.map((val, idx) => Math.round(val * (idx % 2 === 0 ? sx : sy)));
			}
			el.setAttribute("coords", scaled.join(","));
		}
	};

	const clientToImage = (event) => {
		const natural = getNaturalSize();
		if (natural.w <= 0 || natural.h <= 0) return { x: 0, y: 0 };
		const rect = typeof svg.getBoundingClientRect === "function"
			? svg.getBoundingClientRect()
			: (typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : { left: 0, top: 0, width: natural.w, height: natural.h });
		const rw = rect.width || natural.w;
		const rh = rect.height || natural.h;
		return {
			x: Math.max(0, Math.min(natural.w, Math.round(((event.clientX - rect.left) / rw) * natural.w))),
			y: Math.max(0, Math.min(natural.h, Math.round(((event.clientY - rect.top) / rh) * natural.h)))
		};
	};

	const setActiveShape = (index, active) => {
		const shapes = svg.querySelectorAll ? [...svg.querySelectorAll("[data-stw-area-index]")] : (svg.children || []);
		for (const shape of shapes) {
			if (Number(shape.getAttribute("data-stw-area-index")) !== index) continue;
			const base = "stwImagemapShape" + (index === selectedIndex ? " stwImagemapSelected" : "");
			setClasses(shape, active ? base + " stwImagemapActive" : base);
		}
	};

	const openDialog = async (title, html, prefillDescriptor, onCancel) => {
		if (!html) return;
		pendingCancel = typeof onCancel === "function" ? onCancel : null;
		dialogTitle.textContent = title || "Area";
		dialogBody.innerHTML = html;
		if (prefillDescriptor && data.field) {
			let input = null;
			try {
				input = dialogBody.querySelector?.(\`[name="\${CSS.escape(data.field)}"]\`) || null;
			} catch {
				input = null;
			}
			if (!input && dialogBody.querySelectorAll) {
				const targetName = data.field.toLowerCase();
				for (const candidate of dialogBody.querySelectorAll("[name]")) {
					const nameAttr = candidate.name || candidate.getAttribute?.("name") || "";
					if (nameAttr.toLowerCase() === targetName) {
						input = candidate;
						break;
					}
				}
			}
			if (input) input.value = prefillDescriptor;
		}
		dialog.showModal();
		if (typeof _stwSetupContent === "function") {
			try { await _stwSetupContent(dialogBody); } catch (err) { console.error("Failed to initialize imagemap dialog:", err); }
		}
	};

	dialogClose.addEventListener("click", () => dialog.close());
	dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
	dialog.addEventListener("close", () => {
		if (pendingCancel) {
			const fn = pendingCancel;
			pendingCancel = null;
			fn();
		}
	});
	dialogBody.addEventListener("submit", () => {
		pendingCancel = null;
	});

	const shapeElementForArea = (area, natural) => {
		const c = area.coords || [];
		const cls = "stwImagemapShape" + (area.index === selectedIndex ? " stwImagemapSelected" : "");
		if (area.shape === "rect" && c.length === 4) {
			const x = Math.min(c[0], c[2]);
			const y = Math.min(c[1], c[3]);
			return svgEl("rect", {
				x, y, width: Math.abs(c[2] - c[0]), height: Math.abs(c[3] - c[1]),
				class: cls, "data-stw-area-index": area.index
			});
		}
		if (area.shape === "circle" && c.length === 3) {
			return svgEl("circle", {
				cx: c[0], cy: c[1], r: c[2],
				class: cls, "data-stw-area-index": area.index
			});
		}
		if (area.shape === "poly" && c.length >= 6) {
			const pts = [];
			for (let i = 0; i < c.length; i += 2) pts.push(\`\${c[i]},\${c[i + 1]}\`);
			return svgEl("polygon", {
				points: pts.join(" "),
				class: cls, "data-stw-area-index": area.index
			});
		}
		return svgEl("rect", {
			x: 0, y: 0, width: natural.w || 100, height: natural.h || 100,
			class: cls, "data-stw-area-index": area.index
		});
	};

	const renderHandles = (area, natural) => {
		if (!data.editMode || !data.editable?.update || tool !== "select") return;
		const handleR = Math.max(4, Math.min(natural.w || 256, natural.h || 256) * 0.015);
		const addHandle = (x, y, kind, label) => {
			const h = svgEl("circle", {
				cx: x, cy: y, r: handleR,
				class: "stwImagemapHandle",
				"data-stw-handle": kind,
				"aria-label": label
			});
			h.addEventListener("pointerdown", event => {
				if (event.button && event.button !== 0) return;
				event.stopPropagation?.();
				event.preventDefault?.();
				dragHandle = { index: area.index, kind, origCoords: [...area.coords] };
			});
			svg.append(h);
		};
		const c = area.coords || [];
		if (area.shape === "rect" && c.length === 4) {
			addHandle(c[0], c[1], "0", "Top-left corner");
			addHandle(c[2], c[1], "1", "Top-right corner");
			addHandle(c[2], c[3], "2", "Bottom-right corner");
			addHandle(c[0], c[3], "3", "Bottom-left corner");
		} else if (area.shape === "circle" && c.length === 3) {
			addHandle(c[0], c[1], "center", "Move circle");
			addHandle(c[0] + c[2], c[1], "radius", "Resize radius");
		} else if (area.shape === "poly" && c.length >= 6) {
			for (let i = 0; i < c.length; i += 2) {
				addHandle(c[i], c[i + 1], String(i / 2), \`Vertex \${i / 2 + 1}\`);
			}
		}
	};

	const renderDraft = (natural) => {
		if (!draft) return;
		if (draft.shape === "rect") {
			const x = Math.min(draft.x1, draft.x2);
			const y = Math.min(draft.y1, draft.y2);
			svg.append(svgEl("rect", {
				x, y, width: Math.abs(draft.x2 - draft.x1), height: Math.abs(draft.y2 - draft.y1),
				class: "stwImagemapDraft"
			}));
		} else if (draft.shape === "circle") {
			svg.append(svgEl("circle", {
				cx: draft.cx, cy: draft.cy, r: Math.max(1, Math.round(draft.r)),
				class: "stwImagemapDraft"
			}));
		} else if (draft.shape === "poly" && draft.points?.length) {
			const pts = draft.points.map(pt => \`\${pt.x},\${pt.y}\`).join(" ");
			svg.append(svgEl(draft.points.length >= 3 ? "polygon" : "polyline", {
				points: pts,
				class: "stwImagemapDraft"
			}));
			const ptR = Math.max(3, Math.min(natural.w || 256, natural.h || 256) * 0.012);
			for (const pt of draft.points) {
				svg.append(svgEl("circle", { cx: pt.x, cy: pt.y, r: ptR, class: "stwImagemapHandle" }));
			}
		}
	};

	const renderOverlay = () => {
		svg.innerHTML = "";
		const natural = getNaturalSize();
		if (natural.w > 0 && natural.h > 0) {
			svg.setAttribute("viewBox", \`0 0 \${natural.w} \${natural.h}\`);
		}
		for (const area of data.areas) {
			const el = shapeElementForArea(area, natural);
			if (data.editMode) {
				el.addEventListener("click", event => {
					if (tool !== "select") return;
					event.stopPropagation?.();
					selectedIndex = area.index;
					updateToolbar();
					renderOverlay();
				});
				el.addEventListener("dblclick", event => {
					if (tool !== "select") return;
					event.stopPropagation?.();
					selectedIndex = area.index;
					if ((data.editable?.update || data.editable?.delete) && area.HTML) {
						openDialog(area.label, area.HTML);
					}
				});
			}
			svg.append(el);
		}
		if (data.editMode && selectedIndex >= 0 && data.areas[selectedIndex]) {
			renderHandles(data.areas[selectedIndex], natural);
		}
		renderDraft(natural);
	};

	const finishPolygon = () => {
		if (!draft || draft.shape !== "poly" || draft.points.length < 3) return;
		const flat = [];
		for (const pt of draft.points) flat.push(pt.x, pt.y);
		const descriptor = formatDescriptor("poly", flat);
		draft = null;
		updateToolbar();
		renderOverlay();
		if (data.insertHTML) openDialog("New area", data.insertHTML, descriptor);
	};

	const updateToolbar = () => {
		if (!data.editMode || !toolbar) return;
		if (root.setAttribute) root.setAttribute("data-tool", tool);
		toolbar.innerHTML = "";
		const addBtn = (label, title, active, onClick) => {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.textContent = label;
			btn.title = title;
			btn.setAttribute("aria-label", title);
			if (active) setClasses(btn, "stwImagemapToolActive");
			btn.setAttribute("aria-pressed", String(Boolean(active)));
			btn.addEventListener("click", onClick);
			toolbar.append(btn);
		};
		const setTool = (nextTool) => {
			tool = nextTool;
			draft = null;
			dragHandle = null;
			updateToolbar();
			renderOverlay();
		};
		addBtn("Select", "Select or reshape area", tool === "select", () => setTool("select"));
		if (data.editable?.insert) {
			addBtn("Rect", "Draw rectangle area", tool === "rect", () => setTool("rect"));
			addBtn("Circle", "Draw circle area", tool === "circle", () => setTool("circle"));
			addBtn("Poly", "Draw polygon area", tool === "poly", () => setTool("poly"));
		}
		if (tool === "poly" && draft?.points?.length >= 3) {
			addBtn("Finish", "Complete polygon", false, finishPolygon);
		}
		if (draft) {
			addBtn("Cancel", "Cancel drawing", false, () => {
				draft = null;
				updateToolbar();
				renderOverlay();
			});
		}
		const selectedArea = selectedIndex >= 0 ? data.areas[selectedIndex] : null;
		if (selectedArea && (data.editable?.update || data.editable?.delete) && selectedArea.HTML) {
			addBtn("Edit", "Edit selected area", false, () => openDialog(selectedArea.label, selectedArea.HTML));
		}
		const hint = document.createElement("span");
		setClasses(hint, "stwImagemapHint");
		hint.textContent = tool === "rect"
			? "Drag to draw rectangle"
			: tool === "circle"
				? "Drag from center to edge"
				: tool === "poly"
					? "Click vertices; double-click or Enter to finish"
					: data.editable?.update
						? "Click area to select; drag handles to reshape"
						: "Click area to select";
		toolbar.append(hint);
	};

	const bindAreaElements = () => {
		const areaEls = getAreasElements();
		for (const areaEl of areaEls) {
			const idx = Number(areaEl.getAttribute?.("data-stw-area-index") ?? areaEl.dataset?.stwAreaIndex);
			const area = data.areas[idx];
			if (!area) continue;
			areaEl.addEventListener("mouseenter", () => setActiveShape(idx, true));
			areaEl.addEventListener("mouseleave", () => setActiveShape(idx, false));
			areaEl.addEventListener("focus", () => setActiveShape(idx, true));
			areaEl.addEventListener("blur", () => setActiveShape(idx, false));
			areaEl.addEventListener("click", event => {
				if (data.editMode) {
					event?.preventDefault?.();
					selectedIndex = idx;
					updateToolbar();
					renderOverlay();
					return;
				}
				if (area.href) return;
				if (area.embedHref) {
					event?.preventDefault?.();
					if (typeof stwWS !== "undefined" && stwWS && stwWS.readyState === 1) {
						stwWS.send(JSON.stringify({
							method: "PATCH",
							resource: area.embedHref,
							options: { placeholder: "", section: "modal" },
							search: window.location.search
						}));
					}
					return;
				}
				if (area.HTML) {
					event?.preventDefault?.();
					openDialog(area.label, area.HTML);
				}
			});
		}
	};

	const onPointerMove = (event) => {
		if (!data.editMode) return;
		if (dragHandle) {
			const area = data.areas[dragHandle.index];
			if (!area) return;
			const p = clientToImage(event);
			const c = area.coords;
			if (area.shape === "rect" && c.length === 4) {
				if (dragHandle.kind === "0") { c[0] = p.x; c[1] = p.y; }
				else if (dragHandle.kind === "1") { c[2] = p.x; c[1] = p.y; }
				else if (dragHandle.kind === "2") { c[2] = p.x; c[3] = p.y; }
				else if (dragHandle.kind === "3") { c[0] = p.x; c[3] = p.y; }
			} else if (area.shape === "circle" && c.length === 3) {
				if (dragHandle.kind === "center") { c[0] = p.x; c[1] = p.y; }
				else if (dragHandle.kind === "radius") { c[2] = Math.max(1, Math.round(Math.hypot(p.x - c[0], p.y - c[1]))); }
			} else if (area.shape === "poly") {
				const vi = Number(dragHandle.kind) * 2;
				c[vi] = p.x;
				c[vi + 1] = p.y;
			}
			renderOverlay();
			return;
		}
		if (draft && (draft.shape === "rect" || draft.shape === "circle")) {
			const p = clientToImage(event);
			if (draft.shape === "rect") {
				draft.x2 = p.x;
				draft.y2 = p.y;
			} else if (draft.shape === "circle") {
				draft.r = Math.hypot(p.x - draft.cx, p.y - draft.cy);
			}
			renderOverlay();
		}
	};

	const onPointerUp = (event) => {
		if (!data.editMode) return;
		if (dragHandle) {
			const currentDrag = dragHandle;
			dragHandle = null;
			const area = data.areas[currentDrag.index];
			if (!area) return;
			area.coords = normalizeAreaCoords(area.shape, area.coords);
			const nextDesc = formatDescriptor(area.shape, area.coords);
			const changed = nextDesc !== formatDescriptor(area.shape, currentDrag.origCoords);
			area.descriptor = nextDesc;
			syncScale();
			renderOverlay();
			if (changed && data.editable?.update && area.HTML) {
				openDialog(area.label, area.HTML, nextDesc, () => {
					area.coords = currentDrag.origCoords;
					area.descriptor = formatDescriptor(area.shape, currentDrag.origCoords);
					syncScale();
					renderOverlay();
				});
			}
			return;
		}
		if (draft && draft.shape === "rect") {
			const p = event ? clientToImage(event) : { x: draft.x2, y: draft.y2 };
			draft.x2 = p.x;
			draft.y2 = p.y;
			const valid = Math.abs(draft.x2 - draft.x1) >= 2 && Math.abs(draft.y2 - draft.y1) >= 2;
			const descriptor = valid ? formatDescriptor("rect", [draft.x1, draft.y1, draft.x2, draft.y2]) : "";
			draft = null;
			updateToolbar();
			renderOverlay();
			if (valid && data.insertHTML) openDialog("New area", data.insertHTML, descriptor);
		} else if (draft && draft.shape === "circle") {
			const p = event ? clientToImage(event) : null;
			if (p) draft.r = Math.hypot(p.x - draft.cx, p.y - draft.cy);
			const valid = draft.r >= 2;
			const descriptor = valid ? formatDescriptor("circle", [draft.cx, draft.cy, draft.r]) : "";
			draft = null;
			updateToolbar();
			renderOverlay();
			if (valid && data.insertHTML) openDialog("New area", data.insertHTML, descriptor);
		}
	};

	const onKeyDown = (event) => {
		if (!data.editMode) return;
		if (event.key === "Escape") {
			if (draft || dragHandle) {
				draft = null;
				dragHandle = null;
				updateToolbar();
				renderOverlay();
			}
		} else if (tool === "poly" && draft?.points?.length) {
			if (event.key === "Enter" && draft.points.length >= 3) {
				event.preventDefault?.();
				finishPolygon();
			} else if (event.key === "Backspace") {
				event.preventDefault?.();
				draft.points.pop();
				if (!draft.points.length) draft = null;
				updateToolbar();
				renderOverlay();
			}
		}
	};

	if (data.editMode) {
		svg.addEventListener("pointerdown", event => {
			if (event.button && event.button !== 0) return;
			const p = clientToImage(event);
			if (tool === "rect") {
				draft = { shape: "rect", x1: p.x, y1: p.y, x2: p.x, y2: p.y };
				renderOverlay();
			} else if (tool === "circle") {
				draft = { shape: "circle", cx: p.x, cy: p.y, r: 0 };
				renderOverlay();
			} else if (tool === "poly") {
				if (!draft || draft.shape !== "poly") draft = { shape: "poly", points: [] };
				const natural = getNaturalSize();
				const snap = Math.max(8, Math.min(natural.w || 256, natural.h || 256) * 0.03);
				if (draft.points.length >= 3 && Math.hypot(p.x - draft.points[0].x, p.y - draft.points[0].y) <= snap) {
					finishPolygon();
					return;
				}
				const last = draft.points[draft.points.length - 1];
				if (!last || last.x !== p.x || last.y !== p.y) {
					draft.points.push(p);
				}
				updateToolbar();
				renderOverlay();
			} else if (tool === "select") {
				selectedIndex = -1;
				updateToolbar();
				renderOverlay();
			}
		});
		svg.addEventListener("dblclick", () => {
			if (tool === "poly" && draft?.points?.length >= 3) finishPolygon();
		});
		window.addEventListener("pointermove", onPointerMove);
		window.addEventListener("pointerup", onPointerUp);
		window.addEventListener("keydown", onKeyDown);
	}

	img.addEventListener("load", () => {
		syncScale();
		renderOverlay();
	});

	if (typeof ResizeObserver === "function") {
		resizeObserver = new ResizeObserver(() => { syncScale(); });
		resizeObserver.observe(img);
	}

	if (typeof MutationObserver === "function" && document.body) {
		bodyObserver = new MutationObserver(() => {
			if (!root.isConnected) {
				bodyObserver.disconnect();
				resizeObserver?.disconnect();
				if (data.editMode) {
					window.removeEventListener("pointermove", onPointerMove);
					window.removeEventListener("pointerup", onPointerUp);
					window.removeEventListener("keydown", onKeyDown);
				}
			}
		});
		bodyObserver.observe(document.body, { childList: true, subtree: true });
	}

	bindAreaElements();
	updateToolbar();
	syncScale();
	renderOverlay();
}
<\/script>
</div>`;
	}
}

registerElement("Imagemap", STWImagemap);

export {
	STWImagemap,
	parseAreaDescriptor,
	formatAreaDescriptor
};
