/**
 * @fileoverview Spin the Web browser client runtime.
 *
 * Runs in the browser to handle signed server-action submissions and real-time
 * communication with Webspinner over WebSockets.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwClient
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */

let stwWS;
let stwCanStudio = false;
const stwIsEmbedded = window.self !== window.top;
const stwStudioReturnUrlKey = "stwStudioReturnUrl";
const stwStudioActiveKey = "stwStudioActive";
const stwPendingStudioBlocks = new Map();
const stwPendingStudioDeletions = new Set();
let stwPendingStudioTreeChange = false;
let stwStudioReady;
let stwResourcesReady;
const stwMessages = Object.create(null);
if (typeof window !== "undefined") window.stwMessages = stwMessages;
const stwMessageResource = "c8HsLk3VqP0aWm2NyR6DfZ0";
const stwPendingMessages = [];
const stwConfirmResource = "c4CfRm9Kp2Tx7Wn3Qv8BjY1";
const stwPendingConfirms = [];

function stwMsg(key, params) {
	let text = stwMessages[key];
	if (typeof text !== "string") return "";
	if (params && typeof params === "object") {
		for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v ?? ""));
	}
	return text;
}

function stwTemplate(id, root = document) {
	const tpl = (root && root !== document ? root.querySelector?.(`#${id}`) : null) || document.getElementById?.(id);
	return tpl?.content?.firstElementChild?.cloneNode(true) || null;
}

function stwMessage(message, severity = "info") {
	const text = message instanceof Error ? message.message : String(message ?? "");
	const level = ["info", "success", "warning", "error"].includes(severity) ? severity : "info";
	const openState = typeof WebSocket !== "undefined" ? WebSocket.OPEN : 1;
	if (stwWS && stwWS.readyState === openState && typeof stwWS.send === "function") {
		try {
			const params = new URLSearchParams({ severity: level, message: text });
			stwPendingMessages.push(text);
			stwWS.send(JSON.stringify({
				method: "PATCH",
				resource: stwMessageResource,
				options: { placeholder: "" },
				search: `?${params.toString()}`
			}));
			return true;
		} catch {
			stwPendingMessages.pop();
		}
	}
	window.alert(text);
	return false;
}

function stwConfirm(message, severity = "question") {
	const text = message instanceof Error ? message.message : String(message ?? "");
	const level = ["question", "info", "success", "warning", "error"].includes(severity) ? severity : "question";
	const openState = typeof WebSocket !== "undefined" ? WebSocket.OPEN : 1;
	if (stwWS && stwWS.readyState === openState && typeof stwWS.send === "function") {
		return new Promise((resolve) => {
			const entry = { text, resolve };
			stwPendingConfirms.push(entry);
			try {
				const params = new URLSearchParams({ severity: level, message: text });
				stwWS.send(JSON.stringify({
					method: "PATCH",
					resource: stwConfirmResource,
					options: { placeholder: "" },
					search: `?${params.toString()}`
				}));
			} catch {
				const index = stwPendingConfirms.indexOf(entry);
				if (index >= 0) stwPendingConfirms.splice(index, 1);
				resolve(Boolean(window.confirm(text)));
			}
		});
	}
	return Promise.resolve(Boolean(window.confirm(text)));
}

function toggleSidebar(event) {
	const panelId = event.currentTarget.classList.contains("fa-sidebar-flip") ? "rightPanel" : "leftPanel";
	const sidebar = document.getElementById(panelId);
	if (!sidebar) {
		console.error(`Cannot toggle missing panel: ${panelId}`);
		return;
	}
	sidebar.style.display = sidebar.style.display === "none" ? "" : "none";
}

function stwToggleCollapse(event) {
	event.preventDefault();
	const el = event.currentTarget;
	el.classList.replace("stwCollapsed", "stwExpanded") || el.classList.replace("stwExpanded", "stwCollapsed");
	if (el.classList.contains("stwCollapsed"))
		el.closest("article").querySelectorAll(":scope>:not(h1)").forEach(child => child.classList.add("stwHide"));
	else
		el.closest("article").querySelectorAll(":scope>:not(h1)").forEach(child => child.classList.remove("stwHide"));
}

