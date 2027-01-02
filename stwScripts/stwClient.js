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

let stwWS, stwReconnectTimer, stwStudioReady, stwResourcesReady;
let stwReconnectDelay = 500;
let stwCanStudio = false;
let stwPendingStudioTreeChange = false;
const stwIsEmbedded = window.self !== window.top;
const stwStudioReturnUrlKey = "stwStudioReturnUrl";
const stwStudioActiveKey = "stwStudioActive";
const stwPendingStudioBlocks = new Map();
const stwPendingStudioDeletions = new Set();
const stwMessages = Object.create(null);
if (typeof window !== "undefined") window.stwMessages = stwMessages;
const stwMessageResource = "c8HsLk3VqP0aWm2NyR6DfZ0";
const stwConfirmResource = "c4CfRm9Kp2Tx7Wn3Qv8BjY1";
const stwPendingMessages = [];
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

function _stwWsOpen() {
	return Boolean(stwWS && stwWS.readyState === (typeof WebSocket !== "undefined" ? WebSocket.OPEN : 1) && typeof stwWS.send === "function");
}

function _stwSendPatch(resource, search = window.location.search, options = { placeholder: "" }) {
	if (!_stwWsOpen()) return false;
	stwWS.send(JSON.stringify({ method: "PATCH", resource, options, search }));
	return true;
}

function _stwPromptText(message) {
	return message instanceof Error ? message.message : String(message ?? "");
}

function stwMessage(message, severity = "info") {
	const text = _stwPromptText(message);
	const level = ["info", "success", "warning", "error"].includes(severity) ? severity : "info";
	if (_stwWsOpen()) {
		try {
			stwPendingMessages.push(text);
			_stwSendPatch(stwMessageResource, `?${new URLSearchParams({ severity: level, message: text })}`);
			return true;
		} catch { stwPendingMessages.pop(); }
	}
	window.alert(text);
	return false;
}

function stwConfirm(message, severity = "question") {
	const text = _stwPromptText(message);
	const level = ["question", "info", "success", "warning", "error"].includes(severity) ? severity : "question";
	if (_stwWsOpen()) {
		return new Promise(resolve => {
			const entry = { text, resolve };
			stwPendingConfirms.push(entry);
			try {
				_stwSendPatch(stwConfirmResource, `?${new URLSearchParams({ severity: level, message: text })}`);
			} catch {
				const i = stwPendingConfirms.indexOf(entry);
				if (i >= 0) stwPendingConfirms.splice(i, 1);
				resolve(Boolean(window.confirm(text)));
			}
		});
	}
	return Promise.resolve(Boolean(window.confirm(text)));
}

function toggleSidebar(event) {
	const panelId = event.currentTarget.classList.contains("fa-sidebar-flip") ? "rightPanel" : "leftPanel";
	const sidebar = document.getElementById(panelId);
	if (!sidebar) return console.error(`Cannot toggle missing panel: ${panelId}`);
	sidebar.style.display = sidebar.style.display === "none" ? "" : "none";
}

function stwToggleCollapse(event) {
	event.preventDefault();
	const el = event.currentTarget;
	el.classList.replace("stwCollapsed", "stwExpanded") || el.classList.replace("stwExpanded", "stwCollapsed");
	const collapsed = el.classList.contains("stwCollapsed");
	el.closest("article").querySelectorAll(":scope>:not(h1)").forEach(c => c.classList.toggle("stwHide", collapsed));
}

