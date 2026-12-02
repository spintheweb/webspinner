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
		const actionable = items.some(item => item.actionable);
		const scripts = (actionable ? menuScript : "") + (firstRender.scripts || "");
		if (isModal && settings.has("vertical") && actionable)
			return `<nav><menu><li style="width:3rem"><div><i class="fa-light fa-bars"></i></div><menu>${body}</menu></li></menu></nav>${scripts}`;
		if (!actionable || isModal)
			return `<nav><menu>${body}</menu></nav>${scripts}`;
		const vertical = settings.has("vertical");
		return `<nav class="stwMenusNav${vertical ? " stwVerticalMenu" : ""}" data-stw-menu="${vertical ? "vertical" : "horizontal"}"><menu><li class="stwMenuRoot"><div><button type="button" aria-label="Menu" aria-expanded="false" onclick="stwToggleMenu(event)"><i class="fa-light fa-bars" aria-hidden="true"></i></button></div><menu class="stwMenuItems">${body}</menu></li></menu></nav>${scripts}`;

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
				return {
					html: !iteration ? `<li class="stwNotOption" style="flex-grow:1" data-stw-menu-spacer></li>` : `<li data-stw-menu-separator hidden><hr></li>`,
					actionable: false
				};
			if (element && !(element.isVisible(session) & 1)) return null;
			if (element instanceof STWContent) {
				const search = new URL(request.url).search;
				const contentSearch = parameters ? `${search}${search ? "&" : "?"}${parameters.replace(/^[?&]/, "")}` : search;
				return { html: `<li class="stwNotOption"><article id="${newId("c")}" href="${element.uuid}${contentSearch}"></article></li>`, actionable: true };
			}
			const children = (option.options || []).map(child => subrender(child, true, visible)).filter(Boolean);
			if (children.some(child => child.actionable)) {
				const arrow = iteration || settings.has("vertical") ? "right" : "down";
				return { html: `<li><div role="button" tabindex="0" aria-expanded="false" onclick="stwToggleMenu(event)" onkeydown="stwToggleMenu(event)">${name} <i class="fa-light fa-angle-${arrow}"${iteration ? "" : " data-stw-menu-arrow"}></i></div><menu>${children.map(child => child.html).join("")}</menu></li>`, actionable: true };
			}
			if (href)
				return { html: `<li><div><a href="${href}">${name}</a></div></li>`, actionable: true };
			return null;
		}
	}
}

const menuScript = `<script name="STWMenus" onload="stwInitMenus(this)">
function _stwCloseMenu(item) {
	item.classList.remove("stwMenuOpen");
	item.querySelectorAll(".stwMenuOpen").forEach(child => child.classList.remove("stwMenuOpen"));
	item.querySelectorAll("[aria-expanded]").forEach(trigger => trigger.setAttribute("aria-expanded", "false"));
}

function stwToggleMenu(event) {
	if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
	event.preventDefault();
	const item = event.currentTarget.closest("li");
	const open = !item.classList.contains("stwMenuOpen");
	_stwCloseMenu(item);
	item.classList.toggle("stwMenuOpen", open);
	event.currentTarget.setAttribute("aria-expanded", String(open));
}

function _stwSetMenuMode(menu, vertical) {
	menu.classList.toggle("stwVerticalMenu", vertical);
	menu.querySelectorAll("[data-stw-menu-arrow]").forEach(arrow => {
		arrow.classList.toggle("fa-angle-right", vertical);
		arrow.classList.toggle("fa-angle-down", !vertical);
	});
}

function _stwMenusInStudio() {
	const path = window.location.pathname;
	return path === "/stws" || path.startsWith("/stws/");
}

function _stwUpdatePortalLayout(menus = [...document.querySelectorAll("nav[data-stw-menu]")]) {
	if (_stwMenusInStudio()) return;
	const compact = window.matchMedia("(max-width: 1024px)").matches;
	const previous = new Map(menus.map(menu => [menu, menu.classList.contains("stwVerticalMenu")]));
	for (const menu of menus) {
		const vertical = menu.dataset.stwMenu === "vertical" || compact;
		_stwSetMenuMode(menu, vertical);
		if (previous.get(menu) !== vertical) _stwCloseMenu(menu.querySelector(".stwMenuRoot"));
		for (const list of menu.querySelectorAll("menu")) {
			const children = [...list.children];
			const separator = child => child.hasAttribute("data-stw-menu-spacer") ||
				child.hasAttribute("data-stw-menu-separator") || child.firstElementChild?.tagName === "HR";
			const first = children.findIndex(child => !separator(child));
			const last = children.findLastIndex(child => !separator(child));
			children.forEach((child, index) => {
				if (separator(child))
					child.hidden = vertical ? index < first || index > last : child.hasAttribute("data-stw-menu-separator");
			});
		}
	}
}

var stwInitMenus = (() => {
	let dispose;
	return () => {
		if (dispose || _stwMenusInStudio() || !document.querySelector("nav[data-stw-menu]")) return;
		let pending = false;
		const screen = window.matchMedia("(max-width: 1024px)");
		const mutations = new MutationObserver(schedule);
		function schedule() {
			if (pending) return;
			pending = true;
			requestAnimationFrame(() => {
				pending = false;
				const menus = [...document.querySelectorAll("nav[data-stw-menu]")];
				_stwUpdatePortalLayout(menus);
				if (!menus.length) {
					dispose();
					dispose = undefined;
				}
			});
		}
		const click = event => {
			document.querySelectorAll(".stwMenusNav .stwMenuOpen").forEach(item => {
				if (!item.contains(event.target)) _stwCloseMenu(item);
			});
		};
		const keydown = event => {
			if (event.key !== "Escape") return;
			const menu = event.target.closest(".stwMenusNav");
			const item = menu?.querySelector(".stwMenuOpen");
			if (item) {
				_stwCloseMenu(item);
				item.querySelector(":scope > div > button, :scope > div[role='button']").focus();
				event.preventDefault();
			}
		};
		mutations.observe(document.body, { childList: true, subtree: true });
		screen.addEventListener("change", schedule);
		document.addEventListener("click", click);
		document.addEventListener("keydown", keydown);
		dispose = () => {
			mutations.disconnect();
			screen.removeEventListener("change", schedule);
			document.removeEventListener("click", click);
			document.removeEventListener("keydown", keydown);
		};
		schedule();
	};
})();
</script>`;

registerElement("Menus", STWMenus);

export {
	STWMenus
};