function stwSC(name, value, days = 365) {
	if (value === null || value === undefined) return stwCC(name);
	const expires = new Date(Date.now() + days * 864e5).toUTCString();
	document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)};Path=/;Expires=${expires};SameSite=Lax`;
}

function stwCC(name) {
	document.cookie = `${encodeURIComponent(name)}=;Path=/;Expires=Thu, 01 Jan 1970 00:00:01 GMT;SameSite=Lax`;
}

function stwGC(name) {
	const prefix = `${encodeURIComponent(name)}=`;
	for (const part of document.cookie ? document.cookie.split("; ") : []) {
		if (part.startsWith(prefix)) return decodeURIComponent(part.slice(prefix.length));
	}
	return "";
}

function _isStudioPage() {
	return /^\/stws(?:\/|$)/.test(window.location.pathname);
}

function _isStudioUrl(url) {
	return url.origin === window.location.origin && /^\/stws(?:\/|$)/.test(url.pathname);
}

function _stwStudioReturnUrl() {
	const destination = sessionStorage.getItem(stwStudioReturnUrlKey);
	if (!destination) return null;
	const url = new URL(destination, window.location.origin);
	return url.origin === window.location.origin && !_isStudioUrl(url) ? url.href : null;
}

function _stwStudioFrame() {
	return window.stwStudioPreviewFrame?.isConnected
		? window.stwStudioPreviewFrame
		: document.getElementById("stwStudioPreview");
}

function _stwStudioPageDestination() {
	let destination = window.stwStudioPreviewUrl || _stwStudioReturnUrl() || new URL("/", window.location.origin).href;
	const preview = _stwStudioFrame();
	if (_isStudioPage() && preview?.contentWindow) {
		try {
			const previewUrl = new URL(preview.contentWindow.location.href);
			if (previewUrl.origin === window.location.origin && !_isStudioUrl(previewUrl)) destination = previewUrl.href;
		} catch (error) {
			if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
		}
	}
	return destination;
}

function _disableStudio() {
	const wasEnabled = _isStudioPage();
	const destination = _stwStudioPageDestination();
	stwCanStudio = false;
	stwStudioReady = undefined;
	stwPendingStudioBlocks.clear();
	stwPendingStudioDeletions.clear();
	stwPendingStudioTreeChange = false;
	sessionStorage.removeItem(stwStudioReturnUrlKey);
	sessionStorage.removeItem(stwStudioActiveKey);
	if (wasEnabled) {
		window.location.assign(destination);
	}
}

function _stwActionTarget(button, form, action = "") {
	const currentUrl = action === "stwlogoff" && _isStudioPage() && !stwIsEmbedded
		? _stwStudioPageDestination()
		: window.location.href;
	const target = button.dataset.stwCurrentUrl === "true"
		? new URL(currentUrl)
		: new URL(
			button.getAttribute?.("formaction") || button.formAction || form?.getAttribute?.("action") || (typeof form?.action === "string" ? form.action : "") || currentUrl,
			currentUrl
		);
	for (const [key, value] of JSON.parse(button.dataset.stwParams || "[]")) {
		target.searchParams.set(key, value);
	}
	return target;
}

function _stwNavigateAction(destination, button, returnUrl = window.location.href) {
	const destUrl = new URL(destination, window.location.href);
	if (_isStudioUrl(destUrl)) {
		if (stwIsEmbedded) {
			const fallback = new URL(returnUrl, window.location.href);
			if (!_isStudioUrl(fallback)) {
				_stwNavigateAction(fallback.href, button, fallback.href);
				return;
			}
		} else if (!_isStudioPage()) {
			const returnDestination = new URL(returnUrl, window.location.href);
			if (returnDestination.origin === window.location.origin && !_isStudioUrl(returnDestination)) {
				sessionStorage.setItem(stwStudioReturnUrlKey, returnDestination.href);
			}
		}
	}
	const currentBase = window.location.href.split("#", 1)[0];
	if (destination === window.location.href || (button.dataset.stwCurrentUrl === "true" && destination === currentBase)) {
		window.location.reload();
	} else {
		window.location.assign(destination);
	}
}

function _stwFindArticleByPath(root, pathname, rawDest = "") {
	for (const el of root?.querySelectorAll?.("article[id]") || []) {
		if (el.dataset?.stwPathname === pathname || (rawDest && el.id === rawDest) || `/${el.id}` === pathname) {
			return el;
		}
	}
	return null;
}

function _stwResolveDialogRefresh(dialog, button, form, action) {
	if (!dialog || dialog.dataset?.stwEditor === "true" || action === "stwlogon" || action === "stwlogoff") {
		return null;
	}
	const rootArticle = dialog.querySelector?.(":scope > article[id]") || null;
	const enclosingArticle = button.closest?.("article[id]") || form?.closest?.("article[id]") || rootArticle;
	if (button.dataset?.stwCurrentUrl === "true") {
		const resource = enclosingArticle?.id || button.dataset?.stwOrigin || rootArticle?.id || "";
		if (!resource) return null;
		const isRoot = !rootArticle || resource === rootArticle.id;
		const options = isRoot && dialog.dataset?.stwSection ? { section: dialog.dataset.stwSection } : {};
		const baseSearch = enclosingArticle?.dataset?.stwSearch ?? dialog.dataset?.stwSearch ?? "";
		return { resource, options, baseSearch, isBlankTarget: true, isRoot, inDialog: true, article: enclosingArticle };
	}
	const targetUrl = _stwActionTarget(button, form, action);
	if (targetUrl.origin !== window.location.origin) return null;
	const rawDest = (button.getAttribute?.("formaction") || "").split(/[?#]/, 1)[0];
	const match = _stwFindArticleByPath(dialog, targetUrl.pathname, rawDest) ||
		_stwFindArticleByPath(document, targetUrl.pathname, rawDest);
	if (!match) return null;
	const isRoot = Boolean(rootArticle && match === rootArticle);
	const options = isRoot && dialog.dataset?.stwSection ? { section: dialog.dataset.stwSection } : {};
	const inDialog = Boolean(dialog.contains?.(match));
	const baseSearch = match.dataset?.stwSearch ?? (inDialog ? dialog.dataset?.stwSearch : "") ?? "";
	return { resource: match.id, options, baseSearch, isBlankTarget: false, isRoot, inDialog, article: match, targetUrl };
}

function _stwSendDialogRefresh(refresh, search) {
	const openState = typeof WebSocket !== "undefined" ? WebSocket.OPEN : 1;
	if (stwWS && stwWS.readyState === openState && typeof stwWS.send === "function") {
		stwWS.send(JSON.stringify({
			method: "PATCH",
			resource: refresh.resource,
			options: { placeholder: "", ...refresh.options },
			search
		}));
		return true;
	}
	return false;
}

document.addEventListener("click", (event) => {
	const button = event.target?.closest?.('button[type="reset"][value="stwreset"][data-stw-action-token]');
	if (!button) return;
	const form = button.form || button.closest("form");
	const target = _stwActionTarget(button, form);
	event.preventDefault();
	form?.reset?.();
	const dialog = form?.closest?.("dialog") || button.closest?.("dialog");
	const refresh = _stwResolveDialogRefresh(dialog, button, form, "stwreset");
	if (refresh) {
		const params = new URLSearchParams(refresh.isBlankTarget ? (dialog.dataset?.stwInitialSearch ?? "") : refresh.targetUrl.search);
		for (const [key, value] of JSON.parse(button.dataset.stwParams || "[]")) {
			params.set(key, value);
		}
		const qs = params.toString();
		if (_stwSendDialogRefresh(refresh, qs ? `?${qs}` : "")) return;
	}
	_stwNavigateAction(target.href, button);
});

function _stwControlChanged(control) {
	if (control.disabled || !control.name || ["button", "submit", "reset"].includes(control.type)) return false;
	if (control.tagName?.toUpperCase() === "SELECT") {
		const options = [...(control.options || [])];
		if (control.multiple) {
			const initial = options.filter((option) => option.defaultSelected).map((option) => option.value);
			const current = options.filter((option) => option.selected).map((option) => option.value);
			return initial.length !== current.length || initial.some((value, index) => value !== current[index]);
		}
		const defaultOption = options.filter((option) => option.defaultSelected).at(-1) ?? options.find((option) => !option.disabled);
		const initial = defaultOption ? defaultOption.value : "";
		return control.value !== initial;
	}
	if (control.type === "checkbox" || control.type === "radio") {
		return Boolean(control.checked) !== Boolean(control.defaultChecked) ||
			(control.hasAttribute?.("data-stw-tristate") && Boolean(control.indeterminate));
	}
	if (control.type === "file") {
		return (control.files?.length ?? 0) > 0;
	}
	const initial = control.defaultValue !== undefined ? control.defaultValue : (control.getAttribute?.("value") ?? "");
	return control.value !== initial;
}

document.addEventListener("submit", async (event) => {
	const form = event.target;
	const studioUrl = form.querySelector("[data-stw-studio-url]");
	if (studioUrl) {
		event.preventDefault();
		_stwStudioNavigate(studioUrl.value, true);
		return;
	}

	const button = event.submitter;
	const token = button?.dataset.stwActionToken;

	if (!token) return;

	event.preventDefault();
	const action = button.value || "stwsubmit";
	const method = action === "stwsearch" || action === "stwfilter" ? "GET"
		: action === "stwinsert" ? "PUT"
			: action === "stwupdate" ? "PATCH"
				: action === "stwdelete" ? "DELETE" : "POST";

	try {
		const target = _stwActionTarget(button, form, action);
		let formData = new FormData(form, button);
		const tableActions = button.closest("[data-stw-editing-actions], .stwTableRowActions, .stwTableInsertActions");
		const bulkActions = button.closest("[data-stw-bulk-actions]");
		const formId = form.getAttribute?.("id") || (typeof form.id === "string" ? form.id : "");
		if (formId.startsWith("stwFE") && tableActions) {
			const row = tableActions.hasAttribute("data-stw-editing-actions")
				? tableActions.previousElementSibling
				: button.closest("tr");
			if (row) {
				const tableFormData = new FormData();
				for (const control of row.querySelectorAll("input,select,textarea")) {
					if (control.disabled || !control.name || ["button", "submit", "reset"].includes(control.type)) continue;
					if (["checkbox", "radio"].includes(control.type) && !control.checked) continue;
					if (control instanceof HTMLSelectElement && control.multiple) {
						for (const option of control.selectedOptions) tableFormData.append(control.name, option.value);
					} else if (control instanceof HTMLInputElement && control.type === "file") {
						for (const file of control.files) tableFormData.append(control.name, file);
					} else {
						tableFormData.append(control.name, control.value);
					}
				}
				if (formData.has("stwOrigin")) tableFormData.set("stwOrigin", formData.get("stwOrigin"));
				formData = tableFormData;
			}
		} else if (formId.startsWith("stwFE") && bulkActions) {
			const table = button.closest("table");
			const rows = table
				? [...table.querySelectorAll("tbody tr[data-stw-bulk-row]")].filter((row) => !row.closest || row.closest("table") === table)
				: [];
			const changedRows = [];
			for (const row of rows) {
				const controls = [...row.querySelectorAll("input,select,textarea")];
				if (!controls.some(_stwControlChanged)) continue;
				const fields = {};
				for (const control of controls) {
					if (control.disabled || !control.name || ["button", "submit", "reset"].includes(control.type)) continue;
					if (["checkbox", "radio"].includes(control.type) && !control.checked) continue;
					if (control.tagName?.toUpperCase() === "SELECT" && control.multiple) {
						const selected = control.selectedOptions ?? [...(control.options || [])].filter((option) => option.selected);
						fields[control.name] = [...selected].map((option) => option.value).join(",");
					} else {
						fields[control.name] = control.value;
					}
				}
				if (Object.keys(fields).length) changedRows.push(fields);
			}
			if (!changedRows.length) return;
			const bulkFormData = new FormData();
			if (formData.has("stwOrigin")) bulkFormData.set("stwOrigin", formData.get("stwOrigin"));
			bulkFormData.set("stwRows", JSON.stringify(changedRows));
			formData = bulkFormData;
		}
		const dialog = form.closest?.("dialog");
		const refresh = _stwResolveDialogRefresh(dialog, button, form, action);
		if (refresh && (action === "stwfilter" || action === "stwsearch")) {
			const params = new URLSearchParams(
				action === "stwfilter"
					? refresh.baseSearch
					: (refresh.isBlankTarget ? "" : refresh.targetUrl.search)
			);
			if (action === "stwfilter" && !refresh.isBlankTarget) {
				for (const [key, value] of refresh.targetUrl.searchParams.entries()) {
					params.set(key, value);
				}
			}
			for (const [key, value] of JSON.parse(button.dataset.stwParams || "[]")) {
				params.set(key, value);
			}
			for (const [key, value] of formData.entries()) {
				if (key.startsWith("stw") || value instanceof File) continue;
				if (value.toString().trim()) {
					params.set(key, value.toString());
				} else if (action === "stwfilter") {
					params.delete(key);
				}
			}
			const qs = params.toString();
			if (_stwSendDialogRefresh(refresh, qs ? `?${qs}` : "")) return;
		}
		if (refresh?.isBlankTarget) {
			target.search = refresh.baseSearch;
			for (const [key, value] of JSON.parse(button.dataset.stwParams || "[]")) {
				target.searchParams.set(key, value);
			}
		}
		formData.set("stwAction", action);
		formData.set("stwActionToken", token);
		formData.set("stwRedirect", target.href);
		if (!formData.has("stwOrigin") && button.dataset.stwOrigin) {
			formData.set("stwOrigin", button.dataset.stwOrigin);
		}
		let url = new URL(target);
		const request = { method, redirect: "follow" };
		if (method === "GET") {
			url.search = "";
			for (const [key, value] of formData.entries()) {
				if (!(value instanceof File)) url.searchParams.append(key, value);
			}
		} else {
			request.body = formData;
		}
		const response = await fetch(url, request);
		if (response.status === 403) {
			console.warn("Action was denied.");
			return;
		}
		if (!response.ok) {
			const message = await response.text();
			throw new Error(message || `Action failed (${response.status})`);
		}
		const disposition = response.headers?.get?.("Content-Disposition") || "";
		if (/^\s*attachment\b/i.test(disposition)) {
			const filenameMatch = /filename\*?=(?:UTF-8'')?(?:"([^"]+)"|([^;\s]+))/i.exec(disposition);
			const fallbackName = new URL(response.url || target.href, window.location.href).pathname.split("/").pop() || "download";
			const filename = decodeURIComponent(filenameMatch?.[1] || filenameMatch?.[2] || fallbackName);
			const blob = await response.blob();
			const blobUrl = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = blobUrl;
			link.download = filename;
			document.body.appendChild(link);
			link.click();
			link.remove();
			setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
			return;
		}
		const editor = form.closest("dialog[data-stw-editor]");
		if (editor) {
			editor.close();
			if (typeof _stwRefreshStudioTree === "function") _stwRefreshStudioTree();
			return;
		}
		if (action === "stwlogoff") {
			stwCanStudio = false;
			stwStudioReady = undefined;
			stwPendingStudioBlocks.clear();
			stwPendingStudioDeletions.clear();
			stwPendingStudioTreeChange = false;
			sessionStorage.removeItem(stwStudioReturnUrlKey);
			const destination = response.url || target.href;
			if (stwIsEmbedded) {
				try {
					if (window.top.location.origin === window.location.origin && /^\/stws(?:\/|$)/.test(window.top.location.pathname)) {
						window.top.sessionStorage?.removeItem(stwStudioReturnUrlKey);
						window.top.location.assign(destination);
						return;
					}
				} catch (error) {
					if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
				}
			}
			_stwNavigateAction(destination, button, target.href);
			return;
		}
		if (refresh) {
			const refreshSearch = new URL(response.url || target.href, window.location.href).search;
			if (_stwSendDialogRefresh(refresh, refreshSearch)) {
				if (!refresh.inDialog && dialog?.open) dialog.close();
				return;
			}
		}
		if (response.status === 204 && dialog?.open) {
			dialog.close();
			return;
		}
		_stwNavigateAction(response.url || target.href, button, target.href);
	} catch (error) {
		stwMessage(error, "error");
	}
});

window.addEventListener("load", () => {
	if (!stwIsEmbedded && !_isStudioPage()) sessionStorage.removeItem(stwStudioActiveKey);
	stwStartWebsocket();
});

window.addEventListener("pageshow", () => {
	if (!stwIsEmbedded && !_isStudioPage()) sessionStorage.removeItem(stwStudioActiveKey);
});

function _stwBackgroundAlpha(color) {
	if (color === "transparent") return 0;
	const index = Math.max(color.lastIndexOf("/"), color.startsWith("rgba(") ? color.lastIndexOf(",") : -1);
	if (index < 0) return 1;
	const alpha = color.slice(index + 1, -1).trim();
	return Number.parseFloat(alpha) / (alpha.endsWith("%") ? 100 : 1);
}

function _stwSectionBackground(section) {
	const colors = [];
	for (let element = section; element; element = element.parentElement)
		colors.push(window.getComputedStyle(element).backgroundColor);
	let background = "Canvas";
	for (const color of colors.reverse()) {
		const alpha = _stwBackgroundAlpha(color);
		if (alpha === 1) background = color;
		else if (alpha > 0)
			background = `color-mix(in srgb, rgb(from ${color} r g b / 1) ${alpha * 100}%, ${background})`;
	}
	return background;
}

let _stwSectionBackgroundObserver;
function _stwObserveSectionBackgrounds() {
	if (_stwSectionBackgroundObserver) return;
	let pending = false;
	const schedule = () => {
		if (pending) return;
		pending = true;
		requestAnimationFrame(() => {
			pending = false;
			for (const section of document.querySelectorAll("[data-section]")) {
				const background = _stwSectionBackground(section);
				if (section.style.getPropertyValue("--stw-section-background") !== background)
					section.style.setProperty("--stw-section-background", background);
			}
		});
	};
	_stwSectionBackgroundObserver = new MutationObserver(records => {
		if (records.some(record => record.type === "childList" ||
			record.target.matches("[data-section]") || record.target.querySelector("[data-section]"))) schedule();
	});
	_stwSectionBackgroundObserver.observe(document.documentElement, {
		childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"]
	});
	window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", schedule);
	window.addEventListener("resize", schedule);
	schedule();
}

function setup() {
	_stwObserveSectionBackgrounds();
	document.body.querySelectorAll("input[type=checkbox][data-stw-tristate]").forEach(checkbox => {
		if (checkbox.tristate) return;
		checkbox.tristate = checkbox.indeterminate ? 3 : checkbox.checked ? 1 : 2;
		checkbox.addEventListener("click", () => {
			checkbox.checked = [null, true, false][++checkbox.tristate % 3];
			checkbox.indeterminate = checkbox.tristate % 3 == 0;
		});
	});
	_stwObserveEditorRemoval();
	document.body.querySelectorAll("textarea[data-stw-editor]").forEach(_stwInitializeEditor);
}

function stwMenuPosition(event) {
	const target = event.currentTarget;
	if (!target?.getBoundingClientRect) throw new TypeError("A menu trigger is required");
	const rect = target.getBoundingClientRect();
	let x = event.detail ? event.clientX : rect.right;
	let y = event.detail ? event.clientY : rect.bottom;
	let view = target.ownerDocument.defaultView;
	while (view !== view.top) {
		const frame = view.frameElement;
		if (!frame) throw new Error("Cannot locate the menu trigger's frame");
		const bounds = frame.getBoundingClientRect();
		const scaleX = bounds.width / frame.offsetWidth;
		const scaleY = bounds.height / frame.offsetHeight;
		x = bounds.left + (x + frame.clientLeft) * scaleX;
		y = bounds.top + (y + frame.clientTop) * scaleY;
		view = frame.ownerDocument.defaultView;
	}
	if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError("Invalid menu trigger position");
	return { x, y };
}

function stwOpenModalMenu(resource, position, search = window.location.search) {
	if (typeof resource !== "string" || !resource) throw new TypeError("A menu resource is required");
	if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) throw new TypeError("Invalid menu trigger position");
	if (!stwWS || stwWS.readyState !== WebSocket.OPEN) throw new Error("The WebSocket connection is unavailable.");
	stwWS.send(JSON.stringify({
		method: "PATCH", resource, options: { placeholder: "", menuPosition: position }, search
	}));
}

function _stwPositionModalMenu(dialog, position) {
	if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) {
		console.error("Invalid modal menu position:", position);
		return;
	}
	const view = dialog.ownerDocument.defaultView;
	const rect = dialog.getBoundingClientRect();
	const place = (coordinate, size, viewport) => {
		const preferred = coordinate + 4;
		const alternate = coordinate - size - 4;
		const value = preferred + size <= viewport ? preferred : alternate;
		return Math.max(0, Math.min(value, Math.max(0, viewport - size)));
	};
	Object.assign(dialog.style, {
		position: "fixed", margin: "0",
		left: `${place(position.x, rect.width, view.innerWidth)}px`,
		top: `${place(position.y, rect.height, view.innerHeight)}px`,
		right: "auto", bottom: "auto"
	});
}

function _stwPrepareModalMenu(dialog) {
	dialog.dataset.stwModalMenu = "true";
	const outside = event => {
		if (event.target !== dialog) return false;
		const rect = dialog.getBoundingClientRect();
		return event.clientX < rect.left || event.clientX > rect.right ||
			event.clientY < rect.top || event.clientY > rect.bottom;
	};
	let startedOutside = false;
	dialog.addEventListener("pointerdown", event => {
		startedOutside = event.button === 0 && outside(event);
	});
	dialog.addEventListener("pointercancel", () => { startedOutside = false; });
	dialog.addEventListener("click", event => {
		const dismiss = event.detail > 0 && event.button === 0 && startedOutside && outside(event);
		startedOutside = false;
		if (dismiss) dialog.close();
	});
	dialog.addEventListener("keydown", event => {
		if (event.key !== "Escape" || event.defaultPrevented) return;
		event.preventDefault();
		dialog.close();
	});
}

// Close the focused dialog, or the open modal one, on Escape. Modeless dialogs opened with show()
// never close natively, and some embedded browsers skip the native modal close request too.
document.addEventListener("keydown", event => {
	if (event.key !== "Escape" || event.defaultPrevented) return;
	const dialog = event.target.closest?.("dialog[open]") || document.querySelector("dialog[open]:modal");
	if (!dialog) return;
	event.preventDefault();
	if (dialog.dispatchEvent(new Event("cancel", { cancelable: true })) && dialog.open) dialog.close();
});

function _stwMakeDialogDraggable(dialog) {
	let drag;
	dialog.addEventListener("pointerdown", event => {
		if (drag && !drag.heading.isConnected) {
			drag.heading.classList.remove("stwDragging");
			drag = undefined;
		}
		if (event.button !== 0 || drag || dialog.classList?.contains("stwDialogExpanded")) return;
		const heading = event.target.closest("h1");
		if (!heading || heading.parentElement?.localName !== "article" || heading.parentElement.parentElement !== dialog) return;
		const control = event.target.closest("button, a, input, select, textarea, [onclick], [role=button]");
		if (control && control !== heading && heading.contains(control)) return;
		const rect = dialog.getBoundingClientRect();
		drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, rect, heading };
		heading.setPointerCapture(event.pointerId);
		heading.classList.add("stwDragging");
		event.preventDefault();
	});
	dialog.addEventListener("pointermove", event => {
		if (drag?.pointerId !== event.pointerId) return;
		const view = dialog.ownerDocument.defaultView;
		const minLeft = Math.min(0, view.innerWidth - drag.rect.width);
		const maxLeft = Math.max(0, view.innerWidth - drag.rect.width);
		const maxTop = Math.max(0, view.innerHeight - drag.heading.getBoundingClientRect().height);
		const left = Math.max(minLeft, Math.min(maxLeft, drag.rect.left + event.clientX - drag.x));
		const top = Math.max(0, Math.min(maxTop, drag.rect.top + event.clientY - drag.y));
		Object.assign(dialog.style, {
			position: "fixed", margin: "0", left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto"
		});
	});
	const finish = event => {
		if (drag?.pointerId !== event.pointerId) return;
		drag.heading.classList.remove("stwDragging");
		drag = undefined;
	};
	dialog.addEventListener("pointerup", finish);
	dialog.addEventListener("pointercancel", finish);
	dialog.addEventListener("lostpointercapture", finish);
}

function _stwSyncDialogExpandState(dialog) {
	const icon = dialog?.querySelector?.(":scope > article > h1 > .stwDialogExpand");
	if (!icon) return;
	const expanded = dialog.classList.contains("stwDialogExpanded");
	icon.classList.toggle("fa-expand", !expanded);
	icon.classList.toggle("fa-compress", expanded);
	// Labels are authored in WBOL (data-stw-label-*); the script never contains UI text.
	const label = expanded ? icon.dataset?.stwLabelRestore : icon.dataset?.stwLabelExpand;
	if (!label) return;
	icon.title = label;
	icon.setAttribute("aria-label", label);
}

function stwToggleDialogExpand(event) {
	event?.stopPropagation?.();
	const dialog = event?.currentTarget?.closest?.("dialog");
	if (!dialog) return;
	dialog.classList.toggle("stwDialogExpanded");
	_stwSyncDialogExpandState(dialog);
}

function _newId(uuid, type = "x") {
	if (typeof type !== "string" || !/^[a-z]$/i.test(type))
		throw new TypeError("Identifier type must be a single letter");
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
	const hex = uuid.replace(/-/g, "");

	let n = BigInt("0x" + hex);
	let out = "";
	const base = 62n;
	while (n > 0n) {
		const rem = Number(n % base);
		out = alphabet[rem] + out;
		n = n / base;
	}
	return type + out.padStart(22, "0");
}

const stwTabIdKey = stwIsEmbedded ? "stwTabId:embedded" : "stwTabId";
const stwTabId = sessionStorage.getItem(stwTabIdKey) || (() => {
	const raw = crypto.randomUUID
		? crypto.randomUUID()
		: (Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2));
	const id = _newId(raw);
	sessionStorage.setItem(stwTabIdKey, id);
	return id;
})();

function stwStartWebsocket() {
	if (stwWS && (stwWS.readyState === WebSocket.OPEN || stwWS.readyState === WebSocket.CONNECTING)) return;

	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const wsUrl = `${protocol}//${window.location.host}/?tab=${encodeURIComponent(stwTabId)}`;
	stwWS = new WebSocket(wsUrl);

	stwWS.onopen = () => {
		const activateStudio = !stwIsEmbedded && _isStudioPage() &&
			!sessionStorage.getItem(stwStudioActiveKey) && !window.matchMedia("(max-width: 1024px)").matches;
		stwWS.send(JSON.stringify({
			method: "HEAD",
			resource: document.location.pathname,
			options: {
				lang: navigator.language,
				langs: navigator.languages,
				tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
				placeholder: "",
				...(activateStudio ? { activateStudio: true, studioPreviewUrl: _stwStudioReturnUrl() } : {}),
			},
			search: window.location.search
		}));

		document.querySelectorAll("[lang]").forEach((element) => element.setAttribute("lang", "en-US"));
	};

	stwWS.onmessage = async (event) => {
		// event.data = { method: "GET" | "PUT" | "PATCH" | "DELETE", id: string, section: string, sequence: number, body: string }
		const data = JSON.parse(event.data);

		if (data.method === "REDIRECT") {
			if (!stwIsEmbedded && _isStudioPage() && data.url === "/") {
				_disableStudio();
				return;
			}
			window.location.assign(data.url);
			return;
		}

		if (data.method === "AUTH") {
			if (typeof data.pageName === "string" && typeof data.portalName === "string")
				document.title = `${data.pageName} | ${data.portalName}`;
			stwCanStudio = data.canStudio === true;
			window.stwCurrentPageId = typeof data.pageId === "string" ? data.pageId : "";
			if (data.studioActivated && !stwIsEmbedded && _isStudioPage()) {
				if (typeof data.studioPreviewUrl === "string") sessionStorage.setItem(stwStudioReturnUrlKey, data.studioPreviewUrl);
				sessionStorage.setItem(stwStudioActiveKey, "true");
			}
			if (data.resources && typeof data.resources === "object") {
				stwResourcesReady = _stwLoadPageResources(data.resources).catch(error => {
					console.error("Could not load page resources:", error);
				});
				await stwResourcesReady;
			}
			if (!stwCanStudio) {
				stwPendingStudioBlocks.clear();
				stwPendingStudioDeletions.clear();
				stwPendingStudioTreeChange = false;
				if (!stwIsEmbedded && _isStudioPage()) _disableStudio();
				return;
			}
			stwStudioReady ||= (async () => {
				if (_isStudioPage()) await _stwLoadStyle("/stws/style.css");
				await _stwLoadScript("/stws/script.js");
				if (typeof _stwStudioLoadMessages === "function") await _stwStudioLoadMessages();
			})().catch(error => {
				stwCanStudio = false;
				stwStudioReady = undefined;
				console.error("Could not load Studio resources:", error);
				stwMessage("Could not load Studio resources.", "error");
			});
			await stwStudioReady;
			if (typeof _stwStudioElementsDeleted === "function" && stwPendingStudioDeletions.size) {
				_stwStudioElementsDeleted([...stwPendingStudioDeletions]);
				stwPendingStudioDeletions.clear();
				stwPendingStudioTreeChange = false;
			} else if (typeof _stwStudioTreeChanged === "function" && stwPendingStudioTreeChange) {
				_stwStudioTreeChanged();
				stwPendingStudioTreeChange = false;
			}
			if (typeof _stwStudioBlockChanged === "function") {
				for (const block of stwPendingStudioBlocks.values()) _stwStudioBlockChanged(block);
				stwPendingStudioBlocks.clear();
			}
			if (typeof _stwStudioFlushPendingReleases === "function") {
				void _stwStudioFlushPendingReleases();
			}
			return;
		}

		if (stwResourcesReady) await stwResourcesReady;
		if (stwStudioReady) await stwStudioReady;

		if (data.method === "STW_TREE_CHANGED") {
			if (typeof _stwStudioTreeChanged === "function") _stwStudioTreeChanged();
			else stwPendingStudioTreeChange = true;
			return;
		}

		if (data.method === "STW_DELETED") {
			if (!Array.isArray(data.ids) || !data.ids.every(id => typeof id === "string")) {
				console.error("Invalid Studio deletion event:", data);
				return;
			}
			for (const id of data.ids) stwPendingStudioBlocks.delete(id);
			if (typeof _stwStudioElementsDeleted === "function") _stwStudioElementsDeleted(data.ids);
			else data.ids.forEach(id => stwPendingStudioDeletions.add(id));
			return;
		}

		if (data.method === "STW_BLOCK") {
			if (typeof _stwStudioBlockChanged === "function") _stwStudioBlockChanged(data);
			else stwPendingStudioBlocks.set(data.id, data);
			return;
		}

		if (data.method === "STW_MESSAGE") {
			if (!stwIsEmbedded && typeof data.message === "string" && data.message) {
				stwMessage(data.message, data.severity);
			}
			return;
		}

		if (data.method === "STW_EDITOR_ERROR" ||
			(typeof data.studioBlockToken === "string" && (data.method === "DELETE" || !data.body))) {
			if (data.studioBlockToken) {
				try {
					await _stwReleaseBlock(data.studioBlockToken);
				} catch (error) {
					console.error("Could not release the Studio block:", error);
					if (typeof _stwStudioReportError === "function") _stwStudioReportError(error);
					else stwMessage(`Could not release the Studio block: ${error.message}`, "error");
				}
			}
			if (data.visibilitySuppressed) console.warn("Studio editor content is not visible.");
			else stwMessage("Could not open the Studio editor.", "error");
			return;
		}

		if (data.method === "PATCH") {
			stwWS.send(JSON.stringify({ method: "PATCH", resource: data.id, options: { placeholder: data.placeholder }, search: window.location.search }));
			return;
		}

		if (data.method === "DELETE") {
			if (data.id === stwMessageResource && stwPendingMessages.length) {
				window.alert(stwPendingMessages.shift());
				return;
			}
			if (data.id === stwConfirmResource && stwPendingConfirms.length) {
				const pending = stwPendingConfirms.shift();
				pending.resolve(Boolean(window.confirm(pending.text)));
				return;
			}
			document.getElementById(data.placeholder || data.id)?.remove();
			return;
		}

		if (data.id === stwMessageResource && stwPendingMessages.length) {
			stwPendingMessages.shift();
		}
		const pendingConfirm = data.id === stwConfirmResource && stwPendingConfirms.length
			? stwPendingConfirms.shift()
			: null;

		if (data.placeholder) {
			const placeholder = document.getElementById(data.placeholder);
			placeholder?.insertAdjacentHTML("afterend", data.body);
			placeholder?.remove();
		} else if (data.section === "modeless" && typeof data.studioBlockToken === "string") {
			const topDocument = window.self !== window.top ? window.top.document : document;
			topDocument.body.insertAdjacentHTML("beforeend", `<dialog onclose="this.remove()">${data.body}</dialog>`);
			const dialog = topDocument.body.lastElementChild;
			dialog.dataset.stwEditor = "true";
			dialog.dataset.stwBlockToken = data.studioBlockToken;
			dialog.show();
			_stwMakeDialogDraggable(dialog);
		} else {
			// Replace or delete existing element by id first (for modal/modeless, only replace an existing open dialog copy)
			const isModalSection = data.section === "modal" || data.section === "message";
			const dialogSection = isModalSection || data.section === "modeless";
			const isStudioDialog = dialogSection && typeof data.pathname === "string" && /^\/stws(?:\/|$)/.test(data.pathname);
			const contentDocument = isStudioDialog && stwIsEmbedded ? window.top.document : document;
			const existing = data.method === "PUT" ? contentDocument.getElementById(data.id) : null;
			const element = dialogSection
				? (existing?.closest?.("dialog") ? existing : null)
				: existing;
			let confirmDialog = null;
			if (element) {
				const dialog = dialogSection ? element.closest("dialog") : null;
				confirmDialog = dialog;
				element.insertAdjacentHTML("afterend", data.body);
				const inserted = element.nextElementSibling;
				element.remove();
				if (inserted?.dataset) {
					if (typeof data.pathname === "string") inserted.dataset.stwPathname = data.pathname;
					if (typeof data.search === "string") inserted.dataset.stwSearch = data.search;
				}
				if (dialog?.dataset && (!inserted || inserted.parentElement === dialog || isModalSection)) {
					if (data.section) dialog.dataset.stwSection = data.section;
					if (typeof data.search === "string") {
						dialog.dataset.stwSearch = data.search;
						if (dialog.dataset.stwInitialSearch === undefined) dialog.dataset.stwInitialSearch = data.search;
					}
				}
				if (dialog && isModalSection) _stwSyncDialogExpandState(dialog);
			} else if (dialogSection) {
				if (stwIsEmbedded && isStudioDialog) return;

				contentDocument.body.insertAdjacentHTML("afterbegin", `<dialog onclose="this.remove()">${data.body}</dialog>`);
				const dialog = contentDocument.querySelector("dialog");
				const inserted = dialog?.querySelector?.(":scope > article") || dialog?.firstElementChild || null;
				if (inserted?.dataset) {
					if (typeof data.pathname === "string") inserted.dataset.stwPathname = data.pathname;
					if (typeof data.search === "string") inserted.dataset.stwSearch = data.search;
				}
				if (dialog?.dataset) {
					if (data.section) dialog.dataset.stwSection = data.section;
					if (typeof data.search === "string") {
						dialog.dataset.stwSearch = data.search;
						if (dialog.dataset.stwInitialSearch === undefined) dialog.dataset.stwInitialSearch = data.search;
					}
				}
				if (dialog && data.section === "modal" && data.modalMenu === true)
					_stwPrepareModalMenu(dialog);
				if (isModalSection)
					dialog?.showModal();
				else
					dialog?.show();
				if (dialog && data.section === "modal" && data.modalMenu === true)
					dialog.focus();
				if (dialog && data.section === "modal" && data.menuPosition !== undefined)
					_stwPositionModalMenu(dialog, data.menuPosition);
				if (dialog) _stwMakeDialogDraggable(dialog);
				confirmDialog = dialog;
			} else {
				let insertion = document.getElementById(data.section);
				insertion?.querySelectorAll("article[data-sequence]").forEach((article) => {
					if (parseFloat(article.dataset.sequence) < parseFloat(data.sequence)) {
						insertion = article;
					}
				});
				insertion?.insertAdjacentHTML(insertion.id === data.section ? "afterbegin" : "afterend", data.body);
			}
			if (pendingConfirm) {
				if (confirmDialog && typeof confirmDialog.addEventListener === "function") {
					confirmDialog.addEventListener("close", () => {
						pendingConfirm.resolve(confirmDialog.returnValue === "ok");
					}, { once: true });
				} else {
					pendingConfirm.resolve(Boolean(window.confirm(pendingConfirm.text)));
				}
			}
		}

		try {
			await _stwSetupContent();
		} catch (error) {
			console.error("Failed to load content resources:", error);
		}
	};

	stwWS.onclose = () => {
		while (stwPendingMessages.length) window.alert(stwPendingMessages.shift());
		setTimeout(stwStartWebsocket, 2000);
	};

	stwWS.onerror = (err) => {
		console.error(err);
		while (stwPendingMessages.length) window.alert(stwPendingMessages.shift());
		stwWS = null;
		setTimeout(stwStartWebsocket, 5000);
	};
}

