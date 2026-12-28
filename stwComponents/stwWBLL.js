/**
 * @fileoverview Generate a runtime rendering function from WBLL code. 
 *
 * Given WBLL code and a content type, generates the body of a function that is then used to render data.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwWBLL
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { WBPL } from "./stwWBPL.js";
import { signAction } from "./stwActionToken.js";
import { newId } from "./stwIds.js";
import { isPrivateOrLoopbackHost } from "./stwNetGuard.js";
import { decodeSlugSegment } from "../stwElements/stwElement.js";

const MAX_EMBED_SIZE = 1024 * 1024;
const EMBED_FETCH_TIMEOUT_MS = 10000;
const MAX_EMBED_REDIRECTS = 5;

function assertSafeEmbedUrl(raw) {
	let parsed;
	try {
		parsed = new URL(String(raw ?? "").trim());
	} catch {
		throw new TypeError(`Invalid embed URL: ${raw}`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new TypeError(`Embed URL must use HTTP or HTTPS: ${parsed.protocol}`);
	}
	if (parsed.username || parsed.password) {
		throw new TypeError("Embed URL must not include credentials");
	}
	if (isPrivateOrLoopbackHost(parsed.hostname)) {
		throw new TypeError(`Blocked private or loopback embed host: ${parsed.hostname}`);
	}
	return parsed.href;
}

async function fetchSafeEmbed(initialUrl) {
	let url = new URL(assertSafeEmbedUrl(initialUrl));
	for (let redirects = 0; redirects <= MAX_EMBED_REDIRECTS; redirects++) {
		assertSafeEmbedUrl(url.href);
		const response = await fetch(url, {
			redirect: "manual",
			signal: AbortSignal.timeout(EMBED_FETCH_TIMEOUT_MS)
		});
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = response.headers?.get?.("location");
			if (!location) throw new Error(`Embed redirect has no location: ${url.href}`);
			await response.body?.cancel?.();
			url = new URL(assertSafeEmbedUrl(new URL(location, url).href));
			continue;
		}
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const contentLength = Number(response.headers?.get?.("content-length") || 0);
		if (Number.isFinite(contentLength) && contentLength > MAX_EMBED_SIZE) {
			await response.body?.cancel?.();
			throw new TypeError(`Embedded response exceeds ${MAX_EMBED_SIZE} byte limit`);
		}
		const text = await response.text();
		if (Buffer.byteLength(text, "utf8") > MAX_EMBED_SIZE) {
			throw new TypeError(`Embedded response exceeds ${MAX_EMBED_SIZE} byte limit`);
		}
		return text;
	}
	throw new Error(`Too many redirects for embed URL: ${initialUrl}`);
}

const WBLL = { a, A, b, c, C, d, D, e, f, h, i, j, k, l, L, m, n, o, O, r, s, S, t, u, v, w, x, y, z, $s, $a, $A, $r, $n, $t, $mc, $formatAttrs: formatAttrs };
const FLAGS = {
	stwnone: 0,
	stwinsert: 1,
	stwupdate: 2,
	stwdelete: 4,
	stwsearch: 8,
	stwfilter: 16,
	stwsubmit: 32,
	stwlogon: 64,
	stwlogoff: 128,
	stwpwdreset: 256,
	stwreset: 512,
	stwsummary: 1024,
	stwnovalue: 25,
	stwcud: 7,
	stwany: -1
};
const SEARCH_FILTER_FLAGS = FLAGS.stwsearch | FLAGS.stwfilter;
const ROW_EDIT_FLAGS = FLAGS.stwupdate | FLAGS.stwdelete;
const BLANK_DEFAULT_FLAGS = SEARCH_FILTER_FLAGS | FLAGS.stwinsert;
const EDITING_FLAGS = BLANK_DEFAULT_FLAGS | ROW_EDIT_FLAGS;
const ROW_ACTION_EXCLUDED_FLAGS = EDITING_FLAGS | FLAGS.stwreset;

const HTML_INPUT_TYPES = new Set([
	"text", "email", "url", "tel", "number", "date", "datetime-local",
	"time", "month", "week", "color", "range", "search", "hidden",
	"password", "file", "checkbox", "radio"
]);

function parseSettingBoolean(value) {
	if (typeof value === "boolean") return value;
	const normalized = String(value ?? "").trim().toLowerCase();
	if (["", "false", "0", "no", "off"].includes(normalized)) return false;
	return true;
}

function isDisabledSetting(settings) {
	if (settings.has("disabled") && parseSettingBoolean(settings.get("disabled")))
		return true;
	if (settings.has("enabled") && !parseSettingBoolean(settings.get("enabled")))
		return true;
	return false;
}

function classifyInputFormat(format) {
	if (!format) return null;
	const trimmed = format.trim();
	if (!trimmed || HTML_INPUT_TYPES.has(trimmed.toLowerCase()))
		return null;
	const numSpec = numberFormatSpec(trimmed);
	if (numSpec) {
		const maxFrac = numSpec.options.maximumFractionDigits;
		return {
			kind: "number",
			type: "number",
			step: maxFrac > 0 ? `0.${"0".repeat(maxFrac - 1)}1` : "1",
			inputmode: maxFrac > 0 ? "decimal" : "numeric"
		};
	}
	const unquoted = trimmed.replace(/"[^"]*"|'[^']*'/g, "");
	const hasDate = /(?:yyyy|yy|MMMM|MMM|MM|dd)/.test(unquoted);
	const hasDay = /(?:dddd|ddd|dd|\bd\b)/.test(unquoted);
	const hasTime = /(?:HH|hh|mm|ss)/.test(unquoted);
	if (hasDate || hasTime) {
		const type = hasDate && hasTime ? "datetime-local"
			: hasDate && !hasDay ? "month"
			: hasDate ? "date"
			: "time";
		return { kind: "date", type };
	}
	return null;
}

function isSearchFilterMode(runtime) {
	return Boolean(runtime.Mode & SEARCH_FILTER_FLAGS);
}

function isEditingContext(runtime) {
	return Boolean(runtime.Mode & EDITING_FLAGS);
}

function isTableContext(runtime) {
	return ["thead", "tbody", "tfoot"].includes(runtime.RenderIn);
}

function isTableViewMode(runtime) {
	return runtime.RenderIn === "tbody" && runtime.Mode === FLAGS.stwnone;
}

function isTableReadOnlyMode(runtime) {
	return isTableViewMode(runtime) || (isTableContext(runtime) && isDisabledSetting(runtime.Settings));
}

function hasTableKey(runtime) {
	const key = runtime.Settings.get("key");
	return typeof key === "string" && key.trim().length > 0;
}

function isEditableField(symbol) {
	if (!(symbol instanceof FormSymbol) || symbol instanceof ButtonSymbol) return false;
	if (symbol instanceof TextAreaSymbol) return true;
	if (symbol instanceof ChoiceSymbol) {
		if (symbol.tagName === "select") return true;
		const type = String(symbol.attrs.get("type") || "").toLowerCase();
		return symbol.tagName === "checkbox" && (type === "checkbox" || type === "radio");
	}
	if (symbol.tagName === "input") {
		const type = String(symbol.attrs.get("type") || "text").toLowerCase();
		return !["hidden", "file", "password"].includes(type);
	}
	return false;
}

function isInsertableField(symbol) {
	if (isEditableField(symbol)) return true;
	return symbol instanceof FormSymbol && !(symbol instanceof ButtonSymbol) && symbol.tagName === "input";
}

function tableEditIcon(label) {
	return `<i class="fa-light fa-square-pen stwTableEditRow" role="button" tabindex="0" aria-label="${label}" title="${label}"></i>`;
}

function tableCancelIcon() {
	return `<i class="fa-light fa-xmark stwTableCancelRow" role="button" tabindex="0" aria-label="Cancel" title="Cancel"></i>`;
}

function escapeAttribute(value) {
	return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

class ChoiceQueryError extends Error {}
class EmbedFetchError extends Error {}
class EditorFormatError extends Error {}

const WBLL_SYMBOLS = new RegExp(
	[
		/(\\r)/,
		/(\\[aAs])(?:\('([^]*?)'\))/,
		/(\\[nt])(?:\('([^]*?)'\))?/,
		/(j)(?:\('((?:\\'|\\(?!')|[^\\])*?)'\))?/,
		/(?:([aAcCefhilLmoOpquwxyz]))(?:\('([^]*?)'\))?/,
		/(?:([bdDnrsStvk]))(?:\('([^]*?)'\))/,
		/\/\/.*$/,
		/\/\*[^]*?\*\//,
		/(<+|>+)/,
		/(?<error>[\S])/
	].map((r2) => r2.source).join("|"),
	"gmu"
);

class STWLayout {
	wbll;
	justSettings;
	renderer;

	// Define rendering function, placeholders are updated at runtime
	constructor(wbll) {
		this.wbll = wbll;
		const code = [];
		let closed = false;
		for (const expression of wbll.matchAll(WBLL_SYMBOLS)) {
			if (expression.groups?.error !== void 0)
				throw new SyntaxError(`Syntax error at ${layoutPosition(wbll, expression.index)}: unexpected ${JSON.stringify(expression.groups.error)}`);
			const pattern = expression.filter((value, i2) => value !== void 0 && i2);
			if (pattern[0]) {
				if (["<", ">"].includes(pattern[0].at(0) ?? "")) {
					const steps = (pattern[0].at(0) === "<" ? -1 : 1) * pattern[0].length;
					const move = `$mc(${steps}, ${expression.index}, runtime)`;
					if (code.length && /^WBLL\.[aAboO]\(/.test(code[code.length - 1]))
						code[code.length - 1] = `${code[code.length - 1]}.${move}`;
					else
						code.push(`WBLL.${move}`);
				} else {
					const argument = pattern[1] == null ? "null" : pattern[0] === "j"
						? JSON.stringify(pattern[1].replace(/\\'(?=\))/g, "'"))
						: JSON.stringify(pattern[1]);
					const fragment = `${pattern[0].replace("\\", "$")}(${argument}, ${expression.index}, runtime)`;
					const canChainAttr = pattern[0] === "\\a"
						? code.length > 0 && !/^WBLL\.(\$s|\$mc|k|j)\(/.test(code[code.length - 1])
						: Boolean(pattern[0].match(/(p|q)/));
					if (canChainAttr || code.length && code[code.length - 1].match(/^WBLL\.[aAb]/) && pattern[0].match(/^[defintvxyzt]/) && !closed) {
						code[code.length - 1] = code[code.length - 1] + `.${fragment}`;
						closed = closed || pattern[0].match(/^[defintvxyzt]/) !== null;
					} else {
						code.push("WBLL." + fragment);
						closed = false;
					}
				}
			}
		}
		for (let i2 = 0; i2 < code.length; ++i2) {
			if (code[i2].startsWith("WBLL.$n(") && code[i2 + 1]?.startsWith("WBLL.$A(")) {
				code[i2 + 1] = code[i2 + 1].replace(/^WBLL\.\$A\(/, "WBLL.$n(");
				code[i2] = "";
			} else
				code[i2] = code[i2].match(/^WBLL\.(\$s|\$mc|k|j)/) ? `${code[i2]};` : `await ${code[i2]}.$();`;
		}

		this.justSettings = !code.some((line) => line.startsWith("await "));
		code.push(`runtime.HTML += [...runtime.Wrappers].reverse().map(el => \`</\${el}>\`).join("");`);
		code.push(`if (["thead", "tbody", "tfoot"].includes(runtime.TableSection) && !runtime.HasSpanRow) runtime.HTML = \`<tr\${runtime.TableSection === "tbody" ? WBLL.$formatAttrs(runtime.RowAttrs) : ""}>\${runtime.HTML}</tr>\`;`);
		code.push(`else if (runtime.RenderIn === "li") runtime.HTML = \`<li\${WBLL.$formatAttrs(runtime.RowAttrs)}>\${runtime.HTML}</li>\`;`);
		code.push(`runtime.Wrappers = [];`);

		const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
		this.renderer = new AsyncFunction("WBLL", "WBPL", "runtime", code.join("").replaceAll(/(\n|\r|\t)/g, ""));
	}

	async render(fields, placeholders, session = { placeholders: new Map([["@@stwlanguage", "en"], ...placeholders]), baseurl: "", tz: "UTC" }, renderIn = "", contentId = "", keyedForm = false, allowBulkEdit = true) {
		const runtime = {
			Session: session,
			Fields: fields,
			FormFields: 0,
			Flags: FLAGS.stwnone,
			Placeholders: placeholders,
			HTML: "",
			RenderIn: renderIn,
			TableSection: renderIn,
			Wrappers: [],
			FldIndex: 0,
			Settings: new Map(),
			ChartAxes: [],
			Scripts: [],
			Actions: "", // Filtering, CRUD, Summary
			ContentId: contentId,
			KeyedForm: keyedForm,
			AllowBulkEdit: allowBulkEdit,
			Uploads: [],
			Cols: 0,
			Index: 0,
			Downgrade: false, // From table to form
			Mode: FLAGS.stwnone,
			HasRowActions: false,
			HasKeyInput: false,
			HasEmbeddedContent: false,
			RowAttrs: new Map(),
			HasSpanRow: false
		};
		try {
			await this.renderer(WBLL, WBPL, runtime);

			// Tables are rendered particularly
			const isDisabled = isDisabledSetting(runtime.Settings);
			const hasKey = hasTableKey(runtime);
			const hasInsert = !isDisabled && hasKey && Boolean(runtime.Flags & FLAGS.stwinsert);
			const hasRowEdit = !isDisabled && hasKey && Boolean(runtime.Flags & ROW_EDIT_FLAGS);
			const hasBulkEdit = runtime.AllowBulkEdit && !isDisabled && hasKey && !(runtime.Flags & FLAGS.stwcud);
			const keyColumn = hasInsert || hasRowEdit;
			const headerCols = runtime.Cols;
			const tableCols = Math.max(headerCols, 1) + (keyColumn ? 1 : 0) + (runtime.HasRowActions ? 1 : 0);
			let insertRow = "";
			if (renderIn === "thead" && keyColumn) {
				runtime.HTML = runtime.HTML.replace(/<tr(?=[\s>])[^>]*>/, "$&<th></th>");
			}
			if (renderIn === "thead" && !isDisabled && (runtime.Flags & SEARCH_FILTER_FLAGS)) {
				const precedingHTML = runtime.HTML;
				const hasActionColumn = runtime.HasRowActions;
				runtime.RenderIn = "tbody";
				runtime.FormFields = 0;
				runtime.FldIndex = 0;
				runtime.Cols = 0;
				runtime.Actions = "";
				runtime.HTML = "";
				runtime.RowAttrs = new Map();
				runtime.HasSpanRow = false;
				runtime.Mode = runtime.Flags & SEARCH_FILTER_FLAGS;
				await this.renderer(WBLL, WBPL, runtime);
				const searchCols = Math.max(runtime.Cols, 1) + (keyColumn ? 1 : 0) + (hasActionColumn ? 1 : 0);
				let searchFieldsRow = keyColumn
					? runtime.HTML.replace(/<tr(?=[\s>])[^>]*>/, "$&<td></td>")
					: runtime.HTML;
				if (hasActionColumn)
					searchFieldsRow = searchFieldsRow.replace("</tr>", "<td></td></tr>");
				runtime.HTML = `${precedingHTML}${searchFieldsRow}<tr><td colspan="${searchCols}">${runtime.Actions}</td></tr>`;
			}
			if (renderIn === "thead" && hasBulkEdit) {
				const hasActionColumn = runtime.HasRowActions;
				const totalCols = Math.max(runtime.Cols, 1) + (hasActionColumn ? 1 : 0);
				runtime.RenderIn = "thead";
				runtime.Mode = FLAGS.stwupdate;
				runtime.Actions = "";
				new ButtonSymbol(";stwupdate", void 0, runtime).toString();
				if (runtime.Actions) {
					runtime.HTML += `<tr data-stw-bulk-actions><td colspan="${totalCols}">${runtime.Actions}</td></tr>`;
				}
			}
			if (renderIn === "thead" && hasInsert) {
				const precedingHTML = runtime.HTML;
				const hasActionColumn = runtime.HasRowActions;
				runtime.RenderIn = "tbody";
				runtime.FormFields = 0;
				runtime.FldIndex = 0;
				runtime.Cols = 0;
				runtime.Actions = "";
				runtime.HTML = "";
				runtime.RowAttrs = new Map();
				runtime.HasSpanRow = false;
				runtime.Mode = FLAGS.stwinsert;
				await this.renderer(WBLL, WBPL, runtime);
				const totalCols = Math.max(runtime.Cols, 1) + 1 + (hasActionColumn ? 1 : 0);
				let editRow = runtime.HTML.replace(/<tr(?=[\s>])[^>]*>/, `<tr data-stw-editing-row><td>${tableCancelIcon()}</td>`);
				if (hasActionColumn)
					editRow = editRow.replace("</tr>", "<td></td></tr>");
				const actionsRow = `<tr data-stw-editing-actions><td colspan="${totalCols}">${runtime.Actions}</td></tr>`;
				insertRow = `<tr data-stw-insert-row><td>${tableEditIcon("Insert")}<template class="stwTableEditTemplate">${editRow}${actionsRow}</template></td><td colspan="${totalCols - 1}">&hellip;</td></tr>`;
				runtime.HTML = precedingHTML;
			}
			if (renderIn === "tbody" && hasRowEdit) {
				const viewHTML = runtime.HTML;
				const viewActions = runtime.Actions;
				const hasActionColumn = runtime.HasRowActions;
				runtime.RenderIn = "tbody";
				runtime.FormFields = 0;
				runtime.FldIndex = 0;
				runtime.Cols = 0;
				runtime.Actions = "";
				runtime.HTML = "";
				runtime.RowAttrs = new Map();
				runtime.HasSpanRow = false;
				runtime.HasKeyInput = false;
				runtime.Mode = runtime.Flags & ROW_EDIT_FLAGS;
				await this.renderer(WBLL, WBPL, runtime);
				const totalCols = Math.max(runtime.Cols, 1) + 1 + (hasActionColumn ? 1 : 0);
				const keyName = runtime.Settings.get("key").trim();
				const keyValue = placeholders.get(`@@${keyName.toLowerCase()}`) ?? "";
				const hiddenKey = runtime.HasKeyInput
					? ""
					: `<input type="hidden" name="${escapeAttribute(keyName)}" value="${escapeAttribute(keyValue)}"${runtime.ContentId ? ` form="stwFE${escapeAttribute(runtime.ContentId)}"` : ""}>`;
				let editRow = runtime.HTML.replace(/<tr(?=[\s>])[^>]*>/, `<tr data-stw-editing-row><td>${tableCancelIcon()}${hiddenKey}</td>`);
				if (hasActionColumn)
					editRow = editRow.replace("</tr>", "<td></td></tr>");
				const actionsRow = `<tr data-stw-editing-actions><td colspan="${totalCols}">${runtime.Actions}</td></tr>`;
				runtime.HTML = viewHTML.replace(/<tr(?=[\s>])[^>]*>/, `$&<td>${tableEditIcon("Edit")}<template class="stwTableEditTemplate">${editRow}${actionsRow}</template></td>`);
				runtime.Actions = viewActions;
			} else if (renderIn === "tbody" && hasBulkEdit) {
				const viewActions = runtime.Actions;
				runtime.RenderIn = "tbody";
				runtime.FormFields = 0;
				runtime.FldIndex = 0;
				runtime.Cols = 0;
				runtime.Actions = "";
				runtime.HTML = "";
				runtime.RowAttrs = new Map();
				runtime.HasSpanRow = false;
				runtime.HasKeyInput = false;
				runtime.Mode = FLAGS.stwupdate;
				await this.renderer(WBLL, WBPL, runtime);
				const keyName = runtime.Settings.get("key").trim();
				const keyValue = placeholders.get(`@@${keyName.toLowerCase()}`) ?? "";
				const hiddenKey = runtime.HasKeyInput
					? ""
					: `<input type="hidden" name="${escapeAttribute(keyName)}" value="${escapeAttribute(keyValue)}"${runtime.ContentId ? ` form="stwFE${escapeAttribute(runtime.ContentId)}"` : ""}>`;
				runtime.HTML = runtime.HTML.replace(/<tr(?=[\s>])([^>]*)>/, "<tr data-stw-bulk-row$1>");
				if (hiddenKey) {
					runtime.HTML = runtime.HTML.replace(/<td(?=[\s>])[^>]*>/, `$&${hiddenKey}`);
				}
				runtime.Actions = viewActions;
			} else if (renderIn === "tbody" && keyColumn) {
				runtime.HTML = runtime.HTML.replace(/<tr(?=[\s>])[^>]*>/, "$&<td></td>");
			}
			if (renderIn === "tbody" && runtime.HasRowActions && runtime.Actions) {
				const actionCell = `<td>${runtime.Actions}</td>`;
				runtime.HTML = runtime.HTML.replace("</tr>", `${actionCell}</tr>`);
			}
			if (renderIn === "tfoot") {
				if (!(runtime.Flags & FLAGS.stwsummary))
					return { settings: runtime.Settings, HTML: "" };
				if (keyColumn)
					runtime.HTML = runtime.HTML.replace(/<tr(?=[\s>])[^>]*>/, "$&<td></td>");
				if (runtime.HasRowActions)
					runtime.HTML = runtime.HTML.replace("</tr>", "<td></td></tr>");
			}

			const scripts = runtime.Scripts.join("");
			return {
				settings: runtime.Settings,
				HTML: bindUploadDefinitions(runtime.HTML + scripts, runtime.Uploads, session.sessionId),
				insertRow: bindUploadDefinitions(insertRow, runtime.Uploads, session.sessionId),
				cols: tableCols,
				scripts,
				chartAxes: runtime.ChartAxes,
				hasEmbeddedContent: runtime.HasEmbeddedContent,
				formFields: runtime.FormFields
			};
		} catch (error) {
			if (error instanceof ChoiceQueryError || error instanceof EmbedFetchError || error instanceof EditorFormatError) throw error;
			throw new Error(`Layout error at ${layoutPosition(this.wbll, runtime.Index)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
}

function layoutPosition(wbll, index) {
	const lines = wbll.slice(0, index).split("\n");
	return `line ${lines.length}, column ${lines.at(-1).length + 1}`;
}

//#region Symbols classes
class RootSymbol {
	runtime;
	text = "";
	tagName = "";
	args = [];
	attrs = new Map();

	constructor(attrs = "", tagName = "", runtime) {
		this.runtime = runtime;
		this.tagName = tagName;
		if (attrs)
			for (const [key, value] of parseHtmlAttrs(attrs))
				this.attrs.set(key, value);
	}

	$a(attrs, index, runtime) {
		runtime.Index = index;
		attrs = WBPL(attrs ?? "", runtime.Placeholders);
		for (const [key, value] of parseHtmlAttrs(attrs))
			mergeAttr(this.attrs, key, value);
		return this;
	}

	$mc(steps, index, runtime) {
		$mc(steps, index, runtime);
		return this;
	}

	toString() {
		if (!this.tagName) return "";
		return `<${this.tagName}${formatAttrs(this.attrs)}>`;
	}
	
	$() {
		if (this.runtime.Downgrade && ["thead", "tfoot"].includes(this.runtime.TableSection))
			return;
		if (!["thead", "tbody", "tfoot"].includes(this.runtime.RenderIn))
			this.runtime.HTML += this.toString();
		else if (this.runtime.RenderIn === "thead" || this.runtime.RenderIn === "tfoot") {
			if (this instanceof LabelSymbol)
				this.runtime.HTML += this.toString();
		} else {
			if (isSearchFilterMode(this.runtime)) {
				if (this instanceof LabelSymbol || this instanceof ButtonSymbol || isEditableField(this))
					this.runtime.HTML += this.toString();
			} else if (this.runtime.Mode & FLAGS.stwinsert) {
				if (this instanceof LabelSymbol || this instanceof ButtonSymbol || isInsertableField(this))
					this.runtime.HTML += this.toString();
			} else {
				this.runtime.HTML += this.toString();
			}
		}
	}
}
class BaseSymbol extends RootSymbol {
	constructor(args, tagName = "", runtime) {
		super(void 0, tagName, runtime);
		let c2 = "";
		let quoted = false;
		let param = "";
		for (c2 of args ?? "") {
			if (c2 === '"') quoted = !quoted;
			else if (c2 === ";" && !quoted) this.args.push(param), param = "";
			else param += c2;
		}
		this.args.push(param.trim());
	}

	$a(attrs, index, runtime) {
		if (!this.tagName)
			this.tagName = "span";
		super.$a(attrs, index, runtime);
		if (this instanceof FormSymbol && this.attrs.get("type") === "file") {
			const upload = runtime.Uploads?.find((entry) => entry.name === this.attrs.get("name"));
			if (upload) upload.multiple = this.attrs.has("multiple");
		}
		return this;
	}

	toString() {
		if (!this.tagName) return this.text;
		const htmlAttrs = [...this.attrs.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value)}"`).join("");
		switch (this.tagName) {
			case "input":
			case "img":
				return `<${this.tagName}${htmlAttrs}>`;
			case "label":
				return `<${this.tagName}${htmlAttrs}>${this.text}`;
			default:
				return `<${this.tagName}${htmlAttrs}>${this.text}</${this.tagName}>`;
		}
	}
}
class TextSymbol extends BaseSymbol {
	constructor(args, tagName = "", runtime) {
		super(args, tagName, runtime);
		this.text = args || Field(runtime);
	}
}
class FieldTextSymbol extends TextSymbol {
	$a(attrs, index, runtime) {
		return RootSymbol.prototype.$a.call(this, attrs, index, runtime);
	}
	toString() {
		if (!isTableContext(this.runtime) && this.runtime.Wrappers.at(-1) === "label") {
			const attrs = new Map(this.attrs);
			if (!attrs.has("id"))
				attrs.set("id", `stwE${this.runtime.FormFields++}`);
			return renderOutputElement(attrs, this.text);
		}
		if (this.attrs.size && !this.tagName)
			return `<span${formatAttrs(this.attrs)}>${this.text}</span>`;
		return super.toString();
	}
}
function resolveElementDestination(raw, runtime) {
	if (typeof raw !== "string") return raw;
	const trimmed = raw.trim();
	const session = runtime?.Session;
	const portal = session?.portal;
	if (!portal) return raw;
	const uuidMatch = trimmed.match(/^([xwapc][0-9a-zA-Z]{21,22})([?#][\s\S]*)?$/i);
	if (uuidMatch) {
		const [, uuid, suffix = ""] = uuidMatch;
		const resolved = portal.resolve?.(session, uuid);
		if (!resolved) {
			const found = portal.find?.(session, uuid);
			return found ? `${found.pathname(session)}${suffix}` : raw;
		}
		const pathname = resolved.node !== resolved.target
			? resolved.pathname(session)
			: (portal.pathnameFor?.(session, resolved.target, session.mountTrail) ?? resolved.pathname(session));
		return pathname ? `${pathname}${suffix}` : raw;
	}
	const pathMatch = trimmed.match(/^(\/[^?#]*)([?#][\s\S]*)?$/);
	if (!pathMatch || pathMatch[1] === "/") return raw;
	const [, rawPath, suffix = ""] = pathMatch;
	const resolved = portal.resolve?.(session, rawPath);
	if (!resolved) return raw;
	const viaShortcut = Array.isArray(resolved.trail) && resolved.trail.some((entry) => entry.node !== entry.target);
	const pathname = viaShortcut
		? resolved.pathname(session)
		: (portal.pathnameFor?.(session, resolved.target, session.mountTrail) ?? resolved.pathname(session));
	return pathname ? `${pathname}${suffix}` : raw;
}
class AnchorSymbol extends BaseSymbol {
	url;
	relativeUrl;
	pendingTextSymbol = null;
	constructor(url, tagName = "a", runtime) {
		super(url, tagName, runtime);
		url = resolveElementDestination(url || Field(runtime), runtime);
		this.relativeUrl = !/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(url);
		this.url = new URL(url, "https://stw.invalid");
		this.text = url;
		this.attrs.set("href", this.urlValue());
	}
	p(args, index, runtime) {
		if (args === ".")
			return this.q(args, index, runtime);
		runtime.Index = index;
		args = WBPL(args, runtime.Placeholders) || Field(runtime, ";");
		const search = `${args};`.split(";");
		this.url.searchParams.set(search[0] ?? "", search[1] ?? "");
		this.attrs.set("href", this.urlValue());
		return this;
	}
	q(args, index, runtime) {
		runtime.Index = index;
		if (args === ".")
			args = String(runtime.Placeholders.get("@@query_string"));
		else
			args = WBPL(args, runtime.Placeholders);
		try {
			const qs = (args || Field(runtime) || "").trim().replace(/^\?/, "");
			const params = new URLSearchParams(qs);
			for (const [k2, v2] of params.entries())
				this.url.searchParams.set(k2, v2);
			this.attrs.set("href", this.urlValue());
		} catch {
		}
		return this;
	}
	urlValue() {
		return this.relativeUrl ? `${this.url.pathname}${this.url.search}${this.url.hash}` : this.url.toString();
	}
	t(args, index, runtime) {
		const symbol = WBLL.t(args, index, runtime);
		this.text = symbol.text;
		return this;
	}
	v(args, index, runtime) {
		const symbol = WBLL.v(args, index, runtime);
		this.text = symbol.text;
		return this;
	}
	f(args, index, runtime) {
		const symbol = WBLL.f(args, index, runtime);
		this.text = symbol.text;
		return this;
	}
	e(args, index, runtime) {
		if (isEditingContext(runtime) && !isDisabledSetting(runtime.Settings))
			return WBLL.e(args, index, runtime);
		const parsed = new BaseSymbol(WBPL(args ?? "", runtime.Placeholders), "", runtime);
		const format = parsed.args[0] && classifyInputFormat(parsed.args[0]) ? parsed.args[0] : void 0;
		const symbol = WBLL.f(format, index, runtime);
		this.text = symbol.text;
		return this;
	}
	i(args, index, runtime) {
		const symbol = WBLL.i(args, index, runtime);
		if (symbol instanceof ConnectorChoiceSymbol) {
			this.pendingTextSymbol = symbol;
			return this;
		}
		this.text = BaseSymbol.prototype.toString.call(symbol);
		return this;
	}
	n(args, index, runtime) {
		const symbol = WBLL.n(args, index, runtime);
		symbol.inlineText = true;
		if (symbol instanceof ConnectorChoiceSymbol) {
			this.pendingTextSymbol = symbol;
			return this;
		}
		this.text = symbol.text;
		return this;
	}
	x(args, index, runtime) {
		const symbol = WBLL.x(args, index, runtime);
		this.text = symbol.text;
		return this;
	}
	y(args, index, runtime) {
		const symbol = WBLL.y(args, index, runtime);
		this.text = symbol.text;
		return this;
	}
	z(args, index, runtime) {
		const symbol = WBLL.z(args, index, runtime);
		this.text = symbol.text;
		return this;
	}
	async $() {
		if (this.pendingTextSymbol) {
			await this.pendingTextSymbol.loadOptions();
			this.text = this.pendingTextSymbol.toString();
			this.pendingTextSymbol = null;
		}
		return super.$();
	}
}
class LabelSymbol extends BaseSymbol {
	mode;
	constructor(args, runtime, wrapping = false) {
		const mode = runtime.RenderIn === "thead" ? "header"
			: runtime.RenderIn === "tfoot" ? "footer"
			: runtime.RenderIn === "tbody" ? "cell"
			: "form";
		const tagName = mode === "header" ? "th" : (mode === "cell" || mode === "footer") ? "td" : "label";
		super(args, tagName, runtime);
		this.mode = mode;
		this.runtime.Flags |= this.args[2] ? FLAGS.stwsummary : 0;
		if (mode === "header" || mode === "footer")
			this.runtime.Cols++;
		if (mode === "cell") {
			this.runtime.Cols++;
			runtime.Wrappers.push("td");
			return;
		}
		if (mode === "footer") {
			this.text = this.args[2] || "";
			return;
		}
		this.text = this.args[0] || (args == null ? runtime.Fields[runtime.FldIndex] ?? "" : "");
		if (runtime.RenderIn === "thead" && this.args[1] != null) {
			const orderBy = this.args[1] || runtime.Fields[runtime.FldIndex] || "";
			const active = String(runtime.Placeholders?.get("@stworderby") || "").trim();
			const match = /^(.*?)\s+(asc|desc)$/i.exec(active);
			const activeDir = orderBy && match && match[1].trim().toLowerCase() === String(orderBy).trim().toLowerCase()
				? match[2].toLowerCase()
				: "";
			this.text += `<span class="stwOrderBy" data-orderby="${escapeAttribute(orderBy)}"><i class="fa-light fa-fw fa-angle-up${activeDir === "asc" ? " stwOrdered" : ""}"></i><i class="fa-light fa-fw fa-angle-down${activeDir === "desc" ? " stwOrdered" : ""}"></i></span>`;
		}
		if (mode === "form") {
			runtime.Wrappers.push("label");
			if (!wrapping)
				this.attrs.set("for", `stwE${runtime.FormFields}`);
		}
	}

	toString() {
		return this.mode === "cell" ? RootSymbol.prototype.toString.call(this) : super.toString();
	}
}
class FormSymbol extends BaseSymbol {
	inputFormat = "";
	inputFormatKind = "";
	datalistOptions = null;

	constructor(args, tagName = "input", runtime, resolveArgs = false) {
		super(args, tagName, runtime);

		if (resolveArgs) 
			this.args = this.args.map((arg) => WBPL(arg, runtime.Placeholders));
		if (!this.attrs.has("type") && this.args[0])
			this.attrs.set("type", this.args[0]);
		if (!this.attrs.has("id"))
			this.attrs.set("id", `stwE${runtime.FormFields}`);
		if (!this.attrs.has("name"))
			this.attrs.set("name", this.args[1] || runtime.Fields[runtime.FldIndex] || `stwE${runtime.FormFields}`);
		if (runtime.ContentId && ["thead", "tbody"].includes(runtime.RenderIn))
			this.attrs.set("form", `stwF${runtime.Mode & (FLAGS.stwsearch | FLAGS.stwfilter) ? "S" : "E"}${runtime.ContentId}`);
		const consumesField = !(this instanceof ButtonSymbol) && this.attrs.get("name") === runtime.Fields[runtime.FldIndex];
		const noDefaultValue = Boolean(runtime.Mode & BLANK_DEFAULT_FLAGS);
		if (!this.attrs.has("value")) {
			const fieldValue = consumesField ? Field(runtime) : "";
			if (isSearchFilterMode(runtime) && !(this instanceof ButtonSymbol)) {
				const rawName = String(this.attrs.get("name") ?? "");
				const searchValue = rawName
					? (runtime.Placeholders.get(`@${rawName.toLowerCase()}`) ?? runtime.Placeholders.get(`@${rawName}`) ?? "")
					: "";
				this.attrs.set("value", searchValue);
			} else {
				this.attrs.set("value", !consumesField || noDefaultValue ? this.args[2] ?? "" : fieldValue);
			}
		}
		if ((runtime.Mode & ROW_EDIT_FLAGS) && !(this instanceof ButtonSymbol) && hasTableKey(runtime)) {
			if (String(this.attrs.get("name") ?? "").toLowerCase() === runtime.Settings.get("key").trim().toLowerCase())
				runtime.HasKeyInput = true;
		}
		++runtime.FormFields;
		if (isDisabledSetting(this.runtime.Settings))
			this.attrs.set("disabled", true);
	}
	formatDisplayValue() {
		const raw = String(this.attrs.get("value") ?? "");
		if (!raw || !this.inputFormat) return escapeAttribute(raw);
		const locale = this.runtime.Session.placeholders.get("@@stwlanguage");
		if (this.inputFormatKind === "number" && !isNaN(Number(raw)))
			return escapeAttribute(formatNumber(Number(raw), this.inputFormat, locale));
		if (this.inputFormatKind === "date" && !Number.isNaN(Date.parse(raw)))
			return escapeAttribute(formatDate(raw, this.inputFormat, locale, this.runtime.Session.tz));
		return escapeAttribute(raw);
	}

	toString() {
		const type = String(this.attrs.get("type") || "text").toLowerCase();
		if (isDisabledSetting(this.runtime.Settings) && !(this instanceof ButtonSymbol)) {
			if (type === "hidden" || type === "file")
				return "";
			if (isTableContext(this.runtime))
				return this.formatDisplayValue();
			return renderOutputElement(this.attrs, this.formatDisplayValue());
		}
		if (isTableViewMode(this.runtime) && !(this instanceof ButtonSymbol)) {
			return isEditableField(this) ? this.formatDisplayValue() : "";
		}
		let fragment = "";
		const datalist = this.datalistOptions ?? (this.args[3] === "1" ? this.args.slice(4) : null);
		if (this.tagName === "input" && datalist?.length) {
			const listId = `${this.attrs.get("id") ?? "Fld0"}_options`;
			this.attrs.set("list", listId);
			fragment = `<datalist id="${escapeAttribute(listId)}">`;
			for (const option of datalist)
				fragment += `<option value="${escapeAttribute(option)}"></option>`;
			fragment += "</datalist>";
		}
		return fragment + super.toString();
	}
}
class InputSymbol extends FormSymbol {
	source = null;

	constructor(args, runtime) {
		const raw = args ?? "";
		const source = /^([^;]*);([^;]*);([^;]*);([^;]+);([\s\S]*)$/.exec(raw);
		const sourceToken = source ? WBPL(source[4], runtime.Placeholders).trim() : "";
		let superArgs = raw;
		let pendingSource = null;
		let inlineDatalist = false;
		if (source && sourceToken) {
			if (sourceToken === "1") {
				inlineDatalist = true;
			} else if (sourceToken === "2" || sourceToken === "3") {
				throw new TypeError("Input datalist supports only arity 1");
			} else {
				pendingSource = { connector: sourceToken, query: source[5] };
				superArgs = `${source[1]};${source[2]};${source[3]}`;
			}
		}
		super(superArgs, "input", runtime, true);
		this.source = pendingSource;
		if (inlineDatalist)
			this.datalistOptions = this.args.slice(4);
		const format = this.args[0];
		const classified = classifyInputFormat(format);
		if (classified) {
			this.inputFormat = format.trim();
			this.inputFormatKind = classified.kind;
			this.attrs.set("type", classified.type);
			if (classified.step)
				this.attrs.set("step", classified.step);
			if (classified.inputmode)
				this.attrs.set("inputmode", classified.inputmode);
		}
	}

	async $() {
		if (this.source && !isDisabledSetting(this.runtime.Settings) && !isTableViewMode(this.runtime)) {
			try {
				const { STWConnectors } = await import("./stwConnectors.js");
				const session = { ...this.runtime.Session, placeholders: this.runtime.Placeholders };
				const records = await STWConnectors.query(session, this.source.connector, this.source.query, { throwOnError: true });
				if (records.fields.length > 1 || (!records.fields.length && records.rows.length)) {
					throw new TypeError("Input datalist queries must return one column");
				}
				const field = records.fields[0];
				this.datalistOptions = field
					? records.rows.map((row) => String(row[field] ?? ""))
					: [];
			} catch (error) {
				throw new ChoiceQueryError(`Choice query failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
		}
		return super.$();
	}
}
class TextAreaSymbol extends FormSymbol {
	constructor(args, tagName = "textarea", runtime) {
		super(args, tagName, runtime, true);
		const format = this.args[0];
		if (!["", "text", "textarea", "wysiwyg", "javascript", "html", "css", "json", "wbll", "sql"].includes(format))
			throw new EditorFormatError(`Unsupported multiline input format: ${format}`);
		if (format && format !== "textarea")
			this.attrs.set("data-stw-editor", format);
		this.text = String(this.attrs.get("value") ?? "");
		this.attrs.delete("type");
		this.attrs.delete("value");
	}

	toString() {
		if (isTableViewMode(this.runtime) || isDisabledSetting(this.runtime.Settings)) {
			const formatted = escapeAttribute(this.text).replace(/\r\n|\r|\n/g, "<br>");
			if (isTableContext(this.runtime))
				return formatted;
			return renderOutputElement(this.attrs, formatted, { multiline: true });
		}
		const htmlAttrs = [...this.attrs.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value)}"`).join("");
		return `<${this.tagName}${htmlAttrs}>${escapeAttribute(this.text)}</${this.tagName}>`;
	}
}
class ButtonSymbol extends FormSymbol {
	action;
	url;
	currentUrl;
	relativeUrl;
	relativePath = "";
	params = new Map();
	deferredParams = new Map();
	constructor(args, tagName = "button", runtime) {
		super(args, tagName, runtime);
		this.attrs.set("type", "submit");
		this.attrs.delete("value");
		const rawArgs = [...this.args];
		this.args[0] = WBPL(this.args[0] || "", runtime.Placeholders);
		const destination = resolveElementDestination(this.args[0].trim(), runtime);
		this.currentUrl = !destination || rawArgs[0].trim() === ".";
		this.relativeUrl = !/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination);
		if (!this.relativeUrl) {
			this.url = new URL(destination);
		} else {
			this.relativePath = this.currentUrl ? "" : destination.split(/[?#]/, 1)[0];
			this.url = new URL(destination || ".", "http://stw.invalid");
		}
		const actionName = (this.args[1] || "stw").toLocaleLowerCase();
		const action = FLAGS[actionName] ?? FLAGS.stwnone;
		this.action = action;
		const argsForAction = rawArgs.slice(2);
		const token = signAction({
			action: actionName,
			args: argsForAction,
			currentUrl: this.currentUrl,
			redirect: this.urlValue(),
			origin: runtime.ContentId,
			params: [],
			...(runtime.Uploads?.length ? { uploads: runtime.Uploads } : {})
		}, runtime.Session.sessionId);
		this.attrs.set("name", "stwAction");
		this.attrs.set("value", actionName);
		this.attrs.set("data-stw-origin", runtime.ContentId);
		this.attrs.set("data-stw-params", "[]");
		if (this.currentUrl) this.attrs.set("data-stw-current-url", "true");
		this.attrs.set("data-stw-action-token", token);
		this.attrs.set("formaction", this.urlValue());

		if (action & (FLAGS.stwsearch | FLAGS.stwfilter)) {
			this.text = action & FLAGS.stwsearch ? "Search" : "Filter";
			this.attrs.delete("name");
			this.attrs.set("formmethod", "GET");
		} else if (action & FLAGS.stwdelete) {
			this.text = "Delete";
			this.attrs.set("formmethod", "POST");
		} else if (action & FLAGS.stwupdate) {
			this.text = "Update";
			this.attrs.set("formmethod", "POST");
		} else if (action & FLAGS.stwinsert) {
			this.text = "Insert";
			this.attrs.set("formmethod", "POST");
		} else if (action & FLAGS.stwreset) {
			this.text = "Reset";
			this.attrs.set("type", "reset");
		} else if (action & FLAGS.stwlogon) {
			this.text = "Log on";
			this.attrs.set("formmethod", "POST");
		} else if (action & FLAGS.stwlogoff) {
			this.text = "Log off";
			this.attrs.set("formmethod", "POST");
		} else {
			this.text = "Submit";
			this.attrs.set("formmethod", "POST");
		}
		runtime.Flags |= action;
		if (!isDisabledSetting(runtime.Settings) && !(action & ROW_ACTION_EXCLUDED_FLAGS))
			runtime.HasRowActions = true;
	}
	p(args, index, runtime) {
		if (args === ".")
			return this.q(args, index, runtime);
		runtime.Index = index;
		let deferred = null;
		if (/@@stwkeyvalue\b/i.test(args)) {
			const placeholders = new Map(runtime.Placeholders);
			placeholders.set("@@stwkeyvalue", "@@stwkeyvalue");
			deferred = WBPL(args, placeholders);
		}
		args = WBPL(args, runtime.Placeholders);
		const search = `${args};;`.split(";");
		this.params.set(search[0] ?? "", search[1] ?? "");
		if (deferred !== null) {
			const deferredValue = `${deferred};;`.split(";")[1];
			this.deferredParams.set(search[0] ?? "", deferredValue);
		} else {
			this.deferredParams.delete(search[0] ?? "");
		}
		this.url.searchParams.set(search[0] ?? "", search[1] ?? "");
		this.updateActionToken();
		this.attrs.set("formaction", this.urlValue());
		return this;
	}
	q(args, index, runtime) {
		runtime.Index = index;
		if (args === ".")
			args = String(runtime.Placeholders.get("@@query_string"));
		else
			args = WBPL(args, runtime.Placeholders);
		try {
			const qs = (args ?? "").trim().replace(/^\?/, "");
			const params = new URLSearchParams(qs);
			for (const [k2, v2] of params.entries())
				this.url.searchParams.set(k2, v2);
			for (const [k2, v2] of params.entries())
				this.params.set(k2, v2);
			for (const [k2] of params.entries())
				this.deferredParams.delete(k2);
			this.updateActionToken();
			this.attrs.set("formaction", this.urlValue());
		} catch {
		}
		return this;
	}
	t(args, index, runtime) {
		const symbol = WBLL.t(args, index, runtime);
		this.text = symbol.text;
		return this;
	}

	toString() {
		if (isDisabledSetting(this.runtime.Settings))
			return "";
		if (this.runtime.KeyedForm && hasTableKey(this.runtime) && (this.action & FLAGS.stwcud)) {
			const key = this.runtime.Settings.get("key").trim().toLowerCase();
			const value = this.runtime.Placeholders.get(`@@${key}`);
			const hasKey = value !== undefined && value !== null && String(value) !== "";
			if (hasKey ? Boolean(this.action & FLAGS.stwinsert) : Boolean(this.action & ROW_EDIT_FLAGS))
				return "";
		}
		const fragment = super.toString();
		if (["thead", "tbody", "tfoot"].includes(this.runtime.RenderIn)) {
			if (isSearchFilterMode(this.runtime)) {
				if (this.action & (SEARCH_FILTER_FLAGS | FLAGS.stwreset))
					this.runtime.Actions += fragment;
			} else if (this.runtime.Mode & FLAGS.stwinsert) {
				if (this.action & (FLAGS.stwinsert | FLAGS.stwreset))
					this.runtime.Actions += fragment;
			} else if (this.runtime.Mode & ROW_EDIT_FLAGS) {
				if (this.action & (ROW_EDIT_FLAGS | FLAGS.stwreset))
					this.runtime.Actions += fragment;
			} else if (this.runtime.RenderIn === "tbody") {
				if (!(this.action & ROW_ACTION_EXCLUDED_FLAGS))
					this.runtime.Actions += fragment;
			}
			return "";
		}
		return fragment;
	}
	updateActionToken() {
		const payload = JSON.parse(Buffer.from(this.attrs.get("data-stw-action-token").split(".")[0], "base64url").toString("utf8"));
		payload.params = [...this.params.entries()];
		if (this.runtime.Uploads?.length) payload.uploads = this.runtime.Uploads;
		else delete payload.uploads;
		if (this.deferredParams.size) payload.deferredParams = [...this.deferredParams.entries()];
		else delete payload.deferredParams;
		this.attrs.set("data-stw-params", JSON.stringify(payload.params));
		this.attrs.set("data-stw-action-token", signAction(payload, this.runtime.Session.sessionId));
	}
	urlValue() {
		return this.relativeUrl ? `${this.relativePath}${this.url.search}${this.url.hash}` : this.url.toString();
	}
}
class ChoiceSymbol extends FormSymbol {
	constructor(args, tagName = "checkbox", runtime) {
		super(args, tagName, runtime);
	}
	displayValue() {
		const type = this.attrs.get("type");
		const supportsGroups = this.tagName === "select" || type === "checkbox" || type === "radio";
		const mode = supportsGroups && this.args[3] === "3" ? 3 : [, "1", "2"].indexOf(this.args[3]);
		const raw = String(this.attrs.get("value") ?? "");
		if (mode === -1) return escapeAttribute(raw);
		const options = this.choiceItems(this.args, mode);
		if (type === "checkbox" && mode === 1 && !this.options) {
			const bits = Number(raw);
			if (!Number.isFinite(bits) || !bits) return "";
			return options
				.filter((_, index) => bits & (1 << index))
				.map((option) => escapeAttribute(option.label))
				.join(", ");
		}
		const multiple = this.attrs.has("multiple") || type === "checkbox";
		if (multiple) {
			const selected = raw ? raw.split(",") : [];
			if (!selected.length) return "";
			const labels = new Map(options.map((option) => [option.value, option.label]));
			return selected.map((value) => escapeAttribute(labels.get(value) ?? value)).join(", ");
		}
		const match = options.find((option) => option.value === raw);
		return escapeAttribute(match ? match.label : raw);
	}

	toString() {
		const isDisabled = isDisabledSetting(this.runtime.Settings);
		const isTableDisabled = isTableContext(this.runtime) && isDisabled;
		if (this.tagName === "select" && (isDisabled || isTableViewMode(this.runtime))) {
			if (isTableContext(this.runtime))
				return this.displayValue();
			return renderOutputElement(this.attrs, this.displayValue());
		}
		if (!isTableDisabled && isTableViewMode(this.runtime) && isEditableField(this))
			return this.displayValue();
		const type = this.attrs.get("type");
		const supportsGroups = this.tagName === "select" || type === "checkbox" || type === "radio";
		const mode = supportsGroups && this.args[3] === "3" ? 3 : [, "1", "2"].indexOf(this.args[3]);
		if (mode !== -1) {
			const tagName = this.attrs.get("type");
			const tristate = this.attrs.has("data-stw-tristate");
			const tristateAttr = tristate ? " data-stw-tristate" : "";
			this.attrs.delete("type");
			this.attrs.delete("data-stw-tristate");
			let htmlAttrs = [...this.attrs.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value ?? "")}"`).join("");
			if ((this.options || mode === 3) && (tagName === "checkbox" || tagName === "radio")) {
				const options = this.choiceItems(this.args, mode);
				const groups = new Map();
				for (const option of options) {
					const group = option.group ?? "";
					groups.set(group, [...groups.get(group) ?? [], option]);
				}
				const raw = String(this.attrs.get("value") ?? "");
				const selected = raw.split(",");
				const updateValue = tagName === "checkbox" ? `this.querySelector('input[type="hidden"]').value=[...this.querySelectorAll(":checked")].map(el => el.value).join(',')` : `this.querySelectorAll('input[type="radio"]').forEach(el => el.checked=el==event.target);this.querySelector('input[type="hidden"]').value=event.target.value`;
				let fragment = `<div class="stwChoices" onchange="${escapeAttribute(updateValue)}"><input type="hidden"${htmlAttrs}>`;
				for (const [group, groupedOptions] of groups) {
					fragment += `<fieldset>${group ? `<legend>${escapeAttribute(group)}</legend>` : ""}`;
					for (const option of groupedOptions) {
						const checked = tagName === "checkbox" ? selected.includes(option.value) : option.value === raw;
						fragment += `<label><input type="${tagName}" value="${escapeAttribute(option.value)}"${tagName === "checkbox" ? tristateAttr : ""}${checked ? " checked" : ""}${this.attrs.has("disabled") || option.label.charAt(0) === "!" ? " disabled" : ""}> ${escapeAttribute(option.label)}</label>`;
					}
					fragment += "</fieldset>";
				}
				return fragment + "</div>";
			}
			let fragment = `<input type="hidden"${htmlAttrs}><fieldset class="stwChoices" onchange="`;
			if (tagName === "checkbox") {
				const raw = String(this.attrs.get("value") ?? "");
				const bits = mode === 1 ? Number(raw) : NaN;
				const selected = mode === 1 ? null : raw.split(",");
				if (mode === 1)
					fragment += `this.previousElementSibling.value=[...this.querySelectorAll(':checked')].reduce((acc, el) => acc + Number(el.value), 0)">`;
				else
					fragment += `this.previousElementSibling.value=[...this.querySelectorAll(':checked')].map(el => el.value).join(',')">`;
				for (let i2 = 4; i2 < this.args.length; i2 += mode) {
					const label = this.args[i2 + mode - 1] ?? "";
					const bit = 1 << (i2 - 4);
					const optValue = mode === 1 ? String(bit) : this.args[i2];
					const checked = mode === 1
						? (raw.trim() !== "" && Number.isFinite(bits) && Boolean(bits & bit))
						: selected.includes(this.args[i2]);
					fragment += `<label><input type="checkbox" value="${escapeAttribute(optValue)}"${tristateAttr}${checked ? " checked" : ""}${this.attrs.has("disabled") || label.charAt(0) === "!" ? " disabled" : ""}> ${escapeAttribute(label)}</label>`;
				}
				fragment += "</fieldset>";
			} else if (tagName === "radio") {
				const raw = String(this.attrs.get("value") ?? "");
				fragment += `this.querySelectorAll('input').forEach(el => el.checked=el==event.target);this.previousElementSibling.value=event.target.value">`;
				for (let i2 = 4; i2 < this.args.length; i2 += mode) {
					const label = this.args[i2 + mode - 1] ?? "";
					fragment += `<label><input type="radio" value="${escapeAttribute(this.args[i2])}"${this.args[i2] === raw ? " checked" : ""}${this.attrs.has("disabled") || label.charAt(0) === "!" ? " disabled" : ""}> ${escapeAttribute(label)}</label>`;
				}
				fragment += "</fieldset>";
			} else if (this.tagName === "select") {
				fragment = `<select${htmlAttrs}>`;
				if (this.attrs.has("data-blank")) {
					fragment += '<option value=""></option>';
					this.attrs.delete("data-blank");
				}
				const options = this.choiceItems(this.args, mode);
				const selected = String(this.attrs.get("value") ?? "");
				const renderOption = ({ value, label }) => `<option value="${escapeAttribute(value)}"${(this.attrs.has("multiple") ? selected.split(",").includes(value) : value === selected) ? " selected" : ""}${label.charAt(0) === "!" ? " disabled" : ""}>${escapeAttribute(label)}</option>`;
				if (mode === 3) {
					const groups = new Map();
					for (const option of options) {
						const group = option.group ?? "";
						groups.set(group, [...groups.get(group) ?? [], option]);
					}
					for (const [group, groupedOptions] of groups)
						fragment += group ? `<optgroup label="${escapeAttribute(group)}">${groupedOptions.map(renderOption).join("")}</optgroup>` : groupedOptions.map(renderOption).join("");
				} else {
					fragment += options.map(renderOption).join("");
				}
				fragment += "</select>";
			} else {
				const options = this.choiceItems(this.args, mode);
				const raw = String(this.attrs.get("value") ?? "");
				let mapped = "";
				if (mode === 1) {
					const index = Number(raw);
					if (raw.trim() !== "" && Number.isInteger(index) && index >= 0 && index < options.length)
						mapped = options[index].label;
					else
						mapped = options.find((option) => option.value === raw)?.label ?? "";
				} else {
					mapped = options.find((option) => option.value == raw)?.label ?? "";
				}
				if (this.tagName !== "img" && !this.inlineText && !isTableContext(this.runtime) && this.runtime.Wrappers.at(-1) === "label") {
					return renderOutputElement(this.attrs, mapped);
				}
				this.attrs.delete("id");
				this.attrs.delete("name");
				this.attrs.delete("value");
				this.attrs.delete("disabled");
				this.attrs.delete("form");
				if (this.tagName === "img") {
					if (!mapped) return "";
					this.attrs.set("src", mapped);
					htmlAttrs = [...this.attrs.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value ?? "")}"`).join("");
					return `<img${htmlAttrs}>`;
				}
				htmlAttrs = [...this.attrs.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value ?? "")}"`).join("");
				fragment = mapped;
				if (htmlAttrs)
					fragment = `<span${htmlAttrs}>${fragment}</span>`;
			}
			return fragment;
		} else if (this.tagName === "checkbox")
			return `<input${[...this.attrs.entries()].map(
				([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value ?? "")}"`
			).join("")}>`;
		throw new SyntaxError();
	}
	choiceItems(args, arity) {
		const items = [];
		for (let i2 = 4; i2 < args.length; i2 += arity) {
			items.push({
				value: args[i2],
				label: arity === 1 ? args[i2] : (args[i2 + 1] ?? ""),
				group: arity === 3 ? args[i2 + 2] : void 0
			});
		}
		return items;
	}
}
class ConnectorChoiceSymbol extends ChoiceSymbol {
	maxColumns;
	constructor(args, tagName, runtime, maxColumns = 3) {
		super(`;${WBPL(args, runtime.Placeholders) ?? ";;"}`, tagName, runtime);
		this.maxColumns = maxColumns;
		const source = /^([^;]*);([^;]*);([^;]+);([\s\S]*)$/.exec(args ?? "");
		const connector = source ? WBPL(source[3], runtime.Placeholders) : "";
		if (source && connector && !["1", "2", "3"].includes(connector)) {
			this.source = { connector, query: source[4] };
		}
	}
	async loadOptions() {
		if (!this.source || this.options) return;
		try {
			const { STWConnectors } = await import("./stwConnectors.js");
			const session = { ...this.runtime.Session, placeholders: this.runtime.Placeholders };
			const records = await STWConnectors.query(session, this.source.connector, this.source.query, { throwOnError: true });
			const scalarRows = !records.fields.length && records.rows.length > 0 &&
				records.rows.every((row) => row === null || typeof row !== "object");
			if (records.fields.length > this.maxColumns || (!records.fields.length && records.rows.length && !scalarRows)) {
				throw new TypeError(`Choice queries must return one to ${this.maxColumns === 2 ? "two" : "three"} columns`);
			}
			this.args[3] = String(records.fields.length || 1);
			this.options = scalarRows
				? records.rows.map((row) => {
					const value = String(row ?? "");
					return { value, label: value, group: undefined };
				})
				: records.rows.map((row) => {
					const [value, label, group] = records.fields.map((field) => String(row[field] ?? ""));
					return { value, label: label ?? value, group };
				});
		} catch (error) {
			throw new ChoiceQueryError(`Choice query failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	async $() {
		await this.loadOptions();
		return super.$();
	}
	choiceItems(args, arity) {
		return this.options ?? super.choiceItems(args, arity);
	}
}
class EmbedSymbol extends BaseSymbol {
	url;
	relativeUrl;
	localContent;
	empty = false;
	constructor(args, tagName = "", runtime) {
		super(args, tagName, runtime);
		const target = (this.args[0] || "").trim();
		if (!target) {
			this.empty = true;
			return;
		}

		this.relativeUrl = !/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(target);
		const base = runtime.Session.baseurl ? `https://${runtime.Session.baseurl}` : "http://stw.invalid";
		this.url = new URL(target, base);
		this.localContent = this.relativeUrl || (runtime.Session.baseurl && this.url.host === new URL(base).host);
		
		if (tagName === "iframe") {
			this.attrs.set("src", this.urlValue());
			this.attrs.set("style", "display:block;width:100%;height:100%;border:none;");
		} else if (this.localContent) {
			this.tagName = "article";
			this.attrs.set("id", newId("c"));
			this.attrs.set("href", this.contentUrl());
		}
	}
	p(args, index, runtime) {
		runtime.Index = index;
		if (this.empty) return this;
		args = WBPL(args, runtime.Placeholders);
		const search = `${args};;`.split(";");
		this.url.searchParams.set(search[0] ?? "", search[1] ?? "");
		if (this.tagName)
			this.attrs.set(this.tagName === "iframe" ? "src" : "href", this.tagName === "iframe" ? this.urlValue() : this.contentUrl());
		return this;
	}
	q(args, index, runtime) {
		runtime.Index = index;
		if (this.empty) return this;
		args = WBPL(args, runtime.Placeholders);
		try {
			const qs = (args ?? "").trim().replace(/^\?/, "");
			const params = new URLSearchParams(qs);
			for (const [k2, v2] of params.entries())
				this.url.searchParams.set(k2, v2);
			if (this.tagName)
				this.attrs.set(this.tagName === "iframe" ? "src" : "href", this.tagName === "iframe" ? this.urlValue() : this.contentUrl());
		} catch {
		}
		return this;
	}
	async $() {
		if (this.empty || this.runtime.Downgrade || (this.runtime.Mode & BLANK_DEFAULT_FLAGS))
			return;
		if (this.tagName === "article") {
			const portal = this.runtime.Session.portal;
			if (portal && !portal.find(this.runtime.Session, this.contentUrl()))
				throw new EmbedFetchError(`Embedded content not found: ${this.contentUrl()}`);
			this.runtime.HasEmbeddedContent = true;
			this.runtime.HTML += super.toString();
		} else if (this.tagName === "iframe") {
			this.runtime.HTML += super.toString();
		} else {
			try {
				this.runtime.HTML += await fetchSafeEmbed(this.url.href);
			} catch (error) {
				throw new EmbedFetchError(`Embedded content request failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
		}
	}
	urlValue() {
		return this.relativeUrl ? `${this.url.pathname}${this.url.search}${this.url.hash}` : this.url.toString();
	}
	contentUrl() {
		const pathname = /^[xwapc][0-9a-zA-Z]{21,22}(?:[?#]|$)/i.test(this.args[0])
			? this.url.pathname.slice(1) : this.url.pathname;
		return `${pathname}${this.url.search}${this.url.hash}`;
	}
}
class ProgressSymbol extends BaseSymbol {
	value;
	constructor(value, runtime) {
		super(void 0, "div", runtime);
		this.value = Number(value);
		this.attrs.set("role", "progressbar");
		this.attrs.set("aria-valuemin", 0);
		this.attrs.set("aria-valuemax", 1);
		this.attrs.set("aria-valuenow", this.value);
		this.attrs.set("style", "background-color:GrayText;color:AccentColor;");
	}

	toString() {
		if (!Number.isFinite(this.value) || this.value < 0 || this.value > 1)
			return "";
		const htmlAttrs = [...this.attrs.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value)}"`).join("");
		return `<div${htmlAttrs}><div style="display:block;width:${this.value * 100}%;height:1rem;background-color:currentColor"></div></div>`;
	}
}
//#endregion

//#region Symbols
function a(url, index, runtime) {
	runtime.Index = index;
	url = WBPL(url, runtime.Placeholders);
	const symbol = new AnchorSymbol(url, void 0, runtime);
	return symbol;
}
function A(url, index, runtime) {
	runtime.Index = index;
	url = WBPL(url, runtime.Placeholders);
	const symbol = new AnchorSymbol(url, void 0, runtime);
	if (!symbol.attrs.has("target"))
		symbol.attrs.set("target", "_blank");
	return symbol;
}
function b(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ButtonSymbol(args, void 0, runtime);
	return symbol;
}
function c(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "checkbox", runtime);
	symbol.attrs.set("type", "checkbox");
	return symbol;
}
function C(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "checkbox", runtime);
	symbol.attrs.set("type", "checkbox");
	symbol.attrs.set("data-stw-tristate", true);
	return symbol;
}
function d(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "select", runtime);
	symbol.attrs.set("data-blank", true);
	return symbol;
}
function D(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "select", runtime);
	return symbol;
}
function e(args, index, runtime) {
	runtime.Index = index;
	const symbol = new InputSymbol(args, runtime);
	return symbol;
}
function f(format, index, runtime) {
	runtime.Index = index;
	const symbol = new FieldTextSymbol(void 0, void 0, runtime);
	format = WBPL(format, runtime.Placeholders);
	if (!isNaN(Number(symbol.text)))
		symbol.text = formatNumber(Number(symbol.text), format, runtime.Session.placeholders.get("@@stwlanguage"));
	else if (!Number.isNaN(Date.parse(symbol.text)))
		symbol.text = formatDate(symbol.text, format, runtime.Session.placeholders.get("@@stwlanguage"), runtime.Session.tz);
	return symbol;
}
function h(args, index, runtime) {
	runtime.Index = index;
	const symbol = new FormSymbol(`;${args ?? ""}`, void 0, runtime, true);
	symbol.attrs.set("type", "hidden");
	return symbol;
}
function i(args, index, runtime) {
	runtime.Index = index;
	if (!args || args.indexOf(";") === -1) {
		const resolved = WBPL(args, runtime.Placeholders);
		const symbol = new BaseSymbol(resolved, "img", runtime);
		symbol.attrs.set("src", symbol.args[0] || Field(runtime));
		return symbol;
	}
	const choiceArgs = args.startsWith(";") ? `;${args}` : `;;${args}`;
	return new ConnectorChoiceSymbol(choiceArgs, "img", runtime, 2);
}
function j(args, index, runtime) {
	runtime.Index = index;
	const code = WBPL(args || Field(runtime), runtime.Placeholders);
	if (code && !["thead", "tfoot"].includes(runtime.TableSection) && !isEditingContext(runtime))
		runtime.Scripts.push(`<script>${code.replace(/<\/script/gi, "<\\/script")}</script>`);
}
function k(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	const symbol = new TextSymbol(args, void 0, runtime);
	const name = symbol.args[0];
	if (name && !name.toLocaleLowerCase().startsWith("stw") || runtime.Fields[runtime.FldIndex]) {
		const placeholder = `@@${(name || runtime.Fields[runtime.FldIndex]).toLowerCase()}`;
		runtime.Session.placeholders.set(placeholder, symbol.args[1]);
		runtime.Placeholders.set(placeholder, symbol.args[1]);
	}
}
function l(args, index, runtime) {
	runtime.Index = index;
	closeAllBlocks(runtime);
	if (args != null)
		args = WBPL(args, runtime.Placeholders);
	return new LabelSymbol(args, runtime, false);
}
function L(args, index, runtime) {
	runtime.Index = index;
	closeAllBlocks(runtime);
	if (args != null)
		args = WBPL(args, runtime.Placeholders);
	return new LabelSymbol(args, runtime, true);
}
function m(args, index, runtime) {
	runtime.Index = index;
	const symbol = new TextAreaSymbol(`${args ?? ";"}`, void 0, runtime);
	return symbol;
}
function n(args, index, runtime) {
	runtime.Index = index;
	return new ConnectorChoiceSymbol(`;;${args ?? ""}`, void 0, runtime, 2);
}
function o(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	const symbol = new EmbedSymbol(args, void 0, runtime);
	return symbol;
}
function O(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	const symbol = new EmbedSymbol(args, "iframe", runtime);
	return symbol;
}
function r(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "checkbox", runtime);
	symbol.attrs.set("type", "radio");
	return symbol;
}
function s(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "select", runtime);
	symbol.attrs.set("multiple", true);
	symbol.attrs.set("data-blank", true);
	return symbol;
}
function S(args, index, runtime) {
	runtime.Index = index;
	const symbol = new ConnectorChoiceSymbol(args, "select", runtime);
	symbol.attrs.set("multiple", true);
	return symbol;
}
function t(args, index, runtime) {
	runtime.Index = index;
	const symbol = new TextSymbol(args, void 0, runtime);
	return symbol;
}
function bindUploadDefinitions(html, uploads, sessionId) {
	if (!uploads.length || !html.includes("data-stw-action-token="))
		return html;
	return html.replace(/data-stw-action-token="([^"]+)"/g, (_match, token) => {
		const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
		payload.uploads = uploads;
		return `data-stw-action-token="${signAction(payload, sessionId)}"`;
	});
}
function u(args, index, runtime) {
	runtime.Index = index;
	const parsedArgs = new BaseSymbol(`;${args ?? ""}`).args;
	if (parsedArgs.length > 3)
		throw new TypeError("u() accepts only a field name and save path");
	const name = WBPL(parsedArgs[1] ?? "", runtime.Placeholders);
	const saveas = WBPL(parsedArgs[2] ?? "", runtime.Placeholders);
	const symbol = new FormSymbol(`;${name ?? ""}`, void 0, runtime);
	symbol.attrs.set("type", "file");
	symbol.attrs.delete("value");
	const upload = {
		name: String(symbol.attrs.get("name") ?? ""),
		saveas: String(saveas ?? ""),
		multiple: false
	};
	const existing = runtime.Uploads.find((entry) => entry.name === upload.name);
	if (existing && (existing.saveas !== upload.saveas || existing.multiple !== upload.multiple))
		throw new TypeError(`File field "${upload.name}" has conflicting save paths`);
	if (!existing) runtime.Uploads.push(upload);
	runtime.AllowBulkEdit = false;
	return symbol;
}
function v(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	const symbol = new TextSymbol(args, void 0, runtime);
	const raw = symbol.args[2] ?? "";
	if (raw.trim() !== "" && !isNaN(Number(raw)))
		symbol.text = formatNumber(Number(raw), symbol.args[0], runtime.Session.placeholders.get("@@stwlanguage"));
	else if (raw.trim() !== "" && !Number.isNaN(Date.parse(raw)))
		symbol.text = formatDate(raw, symbol.args[0], runtime.Session.placeholders.get("@@stwlanguage"), runtime.Session.tz);
	else
		symbol.text = raw;
	const name = symbol.args[1];
	if (name && !name.toLowerCase().startsWith("stw")) {
		runtime.Session.placeholders.set(`@@${name.toLowerCase()}`, symbol.args[2]);
		runtime.Placeholders.set(`@@${name.toLowerCase()}`, symbol.args[2]);
	}
	return symbol;
}
function w(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	const symbol = new FormSymbol(`;${args}`, void 0, runtime);
	symbol.attrs.set("type", "password");
	return symbol;
}
function x(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	runtime.ChartAxes.push({ axis: "x", args: new BaseSymbol(args, "", runtime).args });
	const symbol = new ProgressSymbol(args, runtime);
	return symbol;
}
function y(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	runtime.ChartAxes.push({ axis: "y", args: new BaseSymbol(args, "", runtime).args });
	const symbol = new TextSymbol(args, void 0, runtime);
	return symbol;
}
function z(args, index, runtime) {
	runtime.Index = index;
	args = WBPL(args, runtime.Placeholders);
	runtime.ChartAxes.push({ axis: "z", args: new BaseSymbol(args, "", runtime).args });
	const symbol = new TextSymbol(args, void 0, runtime);
	return symbol;
}
function evaluateMembershipSetting(value, session) {
	if (typeof value !== "string") return value;
	const match = /^stw(isnotmember|ismember);(.*)$/i.exec(value.trim());
	if (!match) return value;
	const kind = match[1].toLowerCase();
	const sessionRoles = new Set((session?.roles || []).map((r) => String(r).trim().toLowerCase()).filter(Boolean));
	const targets = match[2].split(",").map((r) => r.trim().toLowerCase()).filter(Boolean);
	if (kind === "ismember") {
		return (sessionRoles.has("root") || targets.some((role) => sessionRoles.has(role))) ? "true" : "false";
	}
	return targets.some((role) => sessionRoles.has(role)) ? "false" : "true";
}
function $s(attrs, index, runtime) {
	runtime.Index = index;
	attrs = WBPL(attrs, runtime.Placeholders);
	runtime.Settings.set("rows", 25);
	readSettings(attrs, runtime.Settings);
	for (const [key, value] of runtime.Settings.entries()) {
		if (typeof value === "string") {
			runtime.Settings.set(key, evaluateMembershipSetting(value, runtime.Session));
		}
	}
}
function readSettings(attrs, settings = new Map()) {
	for (const [, key, dq, sq, bare] of attrs.matchAll(/(?:^|\s+)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
		settings.set(key, dq ?? sq ?? bare ?? true);
	return settings;
}
function $a(attrs, index, runtime) {
	runtime.Index = index;
	if ((runtime.Mode & BLANK_DEFAULT_FLAGS) || ["thead", "tbody", "tfoot"].includes(runtime.RenderIn))
		return new RootSymbol("", "", runtime);
	attrs = WBPL(attrs ?? "", runtime.Placeholders);
	if (runtime.Wrappers.at(-1) === "span" || runtime.Wrappers.at(-1) === "label")
		closeBlock(runtime);
	runtime.Wrappers.push("span");
	return new RootSymbol(attrs, "span", runtime);
}
function $A(attrs, index, runtime) {
	runtime.Index = index;
	if ((runtime.Mode & BLANK_DEFAULT_FLAGS) || runtime.RenderIn === "cell")
		return new RootSymbol("", "", runtime);
	attrs = WBPL(attrs ?? "", runtime.Placeholders);
	if (runtime.RenderIn === "li" || runtime.RenderIn === "tbody") {
		if (!runtime.RowAttrs) runtime.RowAttrs = new Map();
		for (const [key, value] of parseHtmlAttrs(attrs))
			mergeAttr(runtime.RowAttrs, key, value);
		const sym = new RootSymbol("", "", runtime);
		sym.attrs = runtime.RowAttrs;
		return sym;
	}
	if (runtime.RenderIn === "thead" || runtime.RenderIn === "tfoot")
		return new RootSymbol("", "", runtime);
	return WBLL.$n(attrs, index, runtime);
}
function $r(attrs, index, runtime) {
	runtime.Index = index;
	let symbol;
	if (["thead", "tbody", "tfoot"].includes(runtime.RenderIn))
		symbol = new RootSymbol(attrs, "br", runtime);
	else
		symbol = new RootSymbol(`style="flex-basis:100%;" ${attrs || ""}`, "div", runtime);
	return symbol;
}
function $n(attrs, index, runtime) {
	runtime.Index = index;
	if ((runtime.Mode & BLANK_DEFAULT_FLAGS) || runtime.RenderIn === "cell")
		return new RootSymbol("", "", runtime);
	attrs = WBPL(attrs ?? "", runtime.Placeholders);
	if (["thead", "tfoot"].includes(runtime.RenderIn)) {
		closeAllBlocks(runtime, false);
		runtime.RenderIn = "";
		runtime.Downgrade = true;
		return new RootSymbol("", "", runtime);
	}
	if (runtime.RenderIn === "tbody") {
		closeAllBlocks(runtime, true);
		if (!runtime.HasSpanRow) {
			runtime.HTML = `<tr${formatAttrs(runtime.RowAttrs)}>${runtime.HTML}</tr>`;
			runtime.HasSpanRow = true;
		}
		runtime.HTML += new RootSymbol(attrs, "tr", runtime).toString();
		runtime.Wrappers.push("tr", "td");
		return new RootSymbol(`colspan="${runtime.Cols}"`, "td", runtime);
	}
	closeAllBlocks(runtime, true);
	const symbol = new RootSymbol('class="stwLine" style="display:flex;flex-basis:100%;"', "div", runtime);
	for (const [key, value] of parseHtmlAttrs(attrs)) {
		if (key.toLowerCase() === "style") mergeAttr(symbol.attrs, key, value);
		else symbol.attrs.set(key, value);
	}
	runtime.Wrappers.push("div");
	return symbol;
}
function $t(attrs, index, runtime) {
	runtime.Index = index;
	if (runtime.Mode & BLANK_DEFAULT_FLAGS)
		return new RootSymbol("", "", runtime);
	attrs = WBPL(`class="stwTab"${attrs || ""}`, runtime.Placeholders);
	if (runtime.RenderIn !== "tbody") {
		if (runtime.Wrappers.at(-1) === "span" || runtime.Wrappers.at(-1) === "label")
			closeBlock(runtime);
		runtime.Wrappers.push("span");
		return new RootSymbol(attrs, "span", runtime);
	}
	while (runtime.Wrappers.length && runtime.Wrappers.at(-1) !== "tr")
		closeBlock(runtime);
	if (runtime.Wrappers.at(-1) !== "tr") {
		runtime.HTML += "<tr>";
		runtime.Wrappers.push("tr");
	}
	runtime.Wrappers.push("td");
	return new RootSymbol(attrs, "td", runtime);
}
function $mc(steps, index, runtime) {
	runtime.Index = index;
	runtime.FldIndex += steps;
	if (runtime.FldIndex < 0)
		runtime.FldIndex = 0;
	else if (runtime.FldIndex > runtime.Fields.length - 1)
		runtime.FldIndex = runtime.Fields.length;
}
//#endregion

//#region Helper functions
function numberFormatSpec(format) {
	const match = format.match(/[0#,]+(?:\.[0#]+)?/);
	if (!match || match.index === void 0)
		return undefined;
	const mask = match[0];
	const [integerMask, fractionMask = ""] = mask.split(".");
	return {
		prefix: format.slice(0, match.index).replace("%", ""),
		suffix: format.slice(match.index + mask.length).replace("%", ""),
		options: {
			style: format.includes("%") ? "percent" : "decimal",
			useGrouping: integerMask.includes(","),
			minimumIntegerDigits: Math.max(1, integerMask.split("0").length - 1),
			minimumFractionDigits: fractionMask.split("0").length - 1,
			maximumFractionDigits: fractionMask.length
		}
	};
}

function formatNumber(value, format, locale) {
	if (!format) return new Intl.NumberFormat(locale).format(value);
	const spec = numberFormatSpec(format);
	if (!spec) return format;
	return `${spec.prefix}${new Intl.NumberFormat(locale, spec.options).format(value)}${spec.suffix}`;
}

function formatDate(date, format, locale, timeZone) {
	if (!format) return date;
	const value = new Date(date);
	if (isNaN(value.getTime())) return date;
	const part = (type, options) => new Intl.DateTimeFormat(locale, { timeZone, ...options }).formatToParts(value).find((item) => item.type === type)?.value ?? "";
	const tokens = {
		"d": part("day", { day: "numeric" }),
		"dd": part("day", { day: "2-digit" }),
		"ddd": part("weekday", { weekday: "short" }),
		"dddd": part("weekday", { weekday: "long" }),
		"M": part("month", { month: "numeric" }),
		"MM": part("month", { month: "2-digit" }),
		"MMM": part("month", { month: "short" }),
		"MMMM": part("month", { month: "long" }),
		"yy": part("year", { year: "2-digit" }),
		"yyyy": part("year", { year: "numeric" }),
		"h": part("hour", { hour: "numeric", hourCycle: "h12" }),
		"hh": part("hour", { hour: "2-digit", hourCycle: "h12" }),
		"H": part("hour", { hour: "numeric", hourCycle: "h23" }),
		"HH": part("hour", { hour: "2-digit", hourCycle: "h23" }),
		"m": part("minute", { minute: "numeric" }),
		"mm": part("minute", { minute: "2-digit" }),
		"s": part("second", { second: "numeric" }),
		"ss": part("second", { second: "2-digit" })
	};
	return format.replace(
		/"([^"]*)"|'([^']*)'|dddd|ddd|yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|H|hh|h|mm|m|ss|s/g,
		(match, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted ?? tokens[match]
	);
}

function parseHtmlAttrs(attrs) {
	const pairs = [];
	if (!attrs) return pairs;
	for (const match of String(attrs).matchAll(/([A-Za-z0-9:\-.]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
		const [, key, dq, sq, bare] = match;
		pairs.push([key, dq ?? sq ?? bare ?? true]);
	}
	return pairs;
}

function mergeAttr(map, key, value) {
	const lower = key.toLowerCase();
	if (lower === "class" && value !== true) {
		const existingKey = [...map.keys()].find((k) => k.toLowerCase() === "class") ?? key;
		const existing = String(map.get(existingKey) ?? "").trim();
		const merged = [...new Set([...existing.split(/\s+/).filter(Boolean), ...String(value).split(/\s+/).filter(Boolean)])].join(" ");
		map.set(existingKey, merged);
		return;
	}
	if (lower === "style" && value !== true) {
		const existingKey = [...map.keys()].find((k) => k.toLowerCase() === "style") ?? key;
		const existing = String(map.get(existingKey) ?? "").trim();
		const next = String(value).trim();
		if (existing && next) {
			map.set(existingKey, `${existing.replace(/;+$/, "")}; ${next}`);
		} else {
			map.set(existingKey, existing || next);
		}
		return;
	}
	map.set(key, value);
}

function formatAttrs(map) {
	if (!map || map.size === 0) return "";
	return [...map.entries()].map(([key, value]) => value === true ? ` ${key}` : ` ${key}="${escapeAttribute(value)}"`).join("");
}

const OUTPUT_EXCLUDED_ATTRS = new Set([
	"type", "value", "disabled", "form", "step", "inputmode", "multiple",
	"data-blank", "data-stw-editor", "required", "readonly", "placeholder",
	"min", "max", "minlength", "maxlength", "pattern", "size", "autocomplete",
	"list", "accept", "rows", "cols", "checked"
]);

function renderOutputElement(sourceAttrs, contentHtml, { multiline = false } = {}) {
	const attrs = new Map();
	if (sourceAttrs) {
		for (const [key, value] of sourceAttrs.entries()) {
			if (!OUTPUT_EXCLUDED_ATTRS.has(key.toLowerCase()))
				attrs.set(key, value);
		}
	}
	if (multiline)
		mergeAttr(attrs, "class", "stwMultiline");
	if (!attrs.has("aria-live"))
		attrs.set("aria-live", "off");
	return `<output${formatAttrs(attrs)}>${contentHtml}</output>`;
}

function closeBlock(runtime) {
	const tagName = runtime.Wrappers.pop();
	if (tagName)
		runtime.HTML += `</${tagName}>`;
}

function closeAllBlocks(runtime, closeRow = false) {
	while (runtime.Wrappers.length) {
		const top = runtime.Wrappers.at(-1);
		if (!closeRow && ((runtime.RenderIn.startsWith("t") && top === "tr") || top === "div"))
			break;
		closeBlock(runtime);
	}
}

function Field(runtime, separator = "") {
	if (runtime.FldIndex >= runtime.Fields.length)
		return "";
	const fieldName = runtime.Fields[runtime.FldIndex++] || "";
	return `${separator ? fieldName + separator : ""}${runtime.Placeholders.get(`@@${fieldName.toLowerCase()}`)?.toString() || ""}`;
}

function splitFirstUnquotedSemicolon(arg) {
	let quoted = false;
	for (let i = 0; i < arg.length; i++) {
		const ch = arg[i];
		if (ch === '"') quoted = !quoted;
		else if (ch === ";" && !quoted) {
			return [arg.slice(0, i), arg.slice(i)];
		}
	}
	return [arg, ""];
}

function splitDestinationSuffix(dest) {
	const idx = dest.search(/[?#]/);
	return idx === -1
		? { target: dest, suffix: "" }
		: { target: dest.slice(0, idx), suffix: dest.slice(idx) };
}

function isPortalDescendant(portal, element) {
	let cursor = element?.parent;
	while (cursor) {
		if (cursor === portal) return true;
		cursor = cursor.parent;
	}
	return false;
}

function findExactTreeMatches(portal, session, path) {
	const segments = String(path || "").split("/").filter(Boolean);
	if (!segments.length || !portal) return [];
	let current = portal.children || [];
	for (let i = 0; i < segments.length; i++) {
		const segment = decodeSlugSegment(segments[i]);
		if (!segment) return [];
		const matched = current.filter((node) => node.pathSegment(session) === segment);
		if (!matched.length) return [];
		if (i === segments.length - 1) return matched;
		current = matched.flatMap((node) => node.children || []);
	}
	return [];
}

function rewriteLayoutDestinations(wbll, transformDestination) {
	if (typeof wbll !== "string" || !wbll) return wbll;
	let out = "";
	let lastIndex = 0;
	for (const match of wbll.matchAll(WBLL_SYMBOLS)) {
		const start = match.index;
		out += wbll.slice(lastIndex, start);
		lastIndex = start + match[0].length;
		const destSym = match[8];
		const destArg = match[9];
		const btnSym = match[10];
		const btnArg = match[11];
		if (destArg !== undefined && (destSym === "a" || destSym === "A" || destSym === "o" || destSym === "O")) {
			out += `${destSym}('${transformDestination(destArg)}')`;
		} else if (btnSym === "b" && btnArg !== undefined) {
			const [firstPart, restPart] = splitFirstUnquotedSemicolon(btnArg);
			out += `b('${transformDestination(firstPart)}${restPart}')`;
		} else {
			out += match[0];
		}
	}
	out += wbll.slice(lastIndex);
	return out;
}

/**
 * Replaces unambiguous portal element UUIDs in WBLL destination symbols with their
 * canonical localized slug paths for human editing in Studio.
 */