function stwSC(name, value, days = 365) {
	if (value == null) return stwCC(name);
	document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)};Path=/;Expires=${new Date(Date.now() + days * 864e5).toUTCString()};SameSite=Lax`;
}

function stwCC(name) {
	document.cookie = `${encodeURIComponent(name)}=;Path=/;Expires=Thu, 01 Jan 1970 00:00:01 GMT;SameSite=Lax`;
}

function stwGC(name) {
	const prefix = `${encodeURIComponent(name)}=`;
	const hit = document.cookie?.split("; ").find(p => p.startsWith(prefix));
	return hit ? decodeURIComponent(hit.slice(prefix.length)) : "";
}

function _isStudioPath(path) { return /^\/stws(?:\/|$)/.test(path); }
function _isStudioPage() { return _isStudioPath(window.location.pathname); }
function _isStudioUrl(url) { return url.origin === window.location.origin && _isStudioPath(url.pathname); }

function _stwStudioReturnUrl() {
	const dest = sessionStorage.getItem(stwStudioReturnUrlKey);
	if (!dest) return null;
	const url = new URL(dest, window.location.origin);
	return url.origin === window.location.origin && !_isStudioUrl(url) ? url.href : null;
}

function _stwStudioFrame() {
	return window.stwStudioPreviewFrame?.isConnected ? window.stwStudioPreviewFrame : document.getElementById("stwStudioPreview");
}

function _stwStudioPageDestination() {
	let dest = window.stwStudioPreviewUrl || _stwStudioReturnUrl() || new URL("/", window.location.origin).href;
	const preview = _stwStudioFrame();
	if (_isStudioPage() && preview?.contentWindow) {
		try {
			const url = new URL(preview.contentWindow.location.href);
			if (url.origin === window.location.origin && !_isStudioUrl(url)) dest = url.href;
		} catch (e) {
			if (!(e instanceof DOMException && e.name === "SecurityError")) throw e;
		}
	}
	return dest;
}

function _stwResetStudioState(clearReturnUrl = false, clearActive = false) {
	stwCanStudio = false;
	stwStudioReady = undefined;
	stwPendingStudioBlocks.clear();
	stwPendingStudioDeletions.clear();
	stwPendingStudioTreeChange = false;
	if (clearReturnUrl) sessionStorage.removeItem(stwStudioReturnUrlKey);
	if (clearActive) sessionStorage.removeItem(stwStudioActiveKey);
}

function _disableStudio() {
	const wasStudio = _isStudioPage();
	const dest = _stwStudioPageDestination();
	_stwResetStudioState(true, true);
	if (wasStudio) window.location.assign(dest);
}

function _stwApplyButtonParams(params, button) {
	for (const [k, v] of JSON.parse(button.dataset.stwParams || "[]")) params.set(k, v);
}

function _stwActionTarget(button, form, action = "") {
	const current = action === "stwlogoff" && _isStudioPage() && !stwIsEmbedded ? _stwStudioPageDestination() : window.location.href;
	const raw = button.dataset.stwCurrentUrl === "true"
		? current
		: button.getAttribute?.("formaction") || button.formAction || form?.getAttribute?.("action") || (typeof form?.action === "string" ? form.action : "") || current;
	const target = new URL(raw, current);
	_stwApplyButtonParams(target.searchParams, button);
	return target;
}

function _stwNavigateAction(destination, button, returnUrl = window.location.href) {
	if (_isStudioUrl(new URL(destination, window.location.href))) {
		const ret = new URL(returnUrl, window.location.href);
		if (stwIsEmbedded && !_isStudioUrl(ret)) return _stwNavigateAction(ret.href, button, ret.href);
		if (!stwIsEmbedded && !_isStudioPage() && ret.origin === window.location.origin && !_isStudioUrl(ret)) {
			sessionStorage.setItem(stwStudioReturnUrlKey, ret.href);
		}
	}
	const base = window.location.href.split("#", 1)[0];
	if (destination === window.location.href || (button.dataset.stwCurrentUrl === "true" && destination === base)) window.location.reload();
	else window.location.assign(destination);
}

function _stwFindArticleByPath(root, pathname, rawDest = "") {
	return [...(root?.querySelectorAll?.("article[id]") || [])].find(
		el => el.dataset?.stwPathname === pathname || (rawDest && el.id === rawDest) || `/${el.id}` === pathname
	) || null;
}

function _stwResolveDialogRefresh(dialog, button, form, action) {
	if (!dialog || dialog.dataset?.stwEditor === "true" || action === "stwlogon" || action === "stwlogoff") return null;
	const rootArticle = dialog.querySelector?.(":scope > article[id]") || null;
	const enclosing = button.closest?.("article[id]") || form?.closest?.("article[id]") || rootArticle;
	const sectionOpts = isRoot => (isRoot && dialog.dataset?.stwSection ? { section: dialog.dataset.stwSection } : {});
	if (button.dataset?.stwCurrentUrl === "true") {
		const resource = enclosing?.id || button.dataset?.stwOrigin || rootArticle?.id || "";
		if (!resource) return null;
		const isRoot = !rootArticle || resource === rootArticle.id;
		return { resource, options: sectionOpts(isRoot), baseSearch: enclosing?.dataset?.stwSearch ?? dialog.dataset?.stwSearch ?? "", isBlankTarget: true, isRoot, inDialog: true, article: enclosing };
	}
	const targetUrl = _stwActionTarget(button, form, action);
	if (targetUrl.origin !== window.location.origin) return null;
	const rawDest = (button.getAttribute?.("formaction") || "").split(/[?#]/, 1)[0];
	const match = _stwFindArticleByPath(dialog, targetUrl.pathname, rawDest) || _stwFindArticleByPath(document, targetUrl.pathname, rawDest);
	if (!match) return null;
	const isRoot = Boolean(rootArticle && match === rootArticle);
	const inDialog = Boolean(dialog.contains?.(match));
	return { resource: match.id, options: sectionOpts(isRoot), baseSearch: match.dataset?.stwSearch ?? (inDialog ? dialog.dataset?.stwSearch : "") ?? "", isBlankTarget: false, isRoot, inDialog, article: match, targetUrl };
}

function _stwSendDialogRefresh(refresh, search) { return _stwSendPatch(refresh.resource, search, { placeholder: "", ...refresh.options }); }

document.addEventListener("click", event => {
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
		_stwApplyButtonParams(params, button);
		const qs = params.toString();
		if (_stwSendDialogRefresh(refresh, qs ? `?${qs}` : "")) return;
	}
	_stwNavigateAction(target.href, button);
});

const _stwIsInputControl = c => !c.disabled && Boolean(c.name) && !["button", "submit", "reset"].includes(c.type);
const _stwIsSubmittable = c => _stwIsInputControl(c) && !(["checkbox", "radio"].includes(c.type) && !c.checked);
const _stwSelectedValues = c => [...(c.selectedOptions ?? [...(c.options || [])].filter(o => o.selected))].map(o => o.value);

function _stwControlChanged(c) {
	if (!_stwIsInputControl(c)) return false;
	if (c.tagName?.toUpperCase() === "SELECT") {
		const opts = [...(c.options || [])];
		if (c.multiple) {
			const init = opts.filter(o => o.defaultSelected).map(o => o.value);
			const cur = opts.filter(o => o.selected).map(o => o.value);
			return init.length !== cur.length || init.some((v, i) => v !== cur[i]);
		}
		const def = opts.filter(o => o.defaultSelected).at(-1) ?? opts.find(o => !o.disabled);
		return c.value !== (def ? def.value : "");
	}
	if (c.type === "checkbox" || c.type === "radio")
		return Boolean(c.checked) !== Boolean(c.defaultChecked) || (c.hasAttribute?.("data-stw-tristate") && Boolean(c.indeterminate));
	if (c.type === "file") return (c.files?.length ?? 0) > 0;
	return c.value !== (c.defaultValue !== undefined ? c.defaultValue : (c.getAttribute?.("value") ?? ""));
}

const _stwActionMethods = { stwsearch: "GET", stwfilter: "GET", stwinsert: "PUT", stwupdate: "PATCH", stwdelete: "DELETE" };

document.addEventListener("submit", async event => {
	const form = event.target;
	const studioUrl = form.querySelector("[data-stw-studio-url]");
	if (studioUrl) {
		event.preventDefault();
		return _stwStudioNavigate(studioUrl.value, true);
	}
	const button = event.submitter;
	const token = button?.dataset.stwActionToken;
	if (!token) return;

	event.preventDefault();
	const action = button.value || "stwsubmit";
	const method = _stwActionMethods[action] || "POST";
	try {
		const target = _stwActionTarget(button, form, action);
		let formData = new FormData(form, button);
		const formId = form.getAttribute?.("id") || (typeof form.id === "string" ? form.id : "");
		const tableActions = formId.startsWith("stwFE") && button.closest("[data-stw-editing-actions], .stwTableRowActions, .stwTableInsertActions");
		const bulkActions = formId.startsWith("stwFE") && !tableActions && button.closest("[data-stw-bulk-actions]");
		if (tableActions) {
			const row = tableActions.hasAttribute("data-stw-editing-actions") ? tableActions.previousElementSibling : button.closest("tr");
			if (row) {
				const fd = new FormData();
				for (const c of row.querySelectorAll("input,select,textarea")) {
					if (!_stwIsSubmittable(c)) continue;
					if (c.tagName?.toUpperCase() === "SELECT" && c.multiple) _stwSelectedValues(c).forEach(v => fd.append(c.name, v));
					else if (c.type === "file") [...(c.files || [])].forEach(f => fd.append(c.name, f));
					else fd.append(c.name, c.value);
				}
				if (formData.has("stwOrigin")) fd.set("stwOrigin", formData.get("stwOrigin"));
				formData = fd;
			}
		} else if (bulkActions) {
			const table = button.closest("table");
			const rows = table ? [...table.querySelectorAll("tbody tr[data-stw-bulk-row]")].filter(r => !r.closest || r.closest("table") === table) : [];
			const changedRows = [];
			for (const row of rows) {
				const controls = [...row.querySelectorAll("input,select,textarea")];
				if (!controls.some(_stwControlChanged)) continue;
				const fields = {};
				for (const c of controls) {
					if (!_stwIsSubmittable(c)) continue;
					fields[c.name] = c.tagName?.toUpperCase() === "SELECT" && c.multiple ? _stwSelectedValues(c).join(",") : c.value;
				}
				if (Object.keys(fields).length) changedRows.push(fields);
			}
			if (!changedRows.length) return;
			const fd = new FormData();
			if (formData.has("stwOrigin")) fd.set("stwOrigin", formData.get("stwOrigin"));
			fd.set("stwRows", JSON.stringify(changedRows));
			formData = fd;
		}
		const dialog = form.closest?.("dialog");
		const refresh = _stwResolveDialogRefresh(dialog, button, form, action);
		if (refresh && (action === "stwfilter" || action === "stwsearch")) {
			const params = new URLSearchParams(action === "stwfilter" ? refresh.baseSearch : (refresh.isBlankTarget ? "" : refresh.targetUrl.search));
			if (action === "stwfilter" && !refresh.isBlankTarget) {
				for (const [k, v] of refresh.targetUrl.searchParams.entries()) params.set(k, v);
			}
			_stwApplyButtonParams(params, button);
			for (const [k, v] of formData.entries()) {
				if (k.startsWith("stw") || v instanceof File) continue;
				if (v.toString().trim()) params.set(k, v.toString());
				else if (action === "stwfilter") params.delete(k);
			}
			const qs = params.toString();
			if (_stwSendDialogRefresh(refresh, qs ? `?${qs}` : "")) return;
		}
		if (refresh?.isBlankTarget) {
			target.search = refresh.baseSearch;
			_stwApplyButtonParams(target.searchParams, button);
		}
		formData.set("stwAction", action);
		formData.set("stwActionToken", token);
		formData.set("stwRedirect", target.href);
		if (!formData.has("stwOrigin") && button.dataset.stwOrigin) formData.set("stwOrigin", button.dataset.stwOrigin);
		const url = new URL(target);
		const request = { method, redirect: "follow" };
		if (method === "GET") {
			url.search = "";
			for (const [k, v] of formData.entries()) if (!(v instanceof File)) url.searchParams.append(k, v);
		} else {
			request.body = formData;
		}
		const response = await fetch(url, request);
		if (response.status === 403) return console.warn("Action was denied.");
		if (!response.ok) throw new Error((await response.text()) || `Action failed (${response.status})`);
		const disposition = response.headers?.get?.("Content-Disposition") || "";
		if (/^\s*attachment\b/i.test(disposition)) {
			const m = /filename\*?=(?:UTF-8'')?(?:"([^"]+)"|([^;\s]+))/i.exec(disposition);
			const fallback = new URL(response.url || target.href, window.location.href).pathname.split("/").pop() || "download";
			const blobUrl = URL.createObjectURL(await response.blob());
			const link = Object.assign(document.createElement("a"), { href: blobUrl, download: decodeURIComponent(m?.[1] || m?.[2] || fallback) });
			document.body.appendChild(link);
			link.click();
			link.remove();
			return setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
		}
		const editor = form.closest("dialog[data-stw-editor]");
		if (editor) {
			editor.close();
			if (typeof _stwRefreshStudioTree === "function") _stwRefreshStudioTree();
			return;
		}
		if (action === "stwlogoff") {
			_stwResetStudioState(true);
			const dest = response.url || target.href;
			if (stwIsEmbedded) {
				try {
					if (window.top.location.origin === window.location.origin && _isStudioPath(window.top.location.pathname)) {
						window.top.sessionStorage?.removeItem(stwStudioReturnUrlKey);
						return window.top.location.assign(dest);
					}
				} catch (e) {
					if (!(e instanceof DOMException && e.name === "SecurityError")) throw e;
				}
			}
			return _stwNavigateAction(dest, button, target.href);
		}
		if (refresh && _stwSendDialogRefresh(refresh, new URL(response.url || target.href, window.location.href).search)) {
			if (!refresh.inDialog && dialog?.open) dialog.close();
			return;
		}
		if (response.status === 204 && dialog?.open) return dialog.close();
		_stwNavigateAction(response.url || target.href, button, target.href);
	} catch (error) {
		stwMessage(error, "error");
	}
});

function _stwBootClient() {
	if (!stwIsEmbedded && !_isStudioPage()) sessionStorage.removeItem(stwStudioActiveKey);
	stwStartWebsocket();
}
document.addEventListener("DOMContentLoaded", _stwBootClient);
window.addEventListener("load", _stwBootClient);
if (document.readyState === "interactive" || document.readyState === "complete") queueMicrotask(_stwBootClient);
window.addEventListener("pageshow", () => { if (!stwIsEmbedded && !_isStudioPage()) sessionStorage.removeItem(stwStudioActiveKey); });

function _stwBackgroundAlpha(color) {
	if (color === "transparent") return 0;
	const i = Math.max(color.lastIndexOf("/"), color.startsWith("rgba(") ? color.lastIndexOf(",") : -1);
	if (i < 0) return 1;
	const alpha = color.slice(i + 1, -1).trim();
	return Number.parseFloat(alpha) / (alpha.endsWith("%") ? 100 : 1);
}

function _stwSectionBackground(section) {
	const colors = [];
	for (let el = section; el; el = el.parentElement) colors.push(window.getComputedStyle(el).backgroundColor);
	let bg = "Canvas";
	for (const color of colors.reverse()) {
		const a = _stwBackgroundAlpha(color);
		if (a === 1) bg = color;
		else if (a > 0) bg = `color-mix(in srgb, rgb(from ${color} r g b / 1) ${a * 100}%, ${bg})`;
	}
	return bg;
}

let _stwSectionBackgroundObserver, _stwScheduleSectionBackgrounds;
function _stwObserveSectionBackgrounds() {
	if (_stwSectionBackgroundObserver) return;
	let pending = false;
	const selfUpdated = new WeakSet();
	const attrOpts = { attributes: true, attributeFilter: ["class", "style"] };
	const watchSections = () => {
		for (const s of document.querySelectorAll("[data-section]")) {
			for (let n = s; n; n = n.parentElement) _stwSectionBackgroundObserver.observe(n, attrOpts);
		}
	};
	const schedule = () => {
		if (pending) return;
		pending = true;
		requestAnimationFrame(() => {
			pending = false;
			watchSections();
			for (const s of document.querySelectorAll("[data-section]")) {
				const bg = _stwSectionBackground(s);
				if (s.style.getPropertyValue("--stw-section-background") !== bg) {
					selfUpdated.add(s);
					s.style.setProperty("--stw-section-background", bg);
				}
			}
		});
	};
	_stwScheduleSectionBackgrounds = schedule;
	_stwSectionBackgroundObserver = new MutationObserver(records => {
		if (records.some(r => r.type === "childList" ||
			!(r.attributeName === "style" && selfUpdated.delete(r.target)) &&
			(r.target === document.documentElement || r.target.matches?.("[data-section]") || Boolean(r.target.querySelector?.("[data-section]"))))) schedule();
	});
	if (document.documentElement) _stwSectionBackgroundObserver.observe(document.documentElement, attrOpts);
	if (document.body) _stwSectionBackgroundObserver.observe(document.body, { childList: true });
	watchSections();
	window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", schedule);
	window.addEventListener("resize", schedule);
	schedule();
}

function setup() {
	const root = arguments[0]?.querySelectorAll ? arguments[0] : document.body;
	_stwObserveSectionBackgrounds();
	if (root !== document.body && (root.matches?.("[data-section]") || root.querySelector?.("[data-section]"))) _stwScheduleSectionBackgrounds?.();
	root.querySelectorAll("input[type=checkbox][data-stw-tristate]").forEach(cb => {
		if (cb.tristate) return;
		cb.tristate = cb.indeterminate ? 3 : cb.checked ? 1 : 2;
		cb.addEventListener("click", () => {
			cb.checked = [null, true, false][++cb.tristate % 3];
			cb.indeterminate = cb.tristate % 3 == 0;
		});
	});
	_stwObserveEditorRemoval();
	root.querySelectorAll("textarea[data-stw-editor]").forEach(_stwInitializeEditor);
}

function stwMenuPosition(event) {
	const target = event.currentTarget;
	if (!target?.getBoundingClientRect) throw new TypeError("A menu trigger is required");
	const rect = target.getBoundingClientRect();
	let x = event.detail ? event.clientX : rect.right;
	let y = event.detail ? event.clientY : rect.bottom;
	for (let view = target.ownerDocument.defaultView; view !== view.top;) {
		const frame = view.frameElement;
		if (!frame) throw new Error("Cannot locate the menu trigger's frame");
		const b = frame.getBoundingClientRect();
		x = b.left + (x + frame.clientLeft) * (b.width / frame.offsetWidth);
		y = b.top + (y + frame.clientTop) * (b.height / frame.offsetHeight);
		view = frame.ownerDocument.defaultView;
	}
	if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError("Invalid menu trigger position");
	return { x, y };
}

function stwOpenModalMenu(resource, position, search = window.location.search) {
	if (typeof resource !== "string" || !resource) throw new TypeError("A menu resource is required");
	if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) throw new TypeError("Invalid menu trigger position");
	if (!_stwSendPatch(resource, search, { placeholder: "", menuPosition: position }))
		throw new Error("The WebSocket connection is unavailable.");
}

const _stwPlaceDialog = (dialog, left, top) =>
	Object.assign(dialog.style, { position: "fixed", margin: "0", left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });

function _stwPositionModalMenu(dialog, pos) {
	if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.y)) return console.error("Invalid modal menu position:", pos);
	const view = dialog.ownerDocument.defaultView;
	const rect = dialog.getBoundingClientRect();
	const place = (c, s, vp) => Math.max(0, Math.min(c + 4 + s <= vp ? c + 4 : c - s - 4, Math.max(0, vp - s)));
	_stwPlaceDialog(dialog, place(pos.x, rect.width, view.innerWidth), place(pos.y, rect.height, view.innerHeight));
}

function _stwPrepareModalMenu(dialog) {
	dialog.dataset.stwModalMenu = "true";
	const outside = e => {
		if (e.target !== dialog) return false;
		const r = dialog.getBoundingClientRect();
		return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
	};
	let startedOutside = false;
	dialog.addEventListener("pointerdown", e => { startedOutside = e.button === 0 && outside(e); });
	dialog.addEventListener("pointercancel", () => { startedOutside = false; });
	dialog.addEventListener("click", e => {
		const dismiss = e.detail > 0 && e.button === 0 && startedOutside && outside(e);
		startedOutside = false;
		if (dismiss) dialog.close();
	});
	dialog.addEventListener("keydown", e => {
		if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); dialog.close(); }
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
	dialog.addEventListener("pointerdown", e => {
		if (drag && !drag.heading.isConnected) { drag.heading.classList.remove("stwDragging"); drag = undefined; }
		if (e.button !== 0 || drag || dialog.classList?.contains("stwDialogExpanded")) return;
		const heading = e.target.closest("h1");
		if (!heading || heading.parentElement?.localName !== "article" || heading.parentElement.parentElement !== dialog) return;
		const control = e.target.closest("button, a, input, select, textarea, [onclick], [role=button]");
		if (control && control !== heading && heading.contains(control)) return;
		drag = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, rect: dialog.getBoundingClientRect(), heading, headingHeight: heading.getBoundingClientRect().height };
		heading.setPointerCapture(e.pointerId);
		heading.classList.add("stwDragging");
		e.preventDefault();
	});
	dialog.addEventListener("pointermove", e => {
		if (drag?.pointerId !== e.pointerId) return;
		const view = dialog.ownerDocument.defaultView;
		const minLeft = Math.min(0, view.innerWidth - drag.rect.width);
		const maxLeft = Math.max(0, view.innerWidth - drag.rect.width);
		_stwPlaceDialog(dialog,
			Math.max(minLeft, Math.min(maxLeft, drag.rect.left + e.clientX - drag.x)),
			Math.max(0, Math.min(Math.max(0, view.innerHeight - drag.headingHeight), drag.rect.top + e.clientY - drag.y)));
	});
	const finish = e => { if (drag?.pointerId === e.pointerId) { drag.heading.classList.remove("stwDragging"); drag = undefined; } };
	for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) dialog.addEventListener(ev, finish);
}

function _stwSyncDialogExpandState(dialog) {
	const icon = dialog?.querySelector?.(":scope > article > h1 > .stwDialogExpand");
	if (!icon) return;
	const expanded = dialog.classList.contains("stwDialogExpanded");
	icon.classList.toggle("fa-expand", !expanded);
	icon.classList.toggle("fa-compress", expanded);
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
	if (typeof type !== "string" || !/^[a-z]$/i.test(type)) throw new TypeError("Identifier type must be a single letter");
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
	let n = BigInt("0x" + uuid.replace(/-/g, "")), out = "";
	while (n > 0n) { out = alphabet[Number(n % 62n)] + out; n /= 62n; }
	return type + out.padStart(22, "0");
}

const stwTabIdKey = stwIsEmbedded ? "stwTabId:embedded" : "stwTabId";
const stwTabId = sessionStorage.getItem(stwTabIdKey) || (() => {
	const id = _newId(crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2));
	sessionStorage.setItem(stwTabIdKey, id);
	return id;
})();

function _stwStampContentMeta(inserted, dialog, data, isModalSection) {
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
}

function stwStartWebsocket() {
	if (stwWS && (stwWS.readyState === WebSocket.OPEN || stwWS.readyState === WebSocket.CONNECTING)) return;

	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	stwWS = new WebSocket(`${protocol}//${window.location.host}/?tab=${encodeURIComponent(stwTabId)}`);

	stwWS.onopen = () => {
		stwReconnectDelay = 500;
		const activateStudio = !stwIsEmbedded && _isStudioPage() &&
			!sessionStorage.getItem(stwStudioActiveKey) && !window.matchMedia("(max-width: 1024px)").matches;
		stwWS.send(JSON.stringify({
			method: "HEAD",
			resource: document.location.pathname,
			options: {
				lang: navigator.language, langs: navigator.languages,
				tz: Intl.DateTimeFormat().resolvedOptions().timeZone, placeholder: "",
				...(activateStudio ? { activateStudio: true, studioPreviewUrl: _stwStudioReturnUrl() } : {})
			},
			search: window.location.search
		}));
	};

	stwWS.onmessage = async event => {
		const data = JSON.parse(event.data);

		if (data.method === "REDIRECT") {
			return !stwIsEmbedded && _isStudioPage() && data.url === "/" ? _disableStudio() : window.location.assign(data.url);
		}

		if (data.method === "AUTH") {
			if (typeof data.pageName === "string" && typeof data.portalName === "string") document.title = `${data.pageName} | ${data.portalName}`;
			stwCanStudio = data.canStudio === true;
			window.stwCurrentPageId = typeof data.pageId === "string" ? data.pageId : "";
			if (data.studioActivated && !stwIsEmbedded && _isStudioPage()) {
				if (typeof data.studioPreviewUrl === "string") sessionStorage.setItem(stwStudioReturnUrlKey, data.studioPreviewUrl);
				sessionStorage.setItem(stwStudioActiveKey, "true");
			}
			if (data.resources && typeof data.resources === "object") {
				await (stwResourcesReady = _stwLoadPageResources(data.resources).catch(e => console.error("Could not load page resources:", e)));
			}
			if (!stwCanStudio) {
				_stwResetStudioState();
				if (!stwIsEmbedded && _isStudioPage()) _disableStudio();
				return;
			}
			await (stwStudioReady ||= (async () => {
				if (_isStudioPage()) await _stwLoadStyle("/stws/style.css");
				await _stwLoadScript("/stws/script.js");
				if (typeof _stwStudioLoadMessages === "function") await _stwStudioLoadMessages();
			})().catch(error => {
				stwCanStudio = false;
				stwStudioReady = undefined;
				console.error("Could not load Studio resources:", error);
				stwMessage("Could not load Studio resources.", "error");
			}));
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
			if (typeof _stwStudioFlushPendingReleases === "function") void _stwStudioFlushPendingReleases();
			return;
		}

		if (stwResourcesReady) await stwResourcesReady;
		if (stwStudioReady) await stwStudioReady;

		if (data.method === "STW_TREE_CHANGED") {
			return typeof _stwStudioTreeChanged === "function" ? _stwStudioTreeChanged() : (stwPendingStudioTreeChange = true);
		}
		if (data.method === "STW_DELETED") {
			if (!Array.isArray(data.ids) || !data.ids.every(id => typeof id === "string")) return console.error("Invalid Studio deletion event:", data);
			data.ids.forEach(id => stwPendingStudioBlocks.delete(id));
			return typeof _stwStudioElementsDeleted === "function" ? _stwStudioElementsDeleted(data.ids) : data.ids.forEach(id => stwPendingStudioDeletions.add(id));
		}
		if (data.method === "STW_BLOCK") {
			return typeof _stwStudioBlockChanged === "function" ? _stwStudioBlockChanged(data) : stwPendingStudioBlocks.set(data.id, data);
		}
		if (data.method === "STW_MESSAGE") {
			if (!stwIsEmbedded && typeof data.message === "string" && data.message) stwMessage(data.message, data.severity);
			return;
		}
		if (data.method === "STW_EDITOR_ERROR" || (typeof data.studioBlockToken === "string" && (data.method === "DELETE" || !data.body))) {
			if (data.studioBlockToken) {
				try { await _stwReleaseBlock(data.studioBlockToken); }
				catch (e) {
					console.error("Could not release the Studio block:", e);
					if (typeof _stwStudioReportError === "function") _stwStudioReportError(e);
					else stwMessage(`Could not release the Studio block: ${e.message}`, "error");
				}
			}
			return data.visibilitySuppressed ? console.warn("Studio editor content is not visible.") : stwMessage("Could not open the Studio editor.", "error");
		}
		if (data.method === "PATCH") return _stwSendPatch(data.id, window.location.search, { placeholder: data.placeholder });
		if (data.method === "DELETE") {
			if (data.id === stwMessageResource && stwPendingMessages.length) return window.alert(stwPendingMessages.shift());
			if (data.id === stwConfirmResource && stwPendingConfirms.length) {
				const p = stwPendingConfirms.shift();
				return p.resolve(Boolean(window.confirm(p.text)));
			}
			return document.getElementById(data.placeholder || data.id)?.remove();
		}

		if (data.id === stwMessageResource && stwPendingMessages.length) stwPendingMessages.shift();
		const pendingConfirm = data.id === stwConfirmResource && stwPendingConfirms.length ? stwPendingConfirms.shift() : null;

		let setupRoot = document.body;
		if (data.placeholder) {
			const ph = document.getElementById(data.placeholder);
			ph?.insertAdjacentHTML("afterend", data.body);
			setupRoot = ph?.nextElementSibling || document.body;
			ph?.remove();
		} else if (data.section === "modeless" && typeof data.studioBlockToken === "string") {
			const doc = stwIsEmbedded ? window.top.document : document;
			doc.body.insertAdjacentHTML("beforeend", `<dialog onclose="this.remove()">${data.body}</dialog>`);
			const dialog = doc.body.lastElementChild;
			dialog.dataset.stwEditor = "true";
			dialog.dataset.stwBlockToken = data.studioBlockToken;
			dialog.show();
			_stwMakeDialogDraggable(dialog);
			if (doc === document) setupRoot = dialog;
		} else {
			const isModal = data.section === "modal" || data.section === "message";
			const isDialog = isModal || data.section === "modeless";
			const isStudioDialog = isDialog && typeof data.pathname === "string" && _isStudioPath(data.pathname);
			const doc = isStudioDialog && stwIsEmbedded ? window.top.document : document;
			const existing = data.method === "PUT" ? doc.getElementById(data.id) : null;
			const element = isDialog ? (existing?.closest?.("dialog") ? existing : null) : existing;
			let confirmDialog = null;
			if (element) {
				const dialog = isDialog ? element.closest("dialog") : null;
				confirmDialog = dialog;
				element.insertAdjacentHTML("afterend", data.body);
				const inserted = element.nextElementSibling;
				element.remove();
				_stwStampContentMeta(inserted, dialog, data, isModal);
				if (dialog && isModal) _stwSyncDialogExpandState(dialog);
				if (doc === document) setupRoot = inserted || document.body;
			} else if (isDialog) {
				if (stwIsEmbedded && isStudioDialog) return;
				doc.body.insertAdjacentHTML("afterbegin", `<dialog onclose="this.remove()">${data.body}</dialog>`);
				const dialog = doc.querySelector("dialog");
				_stwStampContentMeta(dialog?.querySelector?.(":scope > article") || dialog?.firstElementChild || null, dialog, data, isModal);
				if (dialog && data.section === "modal" && data.modalMenu === true) _stwPrepareModalMenu(dialog);
				if (isModal) dialog?.showModal();
				else dialog?.show();
				if (dialog && data.section === "modal") {
					if (data.modalMenu === true) dialog.focus();
					if (data.menuPosition !== undefined) _stwPositionModalMenu(dialog, data.menuPosition);
				}
				if (dialog) _stwMakeDialogDraggable(dialog);
				confirmDialog = dialog;
				if (doc === document) setupRoot = dialog || document.body;
			} else {
				let insertion = document.getElementById(data.section);
				insertion?.querySelectorAll("article[data-sequence]").forEach(a => {
					if (parseFloat(a.dataset.sequence) < parseFloat(data.sequence)) insertion = a;
				});
				if (insertion) {
					const atStart = insertion.id === data.section;
					insertion.insertAdjacentHTML(atStart ? "afterbegin" : "afterend", data.body);
					setupRoot = (atStart ? insertion.firstElementChild : insertion.nextElementSibling) || document.body;
				}
			}
			if (pendingConfirm) {
				if (typeof confirmDialog?.addEventListener === "function") {
					confirmDialog.addEventListener("close", () => pendingConfirm.resolve(confirmDialog.returnValue === "ok"), { once: true });
				} else {
					pendingConfirm.resolve(Boolean(window.confirm(pendingConfirm.text)));
				}
			}
		}

		try { await _stwSetupContent(setupRoot); }
		catch (e) { console.error("Failed to load content resources:", e); }
	};

	stwWS.onclose = () => {
		stwWS = null;
		while (stwPendingMessages.length) window.alert(stwPendingMessages.shift());
		while (stwPendingConfirms.length) {
			const p = stwPendingConfirms.shift();
			p.resolve(Boolean(window.confirm(p.text)));
		}
		if (typeof clearTimeout === "function") clearTimeout(stwReconnectTimer);
		const delay = stwReconnectDelay;
		stwReconnectDelay = Math.min(stwReconnectDelay * 2, 5000);
		if (typeof setTimeout === "function") stwReconnectTimer = setTimeout(stwStartWebsocket, delay);
	};

	stwWS.onerror = err => { console.error(err); stwWS?.close?.(); };
}