async function _stwSetupContent(root = document.body) {
	setup();
	if (typeof _stwStudioApplyBlockStates === "function") _stwStudioApplyBlockStates();
	root.querySelectorAll("article[href]").forEach((article) => {
		stwWS.send(
			JSON.stringify({
				method: "PATCH",
				resource: article.getAttribute("href"),
				options: { placeholder: article.id },
				search: window.location.search
			}),
		);
		article.removeAttribute("href");
	});
	await _stwLoadContentResources(root);
}

// --- Lazy editor loader utilities ---
const _stwLoaded = { quill: false, ace: false };
const _stwLoading = {};

function _stwLoadScript(src) {
	if (_stwLoading[src]) return _stwLoading[src];
	if (document.querySelector(`script[src="${src}"]`)) return Promise.resolve();
	_stwLoading[src] = new Promise((resolve, reject) => {
		const s = document.createElement("script");
		s.src = src;
		s.async = true;
		s.onload = () => resolve();
		s.onerror = () => {
			s.remove();
			delete _stwLoading[src];
			reject(new Error(`Failed to load script: ${src}`));
		};
		document.head.appendChild(s);
	});
	return _stwLoading[src];
}

const _stwContentResources = new Map();
const _stwInlineContentScripts = new Set();
let _stwContentResourcesReady = Promise.resolve();

