/**
 * @fileoverview Defines the accordion content element.
 *
 * Renders localized, optionally linked accordion options as a Spin the Web
 * content element.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwAccordion
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent, loadOptions, optionIsVisible } from "../stwElements/stwContent.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";
import { WBPL } from "../stwComponents/stwWBPL.js";
import { newId } from "../stwComponents/stwIds.js";

class STWAccordion extends STWContent {
	icon = "bars-staggered";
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

	async render(_req, session, _records, placeholders = session.placeholders) {
		let body = "";
		const search = new URL(_req.url).search;
		this.options.forEach((option) => {
			if (!optionIsVisible(option, session, true)) return;
			const element = session.portal.find(session, option.ref || "");
			if (element instanceof STWContent && (element.isVisible(session) & 1)) {
				const name = WBPL(localizedValue(option.name, session) || element.localize(session, "name") || option.ref, placeholders);
				const contentSearch = option.parameters ? `${search}${search ? "&" : "?"}${option.parameters.replace(/^[?&]/, "")}` : search;
				body += `<dt data-ref="${element.uuid}"><i class="fa-light fa-angle-${body ? "right" : "down"}"></i>${name}</dt><dd><article id="${newId("c")}" href="${option.ref}${contentSearch}"><i class="fa-light fa-loader fa-spin stwLoading"></i></article></dd>`;
			}
		});
		if (body === "")
			return "";
		return `<dl>${body}</dl>
<script name="STWAccordion" onload="fnSTWAccordion('${this.uuid}')">
	function fnSTWAccordion(id) {
		const accordion = self.document.getElementById(id);
		const list = accordion.querySelector("dl");
		const stateKey = "stwAccordion:" + id;
		const panels = () => {
			const seen = {};
			return [...list.querySelectorAll(":scope > dt")].map(dt => {
				const ref = dt.getAttribute("data-ref");
				seen[ref] = (seen[ref] || 0) + 1;
				return { dt, key: seen[ref] > 1 ? ref + "#" + seen[ref] : ref };
			});
		};
		const setOpen = (dt, open) => {
			const icon = dt.querySelector("i");
			icon.classList.toggle("fa-angle-down", open);
			icon.classList.toggle("fa-angle-right", !open);
			dt.nextElementSibling.style.display = open ? "block" : "none";
		};
		let opened = null;
		try { opened = JSON.parse(sessionStorage.getItem(stateKey) || "null"); } catch {}
		if (Array.isArray(opened))
			panels().forEach(({ dt, key }) => setOpen(dt, opened.includes(key)));
		list.addEventListener("click", event => {
			event.stopImmediatePropagation();
			const dt = event.target.closest("dt");
			if (!dt || (event.target.tagName === "I" && !event.target.className.includes("fa-angle-"))) return;
			setOpen(dt, !dt.querySelector("i").classList.contains("fa-angle-down"));
			try {
				sessionStorage.setItem(stateKey, JSON.stringify(panels()
					.filter(({ dt }) => dt.querySelector("i").classList.contains("fa-angle-down")).map(({ key }) => key)));
			} catch {}
		});
	}
<\/script>`;
	}
}
registerElement("Accordion", STWAccordion);

export {
	STWAccordion
};
