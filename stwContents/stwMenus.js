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
 * @license AGPL-3.0-or-later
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
		const defaultLanguage = this.getLocalizationDefaultLanguage(session);
		const placeholders = new Map(session.placeholders);
		placeholders.set("@@stworigin", this.uuid);
		const firstRender = await layout.render([], placeholders, session, "", this.uuid, `stwFA${this.uuid}`);
		const settings = firstRender.settings;
		const isModal = (ref || this).section === "modal";
		const mode = settings.get("mode") === "vertical" ? "vertical"
			: settings.get("mode") === "horizontal" ? "horizontal"
				: "responsive";
		const vertical = mode === "vertical";

		const items = cleanSeparators(this.options.map(option => subrender(option, false, true)).filter(Boolean));
		const body = items.map(item => item.html).join("");
		const actionable = items.some(item => item.actionable);
		const scripts = (actionable ? menuScript : "") + (firstRender.scripts || "");
		if (isModal)
			return `<nav${vertical ? ' class="stwModalVerticalMenu"' : ""}><menu>${body}</menu></nav>${scripts}`;
		if (!actionable)
			return `<nav><menu>${body}</menu></nav>${scripts}`;
		const trigger = vertical ? "" : `<div><button type="button" aria-label="Menu" aria-expanded="false" onclick="stwToggleMenu(event)"><i class="fa-light fa-bars" aria-hidden="true"></i></button></div>`;
		return `<nav class="stwMenusNav${vertical ? " stwVerticalMenu" : ""}" data-stw-menu="${mode}"><menu><li class="stwMenuRoot">${trigger}<menu class="stwMenuItems">${body}</menu></li></menu></nav>${scripts}`;

		function subrender(option, iteration = false, inherited = false) {
			const visible = optionIsVisible(option, session, inherited);
			if (!visible) return null;
			let resolved = session.portal.resolve?.(session, option.ref || "");
			let element = resolved ? resolved.node : session.portal.find(session, option.ref || "");
			let target = resolved ? resolved.target : element;
			let href = option.ref;
			const parameters = option.parameters || "";

			if (target && "mainpage" in target && (element?.mainpage || target.mainpage)) {
				const isShortcut = element !== target;
				const mainPageResolved = resolved?.resolveMainpage?.(session);
				const mainPage = mainPageResolved ? mainPageResolved.target : session.portal.find(session, element?.mainpage || target.mainpage);
				if (mainPage && (mainPageResolved ? mainPageResolved.isVisible(session) : (mainPage.isVisible(session) & 1))) {
					element = mainPageResolved?.node || mainPage;
					target = mainPage;
					if (mainPageResolved) resolved = mainPageResolved;
					href = isShortcut && mainPageResolved
						? mainPageResolved.pathname(session)
						: (session.portal.pathnameFor?.(session, mainPage, session.mountTrail) ?? mainPage.pathname(session));
				} else {
					href = "";
				}
			} else if (target) {
				href = (element !== target)
					? resolved.pathname(session)
					: (session.portal.pathnameFor?.(session, target, session.mountTrail) ?? target.pathname(session));
			}

			if (href && parameters) {
				href += `${href.includes("?") ? "&" : "?"}${parameters.replace(/^[?&]/, "")}`;
			}

			const name = WBPL(localizedValue(option?.name, session, defaultLanguage) ||
				element?.localize(session, "name") || href || "-", placeholders);

			if (name === "-" && (vertical || isModal))
				return { html: "<li><hr></li>", actionable: false, separator: true };
			if (name === "-")
				return {
					html: !iteration ? `<li class="stwNotOption" style="flex-grow:1" data-stw-menu-spacer></li>` : `<li data-stw-menu-separator hidden><hr></li>`,
					actionable: false,
					separator: iteration
				};
			if (target && (resolved ? !resolved.isVisible(session) : !(target.isVisible(session) & 1))) return null;
			if (target instanceof STWContent) {
				const search = new URL(request.url).search;
				const contentSearch = parameters ? `${search}${search ? "&" : "?"}${parameters.replace(/^[?&]/, "")}` : search;
				return { html: `<li class="stwNotOption"><article id="${newId("c")}" href="${target.uuid}${contentSearch}"></article></li>`, actionable: true };
			}
			const children = cleanSeparators((option.options || []).map(child => subrender(child, true, visible)).filter(Boolean));
			if (children.some(child => child.actionable)) {
				const arrow = iteration || vertical ? "right" : "down";
				return { html: `<li><div role="button" tabindex="0" aria-expanded="false" onclick="stwToggleMenu(event)" onkeydown="stwToggleMenu(event)">${name} <i class="fa-light fa-angle-${arrow}"${iteration ? "" : " data-stw-menu-arrow"}></i></div><menu>${children.map(child => child.html).join("")}</menu></li>`, actionable: true };
			}
			if (href)
				return { html: `<li><div><a href="${href}">${name}</a></div></li>`, actionable: true };
			return null;
		}
	}
}