async function _stwLoadContentResources(root = document.body) {
	const previous = _stwContentResourcesReady;
	let release;
	_stwContentResourcesReady = new Promise((resolve) => { release = resolve; });
	await previous;
	try {
		const links = [...root.querySelectorAll("link[href]")];
		const scripts = [...root.querySelectorAll("script")];
		const externalScripts = scripts.filter((script) => script.src);
		const inlineScripts = scripts.filter((script) => !script.src);

		try {
			await Promise.all(links.map((link) => _stwLoadContentResource("link", link)));
			links.filter((link) => link.isConnected).forEach(_stwRunContentLoadHandler);
			for (const script of externalScripts) {
				if (!script.isConnected) continue;
				await _stwLoadContentResource("script", script);
				if (script.isConnected) _stwRunContentLoadHandler(script);
			}

			for (const script of inlineScripts) {
				if (!script.isConnected) continue;
				const name = script.getAttribute("name");
				if (script.textContent && (!name || !_stwInlineContentScripts.has(name))) {
					const loadedScript = document.createElement("script");
					for (const attribute of script.attributes) {
						if (attribute.name !== "onload") loadedScript.setAttribute(attribute.name, attribute.value);
					}
					loadedScript.textContent = script.textContent;
					document.head.appendChild(loadedScript);
					if (name) _stwInlineContentScripts.add(name);
				}
				_stwRunContentLoadHandler(script);
			}
		} finally {
			links.forEach((link) => link.remove());
			scripts.forEach((script) => script.remove());
		}
	} finally {
		release();
	}
}

