/**
 * @fileoverview Defines the menu content element.
 *
 * Loads nested localized menu options and renders them as a navigable content
 * element.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwMenus
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent, loadOptions, optionIsVisible } from "../stwElements/stwContent.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";
import { newId } from "../stwComponents/stwIds.js";
import { WBPL } from "../stwComponents/stwWBPL.js";

class STWMenus extends STWContent {
	icon = "bars";
	options = [];

	constructor(content) {
		super(content);
		this.options = loadOptions(content.options || []);
	}

	toLocalizedJSON(session) {
		return {
			...super.toLocalizedJSON(session),
			options: this.options.map((option) => ({
				...option,
				name: Object.fromEntries(option.name)
			}))
		};
	}

	async render(request, session, _records, _placeholders, ref) {
		const layout = this.getLayout(session);
		const placeholders = new Map(session.placeholders);
		placeholders.set("@@stworigin", this.uuid);
		const firstRender = await layout.render([], placeholders, session, "", this.uuid, `stwFA${this.uuid}`);
		const settings = firstRender.settings;
		const isModal = (ref || this).section === "modal";

		const items = this.options.map(option => subrender(option, false, true)).filter(Boolean);
		let body = items.map(item => item.html).join("");
		body = body.replace(/(^(<li><hr><\/li>)+|(<li><hr><\/li>)+$)/g, "");
		if (settings.has("vertical") && items.some(item => item.actionable))
			return `<nav><menu><li style="width:3rem"><div><i class="fa-light fa-bars"></i></div><menu>${body}</menu></li></menu></nav>${firstRender.scripts || ""}`;
		return `<nav><menu>${body}</menu></nav>${firstRender.scripts || ""}`;

		function subrender(option, iteration = false, inherited = false) {
			const visible = optionIsVisible(option, session, inherited);
			if (!visible) return null;
			let element = session.portal.find(session, option.ref || "");
			let href = option.ref;
			const parameters = option.parameters || "";

			if (element && "mainpage" in element && element.mainpage) {
				const mainPage = session.portal.find(session, element.mainpage);
				if (mainPage && (mainPage.isVisible(session) & 1)) {
					element = mainPage;
					href = mainPage.pathname(session);
				} else {
					href = "";
				}
			} else if (element) {
				href = element.pathname(session);
			}

			if (href && parameters) {
				href += `${href.includes("?") ? "&" : "?"}${parameters.replace(/^[?&]/, "")}`;
			}

			const name = WBPL(localizedValue(option?.name, session) || element?.localize(session, "name") || href || "-", placeholders);

			if (name === "-" && (settings.has("vertical") || isModal))
				return { html: "<li><hr></li>", actionable: false };
			if (name === "-")
				return !iteration ? { html: `<li class="stwNotOption" style="flex-grow:1" data-stw-menu-spacer></li>`, actionable: false } : null;
			if (element && !(element.isVisible(session) & 1)) return null;
			if (element instanceof STWContent) {
				const search = new URL(request.url).search;
				const contentSearch = parameters ? `${search}${search ? "&" : "?"}${parameters.replace(/^[?&]/, "")}` : search;
				return { html: `<li class="stwNotOption"><article id="${newId("c")}" href="${element.uuid}${contentSearch}"></article></li>`, actionable: true };
			}
			const children = (option.options || []).map(child => subrender(child, true, visible)).filter(Boolean);
			if (children.some(child => child.actionable)) {
				const arrow = iteration || settings.has("vertical") ? "right" : "down";
				return { html: `<li><div>${name} <i class="fa-light fa-angle-${arrow}"></i></div><menu>${children.map(child => child.html).join("")}</menu></li>`, actionable: true };
			}
			if (href)
				return { html: `<li><div><a href="${href}">${name}</a></div></li>`, actionable: true };
			return null;
		}
	}
}

registerElement("Menus", STWMenus);

export {
	STWMenus
};
