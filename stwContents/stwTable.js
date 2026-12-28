/**
 * @fileoverview Defines the table content element.
 *
 * Renders connector fields and rows as a layout-driven HTML table with
 * localized labels, placeholders, and configured actions.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwTable
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWConnectors } from "../stwComponents/stwConnectors.js";
import { STWContent } from "../stwElements/stwContent.js";

function escapeAttribute(value) {
	return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

class STWTable extends STWContent {
	icon = "table";
	async render(request, session, records, _placeholders, ref) {
		const placeholders = new Map(session.placeholders);
		const resourceId = ref?.uuid || this.uuid;
		if (!placeholders.has("@stworderby") && typeof session.getOrderBy === "function") {
			const orderBy = session.getOrderBy(resourceId);
			if (orderBy) placeholders.set("@stworderby", orderBy);
		}
		placeholders.set("@@stworigin", this.uuid);
		placeholders.set("@@stwuuid", this.uuid);

		const setRowPlaceholders = (record) => {
			records.fields.forEach((field) => {
				const value = record?.[field];
				placeholders.set(`@@${field.toLowerCase()}`, value === 0 ? "0" : value ?? "");
			});
		};
		setRowPlaceholders(records.rows[0]);
		const layout = this.getLayout(session, "lf".repeat(records.fields.length));
		const type = this.connector && !["json", "wbol", "node", "assistant"].includes(this.connector)
			? await STWConnectors.withContent(this, () => STWConnectors.getType(this.connector, session))
			: null;
		const allowBulkEdit = !["mysql", "postgres", "mssql"].includes(type);
		let { settings, HTML: body, insertRow = "", cols = 1 } = await layout.render(records.fields, placeholders, session, "thead", this.uuid, false, allowBulkEdit);
		if (!records.fields.length && !insertRow)
			return "";
		let row = 0, rows = Number(settings.get("rows"));
		rows = rows > 0 ? rows : 25;
		const breakSetting = String(settings.get("break") ?? "").trim();
		const breakField = breakSetting
			? records.fields.find((field) => field.toLowerCase() === breakSetting.toLowerCase())
			: undefined;
		let hasCurrentBreak = false;
		let currentBreak = "";
		body = `<thead>${body}</thead><tbody>${insertRow}`;
		while (row < records.rows.length) {
			if (breakField !== undefined) {
				const rawBreak = records.rows[row]?.[breakField];
				const breakValue = rawBreak === 0 ? "0" : String(rawBreak ?? "");
				if (!hasCurrentBreak || breakValue !== currentBreak) {
					body += `<tr class="stwTableBreakRow"><td colspan="${cols}">${breakValue}</td></tr>`;
					currentBreak = breakValue;
					hasCurrentBreak = true;
				}
			}
			body += (await layout.render(records.fields, placeholders, session, "tbody", this.uuid, false, allowBulkEdit)).HTML;
			if (++row >= records.rows.length || row >= rows)
				break;
			setRowPlaceholders(records.rows[row]);
		}
		body += `</tbody><tfoot>${(await layout.render(records.fields, placeholders, session, "tfoot", this.uuid)).HTML}</tfoot>`;

		const requestSearch = request?.url ? new URL(request.url).search : "";
		const tableAttrs = [
			...(request?.url ? [`data-stw-search="${escapeAttribute(requestSearch)}"`] : []),
			...(resourceId !== this.uuid ? [`data-stw-resource="${escapeAttribute(resourceId)}"`] : [])
		].join(" ");

		return `<div style="overflow:auto"><form id="stwFS${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}"></form><form id="stwFE${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}"></form><table${tableAttrs ? ` ${tableAttrs}` : ""}>${body}</table></div>
<script name="STWTable" onload="fnSTWTable('${this.uuid}')">
 function fnSTWTable(id) {
	const table = self.document.getElementById(id);
	const cancelEditing = () => {
		table.querySelectorAll("tr[data-stw-editing-row], tr[data-stw-editing-actions]").forEach(el => el.remove());
		table.querySelectorAll("tr[data-stw-edit-hidden]").forEach(el => {
			el.hidden = false;
			el.removeAttribute("data-stw-edit-hidden");
		});
	};
	const openEditor = (trigger) => {
		const row = trigger.closest("tr");
		const template = row?.querySelector("template.stwTableEditTemplate");
		if (!row || !template) return;
		cancelEditing();
		row.hidden = true;
		row.setAttribute("data-stw-edit-hidden", "");
		const fragment = template.content.cloneNode(true);
		const editRow = fragment.querySelector("tr[data-stw-editing-row]");
		row.after(fragment);
		if (editRow) {
			if (typeof _stwInitializeEditor === "function")
				editRow.querySelectorAll("textarea[data-stw-editor]").forEach(_stwInitializeEditor);
			editRow.querySelector("input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea:not([disabled])")?.focus();
		}
	};
	const getBaseSearch = () => {
		const tableEl = table.querySelector("table");
		return tableEl?.dataset?.stwSearch !== undefined
			? tableEl.dataset.stwSearch
			: (self.location?.search || "");
	};
	const ORDERBY_COOKIE = "stwOrderBy";
	const MAX_ORDERBY_ENTRIES = 50;
	const readOrderByMap = () => {
		let raw = "";
		if (typeof stwGC === "function") {
			raw = stwGC(ORDERBY_COOKIE);
		} else {
			const prefix = encodeURIComponent(ORDERBY_COOKIE) + "=";
			for (const part of self.document.cookie ? self.document.cookie.split("; ") : []) {
				if (part.startsWith(prefix)) {
					try { raw = decodeURIComponent(part.slice(prefix.length)); } catch { raw = part.slice(prefix.length); }
					break;
				}
			}
		}
		if (!raw) return {};
		try {
			const parsed = JSON.parse(raw);
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
		} catch {
			return {};
		}
	};
	const writeOrderByCookie = (key, value) => {
		const map = readOrderByMap();
		delete map[key];
		if (value) map[key] = value;
		const keys = Object.keys(map);
		while (keys.length > MAX_ORDERBY_ENTRIES) {
			delete map[keys.shift()];
		}
		if (!keys.length) {
			if (typeof stwCC === "function") stwCC(ORDERBY_COOKIE);
			else self.document.cookie = encodeURIComponent(ORDERBY_COOKIE) + "=;Path=/;Expires=Thu, 01 Jan 1970 00:00:01 GMT;SameSite=Lax";
			return;
		}
		const encoded = JSON.stringify(map);
		if (typeof stwSC === "function") stwSC(ORDERBY_COOKIE, encoded);
		else {
			const expires = new Date(Date.now() + 365 * 864e5).toUTCString();
			self.document.cookie = encodeURIComponent(ORDERBY_COOKIE) + "=" + encodeURIComponent(encoded) + ";Path=/;Expires=" + expires + ";SameSite=Lax";
		}
	};
	const reloadTable = (params, extraOptions = {}) => {
		const search = params.toString();
		const resource = table.querySelector("table")?.dataset?.stwResource || id;
		if (typeof stwWS !== "undefined" && stwWS && stwWS.readyState === 1) {
			stwWS.send(JSON.stringify({
				method: "PATCH",
				resource,
				options: { placeholder: id, ...extraOptions },
				search: search ? "?" + search : ""
			}));
			return true;
		}
		return false;
	};
	const reloadOrder = (trigger) => {
		const active = trigger.classList.contains("stwOrdered");
		table.querySelectorAll("thead .stwOrderBy i.stwOrdered").forEach(el => el.classList.remove("stwOrdered"));
		let orderby = "";
		if (!active) {
			trigger.classList.add("stwOrdered");
			const field = trigger.closest(".stwOrderBy")?.dataset.orderby || "";
			if (field) orderby = field + (trigger.classList.contains("fa-angle-down") ? " desc" : " asc");
		}
		const resource = table.querySelector("table")?.dataset?.stwResource || id;
		writeOrderByCookie(resource, orderby);
		reloadTable(new URLSearchParams(getBaseSearch()), { orderby });
	};
	const searchForm = table.querySelector('form[id^="stwFS"]');
	searchForm?.addEventListener("submit", event => {
		const button = event.submitter || table.querySelector('button[value="stwsearch"], button[value="stwfilter"]');
		const action = button?.value;
		if (action !== "stwsearch" && action !== "stwfilter") return;
		const params = action === "stwfilter" ? new URLSearchParams(getBaseSearch()) : new URLSearchParams();
		if (action === "stwfilter" && button?.dataset?.stwParams) {
			try {
				for (const [key, value] of JSON.parse(button.dataset.stwParams)) {
					params.set(key, value);
				}
			} catch {}
		}
		const formData = new FormData(searchForm, button);
		for (const [key, value] of formData.entries()) {
			if (key.startsWith("stw") || (typeof File !== "undefined" && value instanceof File)) continue;
			const text = String(value);
			if (text.trim()) params.set(key, text);
			else if (action === "stwfilter") params.delete(key);
		}
		if (reloadTable(params)) {
			event.preventDefault();
			event.stopPropagation();
		}
	});
	table.addEventListener("click", event => {
		const orderTrigger = event.target.closest("thead .stwOrderBy i.fa-angle-up, thead .stwOrderBy i.fa-angle-down");
		if (orderTrigger) {
			reloadOrder(orderTrigger);
			return;
		}
		const editTrigger = event.target.closest(".stwTableEditRow");
		if (editTrigger) {
			openEditor(editTrigger);
			return;
		}
		if (event.target.closest(".stwTableCancelRow")) {
			cancelEditing();
		}
	});
	table.addEventListener("keydown", event => {
		if (event.key === "Escape" && table.querySelector("tr[data-stw-editing-row]")) {
			event.preventDefault();
			cancelEditing();
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			const editTrigger = event.target.closest(".stwTableEditRow");
			if (editTrigger) {
				event.preventDefault();
				openEditor(editTrigger);
			} else if (event.target.closest(".stwTableCancelRow")) {
				event.preventDefault();
				cancelEditing();
			}
		}
	});
 }
<\/script>`;
	}
}

registerElement("Table", STWTable);

export {
	STWTable
};