function _stwLoadContentResource(type, source) {
	const attribute = type === "script" ? "src" : "href";
	const url = new URL(source.getAttribute(attribute), document.baseURI).href;
	const name = source.getAttribute("name");
	const keys = [`${type}:url:${url}`];
	if (name) keys.push(`${type}:name:${name}`);
	const cached = keys.map((key) => _stwContentResources.get(key)).find(Boolean);
	if (cached) return cached;

	const existing = [...document.head.querySelectorAll(type)].find((resource) =>
		(name && resource.getAttribute("name") === name) || resource[attribute] === url
	);
	if (existing) {
		const loaded = Promise.resolve();
		keys.forEach((key) => _stwContentResources.set(key, loaded));
		return loaded;
	}

	const resource = document.createElement(type);
	for (const attribute2 of source.attributes) {
		if (attribute2.name !== "onload") resource.setAttribute(attribute2.name, attribute2.value);
	}
	const promise = new Promise((resolve, reject) => {
		resource.addEventListener("load", resolve, { once: true });
		resource.addEventListener("error", () => {
			keys.forEach((key) => _stwContentResources.delete(key));
			reject(new Error(`Failed to load content ${type}: ${url}`));
		}, { once: true });
	});
	keys.forEach((key) => _stwContentResources.set(key, promise));
	document.head.appendChild(resource);
	return promise;
}