async function _stwSetupContent(root = document.body) {
	const scope = root?.querySelectorAll ? root : document.body;
	setup(scope);
	if (typeof _stwStudioApplyBlockStates === "function") _stwStudioApplyBlockStates();
	for (const article of [...(scope.matches?.("article[href]") ? [scope] : []), ...scope.querySelectorAll("article[href]")]) {
		_stwSendPatch(article.getAttribute("href"), window.location.search, { placeholder: article.id });
		article.removeAttribute("href");
	}
	await _stwLoadContentResources(scope);
	if (typeof document.dispatchEvent === "function" && typeof CustomEvent === "function") {
		document.dispatchEvent(new CustomEvent("stw:content", { detail: { root: scope } }));
	}
}

// --- Lazy editor loader utilities ---
const _stwLoaded = { quill: false, ace: false };
const _stwLoading = {};

function _stwLoadAsset(tag, attrs, existingSelector, url, label) {
	if (_stwLoading[url]) return _stwLoading[url];
	if (document.querySelector(existingSelector)) return Promise.resolve();
	return (_stwLoading[url] = new Promise((resolve, reject) => {
		const el = Object.assign(document.createElement(tag), attrs, {
			onload: () => resolve(),
			onerror: () => { el.remove(); delete _stwLoading[url]; reject(new Error(`Failed to load ${label}: ${url}`)); }
		});
		document.head.appendChild(el);
	}));
}

