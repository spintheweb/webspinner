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
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent, loadOptions, optionIsVisible } from "../stwElements/stwContent.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { newId } from "../stwComponents/stwIds.js";
import { STWLayout, parseSettingBoolean } from "../stwComponents/stwWBLL.js";

class STWTabs extends STWContent {
	icon = "window-restore";
	options = [];

	constructor(content) {
		super(content, { mode: "horizontal" });
		this.options = loadOptions(content.options || []);
	}

	async render(request, session, records) {
		const layout = this.getLayout(session);
		const placeholders = new Map(session.placeholders);
		placeholders.set("@@stworigin", this.uuid);
		const { settings, scripts } = await layout.render(records.fields, placeholders, session, "", this.uuid, `stwFA${this.uuid}`);
		const search = new URL(request.url).search;
		let body = "<div>", id = "";
		for (const option of this.options) {
			if (!optionIsVisible(option, session, true)) continue;
			if ((option.ref || "-") === "-")
				body += `<dt style="flex-grow: 1;"></dt>`;
			else {
				const element = session.portal.find(session, option.ref || "");
				if (element instanceof STWContent && (element.isVisible(session) & 1)) {
					const name = localizedValue(option.name, session, this.getLocalizationDefaultLanguage(session)) ||
						(element ? element.localize(session, "name") : option.ref);
					const contentSearch = option.parameters ? `${search}${search ? "&" : "?"}${option.parameters.replace(/^[?&]/, "")}` : search;
					const contentHref = `${element.uuid}${contentSearch}`;
					body += `<dt data-ref="${element.uuid}" data-href="${contentHref}"${id ? "" : ' class="stwSelected"'}><span class="stwTabLabel">${name}</span>${await closable(session, element.uuid)}</dt>`;
					if (!id)
						id = element.uuid;
				}
			}
		}
		if (!id)
			return "";
		// The tabs script requests the selected (or remembered) tab content.
		body += `</div><dd><article id="${newId("c")}"><i class="fa-light fa-loader fa-spin stwLoading"></i></article></dd>`;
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
	const stateKey = "stwTabs:" + tabs.id;
	const tabList = () => [...list.querySelectorAll("dt[data-ref]")];
	const saveState = () => {
		const selected = list.querySelector("dt.stwSelected");
		try {
			sessionStorage.setItem(stateKey, JSON.stringify({
				ref: selected?.getAttribute("data-ref"), index: tabList().indexOf(selected), collapsed: panel.hidden
			}));
		} catch {}
	};
	let state = null;
	try { state = JSON.parse(sessionStorage.getItem(stateKey) || "null"); } catch {}
	let selected = list.querySelector("dt.stwSelected");
	if (state?.ref) {
		const candidates = tabList();
		const remembered = candidates[state.index]?.getAttribute("data-ref") === state.ref ? candidates[state.index] :
			candidates.find(tab => tab.getAttribute("data-ref") === state.ref);
		if (remembered && remembered !== selected) {
			selected?.classList.remove("stwSelected");
			remembered.classList.add("stwSelected");
			selected = remembered;
		}
	}
	const initial = panel.querySelector("article");
	if (selected && initial && typeof stwWS !== "undefined" && stwWS && stwWS.readyState === 1)
		stwWS.send(JSON.stringify({ method: "PATCH", resource: selected.getAttribute("data-href"), options: { placeholder: initial.id }, search: location.search }));
	if (state?.collapsed) setCollapsed(true);
	list.addEventListener("click", event => {
    if (handleClick(event)) {
		event.stopImmediatePropagation();
		saveState();
    }
	});
	function handleClick(event) {
    if (event.target.tagName === "I" && event.target.classList.contains("fa-xmark")) {
		const closing = event.target.closest("dt");
		if (!closing.classList.contains("stwSelected")) {
			closing.remove();
			return true;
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
		return true;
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
       if (typeof stwWS !== "undefined" && stwWS && stwWS.readyState === 1)
          stwWS.send(JSON.stringify({ method: "PATCH", resource: target.getAttribute("data-href"), options: { placeholder: placeholder.id }, search: location.search }));
		}
		return true;
    }
    return false;
	}
 }
<\/script>${scripts || ""}`;

		async function closable(session2, id2) {
			const tab = STWIndex.get(id2);
			if (tab instanceof STWContent) {
				const layout2 = tab.getLayout(session2);
				if (layout2 instanceof STWLayout) {
					const settings2 = (await layout2.render([], session2.placeholders, session2)).settings;
					if (settings2.has("closable") && parseSettingBoolean(settings2.get("closable")))
						return `<i class="fa-light fa-xmark"></i>`;
				}
			}
			return "";
		}
	}
}

registerElement("Tabs", STWTabs);

export {
	STWTabs
};