function _stwRunContentLoadHandler(script) {
	if (typeof script.onload === "function") script.onload.call(script, new Event("load"));
}

function _stwLoadStyle(href) {
	if (_stwLoading[href]) return _stwLoading[href];
	if (document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) return Promise.resolve();
	_stwLoading[href] = new Promise((resolve, reject) => {
		const l = document.createElement("link");
		l.rel = "stylesheet";
		l.href = href;
		l.onload = () => resolve();
		l.onerror = () => {
			l.remove();
			delete _stwLoading[href];
			reject(new Error(`Failed to load stylesheet: ${href}`));
		};
		document.head.appendChild(l);
	});
	return _stwLoading[href];
}

function _stwLoadTemplates(url) {
	const key = `templates:${url}`;
	if (_stwLoading[key]) return _stwLoading[key];
	_stwLoading[key] = fetch(url, { credentials: "same-origin" }).then(async (res) => {
		if (!res.ok) throw new Error(`Failed to load templates: ${url} (${res.status})`);
		const html = await res.text();
		if (typeof document !== "undefined" && document.body) {
			let host = document.body.querySelector(`div[data-stw-templates="${CSS.escape ? CSS.escape(url) : url}"]`);
			if (!host) {
				host = document.createElement("div");
				host.hidden = true;
				host.dataset.stwTemplates = url;
				document.body.appendChild(host);
			}
			host.innerHTML = html;
		}
	}).catch((error) => {
		delete _stwLoading[key];
		throw error;
	});
	return _stwLoading[key];
}