function _stwLoadScript(src) { return _stwLoadAsset("script", { src, async: true }, `script[src="${src}"]`, src, "script"); }

const _stwContentResources = new Map();
const _stwInlineContentScripts = new Set();
let _stwContentResourcesReady = Promise.resolve();

async function _stwLoadContentResources(root = document.body) {
	const previous = _stwContentResourcesReady;
	let release;
	_stwContentResourcesReady = new Promise(resolve => { release = resolve; });
	await previous;
	try {
		const links = [...root.querySelectorAll("link[href]")];
		const scripts = [...root.querySelectorAll("script")];
		try {
			await Promise.all(links.map(link => _stwLoadContentResource("link", link)));
			links.filter(l => l.isConnected).forEach(_stwRunContentLoadHandler);
			for (const script of scripts.filter(s => s.src)) {
				if (!script.isConnected) continue;
				await _stwLoadContentResource("script", script);
				if (script.isConnected) _stwRunContentLoadHandler(script);
			}
			for (const script of scripts.filter(s => !s.src)) {
				if (!script.isConnected) continue;
				const name = script.getAttribute("name");
				if (script.textContent && (!name || !_stwInlineContentScripts.has(name))) {
					const loaded = document.createElement("script");
					for (const a of script.attributes) if (a.name !== "onload") loaded.setAttribute(a.name, a.value);
					loaded.textContent = script.textContent;
					try { document.head.appendChild(loaded); }
					finally { if (!name) loaded.remove?.(); }
					if (name) _stwInlineContentScripts.add(name);
				}
				_stwRunContentLoadHandler(script);
			}
		} finally {
			links.forEach(l => l.remove());
			scripts.forEach(s => s.remove());
		}
	} finally { release(); }
}