function humanizeLayoutUuids(wbll, portal, session) {
	if (typeof wbll !== "string" || !wbll || !portal) return wbll;
	return rewriteLayoutDestinations(wbll, (raw) => {
		const leading = raw.match(/^\s*/)?.[0] ?? "";
		const trailing = raw.match(/\s*$/)?.[0] ?? "";
		const trimmed = raw.trim();
		if (!trimmed) return raw;
		const { target, suffix } = splitDestinationSuffix(trimmed);
		if (target.includes("@")) return raw;
		const uuidMatch = target.match(/^\/?([xwapc][0-9a-zA-Z]{21,22})$/i);
		if (!uuidMatch) return raw;
		const element = portal.find?.(session, uuidMatch[1]);
		if (!element || !isPortalDescendant(portal, element)) return raw;
		const pathname = element.pathname(session);
		if (!pathname) return raw;
		const matches = findExactTreeMatches(portal, session, pathname);
		if (matches.length !== 1 || matches[0] !== element) return raw;
		return `${leading}${pathname}${suffix}${trailing}`;
	});
}

/**
 * Normalizes unambiguous local slug paths in WBLL destination symbols back to
 * canonical element UUIDs on save, returning warnings for unresolved or ambiguous paths.
 */
function normalizeLayoutSlugPaths(wbll, portal, session, defaultLanguage = portal?.langs?.[0] || "en") {
	if (typeof wbll !== "string" || !wbll || !portal) return { layout: wbll, warnings: [] };
	const warnings = [];
	const seenWarnings = new Set();
	const isItalian = session?.placeholders?.get("@@stwlanguage") === "it";
	const warn = (en, it) => {
		const msg = isItalian ? it : en;
		if (!seenWarnings.has(msg)) {
			seenWarnings.add(msg);
			warnings.push(msg);
		}
	};
	const defaultLang = defaultLanguage;
	const currentLang = session?.placeholders?.get("@@stwlanguage");
	const defaultSession = currentLang && currentLang !== defaultLang
		? { ...session, placeholders: new Map([...session.placeholders, ["@@stwlanguage", defaultLang]]) }
		: null;

	const layout = rewriteLayoutDestinations(wbll, (raw) => {
		const leading = raw.match(/^\s*/)?.[0] ?? "";
		const trailing = raw.match(/\s*$/)?.[0] ?? "";
		const trimmed = raw.trim();
		if (!trimmed || trimmed === "." || trimmed === "/") return raw;
		if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(trimmed)) return raw;
		const { target, suffix } = splitDestinationSuffix(trimmed);
		if (!target || target.includes("@")) return raw;
		if (!target.startsWith("/") || /^\/?[xwapc][0-9a-zA-Z]{21,22}$/i.test(target)) return raw;
		if (/^\/(?:stw|wbol|media|styles|scripts|schemas|\.well-known)(?:\/|$)|^\/(?:favicon\.ico|robots\.txt|sitemap\.xml)$/i.test(target)) {
			return raw;
		}
		const cleanPath = target.length > 1 ? target.replace(/\/+$/, "") : target;
		const matches = findExactTreeMatches(portal, session, cleanPath);
		if (matches.length === 1) {
			return `${leading}${matches[0].uuid}${suffix}${trailing}`;
		}
		if (matches.length > 1) {
			warn(
				`Layout path "${cleanPath}" matches multiple elements and was kept as-is.`,
				`Il percorso layout "${cleanPath}" corrisponde a più elementi ed è stato lasciato invariato.`
			);
			return raw;
		}
		const resolved = portal.resolve?.(session, cleanPath);
		if (resolved && Array.isArray(resolved.trail) && resolved.trail.slice(0, -1).some((entry) => entry.node !== entry.target)) {
			return raw;
		}
		if (defaultSession) {
			const defaultMatches = findExactTreeMatches(portal, defaultSession, cleanPath);
			if (defaultMatches.length === 1) {
				return `${leading}${defaultMatches[0].uuid}${suffix}${trailing}`;
			}
			if (defaultMatches.length > 1) {
				warn(
					`Layout path "${cleanPath}" matches multiple elements and was kept as-is.`,
					`Il percorso layout "${cleanPath}" corrisponde a più elementi ed è stato lasciato invariato.`
				);
				return raw;
			}
		}
		warn(
			`Layout path "${cleanPath}" was not found and was kept as-is.`,
			`Il percorso layout "${cleanPath}" non è stato trovato ed è stato lasciato invariato.`
		);
		return raw;
	});
	return { layout, warnings };
}
//#endregion

export {
	EmbedFetchError,
	FLAGS,
	STWLayout,
	humanizeLayoutUuids,
	normalizeLayoutSlugPaths,
	numberFormatSpec,
	parseSettingBoolean,
	readSettings
};