async function _stwLoadMessages(url) {
	const res = await fetch(url, { credentials: "same-origin" });
	if (!res.ok) throw new Error(`Failed to load messages: ${url} (${res.status})`);
	const data = await res.json();
	if (data && typeof data === "object" && !Array.isArray(data)) {
		for (const [k, v] of Object.entries(data)) {
			if (typeof v === "string") stwMessages[k] = v;
		}
	}
}

async function _stwLoadPageResources(resources) {
	for (const href of resources.styles || []) await _stwLoadStyle(href);
	for (const url of resources.templates || []) await _stwLoadTemplates(url);
	for (const url of resources.messages || []) await _stwLoadMessages(url);
	for (const src of resources.scripts || []) await _stwLoadScript(src);
}

window.stwLoadQuill = async function stwLoadQuill() {
	if (_stwLoaded.quill) return Promise.resolve();
	const quillCss = "https://cdnjs.cloudflare.com/ajax/libs/quill/2.0.3/quill.snow.min.css";
	const quillJs = "https://cdnjs.cloudflare.com/ajax/libs/quill/2.0.3/quill.min.js";
	await Promise.all([_stwLoadStyle(quillCss), _stwLoadScript(quillJs)]);
	_stwLoaded.quill = true;
};

window.stwLoadAce = function stwLoadAce() {
	if (_stwLoaded.ace) return Promise.resolve();
	const aceJs = "https://cdnjs.cloudflare.com/ajax/libs/ace/1.32.3/ace.min.js";
	return _stwLoadScript(aceJs).then(() => {
		_stwLoaded.ace = true;
	});
};

const _stwAceNativeModes = new Set([
	"text", "sql", "json", "javascript", "html", "css", "xml",
	"xquery", "markdown", "yaml", "typescript", "python", "sh", "graphqlschema"
]);
const _stwAceModeAliases = {
	js: "javascript",
	mjs: "javascript",
	ts: "typescript",
	md: "markdown",
	yml: "yaml",
	htm: "html",
	svg: "xml",
	graphql: "graphqlschema",
	gql: "graphqlschema",
	xpath: "xquery"
};