function _stwLoadContentResource(type, source) {
	const attr = type === "script" ? "src" : "href";
	const url = new URL(source.getAttribute(attr), document.baseURI).href;
	const name = source.getAttribute("name");
	const keys = name ? [`${type}:url:${url}`, `${type}:name:${name}`] : [`${type}:url:${url}`];
	const cached = keys.map(k => _stwContentResources.get(k)).find(Boolean);
	if (cached) return cached;
	if ([...document.head.querySelectorAll(type)].some(r => (name && r.getAttribute("name") === name) || r[attr] === url)) {
		const loaded = Promise.resolve();
		keys.forEach(k => _stwContentResources.set(k, loaded));
		return loaded;
	}
	const resource = document.createElement(type);
	for (const a of source.attributes) if (a.name !== "onload") resource.setAttribute(a.name, a.value);
	const promise = new Promise((resolve, reject) => {
		resource.addEventListener("load", resolve, { once: true });
		resource.addEventListener("error", () => {
			keys.forEach(k => _stwContentResources.delete(k));
			reject(new Error(`Failed to load content ${type}: ${url}`));
		}, { once: true });
	});
	keys.forEach(k => _stwContentResources.set(k, promise));
	document.head.appendChild(resource);
	return promise;
}

function _stwRunContentLoadHandler(script) {
	if (typeof script.onload === "function") script.onload.call(script, new Event("load"));
}

