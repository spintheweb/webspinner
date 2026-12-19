/**
 * @fileoverview Displays and edits BPMN diagrams from connector records.
 * @author Gemini
 * @module stwBPMN
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { parseSettingBoolean } from "../stwComponents/stwWBLL.js";

class STWBPMN extends STWContent {
	icon = "diagram-project";
	async render(_request, session, records, placeholders = session.placeholders) {
		const layoutPlaceholders = new Map(placeholders);
		layoutPlaceholders.set("@@stworigin", this.uuid);
		const { settings, HTML } = await this.getLayout(session).render(
			records.fields, layoutPlaceholders, session, "", this.uuid
		);
		const rawMode = String(settings.get("mode") ?? "view").trim().toLowerCase();
		if (!["view", "edit"].includes(rawMode))
			throw new Error(`Unsupported BPMN mode: ${rawMode}`);
		const disabled = (settings.has("disabled") && parseSettingBoolean(settings.get("disabled")))
			|| (settings.has("enabled") && !parseSettingBoolean(settings.get("enabled")));
		const mode = disabled ? "view" : rawMode;
		const field = settings.get("field");
		if (typeof field !== "string" || !field)
			throw new Error("BPMN requires an XML field in the field setting");
		if (!records.rows.length) return "";
		if (records.rows.length !== 1)
			throw new Error("BPMN requires exactly one connector record");
		const name = records.fields.find(item => item.toLowerCase() === field.toLowerCase());
		if (!name) throw new Error(`BPMN XML field not found: ${field}`);
		if (name.toLowerCase().startsWith("stw"))
			throw new Error(`BPMN XML field cannot use the reserved stw prefix: ${name}`);
		const xml = records.rows[0][name];
		if (xml === null || xml === undefined || xml === "") return "";
		if (typeof xml !== "string")
			throw new Error(`BPMN XML field must contain a string: ${name}`);

		const data = Buffer.from(JSON.stringify({ mode, field: name, xml }), "utf8").toString("base64");
		const bundle = mode === "edit" ? "bpmn-modeler" : "bpmn-navigated-viewer";
		const constructor = mode === "edit" ? "stwBpmnModeler" : "stwBpmnViewer";
		const controls = mode === "edit"
			? `<form><input type="hidden" name="stwOrigin" value="${this.uuid}">${HTML}</form>`
			: "";
		return `<div class="stwBPMN" data-stw-bpmn="${data}">
<div class="stwBPMNCanvas"></div>${controls}
<link name="APISTWBPMNDiagram" rel="stylesheet" href="https://unpkg.com/bpmn-js@18.6.1/dist/assets/diagram-js.css">
<link name="APISTWBPMNFont" rel="stylesheet" href="https://unpkg.com/bpmn-js@18.6.1/dist/assets/bpmn-font/css/bpmn.css">
<link name="APISTWBPMN" rel="stylesheet" href="https://unpkg.com/bpmn-js@18.6.1/dist/assets/bpmn-js.css">
<script name="API${constructor}" src="https://unpkg.com/bpmn-js@18.6.1/dist/${bundle}.production.min.js" onload="window.${constructor} ||= window.BpmnJS"><\/script>
<script name="STWBPMN" onload="fnSTWBPMN(this)">
async function fnSTWBPMN(script) {
	const root = script.parentElement;
	const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(root.dataset.stwBpmn), char => char.charCodeAt(0))));
	const canvas = root.querySelector(".stwBPMNCanvas");
	const form = root.querySelector("form");
	const viewer = new (data.mode === "edit" ? window.stwBpmnModeler : window.stwBpmnViewer)({ container: canvas });
	let ready = false;
	let submitting = false;
	let resubmitting = false;
	const observer = new MutationObserver(() => {
		if (!root.isConnected) {
			observer.disconnect();
			viewer.destroy();
		}
	});
	observer.observe(document.body, { childList: true, subtree: true });
	const notify = (message, severity = "error") =>
		typeof stwMessage === "function" ? stwMessage(message, severity) : window.alert(message);
	if (form) {
		const xmlInput = document.createElement("input");
		xmlInput.type = "hidden";
		xmlInput.name = data.field;
		form.append(xmlInput);
		form.addEventListener("submit", async event => {
			if (resubmitting) return;
			event.preventDefault();
			event.stopPropagation();
			if (submitting) return;
			if (!event.submitter?.dataset.stwActionToken) {
				notify("BPMN save requires a WBLL action button.", "warning");
				return;
			}
			if (!ready) {
				notify("BPMN diagram is not ready to save.", "warning");
				return;
			}
			submitting = true;
			try {
				const result = await viewer.saveXML({ format: true });
				xmlInput.value = result.xml;
				// Let the original submit event finish before submitting again.
				await new Promise(resolve => setTimeout(resolve, 0));
				resubmitting = true;
				form.requestSubmit(event.submitter);
			} catch (error) {
				console.error("Failed to save BPMN diagram:", error);
				notify("Failed to save BPMN diagram: " + (error.message || String(error)), "error");
			} finally {
				resubmitting = false;
				submitting = false;
			}
		});
	}
	try {
		await viewer.importXML(data.xml);
		viewer.get("canvas").zoom("fit-viewport");
		ready = true;
	} catch (error) {
		console.error("Failed to load BPMN diagram:", error);
		canvas.textContent = "Failed to load BPMN diagram: " + (error.message || String(error));
	}
}
<\/script>
</div>`;
	}
}

registerElement("Bpmn", STWBPMN);
export { STWBPMN };