function cleanSeparators(items) {
	const cleaned = [];
	let pendingSeparator = null;
	for (const item of items) {
		if (item.separator) {
			if (cleaned.length) pendingSeparator = item;
			continue;
		}
		if (pendingSeparator) {
			cleaned.push(pendingSeparator);
			pendingSeparator = null;
		}
		cleaned.push(item);
	}
	return cleaned;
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

function _stwIsMenuSeparator(child) {
	return child.hasAttribute("data-stw-menu-spacer") ||
		child.hasAttribute("data-stw-menu-separator") || child.firstElementChild?.tagName === "HR";
}

function stwCleanMenu(root) {
	if (!root) return;
	const lists = root.matches?.("menu") ? [root] : [...root.querySelectorAll("menu")];
	for (const list of lists) {
		let hasVisibleBefore = false;
		let pendingSeparator = null;
		for (const child of [...list.children]) {
			if (child.firstElementChild?.tagName === "HR" || child.hasAttribute?.("data-stw-menu-separator")) {
				if (hasVisibleBefore) {
					pendingSeparator?.remove();
					pendingSeparator = child;
				} else {
					child.remove();
				}
				continue;
			}
			if (child.hidden) {
				child.remove();
				continue;
			}
			if (pendingSeparator && !pendingSeparator.hasAttribute?.("data-stw-menu-separator"))
				pendingSeparator.hidden = false;
			pendingSeparator = null;
			hasVisibleBefore = true;
		}
		pendingSeparator?.remove();
	}
}

function _stwUpdatePortalLayout(menus = [...document.querySelectorAll("nav[data-stw-menu]")]) {
	if (_stwMenusInStudio()) return;
	const compact = window.matchMedia("(max-width: 1024px)").matches;
	const previous = new Map(menus.map(menu => [menu, menu.classList.contains("stwVerticalMenu")]));
	for (const menu of menus) {
		const vertical = menu.dataset.stwMenu === "vertical" || (compact && menu.dataset.stwMenu !== "horizontal");
		_stwSetMenuMode(menu, vertical);
		if (previous.get(menu) !== vertical) _stwCloseMenu(menu.querySelector(".stwMenuRoot"));
		for (const list of menu.querySelectorAll("menu")) {
			const children = [...list.children];
			if (!vertical) {
				children.forEach(child => {
					if (_stwIsMenuSeparator(child)) child.hidden = child.hasAttribute("data-stw-menu-separator");
				});
				continue;
			}
			let hasVisibleBefore = false;
			let pendingSeparator = null;
			for (const child of children) {
				if (_stwIsMenuSeparator(child)) {
					child.hidden = true;
					if (hasVisibleBefore) pendingSeparator = child;
					continue;
				}
				if (child.hidden) continue;
				if (pendingSeparator) {
					pendingSeparator.hidden = false;
					pendingSeparator = null;
				}
				hasVisibleBefore = true;
			}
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
				item.querySelector(":scope > div > button, :scope > div[role='button']")?.focus();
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