function _stwLoadStyle(href) {
	return _stwLoadAsset("link", { rel: "stylesheet", href }, `link[rel="stylesheet"][href="${href}"]`, href, "stylesheet");
}

function _stwLoadTemplates(url) {
	const key = `templates:${url}`;
	return (_stwLoading[key] ||= fetch(url, { credentials: "same-origin" }).then(async res => {
		if (!res.ok) throw new Error(`Failed to load templates: ${url} (${res.status})`);
		const html = await res.text();
		if (typeof document !== "undefined" && document.body) {
			let host = document.body.querySelector(`div[data-stw-templates="${CSS.escape ? CSS.escape(url) : url}"]`);
			if (!host) {
				host = Object.assign(document.createElement("div"), { hidden: true });
				host.dataset.stwTemplates = url;
				document.body.appendChild(host);
			}
			host.innerHTML = html;
		}
	}).catch(e => { delete _stwLoading[key]; throw e; }));
}

async function _stwLoadPageResources(resources) {
	const [, , catalogs] = await Promise.all([
		Promise.all((resources.styles || []).map(href => _stwLoadStyle(href))),
		Promise.all((resources.templates || []).map(url => _stwLoadTemplates(url))),
		Promise.all((resources.messages || []).map(async url => {
			const res = await fetch(url, { credentials: "same-origin" });
			if (!res.ok) throw new Error(`Failed to load messages: ${url} (${res.status})`);
			return res.json();
		}))
	]);
	for (const data of catalogs) {
		if (data && typeof data === "object" && !Array.isArray(data)) {
			for (const [k, v] of Object.entries(data)) if (typeof v === "string") stwMessages[k] = v;
		}
	}
	for (const src of resources.scripts || []) await _stwLoadScript(src);
}