function _stwNormalizeEditorLanguage(language) {
	return typeof language === "string" && language.trim() ? language.trim().toLowerCase() : "text";
}

function _stwApplyAceMode(editor, language) {
	const lang = _stwNormalizeEditorLanguage(language);
	const customFactory = window.stwAceModes?.[lang] || (lang === "wbll" ? window.stwStudioWBLLMode : null);
	if (typeof customFactory === "function") {
		editor.session.setMode(customFactory());
		return;
	}
	if (_stwAceNativeModes.has(lang)) {
		editor.session.setMode(`ace/mode/${lang}`);
		return;
	}
	if (Object.hasOwn(_stwAceModeAliases, lang)) {
		editor.session.setUseWorker?.(false);
		editor.session.setMode(`ace/mode/${_stwAceModeAliases[lang]}`);
		return;
	}
	editor.session.setMode("ace/mode/text");
}

window.stwSetEditorLanguage = async function stwSetEditorLanguage(textarea, language) {
	if (!textarea || textarea.tagName !== "TEXTAREA") throw new TypeError("An editor textarea is required");
	if (!_stwEditors.has(textarea)) _stwInitializeEditor(textarea);
	const initializing = _stwEditors.get(textarea);
	if (initializing) await initializing;
	const editor = _stwEditorInstances.get(textarea);
	if (!editor) throw new Error("The code editor is not available");
	const lang = _stwNormalizeEditorLanguage(language);
	textarea.dataset.stwEditor = lang;
	_stwApplyAceMode(editor, lang);
};

const _stwEditors = new WeakMap();
const _stwEditorInstances = new WeakMap();
let _stwEditorRemovalObserver;

function _stwObserveEditorRemoval() {
	if (_stwEditorRemovalObserver) return;
	_stwEditorRemovalObserver = new MutationObserver(records => {
		for (const record of records) {
			for (const node of record.removedNodes) {
				if (node.nodeType !== 1) continue;
				const inputs = node.matches("textarea[data-stw-editor]") ? [node] : [];
				inputs.push(...node.querySelectorAll("textarea[data-stw-editor]"));
				for (const textarea of inputs) {
					if (textarea.isConnected) continue;
					const initializing = _stwEditors.get(textarea);
					if (initializing) {
						_stwEditors.delete(textarea);
						initializing.then(dispose => dispose?.()).catch(error => {
							console.error("Could not dispose editor:", error);
						});
					}
				}
			}
		}
	});
	_stwEditorRemovalObserver.observe(document.body, { childList: true, subtree: true });
}

function _stwInitializeEditor(textarea) {
	if (_stwEditors.has(textarea)) return;
	const initializing = (async () => {
		const format = textarea.dataset.stwEditor;
		if (format === "wysiwyg") {
			await window.stwLoadQuill();
			if (!textarea.isConnected || _stwEditors.get(textarea) !== initializing) return;
			const host = document.createElement("div");
			host.className = "stwWysiwyg";
			textarea.insertAdjacentElement("afterend", host);
			const editor = new window.Quill(host, {
				theme: "snow",
				modules: {
					toolbar: [
						[{ header: [1, 2, 3, false] }],
						["bold", "italic", "underline", "strike"],
						["blockquote", "code-block"],
						[{ list: "ordered" }, { list: "bullet" }],
						["link", "clean"]
					]
				}
			});
			editor.root.innerHTML = textarea.value;
			editor.on("text-change", () => {
				const contents = editor.root.innerHTML;
				if (textarea.value !== contents) {
					textarea.value = contents;
					textarea.dispatchEvent(new Event("input", { bubbles: true }));
				}
			});
			const sync = () => {
				if (editor.root.innerHTML !== textarea.value)
					editor.root.innerHTML = textarea.value;
			};
			textarea.addEventListener("input", sync);
			const previousDisplay = textarea.style.display;
			textarea.style.display = "none";
			const unwatch = _stwWatchEditor(textarea, host, () => {
				editor.enable(!(textarea.disabled || textarea.readOnly));
			}, () => editor.focus());
			const unreset = _stwSyncEditorReset(textarea, sync);
			return () => {
				unwatch();
				unreset();
				textarea.removeEventListener("input", sync);
				editor.disable();
				host.remove();
				textarea.style.display = previousDisplay;
			};
		}
		await window.stwLoadAce();
		if (!textarea.isConnected || _stwEditors.get(textarea) !== initializing) return;
		const host = document.createElement("div");
		host.className = "stwCodeeditor";
		textarea.insertAdjacentElement("afterend", host);
		const editor = window.ace.edit(host);
		_stwEditorInstances.set(textarea, editor);
		const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
		const updateTheme = () => editor.setTheme(`ace/theme/${colorScheme.matches ? "tomorrow_night" : "textmate"}`);
		updateTheme();
		colorScheme.addEventListener("change", updateTheme);
		_stwApplyAceMode(editor, format);
		editor.session.setUseWrapMode(true);
		editor.setValue(textarea.value, -1);
		editor.session.on("change", () => {
			const value = editor.getValue();
			if (textarea.value !== value) {
				textarea.value = value;
				textarea.dispatchEvent(new Event("input", { bubbles: true }));
			}
		});
		const sync = () => {
			if (editor.getValue() !== textarea.value) editor.setValue(textarea.value, -1);
			editor.resize();
		};
		textarea.addEventListener("input", sync);
		const previousDisplay = textarea.style.display;
		textarea.style.display = "none";
		const unwatch = _stwWatchEditor(textarea, host, () => editor.setReadOnly(textarea.disabled || textarea.readOnly), () => editor.focus());
		const unreset = _stwSyncEditorReset(textarea, sync);
		const resizeObserver = new ResizeObserver(() => editor.resize());
		resizeObserver.observe(host);
		return () => {
			_stwEditorInstances.delete(textarea);
			unwatch();
			unreset();
			resizeObserver.disconnect();
			colorScheme.removeEventListener("change", updateTheme);
			textarea.removeEventListener("input", sync);
			editor.destroy();
			host.remove();
			textarea.style.display = previousDisplay;
		};
	})();
	_stwEditors.set(textarea, initializing);
	initializing.catch(error => {
		if (_stwEditors.get(textarea) === initializing) _stwEditors.delete(textarea);
		console.error("Could not initialize editor:", error);
		stwMessage(`Could not initialize editor: ${error instanceof Error ? error.message : String(error)}`, "error");
	});
}

function _stwWatchEditor(textarea, host, updateState, focus) {
	const update = () => {
		host.hidden = textarea.hidden;
		updateState();
	};
	update();
	const observer = new MutationObserver(update);
	observer.observe(textarea, { attributes: true, attributeFilter: ["hidden", "disabled", "readonly"] });
	const invalid = event => {
		event.preventDefault();
		focus();
		stwMessage(textarea.validationMessage, "warning");
	};
	textarea.addEventListener("invalid", invalid);
	return () => {
		observer.disconnect();
		textarea.removeEventListener("invalid", invalid);
	};
}

function _stwSyncEditorReset(textarea, sync) {
	const form = textarea.form;
	const reset = () => queueMicrotask(sync);
	form?.addEventListener("reset", reset);
	return () => form?.removeEventListener("reset", reset);
}
