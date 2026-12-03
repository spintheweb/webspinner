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
 * @license Apache-2.0
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";

class STWTable extends STWContent {
	icon = "table";
	async render(_request, session, records) {
		if (!records.fields.length)
			return "";

		const placeholders = new Map(session.placeholders);
		placeholders.set("@@stworigin", this.uuid);
		placeholders.set("@@stwuuid", this.uuid);
		const orderKey = `@stwo${Buffer.from(this.uuid, "utf8").toString("hex")}`;
		if (placeholders.has(orderKey))
			placeholders.set("@stworderby", placeholders.get(orderKey) || "");

		const setRowPlaceholders = (record) => {
			records.fields.forEach((field) => {
				const value = record?.[field];
				placeholders.set(`@@${field.toLowerCase()}`, value === 0 ? "0" : value ?? "");
			});
		};
		setRowPlaceholders(records.rows[0]);
		const layout = this.getLayout(session, "lf".repeat(records.fields.length));
		let { settings, HTML: body, insertRow = "" } = await layout.render(records.fields, placeholders, session, "thead", this.uuid);
		let row = 0, rows = Number(settings.get("rows"));
		rows = rows > 0 ? rows : 25;
		body = `<thead>${body}</thead><tbody>${insertRow}`;
		while (row < records.rows.length) {
			body += (await layout.render(records.fields, placeholders, session, "tbody", this.uuid)).HTML;
			if (++row >= records.rows.length || row >= rows)
				break;
			setRowPlaceholders(records.rows[row]);
		}
		body += `</tbody><tfoot>${(await layout.render(records.fields, placeholders, session, "tfoot", this.uuid)).HTML}</tfoot>`;

		return `<div style="overflow:auto"><form id="stwFS${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}"></form><form id="stwFE${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}"></form><table>${body}</table></div>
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
	table.addEventListener("click", event => {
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
	table.querySelector("thead .stwOrderBy")?.closest("tr").addEventListener("click", event => {
    const active = event.target.classList.contains("stwOrdered");
    event.currentTarget.querySelectorAll("i").forEach(el => el.classList.remove("stwOrdered"));
    let orderby = "";
    if (!active) {
		event.target.classList.add("stwOrdered");
		orderby = event.target.closest(".stwOrderBy")?.dataset.orderby || "";
		if (orderby) orderby += event.target.classList.contains("fa-angle-down") ? " desc" : " asc";
    }
    const orderKey = Array.from(new TextEncoder().encode(id), byte => byte.toString(16).padStart(2, "0")).join("");
    document.cookie = \`stwo\${orderKey}=\${orderby}; path=/\`;
	});
 }
<\/script>`;
	}
}

registerElement("Table", STWTable);

export {
	STWTable
};