window.stwLoadQuill = async function stwLoadQuill() {
	if (_stwLoaded.quill) return;
	await Promise.all([
		_stwLoadStyle("https://cdnjs.cloudflare.com/ajax/libs/quill/2.0.3/quill.snow.min.css"),
		_stwLoadScript("https://cdnjs.cloudflare.com/ajax/libs/quill/2.0.3/quill.min.js")
	]);
	_stwLoaded.quill = true;
};

window.stwLoadAce = async function stwLoadAce() {
	if (_stwLoaded.ace) return;
	await _stwLoadScript("https://cdnjs.cloudflare.com/ajax/libs/ace/1.32.3/ace.min.js");
	_stwLoaded.ace = true;
};

const _stwAceNativeModes = new Set("text sql json javascript html css xml xquery markdown yaml typescript python sh graphqlschema".split(" "));
const _stwAceModeAliases = { js: "javascript", mjs: "javascript", ts: "typescript", md: "markdown", yml: "yaml", htm: "html", svg: "xml", graphql: "graphqlschema", gql: "graphqlschema", xpath: "xquery" };
const _stwNormalizeEditorLanguage = l => typeof l === "string" && l.trim() ? l.trim().toLowerCase() : "text";

function _stwApplyAceMode(editor, language) {
	const lang = _stwNormalizeEditorLanguage(language);
	const custom = window.stwAceModes?.[lang] || (lang === "wbll" ? window.stwStudioWBLLMode : null);
	if (typeof custom === "function") return editor.session.setMode(custom());
	if (_stwAceNativeModes.has(lang)) return editor.session.setMode(`ace/mode/${lang}`);
	if (Object.hasOwn(_stwAceModeAliases, lang)) {
		editor.session.setUseWorker?.(false);
		return editor.session.setMode(`ace/mode/${_stwAceModeAliases[lang]}`);
	}
	editor.session.setMode("ace/mode/text");
}

