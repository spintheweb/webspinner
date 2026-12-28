/**
 * @fileoverview Defines the abstract Spin the Web content element.
 *
 * Provides shared content metadata, localized layout handling, session state,
 * connector execution, response rendering, visibility behavior, and runtime
 * updates for concrete content elements.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwContent
 * @requires ../stwComponents/stwConnectors.js
 * @requires ./stwElement.js
 * @requires ../stwComponents/stwWBLL.js
 * @requires ../stwComponents/stwResponse.js
 * @requires ../stwComponents/stwConfig.js
 * @requires ../stwComponents/stwLocalization.js
 * @requires ../stwComponents/stwDialogLabels.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWConnectors } from "../stwComponents/stwConnectors.js";
import { STWElement } from "./stwElement.js";
import { STWLayout, parseSettingBoolean } from "../stwComponents/stwWBLL.js";
import { PlaceholderMap } from "../stwComponents/stwWBPL.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { debugLog } from "../stwComponents/stwConfig.js";
import { localizedEntry } from "../stwComponents/stwLocalization.js";
import { dialogLabels, escapeAttribute } from "../stwComponents/stwDialogLabels.js";

function loadOptions(options) {
	return options.map(option => ({
		name: new Map(Object.entries(option.name || {})),
		ref: option.ref || "",
		parameters: option.parameters || "",
		visibility: { ...option.visibility },
		...(Array.isArray(option.options) ? { options: loadOptions(option.options) } : {})
	}));
}

function optionIsVisible(option, session, inherited) {
	const visibility = option.visibility || {};
	if (!Object.keys(visibility).length) return Boolean(inherited);
	const matching = session.roles.filter(role => Object.hasOwn(visibility, role));
	return matching.length ? matching.some(role => visibility[role]) : Boolean(inherited);
}

class STWContent extends STWElement {
	#layoutErrors = new Map();
	cssClass;
	section;
	sequence;
	connector;
	query;
	params;
	layout;
	stateful;
	contentType;

	constructor(content) {
		super(content);
		this.type = content.subtype;
		this.cssClass = content.class || "";
		this.section = content.section || "";
		this.sequence = content.sequence || 0;
		this.connector = content.connector || "";
		this.query = content.query || "";
		this.params = content.params || "";
		this.stateful = content.stateful || false;
		this.contentType = content.contentType || "text/html; charset=utf-8";

		if (!["Text", "Resource", "Shortcut"].includes(this.type) && content.layout) {
			this.layout = new Map();
			for (const [lang, wbll] of Object.entries(content.layout)) {
				try {
					this.layout.set(lang, new STWLayout(wbll));
				} catch (error) {
					this.layout.set(lang, { wbll });
					this.#layoutErrors.set(lang, new SyntaxError(`${this.type} (${this.name.entries().next().value}) \xA7${this.section}.${this.sequence} [${this.uuid}] \u2514 Layout: ${error.message}`));
				}
			}
		} else if (content.layout) {
			this.layout = new Map(Object.entries(content.layout || {}));
		}
	}

	toLocalizedJSON(session) {
		return {
			...super.toLocalizedJSON(session),
			type: this.type,
			cssClass: this.cssClass,
			section: this.section,
			sequence: this.sequence,
			connector: this.connector,
			command: this.query,
			params: this.params,
			layout: this.localizeValue(this.layout, session),
			contentType: this.contentType
		};
	}

	/** Content elements always report true (see STWElement.isContent). */
	get isContent() {
		return true;
	}

	/** A missing localized content field is an empty string, not the text "undefined". */
	get missingLocalization() {
		return "";
	}

	getLayout(session, defaultLayout = "") {
		const [language, selected] = localizedEntry(this.layout, session, this.getLocalizationDefaultLanguage(session)) || [];
		const layoutError = this.#layoutErrors.get(language);
		if (layoutError) throw layoutError;
		if (!selected || selected.justSettings && defaultLayout)
			return new STWLayout((selected?.wbll || "") + defaultLayout);
		return selected;
	}

	async serve(request, session, ref) {
		return STWConnectors.withContent(this, () => this.serveContent(request, session, ref));
	}

	async serveContent(request, session, ref) {
		if (!(this.isVisible(session) & 1) || (ref && !(ref.isVisible(session) & 1)))
			return secureResponse(null, { status: 204 });
		if (ref) {
			debugLog(
				`${(new Date()).toISOString()}: ${ref.uuid === this.uuid ? " \u25CF" : "\u2502\u2514"} ${this.pathname(session)}  ${this.type}@${this.section ? `${this.section}.${this.sequence}` : "embedded"} [${this.uuid}]`
			);
		} else {
			debugLog(
				`${(new Date()).toISOString()}: \u251C\u2500 ${this.pathname(session)}  ${this.type}@${this.section ? `${this.section}.${this.sequence}` : "embedded"} [${this.uuid}]`
			);
		}
		const content = this;
		let settings, HTML, records;
		try {
			const layout = this.getLayout(session);
			const orderKey = ref?.uuid || this.uuid;
			const orderBy = typeof session.getOrderBy === "function" ? session.getOrderBy(orderKey) : "";
			const contentPlaceholders = new PlaceholderMap(session.placeholders);
			if (orderBy) contentPlaceholders.set("@stworderby", orderBy);
			else contentPlaceholders.delete("@stworderby");
			const querySession = Object.assign(Object.create(Object.getPrototypeOf(session)), session, {
				placeholders: contentPlaceholders
			});
			records = await STWConnectors.command(querySession, this);
			records.fields = records.fields.filter((field) => !field.toLowerCase().startsWith("stw"));
			const placeholders = new Map(querySession.placeholders);
			placeholders.set("@@stwrows", String(records.rows.length));
			if (records.rows.length)
				records.fields.forEach((field) => {
					const value = records.rows[0]?.[field];
					placeholders.set(`@@${field.toLowerCase()}`, value === 0 ? "0" : value || "");
				});
			settings = (await layout.render(records.fields, placeholders, querySession)).settings;
			if (settings.get("visible") === "false")
				return secureResponse(null, { status: 204 });
			HTML = await this.render(request, querySession, records, placeholders, ref, settings);
			if (HTML?.includes("data-stw-action-token") && !/<form\b/i.test(HTML)) {
				HTML = `<form id="stwFA${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}"></form>${HTML}`;
			}
			const effectiveSection = (ref || this).section;
			const isPromotedModal = Boolean(ref) && ["modal", "modeless", "message"].includes(effectiveSection) && effectiveSection !== this.section && this.type !== "Menus";
			// caption, header, footer and nodata may contain HTML by design and are emitted as authored.
			// Only `style` is attribute-escaped.
			const heading = settings.has("caption")
				? settings.get("caption")
				: isPromotedModal ? (this.localize(session, "name") || this.type) : "";
			if (!HTML) {
				HTML = settings.has("nodata") ? `<article id="${this.uuid}" data-sequence="${this.sequence}" data-stw-pathname="${escapeAttribute(this.pathname(session))}" class="stwNoData">${settings.get("nodata") || ""}</article>` : "";
			} else {
				const style = settings.get("style");
				const styleAttr = typeof style === "string" && style.trim()
					? ` style="${escapeAttribute(style.trim())}"`
					: "";
				HTML = `<article tabindex="0" id="${this.uuid}" data-sequence="${this.sequence}" data-stw-pathname="${escapeAttribute(this.pathname(session))}" class="${(ref || this).cssClass || "stw" + this.type}"${styleAttr}>\n${heading ? `<h1${collapsible()}>${heading}${dialogControls(effectiveSection)}</h1>` : ""}\n${settings.has("header") ? `<header>${settings.get("header") || ""}</header>` : ""}\n<section>${HTML}</section>\n${settings.has("footer") ? `<footer>${settings.get("footer") || ""}</footer>` : ""}\n</article>`;
			}
		} catch (error) {
			return this.errorResponse(error, session, ref);
		}
		const data = {
			method: "PUT",
			pathname: this.pathname(session),
			id: this.uuid,
			section: (ref || this).section,
			sequence: (ref || this).sequence,
			error: false,
			body: HTML
		};
		return secureResponse(JSON.stringify(data), { headers: { "Content-Type": this.contentType } });
		function collapsible() {
			return settings.has("collapsible") ? ` class="stwExpanded" onclick="stwToggleCollapse(event)"` : "";
		}
		function dialogControls(section) {
			if (["modal", "modeless", "message"].includes(section) === false) return "";
			// Labels come from the localized STW Commons dialog labels, never from code (see stwDialogLabels.js).
			const labels = dialogLabels(session, content);
			const labelAttrs = (label, extra = "") => label ? ` title="${escapeAttribute(label)}" aria-label="${escapeAttribute(label)}"${extra}` : "";
			const expandIcon = ["modal", "modeless"].includes(section) && settings.has("expandable") && parseSettingBoolean(settings.get("expandable"))
				? ` <i class="fa-light fa-expand stwDialogExpand" role="button" tabindex="0"${labelAttrs(labels.expand, `${labels.expand ? ` data-stw-label-expand="${escapeAttribute(labels.expand)}"` : ""}${labels.restore ? ` data-stw-label-restore="${escapeAttribute(labels.restore)}"` : ""}`)} onclick="stwToggleDialogExpand(event)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();stwToggleDialogExpand(event)}"></i>`
				: "";
			const closeIcon = ` <i class="fa-light fa-xmark" role="button" tabindex="0"${labelAttrs(labels.close)} onclick="this.closest('dialog').close()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.closest('dialog').close()}"></i>`;
			return `${expandIcon}${closeIcon}`;
		}
	}

	async errorResponse(error, session, ref) {
		const { errorContent } = await import("../stwContents/stwError.js");
		return errorContent.serve(null, session, {
			content: this,
			section: (ref || this).section,
			sequence: (ref || this).sequence,
			error
		});
	}

	async render(_request, _session, _records, _placeholders, _ref, _settings) {
		return `Render ${this.constructor.name}`;
	}

	update(session, data) {
		const isRawLayout = ["Text", "Resource", "Shortcut"].includes(this.type);
		const layout = typeof data.layout === "string"
			? isRawLayout ? data.layout : new STWLayout(data.layout)
			: undefined;
		super.update(session, data);
		this.cssClass = data.cssClass ?? this.cssClass;
		this.section = data.section ?? this.section;
		this.sequence = data.sequence ?? this.sequence;
		this.connector = data.connector ?? this.connector;
		this.query = data.query ?? data.command ?? this.query;
		this.params = data.params ?? this.params;
		this.contentType = data.contentType ?? this.contentType;
		if (layout !== undefined) {
			const language = session.placeholders.get("@@stwlanguage");
			const defaultLanguage = this.getLocalizationDefaultLanguage(session);
			const emptyLayout = isRawLayout ? layout === "" : data.layout.trim() === "";
			this.layout ??= new Map();
			if (emptyLayout && defaultLanguage && language !== defaultLanguage)
				this.layout.delete(language);
			else
				this.layout.set(language, layout);
			this.#layoutErrors.delete(language);
		}
	}
}

export {
	STWContent,
	loadOptions,
	optionIsVisible
};
