/**
 * @fileoverview Defines the tabs content element.
 *
 * Loads localized tab options, resolves referenced content through the shared
 * index, and renders the selected content panels.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwTabs
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { newId } from "../stwComponents/stwIds.js";

class STWTabs extends STWContent {
	icon = "window-restore";
	options = [];

	constructor(content) {
		super(content, { mode: "horizontal" });
		if (content.options)
			content.options.forEach(
				(option) => this.options.push({ name: new Map(Object.entries(option.name || {})), ref: option.ref || "", parameters: option.parameters || "" })
			);
	}

	async render(request, session, records) {
		const layout = this.getLayout(session);
		const placeholders = new Map(session.placeholders);
		placeholders.set("@@stworigin", this.uuid);
		const { settings, scripts } = await layout.render(records.fields, placeholders, session, "", this.uuid, `stwFA${this.uuid}`);
		const search = new URL(request.url).search;
		let body = "<div>", id = "", href = "";
		for (const option of this.options) {
			if ((option.ref || "-") === "-")
				body += `<dt style="flex-grow: 1;"></dt>`;
			else {
				const element = session.portal.find(session, option.ref || "");
				if (element instanceof STWContent && (element.isVisible(session) & 1)) {
					const name = localizedValue(option.name, session) || (element ? element.localize(session, "name") : option.ref);
					const contentSearch = option.parameters ? `${search}${search ? "&" : "?"}${option.parameters.replace(/^[?&]/, "")}` : search;
					const contentHref = `${element.uuid}${contentSearch}`;
					body += `<dt data-ref="${element.uuid}" data-href="${contentHref}"${id ? "" : ' class="stwSelected"'}>${name}${await closable(session, element.uuid)}</dt>`;
					if (!id) {
						id = element.uuid;
						href = contentHref;
					}
				}
			}
		}
		if (!id)
			return "";
		body += `</div><dd><article id="${newId("c")}" href="${href}"><i class="fa-light fa-loader fa-spin stwLoading"></i></article></dd>`;
		const mode = settings.get("mode") || "horizontal";
		return `<dl class="stw${String(mode)[0].toUpperCase()}Tabs">${body}</dl>
<script name="STWTabs" onload="fnSTWTabs(this)">
 function fnSTWTabs(script) {
	const tabs = script.closest("article");
	const list = tabs.querySelector("dl");
	const panel = list.querySelector("dd");
	const setCollapsed = collapsed => {
		panel.hidden = collapsed;
		list.classList.toggle("stwTabsCollapsed", collapsed);
		if (tabs.parentElement?.id === "leftPanel" && list.classList.contains("stwVTabs") &&
			document.body.classList.contains("stwStudioPage"))
			tabs.parentElement.classList.toggle("stwStudioTabsCollapsed", collapsed);
	};
	list.addEventListener("click", event => {
    event.stopImmediatePropagation();
    
    if (event.target.tagName === "I" && event.target.classList.contains("fa-xmark")) {
		const closing = event.target.closest("dt");
		if (!closing.classList.contains("stwSelected")) {
			closing.remove();
			return;
		}
		let next = closing.previousElementSibling;
		while (next && !next.hasAttribute("data-ref")) next = next.previousElementSibling;
		if (!next) {
			next = closing.nextElementSibling;
			while (next && !next.hasAttribute("data-ref")) next = next.nextElementSibling;
		}
		closing.remove();
		if (next) next.click();
		else {
			setCollapsed(false);
			panel.replaceChildren();
		}
		return;
    }

    const target = event.target.closest("dt");
    if (target && target.hasAttribute("data-ref")) {
		if (target.classList.contains("stwSelected")) {
			setCollapsed(!panel.hidden);
		} else {
       setCollapsed(false);
       const placeholder = document.createElement("article");
       const uuid = crypto.randomUUID ? crypto.randomUUID() :
          Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
       placeholder.id = _newId(uuid, "c");
       panel.replaceChildren(placeholder);
       event.currentTarget.querySelector("dt.stwSelected")?.classList.remove("stwSelected");
       target.classList.add("stwSelected");
       stwWS.send(JSON.stringify({ method: "PATCH", resource: target.getAttribute("data-href"), options: { placeholder: placeholder.id } }));
		}
    }
	});
 }
<\/script>${scripts || ""}`;

		async function closable(session2, id2) {
			const tab = STWIndex.get(id2);
			if (tab instanceof STWContent) {
				const layout2 = tab.getLayout(session2);
				const settings2 = (await layout2.render([], session2.placeholders, session2)).settings;
				if (settings2.get("closable") === true)
					return `&emsp;<i class="fa-light fa-xmark"></i>`;
			}
			return "";
		}
	}
}

registerElement("Tabs", STWTabs);

export {
	STWTabs
};