window.stwSetEditorLanguage = async function stwSetEditorLanguage(textarea, language) {
	if (!textarea || textarea.tagName !== "TEXTAREA") throw new TypeError("An editor textarea is required");
	if (!_stwEditors.has(textarea)) _stwInitializeEditor(textarea);
	await _stwEditors.get(textarea);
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
		for (const r of records) {
			for (const node of r.removedNodes) {
				if (node.nodeType !== 1) continue;
				const inputs = [...(node.matches("textarea[data-stw-editor]") ? [node] : []), ...node.querySelectorAll("textarea[data-stw-editor]")];
				for (const ta of inputs) {
					if (ta.isConnected) continue;
					const init = _stwEditors.get(ta);
					if (init) {
						_stwEditors.delete(ta);
						init.then(dispose => dispose?.()).catch(e => console.error("Could not dispose editor:", e));
					}
				}
			}
		}
	});
	_stwEditorRemovalObserver.observe(document.body, { childList: true, subtree: true });
}

function _stwMountEditor(textarea, className, create) {
	const host = Object.assign(document.createElement("div"), { className });
	textarea.insertAdjacentElement("afterend", host);
	const pushValue = value => {
		if (textarea.value !== value) {
			textarea.value = value;
			textarea.dispatchEvent(new Event("input", { bubbles: true }));
		}
	};
	const { sync, updateState, focus, destroy } = create(host, pushValue);
	const update = () => { host.hidden = textarea.hidden; updateState(); };
	const invalid = e => { e.preventDefault(); focus(); stwMessage(textarea.validationMessage, "warning"); };
	const reset = () => queueMicrotask(sync);
	const observer = new MutationObserver(update);
	observer.observe(textarea, { attributes: true, attributeFilter: ["hidden", "disabled", "readonly"] });
	update();
	textarea.addEventListener("input", sync);
	textarea.addEventListener("invalid", invalid);
	textarea.form?.addEventListener("reset", reset);
	const prevDisplay = textarea.style.display;
	textarea.style.display = "none";
	return () => {
		observer.disconnect();
		textarea.removeEventListener("input", sync);
		textarea.removeEventListener("invalid", invalid);
		textarea.form?.removeEventListener("reset", reset);
		destroy();
		host.remove();
		textarea.style.display = prevDisplay;
	};
}

function _stwInitializeEditor(textarea) {
	if (_stwEditors.has(textarea)) return;
	const initializing = (async () => {
		const format = textarea.dataset.stwEditor;
		if (format === "wysiwyg") {
			await window.stwLoadQuill();
			if (!textarea.isConnected || _stwEditors.get(textarea) !== initializing) return;
			return _stwMountEditor(textarea, "stwWysiwyg", (host, pushValue) => {
				const editor = new window.Quill(host, {
					theme: "snow",
					modules: { toolbar: [[{ header: [1, 2, 3, false] }], ["bold", "italic", "underline", "strike"], ["blockquote", "code-block"], [{ list: "ordered" }, { list: "bullet" }], ["link", "clean"]] }
				});
				editor.root.innerHTML = textarea.value;
				editor.on("text-change", () => pushValue(editor.root.innerHTML));
				return {
					sync: () => { if (editor.root.innerHTML !== textarea.value) editor.root.innerHTML = textarea.value; },
					updateState: () => editor.enable(!(textarea.disabled || textarea.readOnly)),
					focus: () => editor.focus(),
					destroy: () => editor.disable()
				};
			});
		}
		await window.stwLoadAce();
		if (!textarea.isConnected || _stwEditors.get(textarea) !== initializing) return;
		return _stwMountEditor(textarea, "stwCodeeditor", (host, pushValue) => {
			const editor = window.ace.edit(host);
			_stwEditorInstances.set(textarea, editor);
			const scheme = window.matchMedia("(prefers-color-scheme: dark)");
			const updateTheme = () => editor.setTheme(`ace/theme/${scheme.matches ? "tomorrow_night" : "textmate"}`);
			updateTheme();
			scheme.addEventListener("change", updateTheme);
			_stwApplyAceMode(editor, format);
			editor.session.setUseWrapMode(true);
			editor.setValue(textarea.value, -1);
			editor.session.on("change", () => pushValue(editor.getValue()));
			const ro = new ResizeObserver(() => editor.resize());
			ro.observe(host);
			return {
				sync: () => { if (editor.getValue() !== textarea.value) editor.setValue(textarea.value, -1); editor.resize(); },
				updateState: () => editor.setReadOnly(textarea.disabled || textarea.readOnly),
				focus: () => editor.focus(),
				destroy: () => { _stwEditorInstances.delete(textarea); ro.disconnect(); scheme.removeEventListener("change", updateTheme); editor.destroy(); }
			};
		});
	})();
	_stwEditors.set(textarea, initializing);
	initializing.catch(e => {
		if (_stwEditors.get(textarea) === initializing) _stwEditors.delete(textarea);
		console.error("Could not initialize editor:", e);
		stwMessage(`Could not initialize editor: ${e instanceof Error ? e.message : String(e)}`, "error");
	});
}
