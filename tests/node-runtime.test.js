/**
 * @fileoverview Node.js runtime test suite for Webspinner.
 *
 * Verifies session management, WBOL/WBLL/WBPL rendering, action tokens,
 * RBV security, authentication, and database/API connector behavior.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module tests/node-runtime.test
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { getCookies, runCommand, serveFile, setCookie } from "../stwComponents/stwNode.js";
import { WBOL } from "../stwComponents/stwWBOL.js";
import { STWContent } from "../stwElements/stwContent.js";
import { STWElement } from "../stwElements/stwElement.js";
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWPage } from "../stwElements/stwPage.js";
import { STWTabs } from "../stwContents/stwTabs.js";
import { STWTable } from "../stwContents/stwTable.js";
import { STWList } from "../stwContents/stwList.js";
import { STWMenus } from "../stwContents/stwMenus.js";
import { STWLanguages } from "../stwContents/stwLanguages.js";
import { STWForm } from "../stwContents/stwForm.js";
import { STWGeomap } from "../stwContents/stwGeomap.js";
import { STWCalendar } from "../stwContents/stwCalendar.js";
import { STWKeypad } from "../stwContents/stwKeypad.js";
import { STWChart } from "../stwContents/stwChart.js";
import { STWBPMN } from "../stwContents/stwBPMN.js";
import { STWShortcut } from "../stwContents/stwShortcut.js";
import { STWAPI } from "../stwContents/stwAPI.js";
import { STWText } from "../stwContents/stwText.js";
import { STWTree } from "../stwContents/stwTree.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { handleWbolApi } from "../stwComponents/stwWBOLApi.js";
import { registerWebbaselet } from "../stwComponents/stwWebbaselets.js";
import { applyPersistentChanges, captureRevision } from "../stwComponents/stwAssistantPersistence.js";
import { STWLayout } from "../stwComponents/stwWBLL.js";
import { WBPL } from "../stwComponents/stwWBPL.js";
import { signAction, verifyAction } from "../stwComponents/stwActionToken.js";
import { STWActionRouter } from "../stwComponents/stwActions.js";
import { handleHttp } from "../stwComponents/stwHttpHandler.js";
import { STWConnectors } from "../stwComponents/stwConnectors.js";
import { executeImapQuery, executeSmtpAction, parseImapCommand } from "../stwComponents/stwMailConnector.js";
import { STWSecurity } from "../stwComponents/stwSecurity.js";
import { STWSession } from "../stwComponents/stwSession.js";
import { negotiateLanguage, parseAcceptLanguage } from "../stwComponents/stwLocalization.js";
import { handleWebSocket } from "../stwComponents/stwWebSocket.js";
import { registerStudioConnection } from "../stwComponents/stwStudioEvents.js";
import { executeAssistant } from "../stwComponents/stwAssistant.js";
import { validateChanges } from "../stwComponents/stwAssistantPersistence.js";

test("API content returns connector resources over HTTP without a WebSocket", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const api = new STWAPI({ uuid: "api-test", subtype: "Api", connector: "json" });
	const shortcut = new STWShortcut({ uuid: "api-shortcut-test", subtype: "Shortcut", ref: api.uuid });
	api.visibility.set("guest", true);
	shortcut.visibility.set("guest", true);
	STWIndex.set(api.uuid, api);
	const session = new STWSession("api-test-session", {}, portal);
	const request = async (path, method = "GET") => {
		const req = new Request(`http://localhost${path}`, { method });
		session.setPlaceholders(req);
		return handleHttp(req, session, session.sessionId);
	};
	try {
		portal.find = (_session, path) => path === "/api" ? api : shortcut;
		api.query = JSON.stringify({ mime: "text/plain; charset=utf-8", content: "Caf\u00e9" });
		let response = await request("/api");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("content-type"), "text/plain;charset=utf-8");
		assert.match(response.headers.get("set-cookie"), /sessionId=api-test-session/);
		assert.equal(await response.text(), "Caf\u00e9");

		api.query = JSON.stringify({ mime: "application/pdf", content: "AP+A", encoding: "base64" });
		response = await request("/shortcut");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("content-type"), "application/pdf");
		assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([0, 255, 128]));

		api.query = "[]";
		response = await request("/api?stwActionToken=irrelevant");
		assert.equal(response.status, 200);
		assert.equal(await response.text(), "");
		api.query = JSON.stringify({ mime: "text/plain", content: "" });
		assert.equal(await (await request("/api")).text(), "");

		for (const path of ["/api", "/shortcut"]) {
			for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
				response = await request(path, method);
				assert.equal(response.status, 405);
				assert.equal(response.headers.get("allow"), "GET");
			}
		}
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
		STWIndex.delete(api.uuid);
	}
});

test("API content is accessible through its actual localized path", async () => {
	const portal = STWPortal.instance;
	const page = new STWPage({ uuid: "api-route-page", slug: { en: "api-route-test" } });
	const api = new STWAPI({
		uuid: "czzzzzzzzzzzzzzzzzzzzz", subtype: "Api", slug: { en: "resource" }, connector: "json",
		query: JSON.stringify({ mime: "text/plain", content: "route works" })
	});
	api.visibility.set("guest", true);
	page.parent = portal;
	api.parent = page;
	page.children.push(api);
	portal.children.push(page);
	STWIndex.set(api.uuid, api);
	const session = new STWSession("api-route-session", {}, portal);
	try {
		const req = new Request("http://localhost/api-route-test/resource");
		session.setPlaceholders(req);
		const response = await handleHttp(req, session, session.sessionId);
		assert.equal(response.status, 200);
		assert.equal(await response.text(), "route works");
	} finally {
		portal.children.splice(portal.children.indexOf(page), 1);
		STWIndex.delete(api.uuid);
	}
});

test("API content rejects connector failures and invalid response records", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const consoleError = console.error;
	const api = new STWAPI({ uuid: "api-invalid", subtype: "Api", connector: "json" });
	api.visibility.set("guest", true);
	const session = new STWSession("api-invalid-session", {}, portal);
	const errors = [];
	try {
		portal.find = () => api;
		console.error = (...args) => errors.push(args);
		for (const value of [
			[{ mime: "text/plain", content: "a" }, { mime: "text/plain", content: "b" }],
			[null], [1], [{}], [{ mime: "not a mime", content: "" }],
			[{ mime: "text/plain", content: 1 }],
			[{ mime: "text/plain", content: "", encoding: null }],
			[{ mime: "text/plain", content: "", encoding: "hex" }],
			[{ mime: "text/plain", content: "!!!", encoding: "base64" }],
			[{ mime: "text/plain", content: "AB==", encoding: "base64" }]
		]) {
			api.query = JSON.stringify(value);
			const response = await handleHttp(new Request("http://localhost/api"), session, session.sessionId);
			assert.equal(response.status, 500, JSON.stringify(value));
			assert.equal(await response.text(), "API content failed");
		}
		api.query = "{";
		let response = await handleHttp(new Request("http://localhost/api"), session, session.sessionId);
		assert.equal(response.status, 500);
		assert.equal(await response.text(), "API content failed");
		api.connector = "";
		response = await handleHttp(new Request("http://localhost/api"), session, session.sessionId);
		assert.equal(response.status, 500);
		assert.equal(errors.length, 12);
	} finally {
		console.error = consoleError;
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("API content and shortcuts enforce visibility before connector execution", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const command = STWConnectors.command;
	const api = new STWAPI({ uuid: "api-private", subtype: "Api", connector: "json" });
	const shortcut = new STWShortcut({ uuid: "api-private-shortcut", subtype: "Shortcut", ref: api.uuid });
	STWIndex.set(api.uuid, api);
	const session = new STWSession("api-private-session", {}, portal);
	let calls = 0;
	try {
		portal.find = (_session, path) => path === "/api" ? api : shortcut;
		STWConnectors.command = async () => { calls++; return { rows: [] }; };
		for (const [apiVisible, shortcutVisible, path, status] of [
			[false, true, "/api", 403], [false, true, "/shortcut", 403],
			[true, false, "/shortcut", 403], [true, true, "/shortcut", 200]
		]) {
			api.visibility.set("guest", apiVisible);
			shortcut.visibility.set("guest", shortcutVisible);
			const response = await handleHttp(new Request(`http://localhost${path}`), session, session.sessionId);
			assert.equal(response.status, status);
		}
		assert.equal(calls, 1);
	} finally {
		STWConnectors.command = command;
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
		STWIndex.delete(api.uuid);
	}
});

test("WebSocket page and content refreshes do not execute API content or shortcuts", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const command = STWConnectors.command;
	const api = new STWAPI({ uuid: "api-socket", subtype: "Api", connector: "json" });
	const shortcut = new STWShortcut({ uuid: "api-socket-shortcut", subtype: "Shortcut", ref: api.uuid });
	const page = new STWPage({ uuid: "api-socket-page" });
	page.isVisible = () => 1;
	page.contents = () => ["api", "shortcut"];
	STWIndex.set(api.uuid, api);
	const session = new STWSession("api-socket-session", {}, portal);
	const handlers = new Map(), messages = [];
	const socket = {
		on: (event, handler) => handlers.set(event, handler),
		send: message => messages.push(JSON.parse(message))
	};
	let calls = 0;
	try {
		portal.find = (_session, path) => ({ "/page": page, api, shortcut })[path];
		STWConnectors.command = async () => { calls++; return { rows: [] }; };
		handleWebSocket(new Request("http://localhost/?tab=api-socket"), socket, session, new Map());
		for (const resource of ["/page", "api", "shortcut"])
			await handlers.get("message")(Buffer.from(JSON.stringify({ method: "PATCH", resource, options: {}, search: {} })));
		assert.equal(calls, 0);
		assert.deepEqual(messages.map(({ method, id }) => ({ method, id })), [
			{ method: "DELETE", id: api.uuid }, { method: "DELETE", id: shortcut.uuid },
			{ method: "DELETE", id: api.uuid }, { method: "DELETE", id: shortcut.uuid }
		]);
	} finally {
		session.sockets.delete("api-socket");
		handlers.get("close")();
		STWConnectors.command = command;
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
		STWIndex.delete(api.uuid);
	}
});

function geomapTestControls(markers = Buffer.from("[]").toString("base64")) {
	const canvases = new Map(), dialogs = [], buttons = [], selectors = [];
	const control = () => ({ addTo(map) { this.onAdd(map); } });
	control.layers = choices => ({ addTo(map) { selectors.push({ choices, map }); } });
	return {
		canvases, dialogs, buttons, selectors,
		document: {
			getElementById(id) {
				if (!canvases.has(id)) canvases.set(id, {
					dataset: { stwMarkers: markers },
					parentElement: "inline",
					before(dialog) { dialog.canvas = this; }
				});
				return canvases.get(id);
			},
			createElement() {
				const events = {};
				const dialog = {
					open: false,
					addEventListener: (event, handler) => { events[event] = handler; },
					showModal() { this.open = true; },
					append(canvas) { canvas.parentElement = this; },
					after(canvas) { canvas.parentElement = "inline"; },
					close() { this.open = false; events.close(); },
					cancel() { events.cancel({ preventDefault() {} }); }
				};
				dialogs.push(dialog);
				return dialog;
			}
		},
		control,
		DomUtil: {
			create(tag) {
				if (tag !== "button") return {};
				const events = {}, attributes = {};
				const button = {
					attributes,
					setAttribute: (name, value) => { attributes[name] = value; },
					addEventListener: (event, handler) => { events[event] = handler; },
					click: () => events.click(),
					focus() {}
				};
				buttons.push(button);
				return button;
			}
		},
		DomEvent: { disableClickPropagation() {} }
	};
}

test("BPMN renders connector XML and WBLL action controls only in edit mode", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), sessionId: "bpmn-test" };
	const xml = '<definitions name="Caf\u00e9"><!-- </script> --></definitions>';
	const records = { fields: ["id", "Diagram"], rows: [{ id: "42", Diagram: xml }] };
	const create = mode => new STWBPMN({
		uuid: "bpmn", subtype: "Bpmn",
		layout: { en: `\\s('field="diagram" mode="${mode}" key="id"')e(';id;@@id')b('.;stwupdate')` }
	});
	const placeholders = new Map([...session.placeholders, ["@@id", "42"]]);
	const edit = await create("edit").render(null, session, records, placeholders);
	const data = JSON.parse(Buffer.from(edit.match(/data-stw-bpmn="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.deepEqual(data, { mode: "edit", field: "Diagram", xml });
	assert.match(edit, /bpmn-modeler\.production\.min\.js/);
	assert.match(edit, /data-stw-action-token=/);
	assert.doesNotMatch(edit, /<!-- <\/script> -->/);
	const view = await create("view").render(null, session, records, placeholders);
	assert.match(view, /bpmn-navigated-viewer\.production\.min\.js/);
	assert.doesNotMatch(view, /<form|data-stw-action-token=/);
});

test("BPMN handles absent and invalid connector data", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), sessionId: "bpmn-test" };
	const create = settings => new STWBPMN({ uuid: "bpmn", subtype: "Bpmn", layout: { en: `\\s('${settings}')` } });
	const render = (settings, fields, rows) => create(settings).render(null, session, { fields, rows });
	assert.equal(await render('field="xml"', [], []), "");
	assert.equal(await render('field="xml"', ["xml"], [{ xml: null }]), "");
	await assert.rejects(render('field="xml"', ["xml"], [{ xml: "a" }, { xml: "b" }]), /exactly one/);
	await assert.rejects(render('field="xml"', ["other"], [{ other: "a" }]), /field not found/);
	await assert.rejects(render('field="xml"', ["xml"], [{ xml: 42 }]), /must contain a string/);
	await assert.rejects(render('field="stwxml"', ["stwxml"], [{ stwxml: "a" }]), /reserved stw prefix/);
	await assert.rejects(render('field="xml" mode="other"', [], []), /Unsupported BPMN mode/);
});

test("BPMN save serializes edits before submitting and blocks concurrent submissions", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), sessionId: "bpmn-test" };
	const bpmn = new STWBPMN({ uuid: "bpmn", subtype: "Bpmn", layout: { en: `\\s('field="xml" mode="edit"')b('.;stwupdate')` } });
	const html = await bpmn.render(null, session, { fields: ["xml"], rows: [{ xml: "<old/>" }] });
	const source = html.match(/<script name="STWBPMN"[^>]*>([\s\S]*?)<\/script>/)[1];
	let submit, input, resolveSave, sent, saveCalls = 0;
	const alerts = [];
	const form = {
		append(element) { input = element; },
		addEventListener(_type, handler) { submit = handler; },
		requestSubmit(button) {
			const event = { submitter: button, preventDefault() { throw new Error("Resubmission prevented"); }, stopPropagation() {} };
			submit(event);
			sent = { button, value: input.value };
		}
	};
	const root = {
		dataset: { stwBpmn: html.match(/data-stw-bpmn="([^"]+)"/)[1] },
		querySelector(selector) { return selector === "form" ? form : {}; },
		isConnected: true
	};
	class Modeler {
		async importXML(xml) { assert.equal(xml, "<old/>"); }
		get() { return { zoom() {} }; }
		saveXML() { saveCalls++; return new Promise(resolve => { resolveSave = resolve; }); }
		destroy() {}
	}
	const context = {
		window: { stwBpmnModeler: Modeler, alert: message => alerts.push(message) },
		document: { body: {}, createElement: () => ({}) },
		MutationObserver: class { observe() {} disconnect() {} },
		TextDecoder, Uint8Array, atob, console, setTimeout
	};
	runInNewContext(source, context);
	await context.fnSTWBPMN({ parentElement: root });
	const button = { dataset: { stwActionToken: "signed" } };
	const event = () => ({ submitter: button, preventDefault() {}, stopPropagation() {} });
	await submit({ submitter: null, preventDefault() {}, stopPropagation() {} });
	assert.match(alerts[0], /requires a WBLL action button/);
	assert.equal(saveCalls, 0);
	const first = submit(event());
	await submit(event());
	assert.equal(saveCalls, 1);
	assert.equal(sent, undefined);
	resolveSave({ xml: "<edited/>" });
	await first;
	assert.equal(input.name, "xml");
	assert.deepEqual(sent, { button, value: "<edited/>" });
});

test("chart maps axis symbols to connector fields in order and preserves series and color values", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const chart = new STWChart({
		uuid: "chart", subtype: "Chart",
		layout: { en: `\\s('mode="line"')x('0.0000;Time;sec')y('0.0;Speed;km/h')z('0.00;Power;HP')y(';Distance;km')` }
	});
	const records = {
		fields: ["time", "velocity", "power", "distance"],
		rows: [
			{ distance: "3.5", power: 12, velocity: 0.4, time: 1 },
			{ time: 2, velocity: "0.8", power: 24, distance: 5 }
		]
	};
	const html = await chart.render(null, session, records);
	assert.match(html, /d3@7\.9\.0\/dist\/d3\.min\.js/);
	const data = JSON.parse(Buffer.from(html.match(/data-stw-chart="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(data.x.field, "time");
	assert.equal(data.x.format, "0.0000");
	assert.equal(data.x.label, "Time");
	assert.equal(data.x.unit, "sec");
	assert.equal(data.x.numberFormat.options.minimumFractionDigits, 4);
	assert.deepEqual(data.series.map(axis => [axis.field, axis.label, axis.unit]), [
		["velocity", "Speed", "km/h"], ["distance", "Distance", "km"]
	]);
	assert.equal(data.series[0].numberFormat.options.minimumFractionDigits, 1);
	assert.equal(data.series[1].numberFormat, null);
	assert.equal(data.z.field, "power");
	assert.equal(data.z.numberFormat.options.minimumFractionDigits, 2);
	assert.equal(data.zType, "number");
	assert.deepEqual(data.rows, [{ x: 1, y: [0.4, 3.5], z: 12 }, { x: 2, y: [0.8, 5], z: 24 }]);
});

test("chart text respects the portal font size as the chart resizes", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const chart = new STWChart({ uuid: "chart", subtype: "Chart", layout: { en: `x(';Time')y(';Value')` } });
	const html = await chart.render(null, session, { fields: ["time", "value"], rows: [{ time: 1, value: 2 }] });
	const source = html.match(/<script name="STWChart"[^>]*>([\s\S]*?)<\/script>/)[1];
	let resize, disconnected = false, renderedWidth = 0, labelSize, tickSize;
	const node = { getBoundingClientRect: () => ({ width: renderedWidth }) };
	const svg = {
		node: () => node,
		style: (_property, value) => { labelSize = parseFloat(value); },
		selectAll: () => ({ style: (_property, value) => { tickSize = parseFloat(value); } })
	};
	const container = { isConnected: true };
	const context = {
		getComputedStyle: () => ({ fontSize: "16px" }),
		ResizeObserver: class {
			constructor(callback) { resize = callback; }
			observe(target) { assert.equal(target, node); }
			disconnect() { disconnected = true; }
		}
	};
	runInNewContext(source, context);
	context.stwChartFitText(container, svg, 720);
	resize();
	assert.equal(labelSize, undefined);
	for (const width of [360, 720, 1440, 2880]) {
		renderedWidth = width;
		resize();
		const scale = width / 720;
		assert.ok(labelSize * scale <= 16);
		assert.ok(tickSize * scale <= 16);
		assert.equal(labelSize * scale, Math.min(16, 16 * scale));
	}
	container.isConnected = false;
	resize();
	assert.equal(disconnected, true);
});

test("chart handles categorical colors, empty data and reports invalid configuration or values", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const create = layout => new STWChart({ uuid: "chart", subtype: "Chart", layout: { en: layout } });
	const records = { fields: ["time", "value", "state"], rows: [{ time: 0, value: 1, state: "ready" }] };
	const layout = `x(';Time')y(';Value')z(';State')`;
	const html = await create(layout).render(null, session, records);
	const data = JSON.parse(Buffer.from(html.match(/data-stw-chart="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(data.zType, "category");
	assert.equal(data.rows[0].z, "ready");
	assert.equal(await create(layout).render(null, session, { fields: [], rows: [] }), "");
	await assert.rejects(create(`\\s('mode="bar"')${layout}`).render(null, session, records), /Unsupported chart mode/);
	await assert.rejects(create(`x(';Time')z(';State')`).render(null, session, records), /requires one x/);
	await assert.rejects(create(`x(';Time')x(';Again')y(';Value')`).render(null, session, records), /requires one x/);
	await assert.rejects(create(`x(';Time')y(';Value')z(';State')z(';Again')`).render(null, session, records), /at most one z/);
	await assert.rejects(create(`x('bad;Time')y(';Value')`).render(null, session, records), /Invalid chart numeric format/);
	await assert.rejects(create(`x(';Time')y(';Value')z('0.0;State')`).render(null, session, records), /categorical field state/);
	await assert.rejects(create(`x('0;Time;sec;extra')y(';Value')`).render(null, session, records), /format, label, and unit/);
	await assert.rejects(create(layout).render(null, session, { fields: ["time", "value"], rows: [{ time: 1, value: 2 }] }), /more axis symbols/);
	await assert.rejects(create(layout).render(null, session, { ...records, rows: [{ time: "", value: 1, state: "ready" }] }), /field time/);
	await assert.rejects(create(layout).render(null, session, { ...records, rows: [{ time: 1, value: 1, state: "1e309" }] }), /field state/);
	await assert.rejects(create(layout).render(null, session, { ...records, rows: [
		{ time: 1, value: 1, state: "ready" }, { time: 2, value: 2, state: 4 }
	] }), /Inconsistent chart color values/);
});

test("chart axis metadata does not change ordinary WBLL symbol rendering", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const result = await new STWLayout(`x('0.5')y('Label')z('End')`).render([], session.placeholders, session);
	assert.match(result.HTML, /role="progressbar"/);
	assert.match(result.HTML, /LabelEnd$/);
	assert.deepEqual(result.chartAxes.map(axis => axis.axis), ["x", "y", "z"]);
});

test("WBLL numeric masks retain locale, grouping and percent formatting", async () => {
	for (const [locale, expected] of [["en", "1,234.50"], ["it", "1.234,50"]]) {
		const session = { placeholders: new Map([["@@stwlanguage", locale], ["@@value", "1234.5"]]) };
		const result = await new STWLayout(`f('#,##0.00')`).render(["value"], session.placeholders, session);
		assert.equal(result.HTML, expected);
	}
	const placeholders = new Map([["@@stwlanguage", "en"], ["@@value", "0.125"]]);
	assert.equal((await new STWLayout(`f('0.0%')`).render(["value"], placeholders)).HTML, "12.5%");
});

test("keypad renders mode rows, special keys and escaped characters", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"], ["@@keys", "789\n456\n123\n0.{ENTER}{TAB}\n<&😀"]]) };
	const keypad = new STWKeypad({ uuid: "keypad", subtype: "Keypad", layout: { en: `\\s('mode="@@keys"')` } });
	const html = await keypad.render(null, session, { fields: [], rows: [] });
	const rows = html.match(/<div class="stwKeypadKeys"[^>]*>([\s\S]*?)<\/div>\s*<script/)[1];
	assert.equal((rows.match(/<div>/g) || []).length, 5);
	assert.match(rows, /data-stw-keypad-key="0">0<\/button>.*data-stw-keypad-key="\.">\.<\/button>.*data-stw-keypad-enter aria-label="Enter" title="Enter"><i class="fa-light fa-arrow-turn-down-left" aria-hidden="true"><\/i><\/button>/);
	assert.match(rows, /data-stw-keypad-tab aria-label="Tab" title="Tab"><i class="fa-light fa-arrow-right-to-line" aria-hidden="true"><\/i><\/button>/);
	assert.match(rows, /data-stw-keypad-key="&lt;">&lt;<\/button>/);
	assert.match(rows, /data-stw-keypad-key="&amp;">&amp;<\/button>/);
	assert.match(rows, /data-stw-keypad-key="😀">😀<\/button>/);
	const example = new STWKeypad({
		uuid: "example", subtype: "Keypad",
		layout: { en: `\\s('mode="789\\n456\\n123\\n0.{ENTER}"')` }
	});
	const exampleHtml = await example.render(null, session, { fields: [], rows: [] });
	assert.match(exampleHtml, /data-stw-keypad-key="3">3<\/button><\/div><div><button type="button" data-stw-keypad-key="0"/);
});

test("keypad rejects missing and invalid modes", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]) };
	const keypad = new STWKeypad({ uuid: "keypad", subtype: "Keypad", layout: { en: `\\s('mode="@@keys"')` } });
	for (const value of ["", "12{BACKSPACE}", "12{ENTER", "12}", "12\u0000"]) {
		session.placeholders.set("@@keys", value);
		await assert.rejects(keypad.render(null, session, { fields: [], rows: [] }), /Keypad|keypad/);
	}
});

test("keypad uses the last focused input and its form's default submitter", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]) };
	const keypadContent = new STWKeypad({ uuid: "keypad", subtype: "Keypad", layout: { en: `\\s('mode="1{ENTER}"')` } });
	const html = await keypadContent.render(null, session, { fields: [], rows: [] });
	const source = html.match(/<script name="STWKeypad"[^>]*>([\s\S]*?)<\/script>/)[1];
	const listeners = {}, keypadListeners = {}, commands = [], warnings = [];
	let clicks = 0, fallback = 0, disabled = false;
	const form = { requestSubmit: () => { fallback++; } };
	class Input {
		type = "text";
		form = form;
		isConnected = true;
		readOnly = false;
		matches() { return false; }
		focus() { document.activeElement = this; }
	}
	const input = new Input();
	const submitter = { form, type: "submit", matches: () => disabled, click: () => { clicks++; } };
	const unrelated = { form: {}, type: "submit" };
	let submitters = [unrelated, submitter];
	const document = {
		activeElement: input,
		addEventListener: (name, listener) => { listeners[name] = listener; },
		querySelectorAll: () => submitters,
		execCommand: (...args) => { commands.push(args); return true; }
	};
	const context = {
		document, HTMLInputElement: Input, HTMLTextAreaElement: class {},
		console: { warn: message => warnings.push(message), error: assert.fail }
	};
	const keypad = {
		addEventListener: (name, listener) => { keypadListeners[name] = listener; },
		contains: () => true
	};
	runInNewContext(source, context);
	context.stwInitKeypad({ previousElementSibling: keypad });
	const button = {
		dataset: { stwKeypadKey: "1" },
		closest: () => button,
		hasAttribute: () => false
	};
	listeners.focusin({ target: { closest: () => keypad } });
	keypadListeners.click({ target: button });
	assert.deepEqual(commands, [["insertText", false, "1"]]);
	const enter = { closest: () => enter, hasAttribute: name => name === "data-stw-keypad-enter" };
	keypadListeners.click({ target: enter });
	assert.equal(clicks, 1);
	assert.equal(fallback, 0);
	disabled = true;
	keypadListeners.click({ target: enter });
	assert.equal(clicks, 1);
	assert.equal(fallback, 0);
	submitters = [unrelated];
	keypadListeners.click({ target: enter });
	assert.equal(fallback, 1);
	listeners.pointerdown({ target: { closest: () => null } });
	keypadListeners.click({ target: button });
	assert.equal(commands.length, 1);
	assert.equal(warnings.length, 1);
});

test("keypad TAB follows eligible fields in tab order and wraps", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]) };
	const content = new STWKeypad({ uuid: "keypad", subtype: "Keypad", layout: { en: `\\s('mode="{TAB}1"')` } });
	const html = await content.render(null, session, { fields: [], rows: [] });
	const source = html.match(/<script name="STWKeypad"[^>]*>([\s\S]*?)<\/script>/)[1];
	const listeners = {}, keypadListeners = {}, commands = [];
	class Input {
		constructor(id, options = {}) {
			Object.assign(this, { id, type: "text", tabIndex: 0, isConnected: true, readOnly: false }, options);
		}
		matches() { return !!this.disabled; }
		closest(selector) { return selector === "[inert]" && this.inert ? this : null; }
		getClientRects() { return this.hidden ? [] : [1]; }
		focus() {
			if (this.cannotFocus) return;
			document.activeElement = this;
			listeners.focusin({ target: this });
		}
	}
	class Textarea extends Input {}
	const first = new Input("first"), last = new Textarea("last");
	const skipped = new Input("skipped", { tabIndex: -1 });
	const secondPriority = new Input("priority-2", { tabIndex: 2 });
	const firstPriority = new Input("priority-1", { tabIndex: 1 });
	const fields = [first, new Input("hidden", { hidden: true }), new Input("invisible", { visibility: "hidden" }), secondPriority,
		new Input("disabled", { disabled: true }), new Input("readonly", { readOnly: true }),
		new Input("inert", { inert: true }), skipped, new Input("cannot-focus", { cannotFocus: true }),
		new Input("checkbox", { type: "checkbox" }), firstPriority, last];
	const document = {
		activeElement: first,
		addEventListener: (name, listener) => { listeners[name] = listener; },
		querySelectorAll: selector => selector === "input, textarea" ? fields : [],
		execCommand: (_command, _showUI, value) => { commands.push([document.activeElement.id, value]); return true; }
	};
	const context = {
		document, HTMLInputElement: Input, HTMLTextAreaElement: Textarea,
		getComputedStyle: element => ({ visibility: element.visibility || "visible" }),
		console: { warn: assert.fail, error: assert.fail }
	};
	const keypad = {
		addEventListener: (name, listener) => { keypadListeners[name] = listener; },
		contains: () => true
	};
	runInNewContext(source, context);
	context.stwInitKeypad({ previousElementSibling: keypad });
	const tab = { closest: () => tab, hasAttribute: name => name === "data-stw-keypad-tab" };
	for (const expected of ["last", "priority-1", "priority-2", "first"]) {
		keypadListeners.click({ target: tab });
		assert.equal(document.activeElement.id, expected);
	}
	const key = { closest: () => key, hasAttribute: () => false, dataset: { stwKeypadKey: "1" } };
	keypadListeners.click({ target: tab });
	keypadListeners.click({ target: key });
	assert.deepEqual(commands, [["last", "1"]]);
	skipped.focus();
	keypadListeners.click({ target: tab });
	assert.equal(document.activeElement.id, "last");
});

test("calendar month and week views use the selected session language for the week start", async () => {
	const records = { fields: [], rows: [] };
	for (const [language, browserLanguage, weekday, blanks] of [["it", "en", 1, 6], ["en-US", "it", 0, 0]]) {
		const session = { placeholders: new Map([["@@stwlanguage", language]]), langs: [browserLanguage], tz: "UTC" };
		const render = async mode => {
			const layout = `\\s('mode="${mode}" date="2026-11-18T12:00:00"')`;
			return new STWCalendar({ uuid: "calendar", subtype: "Calendar", layout: { en: layout, it: layout } })
				.render(null, session, records);
		};
		const month = await render("month");
		const headers = [...month.matchAll(/<th>(.*?)<\/th>/g)].map(match => match[1]);
		const expectedHeader = new Date(Date.UTC(2023, 0, 1 + weekday))
			.toLocaleDateString(language, { weekday: "short", timeZone: "UTC" });
		assert.equal(headers[0], expectedHeader);
		assert.equal(month.match(/<tbody><tr>((?:<td><\/td>)*)/)[1], "<td></td>".repeat(blanks));

		const week = await render("week");
		const firstDate = new Date("2026-11-18T12:00:00");
		firstDate.setDate(firstDate.getDate() - (firstDate.getDay() - weekday + 7) % 7);
		assert.equal(week.match(/data-group="([^"]+)"/)[1], firstDate.toISOString().slice(0, 10));
	}
});

test("Geomap selects configured layers and offers choices only when mode is absent", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const records = { fields: [], rows: [] };
	const maps = [
		{ uuid: "default" },
		{ uuid: "topo", layout: { en: `\\s('mode="topographic" ')` } },
		{ uuid: "hot", layout: { en: `\\s('mode="@@mapmode" ')` } }
	];
	const html = await Promise.all(maps.map(content => new STWGeomap({ ...content, subtype: "Geomap" })
		.render(null, session, records, new Map([...session.placeholders, ["@@mapmode", "humanitarian"]]))));
	const scripts = html.map(fragment => fragment.match(/<script name="STWGeomap" onload="([^"]+)">([\s\S]*?)<\/script>/));
	assert.ok(scripts.every(Boolean));
	assert.ok(scripts.every(script => script[2] === scripts[0][2]));

	const loaded = [], controls = geomapTestControls();
	const context = {
		document: controls.document,
		atob, TextDecoder, Uint8Array,
		L: {
			control: controls.control, DomUtil: controls.DomUtil, DomEvent: controls.DomEvent,
			map: id => ({ setView() { return this; }, on() {}, id }),
			tileLayer: (url, options) => ({ addTo: map => loaded.push({ id: map.id, url, options }) })
		}
	};
	runInNewContext(scripts[0][2], context);
	for (const script of scripts) runInNewContext(script[1], context);
	assert.deepEqual(loaded.map(layer => layer.id), ["Mapdefault", "Maptopo", "Maphot"]);
	assert.match(loaded[0].url, /^https:\/\/tile\.openstreetmap\.org\//);
	assert.match(loaded[1].url, /^https:\/\/\{s\}\.tile\.opentopomap\.org\//);
	assert.match(loaded[2].url, /^https:\/\/\{s\}\.tile\.openstreetmap\.fr\/hot\//);
	assert.match(loaded[1].options.attribution, /OpenTopoMap/);
	assert.match(loaded[2].options.attribution, /Humanitarian OpenStreetMap Team/);
	assert.equal(loaded[1].options.maxNativeZoom, 17);
	assert.equal(controls.selectors.length, 1);
	assert.equal(controls.selectors[0].map.id, "Mapdefault");
	assert.deepEqual(Object.keys(controls.selectors[0].choices), ["Standard", "Topographic", "Humanitarian"]);
});

test("Geomap window control restores the map and resizes Leaflet on close", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const html = await new STWGeomap({ uuid: "window", subtype: "Geomap" })
		.render(null, session, { fields: [], rows: [] });
	const script = html.match(/<script name="STWGeomap" onload="([^"]+)">([\s\S]*?)<\/script>/);
	const controls = geomapTestControls();
	let resizes = 0;
	const context = {
		document: controls.document, atob, TextDecoder, Uint8Array,
		L: {
			control: controls.control, DomUtil: controls.DomUtil, DomEvent: controls.DomEvent,
			map: () => ({ setView() { return this; }, on() {}, invalidateSize() { resizes++; } }),
			tileLayer: () => ({ addTo() {} })
		}
	};
	runInNewContext(script[2], context);
	runInNewContext(script[1], context);
	const canvas = controls.canvases.get("Mapwindow");
	const [dialog] = controls.dialogs, [button] = controls.buttons;
	button.click();
	assert.equal(dialog.open, true);
	assert.equal(canvas.parentElement, dialog);
	assert.equal(button.attributes["aria-pressed"], "true");
	button.click();
	assert.equal(dialog.open, false);
	assert.equal(canvas.parentElement, "inline");
	assert.equal(button.attributes["aria-pressed"], "false");
	button.click();
	dialog.cancel();
	assert.equal(canvas.parentElement, "inline");
	assert.equal(resizes, 4);
});

test("Geomap reports unsupported modes", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const map = new STWGeomap({ uuid: "invalid", subtype: "Geomap", layout: { en: `\\s('mode="satellite" ')` } });
	await assert.rejects(map.render(null, session, { fields: [], rows: [] }), /Unsupported Geomap mode: satellite/);
});

test("Geomap renders connector rows as markers with row-specific popup layouts", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const map = new STWGeomap({
		uuid: "markers", subtype: "Geomap",
		layout: { en: `\\s('key="LATLNG" ')y('@@name')\\r y('@@value')j('globalThis.popupLoaded = true;')` }
	});
	const records = {
		fields: ["latlng", "name", "value"],
		rows: [
			{ latlng: "0, -0.5", name: "First", value: 0 },
			{ latlng: "45.4, 11.8", name: "Caf\u00e9", value: "</script>" }
		]
	};
	const html = await map.render(null, session, records);
	const encoded = html.match(/data-stw-markers="([^"]+)"/)[1];
	const markers = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
	assert.deepEqual(markers.map(marker => marker.position), [[0, -0.5], [45.4, 11.8]]);
	assert.match(markers[0].HTML, /First/);
	assert.match(markers[0].HTML, /0/);
	assert.match(markers[1].HTML, /Caf\u00e9/);
	assert.match(markers[1].HTML, /<\/script>/);
	assert.doesNotMatch(html, /Caf\u00e9/);

	const pins = [], views = [], handlers = {};
	const setupRoots = [];
	const leafletMap = {
		setView(position, zoom) { views.push({ position: [...position], zoom }); return this; },
		fitBounds(bounds, options) { views.push({ bounds: Array.from(bounds, position => [...position]), maxZoom: options.maxZoom }); },
		on(event, handler) { handlers[event] = handler; }
	};
	const controls = geomapTestControls(encoded);
	const context = {
		document: controls.document,
		atob, TextDecoder, Uint8Array,
		_stwSetupContent: async root => { setupRoots.push(root); },
		L: {
			control: controls.control, DomUtil: controls.DomUtil, DomEvent: controls.DomEvent,
			map: () => leafletMap,
			tileLayer: () => ({ addTo() {} }),
			marker: position => ({
				addTo() {
					const pin = { position: [...position] };
					pins.push(pin);
					return { bindPopup: html2 => { pin.html = html2; } };
				}
			})
		}
	};
	const script = html.match(/<script name="STWGeomap" onload="([^"]+)">([\s\S]*?)<\/script>/);
	runInNewContext(script[2], context);
	runInNewContext(script[1], context);
	assert.deepEqual(pins.map(pin => pin.position), [[0, -0.5], [45.4, 11.8]]);
	assert.equal(pins[0].html, markers[0].HTML);
	assert.equal(pins[1].html, markers[1].HTML);
	assert.deepEqual(views[1], { bounds: [[0, -0.5], [45.4, 11.8]], maxZoom: 13 });
	const popupRoot = {};
	await handlers.popupopen({ popup: { getElement: () => popupRoot } });
	assert.deepEqual(setupRoots, [popupRoot]);
});

test("Geomap reports missing coordinate fields and invalid coordinates", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const createMap = layout => new STWGeomap({ uuid: "bad-coordinates", subtype: "Geomap", layout: { en: layout } });
	const records = value => ({ fields: ["latlng"], rows: [{ latlng: value }] });
	await assert.rejects(createMap("").render(null, session, records("0,0")), /requires a coordinate field/);
	await assert.rejects(createMap(`\\s('key="other"')`).render(null, session, records("0,0")), /coordinate field not found: other/);
	for (const value of ["", ",0", "91,0", "0,181", "NaN,0", "1,2,3", null])
		await assert.rejects(createMap(`\\s('key="latlng"')`).render(null, session, records(value)), /Invalid coordinates in Geomap record 1/);
});

test("Geomap centers a single marker and gives popup actions their own form", async () => {
	const session = { sessionId: "geomap-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "localhost", tz: "UTC" };
	const map = new STWGeomap({
		uuid: "single-marker", subtype: "Geomap",
		layout: { en: `\\s('key="latlng"')b('/;stwsubmit')t('Submit')` }
	});
	const html = await map.render(null, session, { fields: ["latlng"], rows: [{ latlng: "-12, 0" }] });
	const encoded = html.match(/data-stw-markers="([^"]+)"/)[1];
	const [marker] = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
	assert.match(marker.HTML, /^<form id="stwFAsingle-marker">/);
	assert.match(marker.HTML, /data-stw-action-token=/);
	assert.doesNotMatch(html, /data-stw-action-token/);
	const views = [];
	const controls = geomapTestControls(encoded);
	const context = {
		document: controls.document,
		atob, TextDecoder, Uint8Array,
		L: {
			control: controls.control, DomUtil: controls.DomUtil, DomEvent: controls.DomEvent,
			map: () => ({ setView(position, zoom) { views.push({ position: [...position], zoom }); return this; }, on() {} }),
			tileLayer: () => ({ addTo() {} }),
			marker: () => ({ addTo: () => ({ bindPopup() {} }) })
		}
	};
	const script = html.match(/<script name="STWGeomap" onload="([^"]+)">([\s\S]*?)<\/script>/);
	runInNewContext(script[2], context);
	runInNewContext(script[1], context);
	assert.deepEqual(views[1], { position: [-12, 0], zoom: 13 });
});

test("WBLL multiline inputs select supported editor formats", async () => {
	const placeholders = new Map([["@@value", "<tag>& text"], ["@@stwlanguage", "en"]]);
	const session = { placeholders, baseurl: "", tz: "UTC" };
	const render = async format => (await new STWLayout(`m('${format};body;@@value')`)
		.render([], placeholders, session)).HTML;

	for (const format of ["", "textarea"]) {
		const html = await render(format);
		assert.match(html, /<textarea[^>]*name="body"[^>]*>&lt;tag&gt;&amp; text<\/textarea>/);
		assert.doesNotMatch(html, /data-stw-editor/);
	}
	for (const format of ["wysiwyg", "javascript", "html", "css"])
		assert.match(await render(format), new RegExp(`data-stw-editor="${format}"`));
	await assert.rejects(render("python"), /Unsupported multiline input format: python/);
});

test("WBLL JavaScript preserves code, substitutes placeholders, and consumes fields only when empty", async () => {
	const placeholders = new Map([
		["@@stwlanguage", "en"],
		["@@code", 'globalThis.events.push("field");'],
		["@@next", "next"],
		["@@value", "Ada"]
	]);
	const layout = new STWLayout(`j('// first line
globalThis.events.push("@@value", "user\\@example.com", "</script>");
')j f`);
	const { HTML, scripts } = await layout.render(["code", "next"], placeholders);
	assert.match(HTML, /^next<script>/);
	assert.equal(HTML, "next" + scripts);
	assert.equal(scripts, `<script>// first line
globalThis.events.push("Ada", "user@example.com", "<\\/script>");
</script><script>globalThis.events.push("field");</script>`);
	assert.match((await new STWLayout("j('')f").render(["code", "next"], placeholders)).HTML, /^next<script>/);
	assert.equal((await new STWLayout(String.raw`j('globalThis.events.push('quoted\');')`).render([], placeholders)).HTML,
		"<script>globalThis.events.push('quoted');</script>");
	assert.equal(new STWLayout(`j('globalThis.ready = true;')`).justSettings, true);
});

test("WBLL scripts are loaded on each content insertion", async () => {
	const { HTML } = await new STWLayout(`j('// keep this newline
globalThis.events.push("@@value");
')`).render([], new Map([["@@value", "loaded"]]));
	const code = HTML.match(/^<script>([\s\S]*)<\/script>$/)[1];
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const loader = source.slice(source.indexOf("const _stwContentResources"), source.indexOf("function _stwLoadStyle"));
	let scripts = [];
	const context = {
		events: [],
		document: {
			body: { querySelectorAll: selector => selector === "script" ? scripts : [] },
			head: { appendChild: script => runInNewContext(script.textContent, context) },
			createElement: () => ({ setAttribute() {} })
		},
		Event
	};
	runInNewContext(loader, context);
	for (let i = 0; i < 2; i++) {
		scripts = [{ src: "", textContent: code, attributes: [], isConnected: true, getAttribute: () => null, remove() {} }];
		await context._stwLoadContentResources();
	}
	assert.deepEqual(context.events, ["loaded", "loaded"]);
});

test("WBLL scripts render per table data row and in settings-driven contents", async () => {
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const table = new STWTable({
		uuid: "script-table", subtype: "Table",
		layout: { en: `l('Value')f j('globalThis.row = "@@value";')` }
	});
	const html = await table.render(null, session, { fields: ["value"], rows: [{ value: "one" }, { value: "two" }] });
	assert.deepEqual([...html.matchAll(/<script>globalThis\.row = "([^"]+)";<\/script>/g)].map(match => match[1]), ["one", "two"]);

	const menu = new STWMenus({ uuid: "script-menu", subtype: "Menus", layout: { en: `j('globalThis.menu = true;')` } });
	assert.match(await menu.render(new Request("http://localhost/"), session), /<script>globalThis\.menu = true;<\/script>/);

	const target = new STWContent({ uuid: "script-target", subtype: "Form" });
	target.isVisible = () => 1;
	session.portal = { find: () => target };
	const tabs = new STWTabs({
		uuid: "script-tabs", subtype: "Tabs", options: [{ ref: "script-target", name: { en: "Target" } }],
		layout: { en: `j('globalThis.tabs = true;')` }
	});
	assert.match(await tabs.render(new Request("http://localhost/"), session, { fields: [], rows: [] }), /<script>globalThis\.tabs = true;<\/script>/);
});

test("Ace multiline editors synchronize their textarea and form reset", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const form = new EventTarget();
	class Textarea extends EventTarget {
		constructor() {
			super();
			this.dataset = { stwEditor: "html" };
			this.value = "original";
			this.style = {};
			this.isConnected = true;
			this.form = form;
		}
		insertAdjacentElement(_position, host) { this.host = host; }
	}
	const textarea = new Textarea();
	let change;
	let value;
	let mode;
	let destroyed = false;
	const themes = [];
	const listeners = new Set();
	const colorScheme = {
		matches: true,
		addEventListener: (_type, listener) => listeners.add(listener),
		removeEventListener: (_type, listener) => listeners.delete(listener)
	};
	const editor = {
		session: {
			setMode: next => { mode = next; },
			on: (_event, handler) => { change = handler; }
		},
		setValue(next) { value = next; change?.(); },
		getValue: () => value,
		setTheme: theme => themes.push(theme),
		setReadOnly() {},
		resize() {},
		focus() {},
		destroy() { destroyed = true; }
	};
	const window = {
		addEventListener() {}, ace: { edit: () => editor },
		matchMedia: query => {
			assert.equal(query, "(prefers-color-scheme: dark)");
			return colorScheme;
		}
	};
	window.self = window.top = window;
	const document = { addEventListener() {}, createElement: () => ({ remove() {} }) };
	const context = {
		window, document, textarea, Event, queueMicrotask,
		sessionStorage: { getItem: () => "x1" },
		MutationObserver: class { observe() {} disconnect() {} },
		ResizeObserver: class { observe() {} disconnect() {} }
	};
	runInNewContext(source, context);
	window.stwLoadAce = async () => {};
	context._stwInitializeEditor(textarea);
	const dispose = await runInNewContext("_stwEditors.get(textarea)", context);
	assert.equal(mode, "ace/mode/html");
	assert.equal(value, "original");
	assert.deepEqual(themes, ["ace/theme/tomorrow_night"]);
	colorScheme.matches = false;
	listeners.forEach(listener => listener());
	assert.equal(themes.at(-1), "ace/theme/textmate");
	colorScheme.matches = true;
	listeners.forEach(listener => listener());
	assert.equal(themes.at(-1), "ace/theme/tomorrow_night");

	editor.setValue("edited");
	assert.equal(textarea.value, "edited");
	textarea.value = "loaded";
	textarea.dispatchEvent(new Event("input"));
	assert.equal(value, "loaded");
	textarea.value = "original";
	form.dispatchEvent(new Event("reset"));
	await new Promise(resolve => queueMicrotask(resolve));
	assert.equal(value, "original");
	dispose();
	assert.equal(destroyed, true);
	assert.equal(listeners.size, 0);

	colorScheme.matches = false;
	context.textarea = new Textarea();
	context._stwInitializeEditor(context.textarea);
	const disposeLight = await runInNewContext("_stwEditors.get(textarea)", context);
	assert.equal(themes.at(-1), "ace/theme/textmate");
	disposeLight();
	assert.equal(listeners.size, 0);
});

test("WYSIWYG multiline editors synchronize their textarea", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const form = new EventTarget();
	class Textarea extends EventTarget {
		constructor() {
			super();
			this.dataset = { stwEditor: "wysiwyg" };
			this.value = "<p>initial</p>";
			this.style = {};
			this.isConnected = true;
			this.form = form;
		}
		insertAdjacentElement(_position, host) { this.host = host; }
	}
	const textarea = new Textarea();
	let textChange;
	const root = { innerHTML: "" };
	const editor = {
		root,
		on(_event, handler) { textChange = handler; },
		enable() {},
		disable() {},
		focus() {}
	};
	const host = { className: "", remove() {}, hidden: false };
	const window = { addEventListener() {}, Quill: function Quill() { return editor; } };
	window.self = window.top = window;
	const context = {
		window, document: { addEventListener() {}, createElement: () => host }, textarea, Event,
		sessionStorage: { getItem: () => "x1" },
		MutationObserver: class { observe() {} disconnect() {} },
		queueMicrotask
	};
	runInNewContext(source, context);
	window.stwLoadQuill = async () => {};
	context._stwInitializeEditor(textarea);
	const dispose = await runInNewContext("_stwEditors.get(textarea)", context);
	assert.equal(root.innerHTML, "<p>initial</p>");
	root.innerHTML = "<p>edited</p>";
	textChange();
	assert.equal(textarea.value, "<p>edited</p>");
	textarea.value = "<p>loaded</p>";
	textarea.dispatchEvent(new Event("input"));
	assert.equal(root.innerHTML, "<p>loaded</p>");
	textarea.value = "<p>reset</p>";
	form.dispatchEvent(new Event("reset"));
	await new Promise(resolve => queueMicrotask(resolve));
	assert.equal(root.innerHTML, "<p>reset</p>");
	dispose();
});

test("dialog headings drag within the viewport without intercepting controls", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const handlers = {};
	const classes = new Set();
	const heading = {
		isConnected: true,
		setPointerCapture: id => { heading.captured = id; },
		contains: element => element === control,
		getBoundingClientRect: () => ({ height: 30 }),
		classList: { add: name => classes.add(name), remove: name => classes.delete(name) }
	};
	const control = {};
	const target = { closest: selector => selector === "h1" ? heading : null };
	const dialog = {
		addEventListener: (type, handler) => { handlers[type] = handler; },
		getBoundingClientRect: () => ({ left: 100, top: 80, width: 300, height: 200 }),
		ownerDocument: { defaultView: { innerWidth: 1000, innerHeight: 700 } },
		style: {}
	};
	heading.parentElement = { localName: "article", parentElement: dialog };
	const window = { addEventListener() {} };
	window.self = window.top = window;
	const context = {
		window, document: { addEventListener() {} },
		sessionStorage: { getItem: () => "x1" }
	};
	runInNewContext(source, context);
	context._stwMakeDialogDraggable(dialog);
	let prevented = false;
	const event = (x, y, overrides = {}) => ({
		button: 0, pointerId: 7, clientX: x, clientY: y, target,
		preventDefault() { prevented = true; }, ...overrides
	});

	handlers.pointerdown(event(400, 300, { target: { closest: selector => selector === "h1" ? heading : control } }));
	assert.equal(heading.captured, undefined);
	handlers.pointerdown(event(400, 300));
	assert.equal(heading.captured, 7);
	assert.ok(prevented);
	assert.ok(classes.has("stwDragging"));
	handlers.pointermove(event(500, 370));
	assert.equal(dialog.style.left, "200px");
	assert.equal(dialog.style.top, "150px");
	assert.equal(dialog.style.position, "fixed");
	handlers.pointermove(event(5000, 5000));
	assert.equal(dialog.style.left, "700px");
	assert.equal(dialog.style.top, "670px");
	handlers.pointercancel(event(5000, 5000));
	assert.ok(!classes.has("stwDragging"));
	handlers.pointermove(event(0, 0));
	assert.equal(dialog.style.left, "700px");
	handlers.pointerdown(event(0, 0, { target: { closest: () => null } }));
	assert.ok(!classes.has("stwDragging"));
});

test("studio splitbars resize panels and respect available space and hidden panels", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const handlers = {};
	const makeBar = () => ({
		attributes: {},
		handlers: {},
		classList: { add() {} },
		setAttribute(name, value) { this.attributes[name] = value; },
		addEventListener(name, handler) { this.handlers[name] = handler; },
		setPointerCapture() {}
	});
	const leftBar = makeBar();
	const rightBar = makeBar();
	const leftClasses = new Set();
	const left = {
		id: "leftPanel", style: {}, childElementCount: 0, nextElementSibling: leftBar,
		classList: {
			contains: name => leftClasses.has(name),
			add: name => leftClasses.add(name),
			remove: name => leftClasses.delete(name)
		},
		querySelector: () => ({ getBoundingClientRect: () => ({ width: 52 }) })
	};
	const right = { id: "rightPanel", style: {}, childElementCount: 0, previousElementSibling: rightBar };
	const properties = {};
	const classes = new Set();
	const frame = {
		clientWidth: 1200,
		style: { setProperty: (name, value) => { properties[name] = value; } },
		classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) }
	};
	let visibilityChanged;
	const observations = [];
	const document = {
		documentElement: {},
		addEventListener() {},
		getElementById: id => ({ frame, leftPanel: left, rightPanel: right })[id]
	};
	let rootFontSize = 16;
	const window = {
		addEventListener: (name, handler) => { handlers[name] = handler; },
		getComputedStyle: panel => panel === document.documentElement
			? { fontSize: `${rootFontSize}px` }
			: { display: panel.style.display || "flex" }
	};
	const context = {
		window, document,
		MutationObserver: class {
			constructor(callback) { visibilityChanged = callback; }
			observe(target, options) { observations.push({ target, options }); }
		}
	};
	runInNewContext(source, context);
	context._stwSetupSplitters();
	assert.equal(properties["--stw-left-width"], "0px");
	assert.equal(properties["--stw-right-width"], "0px");
	assert.equal(leftBar.hidden, true);
	assert.equal(rightBar.hidden, true);
	left.childElementCount = 1;
	right.childElementCount = 1;
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "400px");
	assert.equal(properties["--stw-right-width"], "320px");
	assert.equal(properties["--stw-left-bar-width"], "1px");
	assert.equal(leftBar.attributes.role, "separator");
	assert.equal(observations.length, 2);
	assert.ok(observations.every(observation => observation.options.childList));

	const event = (clientX, pointerId = 1) => ({ button: 0, pointerId, clientX, preventDefault() {} });
	leftBar.handlers.pointerdown(event(250));
	leftBar.handlers.pointermove(event(290));
	leftBar.handlers.pointerup(event(290));
	assert.equal(properties["--stw-left-width"], "440px");
	rightBar.handlers.pointerdown(event(950));
	rightBar.handlers.pointermove(event(890));
	rightBar.handlers.pointerup(event(890));
	assert.equal(properties["--stw-right-width"], "380px");
	rightBar.handlers.keydown({ key: "ArrowRight", preventDefault() {} });
	assert.equal(properties["--stw-right-width"], "370px");
	left.childElementCount = 0;
	right.childElementCount = 0;
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "0px");
	assert.equal(properties["--stw-right-width"], "0px");
	assert.equal(leftBar.hidden, true);
	assert.equal(rightBar.hidden, true);
	left.childElementCount = 1;
	right.childElementCount = 1;
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "440px");
	assert.equal(properties["--stw-right-width"], "370px");
	assert.equal(leftBar.hidden, false);
	assert.equal(rightBar.hidden, false);
	left.style.display = "none";
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "0px");
	assert.equal(properties["--stw-left-bar-width"], "0px");
	assert.equal(leftBar.hidden, true);
	left.style.display = "flex";
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "440px");
	assert.equal(leftBar.hidden, false);

	rightBar.handlers.keydown({ key: "Home", preventDefault() {} });
	assert.equal(properties["--stw-right-width"], "320px");
	rightBar.handlers.keydown({ key: "ArrowLeft", shiftKey: true, preventDefault() {} });
	assert.equal(properties["--stw-right-width"], "370px");
	rightBar.handlers.keydown({ key: "End", preventDefault() {} });
	assert.equal(properties["--stw-right-width"], "480px");
	assert.equal(rightBar.attributes["aria-valuemax"], "480");

	frame.clientWidth = 500;
	handlers.resize();
	assert.equal(properties["--stw-left-width"], "320px");
	assert.equal(properties["--stw-right-width"], "0px");
	assert.ok(classes.has("stwStudioAutoHideRight"));
	assert.equal(rightBar.hidden, true);
	assert.ok(Number(leftBar.attributes["aria-valuemin"]) <= Number(leftBar.attributes["aria-valuemax"]));
	frame.clientWidth = 1200;
	handlers.resize();
	assert.equal(properties["--stw-right-width"], "480px");
	assert.equal(rightBar.hidden, false);
	assert.ok(!classes.has("stwStudioAutoHideRight"));

	left.childElementCount = 0;
	visibilityChanged();
	frame.clientWidth = 500;
	handlers.resize();
	assert.ok(!rightBar.hidden);
	assert.equal(properties["--stw-right-width"], "320px");
	left.childElementCount = 1;
	visibilityChanged();
	assert.ok(rightBar.hidden);
	frame.clientWidth = 320;
	handlers.resize();
	assert.equal(properties["--stw-left-width"], "0px");
	assert.equal(properties["--stw-right-width"], "0px");
	assert.ok(classes.has("stwStudioAutoHideLeft"));
	frame.clientWidth = 1200;
	rootFontSize = 20;
	handlers.resize();
	assert.equal(properties["--stw-left-width"], "400px");
	assert.equal(properties["--stw-right-width"], "400px");

	left.classList.add("stwStudioTabsCollapsed");
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "52px");
	assert.equal(properties["--stw-left-bar-width"], "0px");
	assert.equal(leftBar.hidden, true);
	rightBar.handlers.keydown({ key: "ArrowLeft", preventDefault() {} });
	assert.equal(properties["--stw-right-width"], "410px");
	left.classList.remove("stwStudioTabsCollapsed");
	visibilityChanged();
	assert.equal(properties["--stw-left-width"], "400px");
	assert.equal(properties["--stw-right-width"], "410px");
	assert.equal(leftBar.hidden, false);

	frame.clientWidth = 2000;
	handlers.resize();
	leftBar.handlers.keydown({ key: "End", preventDefault() {} });
	rightBar.handlers.keydown({ key: "End", preventDefault() {} });
	assert.equal(properties["--stw-left-width"], "600px");
	assert.equal(properties["--stw-right-width"], "600px");
	assert.equal(leftBar.attributes["aria-valuemax"], "600");
	rootFontSize = 16;
	handlers.resize();
	assert.equal(properties["--stw-left-width"], "480px");
	assert.equal(properties["--stw-right-width"], "480px");
	leftBar.handlers.keydown({ key: "Home", preventDefault() {} });
	rightBar.handlers.keydown({ key: "Home", preventDefault() {} });
	leftBar.handlers.pointerdown(event(0));
	leftBar.handlers.pointermove(event(1000));
	leftBar.handlers.pointerup(event(1000));
	rightBar.handlers.pointerdown(event(1000));
	rightBar.handlers.pointermove(event(0));
	rightBar.handlers.pointerup(event(0));
	assert.equal(properties["--stw-left-width"], "480px");
	assert.equal(properties["--stw-right-width"], "480px");

	rightBar.handlers.keydown({ key: "Home", preventDefault() {} });
	frame.clientWidth = 1000;
	handlers.resize();
	leftBar.handlers.keydown({ key: "End", preventDefault() {} });
	assert.equal(properties["--stw-left-width"], "478px");
	assert.equal(leftBar.attributes["aria-valuemax"], "478");

	frame.clientWidth = 2000;
	rootFontSize = 20;
	context._stwSetupSplitters();
	assert.equal(properties["--stw-left-width"], "500px");
	assert.equal(properties["--stw-right-width"], "400px");
});

test("Studio search matches editable values in the current language", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const context = { window: { addEventListener() {} }, document: { addEventListener() {} } };
	runInNewContext(source, context);
	const literal = context._stwStudioSearchMatcher("a.b", false, false, false);
	assert.ok(literal.test("A.B"));
	assert.ok(!literal.test("axb"));
	const regex = context._stwStudioSearchMatcher("a.b", true, true, false);
	assert.ok(regex.test("axb"));
	assert.ok(!regex.test("AXB"));
	const word = context._stwStudioSearchMatcher("cat", false, false, true);
	assert.ok(word.test("(Cat)"));
	assert.ok(!word.test("cats"));
	assert.ok(!word.test("écat"));
	assert.throws(() => context._stwStudioSearchMatcher("[", true, false, false));

	const values = context._stwStudioSearchValues({
		name: { en: "Name", fr: "French only" },
		layout: { en: "layout content", fr: "French layout" },
		query: "select records", visibility: { editor: true },
		options: [{ name: { en: "Option", fr: "French option" }, ref: "reference" }],
		children: [{ name: { en: "child only" } }], blocked: "other user"
	}, "en");
	assert.ok(values.includes("Name") && values.includes("layout content") && values.includes("select records"));
	assert.ok(values.includes("editor") && values.includes("Option") && values.includes("reference"));
	assert.ok(!values.some(value => value.includes("French") || value === "child only" || value === "other user"));
});

test("Studio search refreshes the results content and reports invalid expressions", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const makeButton = action => ({
		dataset: { stwSearchAction: action }, attributes: { "aria-pressed": "false" },
		classList: { toggle() {} },
		getAttribute(name) { return this.attributes[name]; },
		setAttribute(name, value) { this.attributes[name] = value; }
	});
	const controls = ["case", "word", "regex", "search"].map(makeButton);
	const input = { value: "needle", dataset: { stwLanguage: "en" } };
	const status = { textContent: "" };
	const results = { id: "c7StudioSearchResults01", dataset: {}, hidden: false };
	const article = {
		dataset: {},
		querySelector(selector) {
			return {
				'input[name="search"]': input,
				"[data-stw-search-status]": status,
				'[data-stw-search-results], #c7StudioSearchResults01': results
			}[selector];
		},
		querySelectorAll: () => controls
	};
	const document = { addEventListener() {} };
	const tree = {
		uuid: "portal", type: "Portal", children: [
			{ uuid: "area", type: "Area", name: { en: "Area", fr: "needle" }, children: [] },
			{ uuid: "content", type: "Content", name: { en: "Content" }, children: [] }
		]
	};
	const fetch = async url => {
		if (url === "/wbol") return { ok: true, json: async () => tree };
		if (url === "/wbol/portal?locale=en&fallback=false") return { ok: false, status: 403 };
		if (url === "/wbol/area?locale=en&fallback=false") return { ok: true, json: async () => ({ name: "Area" }) };
		if (url === "/wbol/content?locale=en&fallback=false") return { ok: true, json: async () => ({ query: "select needle" }) };
		throw new Error(`Unexpected URL: ${url}`);
	};
	const sent = [];
	let nextId = 0;
	const context = {
		window: { addEventListener() {} }, document, fetch,
		btoa: value => Buffer.from(value, "binary").toString("base64"),
		crypto: { randomUUID: () => String(++nextId) },
		_newId: id => "placeholder-" + id,
		WebSocket: { OPEN: 1 },
		stwWS: { readyState: 1, send: message => sent.push(JSON.parse(message)) }
	};
	runInNewContext(source, context);
	const trigger = { closest: () => article };
	await context._stwStudioSearch(trigger);
	assert.equal(status.textContent, "");
	assert.equal(sent[0].resource, "c7StudioSearchResults01");
	assert.equal(sent[0].options.placeholder, "placeholder-1");
	assert.ok(Object.hasOwn(results.dataset, "stwSearchResults"));
	const ids = JSON.parse(decodeURIComponent(Buffer.from(sent[0].search.stwSearchIds, "base64url").toString()));
	assert.deepEqual(ids, ["content"]);
	assert.equal(results.hidden, true);
	context._stwStudioSearchToggle(controls[2]);
	input.value = "[";
	await context._stwStudioSearch(trigger);
	assert.match(status.textContent, /^Invalid regular expression:/);
	assert.equal(sent.length, 1);
	input.value = "";
	await context._stwStudioSearch(trigger);
	assert.equal(sent[1].options.placeholder, "placeholder-2");
});

test("studio pages cannot be framed, including when requested by UUID", async () => {
	const area = new STWArea({ uuid: "a-frame-test", slug: { en: "stws" } });
	const page = new STWPage({ uuid: "p7w0adQ8hdI0CUWkSHoOhYj", slug: { en: "interface" }, visibility: { developer: true } });
	area.parent = { pathname: () => "" };
	page.parent = area;
	const session = { roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"]]), portal: { mainpage: "" } };

	const response = await page.serve(new Request("http://localhost/p7w0adQ8hdI0CUWkSHoOhYj"), session);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");

	area.slug.set("en", "other");
	const ordinaryResponse = await page.serve(new Request("http://localhost/other/interface"), session);
	assert.equal(ordinaryResponse.headers.get("content-security-policy"), null);
});

test("studio editor links bypass the general navigation handler", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const context = {
		window: { addEventListener() {}, location: { href: "http://localhost/stws" } },
		document: { addEventListener() {} },
		stwIsEmbedded: false,
		URL
	};
	runInNewContext(source, context);
	const anchor = {
		dataset: { stwEditor: "" },
		href: "http://localhost/stws/edit/edit-page?uuid=page-1",
		getAttribute: () => "/stws/edit/edit-page?uuid=page-1"
	};
	const node = { nodeType: 1, closest: () => anchor };
	let prevented = false;
	context._stwHandleNavClick({ composedPath: () => [node], preventDefault: () => { prevented = true; } });
	assert.equal(prevented, false);
	assert.equal(context.window.location.href, "http://localhost/stws");
	delete anchor.dataset.stwEditor;
	context._stwHandleNavClick({ composedPath: () => [node], preventDefault: () => { prevented = true; } });
	assert.equal(prevented, true);
	assert.equal(context.window.location.href, "/stws/edit/edit-page?uuid=page-1");
});

test("studio creates elements under the nearest valid selected ancestor", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const node = (uuid, type, parent) => ({
		firstElementChild: { querySelector: () => ({ dataset: { uuid, stwType: type } }) },
		parentElement: { closest: () => parent }
	});
	const area = node("area", "Area", null);
	const page = node("page", "Page", area);
	const content = node("content", "Content", page);
	let selected = content, failure = false;
	const requests = [], messages = [], alerts = [];
	const tree = {
		querySelector: () => selected ? { closest: () => selected } : null,
		contains: candidate => [area, page, content].includes(candidate)
	};
	const context = {
		document: {
			addEventListener() {},
			getElementById: id => id === "c6TC0s1xSa5NgDIgMyCbIhL" ? tree : null
		},
		window: { addEventListener() {}, alert: message => alerts.push(message), location: { search: "" } },
		stwCanStudio: true, WebSocket: { OPEN: 1 },
		stwWS: { readyState: 1, send: message => messages.push(JSON.parse(message)) },
		fetch: async (url, options) => {
			requests.push({ url, options });
			if (url === "/wbol") return failure
				? { ok: false, status: 403, text: async () => "Forbidden" }
				: { ok: true, json: async () => ({ uuid: "created" }) };
			return { ok: true, json: async () => ({ blocked: "alice", token: "token" }) };
		}
	};
	runInNewContext(source, context);
	const event = { preventDefault() {}, stopPropagation() {} };
	for (const [type, parent, subtype] of [["Area", "area"], ["Page", "area"], ["Content", "page", "Text"]]) {
		const requestIndex = requests.length, messageIndex = messages.length;
		await context._stwStudioCreate(event, type);
		const body = JSON.parse(requests[requestIndex].options.body);
		assert.equal(body.parentId, parent);
		assert.equal(body.element.type, type);
		assert.equal(body.element.subtype, subtype);
		assert.equal(body.element.slug.en, "newelement");
		assert.equal(messages[messageIndex].resource, "c6TC0s1xSa5NgDIgMyCbIhL");
		assert.equal(messages[messageIndex + 1].resource, `/stws/edit/edit-${type.toLowerCase()}`);
	}
	selected = null;
	await context._stwStudioCreate(event, "Page");
	assert.match(alerts.at(-1), /Select an element/);
	selected = content;
	failure = true;
	const before = messages.length;
	await context._stwStudioCreate(event, "Content");
	assert.match(alerts.at(-1), /Could not create content \(403\)/);
	assert.equal(messages.length, before);
});

test("studio default element definitions can be created through the in-memory API", async () => {
	const area = new STWArea({ type: "Area", uuid: "studio-create-area", visibility: { developer: true } });
	const page = new STWPage({ type: "Page", uuid: "studio-create-page", visibility: { developer: true } });
	page.parent = area;
	area.children.push(page);
	STWIndex.set(area.uuid, area);
	STWIndex.set(page.uuid, page);
	const session = { roles: ["developer"], portal: STWPortal.instance, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const created = [];
	try {
		for (const [type, parent, subtype] of [["Area", area], ["Page", area], ["Content", page, "Text"]]) {
			const definition = { type, slug: { en: "newelement" } };
			if (subtype) definition.subtype = subtype;
			const response = await handleWbolApi(new Request("http://localhost/wbol", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ parentId: parent.uuid, element: definition })
			}), session);
			assert.equal(response.status, 201);
			const data = await response.json();
			created.push(data.uuid);
			const element = STWIndex.get(data.uuid);
			assert.equal(element.parent, parent);
			assert.equal(element.type, subtype || type);
			assert.equal(element.name.get("en"), `New ${type}`);
			assert.equal(element.slug.get("en"), definition.slug.en);
		}
	} finally {
		for (const uuid of created) STWIndex.delete(uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(page.uuid);
	}
});

test("studio editor acquires and releases its block when the dialog closes", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const listeners = new Map();
	const calls = [];
	const messages = [];
	const document = { addEventListener: (event, handler) => listeners.set(event, handler) };
	const window = { addEventListener() {}, alert: (message) => assert.fail(message) };
	const context = {
		document, window, stwCanStudio: true, stwIsEmbedded: false,
		stwWS: { readyState: 1, send: (message) => messages.push(JSON.parse(message)) },
		WebSocket: { OPEN: 1 },
		fetch: async (url, options) => {
			calls.push({ url, method: options.method });
			return options.method === "POST"
				? { ok: true, json: async () => ({ blocked: "alice", token: "token-1" }) }
				: { ok: true };
		}
	};
	runInNewContext(source, context);
	await context._stwSendEditorRequest("/stws/edit/edit-page", "page-1");
	assert.equal(calls[0].url, "/wbol/page-1/block");
	assert.equal(messages[0].search.stwBlockToken, "token-1");
	listeners.get("close")({ target: { querySelector: () => ({ dataset: { stwBlockToken: "token-1" } }) } });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(calls[1].url, "/wbol/page-1/block?token=token-1");
	assert.equal(calls[1].method, "DELETE");
});

test("area content inheritance can stop before the portal", () => {
	const portal = new STWPortal({ uuid: "w-area-boundary", langs: ["en"], mainpage: "p-area-boundary", name: { en: "Portal" } });
	const area = new STWArea({
		uuid: "a-area-boundary",
		name: { en: "Studio" },
		slug: { en: "stws" },
		mainpage: "p-area-boundary",
		inheritContents: "false"
	});
	const page = new STWPage({
		uuid: "p-area-boundary",
		name: { en: "Interface" },
		slug: { en: "interface" },
		visibility: { developer: true }
	});
	const pageContent = new STWContent({ uuid: "c-page-boundary", subtype: "Text", section: "main", visibility: { developer: true } });
	const embeddedContent = new STWContent({ uuid: "c-embedded-boundary", subtype: "Text", visibility: { developer: true } });
	const areaContent = new STWContent({ uuid: "c-area-boundary", subtype: "Text", section: "header", visibility: { developer: true } });
	const portalContent = new STWContent({ uuid: "c-portal-boundary", subtype: "Text", section: "footer", visibility: { developer: true } });
	const elements = [portal, area, page, pageContent, embeddedContent, areaContent, portalContent];
	try {
		area.parent = portal;
		page.parent = area;
		page.children = [pageContent, embeddedContent];
		area.children = [page, areaContent];
		portal.children = [area, portalContent];
		const session = { portal, roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"]]) };

		assert.equal(area.inheritContents, false);
		assert.deepEqual(page.contents(session), ["c-page-boundary", "c-area-boundary"]);
		area.inheritContents = true;
		assert.deepEqual(page.contents(session), ["c-page-boundary", "c-area-boundary", "c-portal-boundary"]);
	} finally {
		elements.forEach((element) => STWIndex.delete(element.uuid));
	}
});

test("validating a portal proposal does not replace the live portal in the index", () => {
	const portal = new STWPortal({ uuid: "w-assistant-validation", name: { en: "Old" }, slug: { en: "" } });
	try {
		validateChanges(portal, "en", { name: "New" });
		assert.equal(STWIndex.get(portal.uuid), portal);
		assert.equal(portal.name.get("en"), "Old");
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("assistant requests are disabled unless ALLOW_AI=true", async () => {
	const oldAllowAi = process.env.ALLOW_AI;
	let requested = false;
	try {
		process.env.ALLOW_AI = "false";
		await assert.rejects(
			executeAssistant(
				{ roles: ["developer"], states: new Map() },
				"/chat",
				"POST",
				{ consent: "yes", message: "Question" },
				async () => {
					requested = true;
					return Response.json({ answer: "Unexpected", changes: {} });
				}
			),
			/ALLOW_AI=true/
		);
		assert.equal(requested, false);
	} finally {
		if (oldAllowAi === undefined) delete process.env.ALLOW_AI;
		else process.env.ALLOW_AI = oldAllowAi;
	}
});

test("assistant reviews and persistently applies authorized changes with conflict detection", async () => {
	const source = `<?xml version="1.0"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="wtest" langs="en it">
<name><text xml:lang="en" slug="">Portal</text></name>
<children><content uuid="ctest" type="Text">
<name><text xml:lang="en" slug="old">Old</text><text xml:lang="it" slug="vecchio">Vecchio</text></name>
<query connector="json">{"value":"old"}</query>
<layout><text xml:lang="en">Old layout</text><text xml:lang="it">Vecchio layout</text></layout>
<visibility><role id="developer" visibility="true"/></visibility>
</content></children></webbase>`;
	const dir = await mkdtemp(join(tmpdir(), "stw-assistant-"));
	const file = join(dir, "webbase.wbol");
	const oldEnv = { ...process.env };
	try {
		await writeFile(file, source);
		process.env.WEBBASE = file;
		process.env.COMMON_WEBBASE = join(dir, "missing-common.wbol");
		process.env.STUDIO_WEBBASE = join(dir, "missing-studio.wbol");
		process.env.STW_ASSISTANT_TOKEN = "x".repeat(32);
		process.env.PORTAL_URL = "";
		process.env.ALLOW_AI = "true";
		const portal = new STWPortal(WBOL(source));
		const session = { roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]), states: new Map() };
		const mock = async (url, options) => {
			assert.equal(url, "http://127.0.0.1:11435/chat");
			const body = JSON.parse(options.body);
			assert.equal(body.element.uuid, "ctest");
			assert.ok(["Old", "New"].includes(body.element.name));
			assert.equal(body.element.children, undefined);
			return Response.json({ answer: "Suggested edit", changes: { name: "New", layout: "New layout", query: '{"value":"new"}' } });
		};
		const chat = { consent: "yes", uuid: "ctest", message: "Change it" };
		const run = (user, resource, method, fields) => executeAssistant(user, resource, method, fields, mock);
		await assert.rejects(run({ ...session, roles: ["guest"] }, "/chat", "POST", chat), /Developer access required/);
		await assert.rejects(run(session, "/chat", "POST", { ...chat, consent: "" }), /Confirm local context sharing/);
		await run(session, "/chat", "POST", chat);
		assert.deepEqual(await run(session, "/history", "GET"), [
			{ role: "You", message: "Change it" }, { role: "Assistant", message: "Suggested edit" }
		]);
		assert.deepEqual((await run(session, "/state", "GET"))[0], { uuid: "ctest" });
		const proposal = await run(session, "/proposal", "GET");
		assert.deepEqual(proposal.map((row) => row.field).sort(), ["layout", "name", "query"]);
		assert.equal(proposal.find((row) => row.field === "name").current, "Old");
		assert.equal(await readFile(file, "utf8"), source);
		await assert.rejects(run({ ...session, roles: ["guest"] }, "/apply", "POST"), /Developer access required/);
		process.env.ALLOW_AI = "false";
		await assert.rejects(run(session, "/apply", "POST"), /ALLOW_AI=true/);
		assert.equal(await readFile(file, "utf8"), source);
		process.env.ALLOW_AI = "true";
		await run(session, "/apply", "POST");
		const loaded = WBOL(await readFile(file, "utf8")).children[0];
		assert.equal(loaded.name.en, "New");
		assert.equal(loaded.name.it, "Vecchio");
		assert.equal(loaded.layout.en, "New layout");
		assert.equal(loaded.layout.it, "Vecchio layout");
		assert.equal(loaded.query, '{"value":"new"}');
		assert.equal(STWIndex.get("ctest").name.get("en"), "New");
		assert.deepEqual(await run(session, "/proposal", "GET"), []);
		await assert.rejects(run(session, "/apply", "POST"), /Proposal expired or not found/);

		await run(session, "/chat", "POST", chat);
		await writeFile(file, (await readFile(file, "utf8")) + "\n");
		await assert.rejects(run(session, "/apply", "POST"), /changed/);
		const viaConnector = await STWConnectors.executeAction(session, "assistant", "/history", "GET");
		assert.equal(viaConnector.rows.length, 5);
	} finally {
		STWIndex.delete("ctest");
		STWIndex.delete("wtest");
		for (const key of ["WEBBASE", "COMMON_WEBBASE", "STUDIO_WEBBASE", "STW_ASSISTANT_TOKEN", "PORTAL_URL", "ALLOW_AI"]) {
			if (oldEnv[key] === undefined) delete process.env[key];
			else process.env[key] = oldEnv[key];
		}
		await rm(dir, { recursive: true, force: true });
	}
});

test("cookie helpers parse and set session cookies", () => {
	const cookies = getCookies(new Headers({ cookie: "sessionId=a%20b; theme=dark" }));
	assert.deepEqual(cookies, { sessionId: "a b", theme: "dark" });

	const headers = new Headers();
	setCookie(headers, { name: "sessionId", value: "a b", httpOnly: true, secure: true, sameSite: "Lax" });
	assert.equal(headers.get("set-cookie"), "sessionId=a%20b; Path=/; HttpOnly; Secure; SameSite=Lax");
});

test("session preserves identity WBPL placeholders when request placeholders are reset", () => {
	const session = new STWSession("session", {}, null);
	assert.deepEqual(Object.fromEntries(session.placeholders), {
		"@@stwlanguage": "en",
		"@@stwdefaultlanguage": "en",
		"@@stwlogin": "guest",
		"@@stwloginname": "Guest",
		"@@stwloginid": "-3",
		"@@stwallow_ai": "false"
	});

	session.user = "alice";
	session.name = "Alice";
	session.loginId = "123";
	session.setLanguage("it");
	assert.equal(session.placeholders.get("@@stwlanguage"), "it");
	assert.equal("lang" in session, false);
	session.setPlaceholders(new Request("http://localhost/?page=home", { headers: { stwlanguage: "fr" } }));

	assert.equal(session.placeholders.get("@page"), "home");
	assert.equal(session.placeholders.get("@@stwlanguage"), "it");
	assert.equal(session.placeholders.get("@@stwdefaultlanguage"), "en");
	assert.equal(session.placeholders.get("@@stwallow_ai"), "false");
	assert.deepEqual(Object.fromEntries(
		["@@stwlogin", "@@stwloginname", "@@stwloginid"].map((key) => [key, session.placeholders.get(key)])
	), {
		"@@stwlogin": "alice",
		"@@stwloginname": "Alice",
		"@@stwloginid": "123"
	});
});

test("@@stwallow_ai placeholder reflects ALLOW_AI environment setting", () => {
	const oldAllowAi = process.env.ALLOW_AI;
	try {
		process.env.ALLOW_AI = "true";
		const session1 = new STWSession("ai-enabled", {}, null);
		assert.equal(session1.placeholders.get("@@stwallow_ai"), "true");
		
		process.env.ALLOW_AI = "false";
		const session2 = new STWSession("ai-disabled", {}, null);
		assert.equal(session2.placeholders.get("@@stwallow_ai"), "false");
		
		delete process.env.ALLOW_AI;
		const session3 = new STWSession("ai-default", {}, null);
		assert.equal(session3.placeholders.get("@@stwallow_ai"), "false");
	} finally {
		if (oldAllowAi === undefined) delete process.env.ALLOW_AI;
		else process.env.ALLOW_AI = oldAllowAi;
	}
});

test("@@stwallow_ai placeholder survives request placeholder reset", () => {
	const oldAllowAi = process.env.ALLOW_AI;
	try {
		process.env.ALLOW_AI = "true";
		const session = new STWSession("ai-reset-test", {}, null);
		session.setPlaceholders(new Request("http://localhost/?page=home"));
		assert.equal(session.placeholders.get("@@stwallow_ai"), "true");
		assert.equal(session.placeholders.get("@page"), "home");
	} finally {
		if (oldAllowAi === undefined) delete process.env.ALLOW_AI;
		else process.env.ALLOW_AI = oldAllowAi;
	}
});

test("placeholder names are normalized without changing their values", async () => {
	const session = new STWSession("case-test", {}, null);
	session.setPlaceholders(new Request("http://localhost/?CustomerID=AbC", {
		headers: { cookie: "Theme=Dark", "X-Test": "MiXeD" }
	}));
	session.setPlaceholders({ FirstName: "Ada", Tags: "One,Two" });
	session.setPlaceholders("LastName", "Lovelace");
	assert.equal(session.getPlaceholder("@CUSTOMERID"), "AbC");
	assert.equal(session.getPlaceholder("@theme"), "Dark");
	assert.equal(session.getPlaceholder("@@X-TEST"), "MiXeD");
	assert.equal(session.getPlaceholder("@@lastname"), "Lovelace");
	assert.equal([...session.placeholders.keys()].includes("@@FirstName"), false);
	session.placeholders.set("@@CustomName", "Custom Value");
	assert.equal(session.placeholders.get("@@CUSTOMNAME"), "Custom Value");
	assert.ok(session.placeholders.has("@@customname"));
	assert.equal(session.placeholders.delete("@@CUSTOMNAME"), true);
	assert.equal(WBPL(`@CUSTOMERID '@@FIRSTNAME' "@@TAGS"...`, session.placeholders), `AbC 'Ada' "One","Two"`);

	const layout = new STWLayout("f");
	const { HTML } = await layout.render(["FirstName"], session.placeholders, session);
	assert.match(HTML, /Ada/);
	await new STWLayout("k('MixedName;Value')").render([], session.placeholders, session);
	assert.equal(session.placeholders.get("@@mixedname"), "Value");
	assert.equal(WBPL("@@MIXEDNAME", session.placeholders), "Value");
});

test("content record placeholders use lowercase names", async () => {
	const content = new STWList({ uuid: "list-Mixed", subtype: "List" });
	const seen = [];
	content.getLayout = () => ({
		render: async (_fields, placeholders) => {
			seen.push([placeholders.get("@@customername"), placeholders.get("@@stworigin")]);
			return { settings: new Map(), HTML: "row" };
		}
	});
	await content.render(null, { placeholders: new Map() }, {
		fields: ["CustomerName"], rows: [{ CustomerName: "Ada" }, { CustomerName: "Grace" }]
	});
	assert.deepEqual(seen, [["Ada", "list-Mixed"], ["Grace", "list-Mixed"]]);

	const text = new STWText({ uuid: "text-case", subtype: "Text", layout: { en: "@@customername" } });
	const rendered = await text.render(null, { placeholders: new Map([["@@customername", "Old"], ["@@stwlanguage", "en"]]) }, {
		fields: ["CustomerName"], rows: [{ CustomerName: "Ada" }]
	});
	assert.match(rendered, />Ada<\/article>/);
});

test("table sort placeholder names preserve case-sensitive content identities", async () => {
	const cookies = [];
	for (const id of ["table-A", "table-a"]) {
		const table = new STWTable({ uuid: id, subtype: "Table" });
		let order;
		table.getLayout = () => ({
			render: async (_fields, placeholders) => {
				order = placeholders.get("@stworderby");
				return { settings: new Map(), HTML: "" };
			}
		});
		const records = { fields: ["Name"], rows: [{ Name: "Ada" }] };
		const html = await table.render(null, { placeholders: new Map() }, records);
		let sort;
		const element = {
			addEventListener() {},
			querySelector: () => ({ closest: () => ({ addEventListener: (_event, handler) => { sort = handler; } }) })
		};
		const document = { getElementById: () => element, cookie: "" };
		const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)[1];
		const context = { self: { document }, document, TextEncoder };
		runInNewContext(script, context);
		context.fnSTWTable(id);
		sort({
			target: {
				classList: { contains: name => name === "fa-angle-down", add() {} },
				closest: () => ({ dataset: { orderby: "Name" } })
			},
			currentTarget: { querySelectorAll: () => [] }
		});
		cookies.push(document.cookie.split(";")[0]);
		const session = new STWSession(`session-${id}`, {}, null);
		session.setPlaceholders(new Request("http://localhost/", { headers: { cookie: cookies.at(-1) } }));
		await table.render(null, session, records);
		assert.equal(order, "Name desc");
	}
	assert.notEqual(cookies[0], cookies[1]);
});

test("SQL action placeholders bind using lowercase names", async () => {
	const initialize = STWConnectors.initialize;
	const executeBoundCommand = STWConnectors.executeBoundCommand;
	try {
		STWConnectors.initialize = async () => {};
		STWConnectors.connectors.set("case-sql", { type: "mysql" });
		STWConnectors.executeBoundCommand = async (_connector, query, values) => ({ query, values });
		const session = { placeholders: new Map([["@@customerid", "AbC"]]) };
		assert.deepEqual(await STWConnectors.executeAction(session, "case-sql",
			"UPDATE t SET id='@@CustomerID' WHERE id=@@CUSTOMERID", "POST"), {
			query: "UPDATE t SET id=? WHERE id=?", values: ["AbC", "AbC"]
		});
	} finally {
		STWConnectors.initialize = initialize;
		STWConnectors.executeBoundCommand = executeBoundCommand;
		STWConnectors.connectors.delete("case-sql");
	}
});

test("login action resolves form placeholder names case-insensitively", async () => {
	const authenticate = STWSecurity.authenticate;
	try {
		STWSecurity.authenticate = async (_session, username, password) => {
			assert.equal(username, "Ada");
			assert.equal(password, "MiXeD");
			return true;
		};
		const formData = new FormData();
		formData.set("UserName", "Ada");
		formData.set("PassWord", "MiXeD");
		const result = await new STWActionRouter().execute({
			action: "stwlogon", args: ["@@username", "@@password"], formData,
			session: { placeholders: new Map() }, url: "/"
		});
		assert.equal(result.ok, true);
	} finally {
		STWSecurity.authenticate = authenticate;
	}
});


test("language selector marks the current language without a link", async () => {
	const portal = { langs: ["en", "it", "fr"], mainpage: "home" };
	const session = new STWSession("language-selector", {}, portal);
	const content = new STWLanguages({ uuid: "language-selector", subtype: "Languages", section: "footer", visibility: { guest: true } });
	session.setLanguage("it");
	const response = await content.serve(new Request("http://localhost/"), session);
	const { body } = await response.json();
	assert.match(body, /<strong aria-current="true">IT<\/strong>/);
	assert.doesNotMatch(body, /<a[^>]*>IT<\/a>/);
	assert.match(body, /<a href="\/stw\/language\/en">EN<\/a>/);
	assert.match(body, /<a href="\/stw\/language\/fr">FR<\/a>/);

	session.setLanguage("en");
	assert.match(await content.render(null, session), /<strong aria-current="true">EN<\/strong>/);
	portal.langs = ["en"];
	assert.equal((await content.serve(new Request("http://localhost/"), session)).status, 204);
});

test("missing language layouts use the default language placeholder", async () => {
	const portal = { langs: ["en", "it"] };
	const session = new STWSession("layout-fallback", {}, portal);
	session.setLanguage("it");
	const text = new STWText({
		uuid: "layout-fallback-text",
		subtype: "Text",
		layout: { en: "<p>Default layout</p>", fr: "<p>French layout</p>" }
	});
	assert.match(await text.render(null, session), /<p>Default layout<\/p>/);
	session.placeholders.set("@@stwlanguage", "fr");
	assert.match(await text.render(null, session), /<p>French layout<\/p>/);
	session.placeholders.set("@@stwlanguage", "it");

	const table = new STWTable({
		uuid: "layout-fallback-table",
		subtype: "Table",
		layout: { en: "l('Default')" }
	});
	assert.equal(table.getLayout(session).wbll, "l('Default')");
});

test("localized WBOL properties prefer the session, default, then first available language", async () => {
	const session = new STWSession("localized-fallback", {}, { langs: ["de", "it", "fr"] });
	assert.equal(session.placeholders.get("@@stwlanguage"), "de");
	session.setLanguage("it");
	const element = new STWElement({
		type: "Page",
		name: { fr: "Francais", de: "Deutsch", it: "Italiano" },
		slug: { fr: "francais", de: "deutsch" },
		description: { fr: "Description francaise" }
	});
	assert.equal(element.localize(session, "name"), "Italiano");
	assert.equal(element.localize(session, "slug"), "deutsch");
	assert.equal(element.localize(session, "description"), "Description francaise");
	const table = new STWTable({
		uuid: "first-layout",
		subtype: "Table",
		layout: { fr: "l('Francais')", de: "l('Deutsch')" }
	});
	assert.equal(table.getLayout(session).wbll, "l('Deutsch')");
	table.layout.delete("de");
	assert.equal(table.getLayout(session).wbll, "l('Francais')");
	const text = new STWText({ uuid: "first-text", subtype: "Text", layout: { fr: "<p>Francais</p>" } });
	assert.match(await text.render(null, session), /<p>Francais<\/p>/);
	const invalid = new STWTable({ uuid: "invalid-fallback", subtype: "Table", layout: { fr: "?" } });
	assert.throws(() => invalid.getLayout(session), /Syntax error/);
});

test("language preferences respect order, quality, and supported locale variants", () => {
	const languages = ["it", "en", "pt-BR"];
	const preferred = parseAcceptLanguage("fr;q=1, pt-BR;q=0.8, en-US;q=0.9, it;q=0, de;q=0.5");
	assert.deepEqual(preferred, ["fr", "en-US", "pt-BR", "de"]);
	assert.equal(negotiateLanguage(languages, preferred, "it"), "en");
	assert.equal(negotiateLanguage(languages, ["PT-br", "en-US"], "it"), "pt-BR");
	assert.equal(negotiateLanguage(languages, ["fr", "de"], "it"), "it");
});

test("language route switches the session and reloads the referring page", async () => {
	const portal = STWPortal.instance;
	const previousLanguages = portal.langs;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const session = new STWSession("language-route", {}, portal);
	try {
		portal.langs = ["en", "it", "fr"];
		const request = new Request("http://localhost/stw/language/it", {
			headers: { referer: "http://localhost/articles/current", cookie: "sessionId=language-route" }
		});
		const response = await handleHttp(request, session, "language-route");
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("Location"), "http://localhost/articles/current");
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");

		const unsupported = await handleHttp(
			new Request("http://localhost/stw/language/de", {
				headers: { referer: "http://localhost/articles/current", cookie: "sessionId=language-route" }
			}),
			session,
			"language-route"
		);
		assert.equal(unsupported.status, 303);
		assert.equal(unsupported.headers.get("Location"), "http://localhost/articles/current");
		assert.equal(session.placeholders.get("@@stwlanguage"), "en");
		portal.find = (_session, path) => path === "/english" ? {
			type: "Page",
			pathname: current => current.placeholders.get("@@stwlanguage") === "it" ? "/italiano" : "/english"
		} : null;
		const localized = await handleHttp(new Request("http://localhost/stw/language/it", {
			headers: { referer: "http://localhost/english?item=1" }
		}), session, "language-route");
		assert.equal(localized.headers.get("Location"), "http://localhost/italiano?item=1");
	} finally {
		portal.langs = previousLanguages;
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("WebSocket language negotiation synchronizes the session language placeholder", async () => {
	const portal = STWPortal.instance;
	const previousLanguages = portal.langs;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const session = new STWSession("language-session", {}, portal);
	const handlers = new Map();
	let languageAtLookup;
	const socket = {
		on: (event, handler) => handlers.set(event, handler),
		send: () => {}
	};
	try {
		portal.langs = ["en", "it"];
		portal.find = current => {
			languageAtLookup = current.placeholders.get("@@stwlanguage");
			return null;
		};
		handleWebSocket(new Request("http://localhost/?tab=language"), socket, session, new Map());
		await handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD",
			resource: "/nonexistent",
			options: { lang: "en", langs: ["fr-CA", "it-IT", "en"], tz: "UTC" }
		})));
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");
		assert.equal(languageAtLookup, "it");
		session.setPlaceholders(new Request("http://localhost/"));
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");
		session.setLanguage("it", true);
		await handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD",
			resource: "/nonexistent",
			options: { lang: "en", langs: ["en"], tz: "UTC" }
		})));
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");
	} finally {
		portal.langs = previousLanguages;
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("WebSocket reports studio access only for development roles", async () => {
	for (const [roles, expected] of [
		[["leaddeveloper"], true],
		[["developer"], true],
		[["seo"], true],
		[["guest"], false],
		[["user"], false]
	]) {
		const session = new STWSession(`studio-${roles[0]}`, {}, STWPortal.instance);
		session.roles = roles;
		const handlers = new Map();
		const messages = [];
		const socket = {
			on: (event, handler) => handlers.set(event, handler),
			send: (message) => messages.push(JSON.parse(message))
		};
		handleWebSocket(new Request("http://localhost/?tab=studio"), socket, session, new Map());
		await handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD",
			resource: "/nonexistent",
			options: { lang: "en", langs: ["en"], tz: "UTC" }
		})));
		assert.deepEqual(messages, [{ method: "AUTH", canStudio: expected }]);
	}
});

test("WebSocket identifies the resolved preview page for Studio users", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const page = new STWPage({ uuid: "preview-page" });
	const area = new STWArea({ uuid: "preview-area", mainpage: page.uuid });
	page.isVisible = area.isVisible = () => 1;
	page.contents = () => [];
	STWIndex.set(page.uuid, page);
	portal.find = (_session, path) => path === "/area" ? area : page;
	try {
		for (const [roles, resource, expected] of [
			[["developer"], "/", { method: "AUTH", canStudio: true, pageId: page.uuid }],
			[["developer"], "/area", { method: "AUTH", canStudio: true, pageId: page.uuid }],
			[["guest"], "/area", { method: "AUTH", canStudio: false }]
		]) {
			const session = new STWSession(`preview-${roles[0]}-${resource}`, {}, portal);
			session.roles = roles;
			const handlers = new Map(), messages = [];
			const socket = {
				on: (event, handler) => handlers.set(event, handler),
				send: message => messages.push(JSON.parse(message))
			};
			handleWebSocket(new Request("http://localhost/?tab=preview"), socket, session, new Map());
			await handlers.get("message")(Buffer.from(JSON.stringify({
				method: "HEAD", resource, options: { lang: "en", langs: ["en"], tz: "UTC" }
			})));
			assert.deepEqual(messages, [expected]);
		}
	} finally {
		STWIndex.delete(page.uuid);
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("Studio preview navigation controls track and navigate the frame", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const calls = [];
	const input = { value: "" };
	const frame = {
		dataset: {},
		contentWindow: {
			location: { href: "https://example.test/area/page", reload: () => calls.push("refresh") },
			history: { back: () => calls.push("back"), forward: () => calls.push("forward") }
		}
	};
	const alerts = [];
	const context = {
		URL,
		MouseEvent: class { constructor(type) { this.type = type; } },
		window: {
			location: { origin: "https://example.test", href: "https://example.test/stws" },
			addEventListener() {},
			alert: message => alerts.push(message)
		},
		document: {
			addEventListener() {},
			getElementById: id => id === "stwStudioPreview" ? frame : null,
			querySelector: () => input
		}
	};
	runInNewContext(source, context);
	context._stwStudioSyncUrl();
	assert.equal(input.value, "https://example.test/area/page");
	context._stwStudioBack();
	context._stwStudioForward();
	context._stwStudioRefresh();
	assert.deepEqual(calls, ["back", "forward", "refresh"]);
	let prevented = false;
	context._stwStudioUrlKey({ key: "Enter", currentTarget: { value: "../other" }, preventDefault: () => { prevented = true; } });
	assert.ok(prevented);
	assert.equal(frame.src, "https://example.test/other");
	context._stwStudioNavigate("/", true);
	assert.equal(frame.src, "https://example.test/");
	context._stwStudioNavigate("https://other.test/", true);
	assert.equal(frame.src, "https://example.test/");
	assert.deepEqual(alerts, ["The portal preview only supports URLs on this site."]);
	let clicked = false;
	context._stwStudioIconKey({ key: " ", currentTarget: { dispatchEvent: event => { clicked = event.type === "click"; } }, preventDefault() {} });
	assert.ok(clicked);
});

test("Studio reveals the preview page without opening its editor", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const selected = new Set();
	const arrowClasses = new Set(["fa-angle-right"]);
	const arrow = { classList: { replace: (oldName, newName) => { arrowClasses.delete(oldName); arrowClasses.add(newName); } } };
	const tree = {
		querySelectorAll: () => [anchor],
		querySelector: () => ({ classList: { remove: name => selected.delete(name) } }),
		closest: () => null
	};
	const ul = { tagName: "UL", style: {}, parentElement: tree, previousElementSibling: { querySelector: () => arrow } };
	const row = {
		parentElement: { parentElement: ul },
		classList: { add: name => selected.add(name) },
		scrollIntoView: () => selected.add("scrolled")
	};
	const anchor = { dataset: { uuid: "page" }, closest: () => ({ firstElementChild: row }) };
	const structure = { classList: { contains: () => true } };
	const list = { querySelector: selector => selector.startsWith("dt") ? structure : { hidden: false } };
	const tabs = { querySelector: () => list };
	const preview = { stwCurrentPageId: "page" };
	const frame = { contentWindow: preview };
	const elements = {
		stwStudioPreview: frame, c6TC0s1xSa5NgDIgMyCdmzX: tabs, c6TC0s1xSa5NgDIgMyCbIhL: tree
	};
	const alerts = [];
	const context = {
		window: { addEventListener() {}, alert: message => alerts.push(message) },
		document: { addEventListener() {}, getElementById: id => elements[id] }
	};
	runInNewContext(source, context);
	await context._stwStudioRevealPage();
	assert.deepEqual([...selected], ["stwSelected", "scrolled"]);
	assert.equal(ul.style.display, "block");
	assert.ok(arrowClasses.has("fa-angle-down"));
	assert.deepEqual(alerts, []);
});

test("concurrent WebSocket choice queries preserve session roles and request placeholders", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const session = new STWSession("choice-session", {}, portal);
	session.roles = ["developer"];
	session.placeholders.set("@existing", "unchanged");
	const handlers = new Map(), messages = [];
	const socket = {
		on: (event, handler) => handlers.set(event, handler),
		send: message => messages.push(JSON.parse(message))
	};
	let started = 0, release;
	const bothStarted = new Promise(resolve => { release = resolve; });
	const content = {
		section: "main",
		async serve(_request, requestSession) {
			requestSession.placeholders.set("@@MixedName", "Value");
			assert.equal(requestSession.placeholders.get("@@mixedname"), "Value");
			assert.equal([...requestSession.placeholders.keys()].includes("@@MixedName"), false);
			if (++started === 2) release();
			await bothStarted;
			const layout = new STWLayout("D('type;;wbol;/content-types')");
			const html = (await layout.render([], requestSession.placeholders, requestSession)).HTML;
			return new Response(JSON.stringify({
				method: "PUT", id: "choice-runtime", section: "main",
				body: html, requestValue: requestSession.placeholders.get("@uuid")
			}));
		}
	};
	try {
		portal.find = (_session, resource) => resource === "choice-runtime" ? content : undefined;
		handleWebSocket(new Request("http://localhost/?tab=choices"), socket, session, new Map());
		await Promise.all(["first", "second"].map(uuid => handlers.get("message")(Buffer.from(JSON.stringify({
			method: "PATCH", resource: "choice-runtime", options: {}, search: { uuid }
		})))));
		assert.deepEqual(messages.map(message => message.requestValue).sort(), ["first", "second"]);
		assert.ok(messages.every(message => /<option value="Table"/.test(message.body)));
		assert.equal(session.placeholders.get("@existing"), "unchanged");
		assert.equal(session.placeholders.has("@uuid"), false);
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
		session.sockets.delete("choices");
		handlers.get("close")();
	}
});

test("content rendering errors are shown only to developers in the content section", async () => {
	const command = STWConnectors.command;
	STWConnectors.command = async () => ({ fields: [], rows: [] });
	try {
		const content = new STWContent({ uuid: "error-content", section: "main" });
		content.isVisible = () => 1;
		content.pathname = () => "/error-content";
		content.getLayout = () => ({ render: async () => { throw new Error("Choice failed"); } });
		for (const dev of [true, false]) {
			const response = await content.serve(new Request("http://localhost/"), {
				dev, placeholders: new Map()
			});
			const result = await response.json();
			assert.equal(result.error, true);
			assert.equal(result.method, dev ? "PUT" : "DELETE");
			if (dev) {
				assert.match(result.body, /Choice failed/);
				assert.doesNotMatch(result.body, /this\.closest\('dialog'\)\.close\(\)/);
			} else {
				assert.equal(result.body, "");
			}
		}
		content.section = "modal";
		const modal = await (await content.serve(new Request("http://localhost/"), {
			dev: true, placeholders: new Map()
		})).json();
		assert.match(modal.body, /<h1>.*Error:/);
	} finally {
		STWConnectors.command = command;
	}
});

test("error content uses the failed content and shortcut placement", async () => {
	const content = new STWContent({
		uuid: "failing-content", subtype: "List", class: "custom",
		name: { en: "Products", it: "Prodotti" },
		slug: { en: "products", it: "prodotti" },
		description: { en: "Product list" },
		section: "main", sequence: 3, connector: "catalog",
		params: "/items", query: "SELECT <value>",
		layout: { en: "f('english')", it: "f('italiano')" }
	});
	const area = new STWArea({ uuid: "error-area", slug: { en: "catalog" } });
	const page = new STWPage({ uuid: "error-page-path", slug: { en: "shop", it: "negozio" } });
	area.parent = { pathname: () => "" };
	page.parent = area;
	content.parent = page;
	content.isVisible = () => 1;
	content.getLayout = () => { throw new Error("Bad <query> & data"); };
	const shortcut = new STWShortcut({
		uuid: "error-shortcut", type: "Shortcut", subtype: "Shortcut",
		ref: content.uuid, section: "leftPanel", sequence: 9
	});
	shortcut.isVisible = () => 1;
	const session = { dev: true, placeholders: new Map([["@@stwlanguage", "it"], ["@@stwdefaultlanguage", "en"]]) };
	STWIndex.set(content.uuid, content);
	let result;
	try {
		result = await (await shortcut.serve(new Request("http://localhost/"), session)).json();
	} finally {
		STWIndex.delete(content.uuid);
	}
	assert.equal(result.id, "failing-content");
	assert.equal(result.section, "leftPanel");
	assert.equal(result.sequence, 9);
	assert.equal(result.pathname, "/catalog/negozio/prodotti");
	assert.match(result.body, /<article[^>]*id="failing-content"[^>]*data-sequence="9"[^>]*class="stwError"/);
	assert.match(result.body, /<h1>.*fa-bug.*Error: <a [^>]*data-stw-error-content-id="failing-content"[^>]*>\/catalog\/negozio\/prodotti<\/a><\/h1>/);
	const click = result.body.match(/onclick="([^"]+)"/)[1];
	let edited;
	assert.equal(runInNewContext(`(function() { ${click} }).call(link)`, {
		link: { dataset: { stwErrorContentId: "failing-content" } },
		_stwOpenContentEditor: uuid => { edited = uuid; }
	}), false);
	assert.equal(edited, "failing-content");
	assert.match(result.body, /<details>\s*<summary>Bad &lt;query&gt; &amp; data<\/summary>/);
	const serialized = result.body.match(/<pre>([\s\S]*?)<\/pre>/)[1]
		.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
	const properties = JSON.parse(serialized);
	assert.deepEqual(properties, {
		subtype: "List",
		name: "Prodotti",
		slug: "prodotti",
		description: "Product list",
		cssClass: "custom",
		section: "main",
		sequence: 3,
		connector: "catalog",
		query: "SELECT <value>",
		params: "/items",
		layout: "f('italiano')",
		contentType: "text/html; charset=utf-8"
	});
});

test("error content definition falls back to available localized layout text", async () => {
	const content = new STWContent({
		uuid: "error-localized", subtype: "List",
		name: { fr: "Liste" }, slug: { en: "list" },
		layout: { fr: "?" }
	});
	content.pathname = () => "/list";
	const session = { dev: true, placeholders: new Map([["@@stwlanguage", "de"], ["@@stwdefaultlanguage", "en"]]) };
	const result = await (await content.errorResponse(new Error("layout failed"), session)).json();
	const serialized = result.body.match(/<pre>([\s\S]*?)<\/pre>/)[1]
		.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
	const properties = JSON.parse(serialized);
	assert.equal(properties.name, "Liste");
	assert.equal(properties.slug, "list");
	assert.equal(properties.description, "");
	assert.equal(properties.layout, "?");
});

test("invalid content layouts remain loadable and report errors when served", async () => {
	const content = new STWContent({
		uuid: "invalid-layout", subtype: "List",
		layout: { en: "?", fr: "f" }
	});
	content.isVisible = () => 1;
	content.pathname = () => "/invalid-layout";
	const session = { dev: true, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const result = await (await content.serve(new Request("http://localhost/"), session)).json();
	assert.equal(result.error, true);
	assert.match(result.body, /Syntax error/);
	assert.match(result.body, /line 1, column 1/);
	assert.doesNotMatch(result.body, /&lt;pre class=/);
	assert.equal(content.layout.get("en").wbll, "?");
	assert.doesNotThrow(() => content.getLayout({ placeholders: new Map([["@@stwlanguage", "fr"]]) }));
	content.update(session, { layout: "f" });
	assert.doesNotThrow(() => content.getLayout(session));
});

test("content connector failures are not treated as empty results", async () => {
	const content = new STWContent({
		uuid: "invalid-query", subtype: "List", connector: "json", query: "{",
		layout: { en: "f" }
	});
	content.isVisible = () => 1;
	content.pathname = () => "/invalid-query";
	const result = await (await content.serve(new Request("http://localhost/"), {
		dev: false, placeholders: new Map([["@@stwlanguage", "en"]])
	})).json();
	assert.equal(result.error, true);
	assert.equal(result.method, "DELETE");
	assert.equal(result.body, "");
});

test("SQL Server integrated authentication reports a missing native addon", () => {
	const connectorModule = new URL("../stwComponents/stwConnectors.js", import.meta.url).href;
	for (const missing of ["msnodesqlv8", "another-dependency"]) {
		const script = `
			import assert from "node:assert/strict";
			import { createRequire } from "node:module";
			const Module = createRequire(import.meta.url)("node:module");
			const load = Module._load;
			Module._load = function(name, ...args) {
				if (name === "msnodesqlv8") {
					const error = new Error("Cannot find module '${missing}'");
					error.code = "MODULE_NOT_FOUND";
					throw error;
				}
				return load.call(this, name, ...args);
			};
			const { STWConnectors } = await import(${JSON.stringify(connectorModule)});
			await assert.rejects(
				STWConnectors.connectDatabase({ type: "mssql", windowsAuth: true }),
				error => error.message.includes(${JSON.stringify(missing === "msnodesqlv8"
					? "SQL Server integrated authentication requires msnodesqlv8"
					: "Cannot find module 'another-dependency'")})
			);
		`;
		const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
	}
});

test("failed connector initialization preserves its cause without blocking healthy connectors", async () => {
	const previousPath = process.env.CONNECTORS;
	const connectDatabase = STWConnectors.connectDatabase;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connector-error-"));
	const path = join(directory, "connectors.json");
	await writeFile(path, JSON.stringify([
		{ id: "broken", name: "broken", type: "mysql" },
		{ id: "healthy", name: "healthy", type: "postgres" }
	]));
	process.env.CONNECTORS = path;
	let fail = true;
	STWConnectors.connectDatabase = async configuration => {
		if (configuration.id === "broken" && fail) throw new AggregateError([new Error("connection refused")], "");
		return {
			type: configuration.type,
			client: {
				end: async () => {},
				query: async () => ({ rows: [{ value: "ok" }], fields: [{ name: "value" }], rowCount: 1 }),
				execute: async () => [[{ value: "ok" }], [{ name: "value" }]]
			}
		};
	};
	try {
		await STWConnectors.resetRuntime();
		await assert.rejects(STWConnectors.initialize(true), /One or more connectors failed/);
		const content = new STWContent({ uuid: "broken-connection", subtype: "List", connector: "broken", query: "SELECT 1" });
		content.isVisible = () => 1;
		content.pathname = () => "/broken-connection";
		content.render = async () => "ok";
		for (const dev of [false, true]) {
			const session = { dev, placeholders: new Map([["@@stwlanguage", "en"]]) };
			const result = await (await content.serve(new Request("http://localhost/"), session)).json();
			assert.equal(result.method, dev ? "PUT" : "DELETE");
			if (dev) assert.match(result.body, /connection refused/);
			else assert.equal(result.body, "");
			assert.deepEqual((await STWConnectors.command(session, { connector: "healthy", query: "SELECT 1" })).rows, [{ value: "ok" }]);
		}
		fail = false;
		await STWConnectors.resetRuntime();
		await STWConnectors.initialize(true);
		assert.deepEqual((await STWConnectors.command({ placeholders: new Map() }, {
			connector: "broken", query: "SELECT 1"
		})).rows, [{ value: "ok" }]);
		STWConnectors.connectors.get("broken").client.execute = async () => { throw new Error("Connection is closed"); };
		fail = true;
		const reconnectError = await (await content.serve(new Request("http://localhost/"), {
			dev: true, placeholders: new Map([["@@stwlanguage", "en"]])
		})).json();
		assert.match(reconnectError.body, /failed to reconnect: connection refused/);
	} finally {
		await STWConnectors.resetRuntime();
		STWConnectors.connectDatabase = connectDatabase;
		if (previousPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("WBLL runtime failures preserve their error message", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"]]);
	placeholders.get = key => {
		if (key === "@@value") throw new Error("record unavailable");
		return Map.prototype.get.call(placeholders, key);
	};
	await assert.rejects(new STWLayout("f").render(["value"], placeholders),
		/Layout error at line 1, column 1: record unavailable/);
});

test("WebSocket content errors do not stop remaining rendering requests", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const page = new STWPage({ uuid: "error-page" });
	page.isVisible = () => 1;
	page.contents = () => ["first", "broken", "last"];
	const broken = new STWContent({ uuid: "broken", subtype: "List" });
	broken.isVisible = () => 1;
	broken.pathname = () => "/broken";
	let calls;
	const normal = id => ({
		uuid: id,
		async serve() {
			calls.push(id);
			return new Response(JSON.stringify({ method: "PUT", id, section: "main", body: id }));
		}
	});
	const elements = { first: normal("first"), broken, last: normal("last") };
	try {
		portal.find = (_session, resource) => resource === "/error-page" ? page : elements[resource];
		for (const dev of [false, true]) {
			for (const throws of [false, true]) {
				calls = [];
				const session = new STWSession(`error-${dev}-${throws}`, {}, portal);
				session.dev = dev;
				const handlers = new Map(), messages = [];
				const socket = {
					on: (event, handler) => handlers.set(event, handler),
					send: message => messages.push(JSON.parse(message))
				};
				broken.serve = async (_request, requestSession) => {
					calls.push("broken");
					if (throws) throw new Error("render failed");
					return broken.errorResponse(new Error("render failed"), requestSession);
				};
				handleWebSocket(new Request(`http://localhost/?tab=error-${dev}-${throws}`), socket, session, new Map());
				await handlers.get("message")(Buffer.from(JSON.stringify({
					method: "PATCH", resource: "/error-page", options: {}, search: {}
				})));
				assert.deepEqual(calls, ["first", "broken", "last"]);
				assert.ok(messages.some(message => message.id === "last"));
				const result = messages.find(message => message.id === "broken");
				assert.equal(result.error, true);
				assert.equal(result.method, dev ? "PUT" : "DELETE");
				assert.equal(dev ? result.body.includes("render failed") : result.body === "", true);
				session.sockets.delete(`error-${dev}-${throws}`);
				handlers.get("close")();
			}
		}
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("HTTP content refresh reports thrown rendering errors by session mode", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const content = new STWText({ uuid: "refresh-error", subtype: "Text" });
	content.isVisible = () => 1;
	content.pathname = () => "/refresh-error";
	content.serve = async () => { throw new Error("refresh failed"); };
	try {
		portal.find = () => content;
		for (const dev of [false, true]) {
			const messages = [];
			const session = { dev, placeholders: new Map(), sockets: new Map([["tab", { send: data => messages.push(JSON.parse(data)) }]]) };
			const response = await handleHttp(
				new Request("http://localhost/refresh-error", { headers: { cookie: "sessionId=test" } }),
				session, "test"
			);
			assert.equal(response.status, 204);
			assert.equal(messages[0].method, dev ? "PUT" : "DELETE");
			assert.equal(messages[0].error, true);
			assert.equal(dev ? messages[0].body.includes("refresh failed") : messages[0].body === "", true);
		}
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("content settings receive the connector record count", async () => {
	const command = STWConnectors.command;
	const content = new STWContent({ uuid: "row-count", subtype: "List" });
	content.isVisible = () => 1;
	content.pathname = () => "/row-count";
	const counts = [];
	content.getLayout = () => ({
		render: async (_fields, placeholders) => {
			counts.push(placeholders.get("@@stwrows"));
			return { settings: new Map() };
		}
	});
	content.render = async () => "content";
	const session = { dev: false, placeholders: new Map([["@@stwrows", "original"]]) };
	try {
		for (const rows of [[], [{ name: "One" }, { name: "Two" }]]) {
			STWConnectors.command = async () => ({ fields: ["name"], rows });
			assert.equal((await (await content.serve(new Request("http://localhost/"), session)).json()).error, false);
		}
		assert.deepEqual(counts, ["0", "2"]);
		assert.equal(session.placeholders.get("@@stwrows"), "original");
	} finally {
		STWConnectors.command = command;
	}
});

test("list row limits can use the current connector record count", async () => {
	const command = STWConnectors.command;
	const content = new STWList({ uuid: "row-count-list", subtype: "List" });
	content.isVisible = () => 1;
	content.pathname = () => "/row-count-list";
	content.getLayout = () => ({
		render: async (_fields, placeholders, _session, renderIn) => ({
			settings: new Map([["rows", placeholders.get("@@stwrows")]]),
			HTML: renderIn ? `<li>${placeholders.get("@@name")}</li>` : ""
		})
	});
	const rows = Array.from({ length: 30 }, (_, index) => ({ name: `Item ${index}` }));
	STWConnectors.command = async () => ({ fields: ["name"], rows });
	try {
		const result = await (await content.serve(new Request("http://localhost/"), {
			dev: false, placeholders: new Map()
		})).json();
		assert.equal(result.error, false);
		assert.equal((result.body.match(/<li>/g) || []).length, 30);
		assert.match(result.body, /Item 29/);
	} finally {
		STWConnectors.command = command;
	}
});

test("static file serving returns content and blocks paths outside public", async () => {
	const response = await serveFile(new Request("http://localhost/index.html"), "./public/index.html");
	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-type") ?? "", /text\/html/);

	const schema = await serveFile(new Request("http://localhost/schemas/wbol.xsd"), "./public/schemas/wbol.xsd");
	assert.equal(schema.status, 200);
	assert.match(schema.headers.get("content-type") ?? "", /application\/xml/);
	assert.match(await schema.text(), /targetNamespace="https:\/\/spintheweb\.org\/schemas\/wbol\.xsd"/);

	const forbidden = await serveFile(new Request("http://localhost/.env"), "./public/../.env");
	assert.equal(forbidden.status, 403);
});

test("runCommand captures output and exit status", async () => {
	const result = await runCommand(process.execPath, ["-e", "process.stdout.write('ready')"]);
	assert.equal(result.code, 0);
	assert.equal(result.stdout, "ready");
	assert.equal(result.stderr, "");
});

test("WBLL buttons carry signed server action metadata and method semantics", async () => {
	const placeholders = new Map([["@@fid", "42"], ["@@stwlanguage", "en"]]);
	const session = { sessionId: "layout-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const layout = new STWLayout("b('/customer;stwupdate;erp;select * from tCustomers where fId=@@fId')p('fId;@@fId')t('Save')");
	const { HTML } = await layout.render([], placeholders, session, "", "customer-content");
	assert.match(HTML, /name="stwAction" value="stwupdate"/);
	assert.doesNotMatch(HTML, /data-stw-(?:action|method)=/);
	assert.match(HTML, /formmethod="POST"/);
	assert.match(HTML, /formaction="\/customer\?fId=42"/);
	assert.match(HTML, />Save<\/button>/);
	const token = /data-stw-action-token="([^"]+)"/.exec(HTML)?.[1];
	assert.ok(token);
	assert.deepEqual(verifyAction(token, session.sessionId), {
		action: "stwupdate",
		args: ["erp", "select * from tCustomers where fId=@@fId"],
		currentUrl: false,
		redirect: "/customer",
		origin: "customer-content",
		params: [["fId", "42"]]
	});

	const search = new STWLayout("b('.;stwsearch')t('Search')");
	const searchHTML = (await search.render([], placeholders, session, "", "search-content")).HTML;
	assert.doesNotMatch(searchHTML, /data-stw-(?:action|method)=/);
	assert.match(searchHTML, /data-stw-current-url="true"/);
	assert.match(searchHTML, />Search<\/button>/);
	const [encoded, signature] = token.split(".");
	assert.equal(verifyAction(`${encoded}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`, session.sessionId), null);
	assert.equal(verifyAction(token, "another-session"), null);

	for (const action of ["stwfilter", "stwinsert", "stwdelete", "stwsubmit"]) {
		const actionLayout = new STWLayout(`b('/;${action}')`);
		const actionHTML = (await actionLayout.render([], placeholders, session, "", "action-content")).HTML;
		assert.match(actionHTML, new RegExp(`value="${action}"`));
		assert.doesNotMatch(actionHTML, /data-stw-(?:action|method)=/);
	}
});

test("table actions use shared table forms and reveal row or insert controls on edit", async () => {
	const placeholders = new Map([["@@name", "Ada"], ["@@stwlanguage", "en"]]);
	const session = { sessionId: "table-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const rowLayout = new STWLayout("l('Name')e b('/;stwupdate')b('/;stwdelete')");
	const rowHTML = (await rowLayout.render(["name"], placeholders, session, "tbody", "table-id")).HTML;
	assert.match(rowHTML, /form="stwFEtable-id"/);
	assert.match(rowHTML, /class="stwTableEditRow"/);
	assert.match(rowHTML, /class="stwTableRowActions" hidden/);
	assert.doesNotMatch(rowHTML, /stwFER/);

	const insertLayout = new STWLayout("l('Name')e b('/;stwinsert')");
	const insertHTML = (await insertLayout.render(["name"], placeholders, session, "thead", "table-id")).HTML;
	assert.match(insertHTML, /class="stwTableEditInsert"/);
	assert.match(insertHTML, /data-stw-insert-row hidden/);
	assert.match(insertHTML, /class="stwTableInsertActions" hidden/);
	assert.match(insertHTML, /form="stwFEtable-id"/);

	const searchLayout = new STWLayout("l('Name')e b('/;stwsearch')");
	const searchHTML = (await searchLayout.render(["name"], placeholders, session, "thead", "table-id")).HTML;
	assert.match(searchHTML, /form="stwFStable-id"/);

	const table = new STWTable({
		uuid: "table-id",
		subtype: "Table",
		layout: { en: "l('Name')e b('/;stwupdate')b('/;stwdelete')b('/;stwinsert')" }
	});
	const tableHTML = await table.render(null, session, { fields: ["name"], rows: [{ name: "Ada" }] });
	assert.match(tableHTML, /id="stwFEtable-id"/);
	assert.match(tableHTML, /id="stwFStable-id"/);
	assert.match(tableHTML, /class="stwTableEditRow"/);
	assert.match(tableHTML, /class="stwTableEditInsert"/);
	assert.doesNotMatch(tableHTML, /stwFERtable-id/);
});

test("search and filter actions redirect with the expected query-string behavior", async () => {
	const router = new STWActionRouter();
	const formData = new FormData();
	formData.set("term", "widgets");
	formData.set("page", "3");
	const request = { url: "https://example.test/search?existing=yes" };
	const search = await router.execute({
		action: "stwsearch",
		formData,
		req: request,
		url: request.url
	});
	assert.equal(search.redirect, "https://example.test/search?term=widgets&page=3");

	formData.set("term", "");
	const filter = await router.execute({
		action: "stwfilter",
		formData,
		req: request,
		url: request.url
	});
	assert.equal(filter.redirect, "https://example.test/search?existing=yes&page=3");
});

test("the built-in wbol connector reads and updates WBOL content in-process", async () => {
	const portalId = `wbol-connector-portal-${Date.now()}`;
	const contentId = `wbol-connector-content-${Date.now()}`;
	const portal = new STWPortal({
		uuid: portalId,
		langs: ["en", "it"],
		name: { en: "Portal", it: "Portale" },
		slug: { en: "portal", it: "portale" },
		visibility: { developer: true }
	});
	const content = new STWContent({
		uuid: contentId,
		subtype: "Text",
		name: { en: "Original", it: "Originale" },
		slug: { en: "original", it: "originale" },
		visibility: { developer: true }
	});
	portal.children.push(content);
	content.parent = portal;
	STWIndex.set(contentId, content);
	const session = new STWSession("wbol-connector-session", {}, portal);
	session.roles = ["developer"];
	session.placeholders.set("@uuid", contentId);
	try {
		const read = await STWConnectors.execute(session, { connector: "wbol", query: "$", params: "/@uuid" }, { throwOnError: true });
		assert.equal(read.rows[0].name, "Original");

		session.setLanguage("it");
		const treeQuery = `($lang := "@@stwlanguage"; {
			"uuid": uuid, "type": type, "name": $lookup(name, $lang), "slug": $lookup(slug, $lang),
			"children": [children.{"uuid": uuid, "type": type, "name": $lookup(name, $lang), "slug": $lookup(slug, $lang)}]
		})`;
		const tree = await STWConnectors.execute(session, {
			connector: "wbol",
			params: "/",
			query: treeQuery
		}, { throwOnError: true });
		assert.deepEqual(JSON.parse(JSON.stringify(tree.rows)), [{
			uuid: portalId, type: "Portal", name: "Portale", slug: "portale",
			children: [{ uuid: contentId, type: "Content", name: "Originale", slug: "originale" }]
		}]);
		const treeContent = new STWTree({
			uuid: "wbol-connector-tree", subtype: "Tree", connector: "wbol", params: "/", query: treeQuery,
			layout: { it: "v(';;@@name')" }, visibility: { developer: true }
		});
		const { body: html } = await (await treeContent.serve(new Request("http://localhost/"), session)).json();
		assert.match(html, /Portale/);
		assert.match(html, /Originale/);
		assert.doesNotMatch(html, /\[object Promise\]/);
		assert.doesNotMatch(html, /stwError/);
		portal.children.pop();
		const emptyTree = await STWConnectors.execute(session, {
			connector: "wbol", params: "/", query: treeQuery
		}, { throwOnError: true });
		assert.deepEqual(emptyTree.rows[0].children, []);
		portal.children.push(content);
		const noMatches = await STWConnectors.execute(session, {
			connector: "wbol", params: "/", query: "children[uuid = 'not-found']"
		}, { throwOnError: true });
		assert.deepEqual(noMatches.rows, []);
		await assert.rejects(
			STWConnectors.execute(session, { connector: "wbol", params: "/", query: "{" }, { throwOnError: true })
		);
		session.roles = ["guest"];
		await assert.rejects(
			STWConnectors.execute(session, { connector: "wbol", params: "/", query: "$" }, { throwOnError: true }),
			/Forbidden/
		);
		session.roles = ["developer"];
		session.setLanguage("en");
		const update = await STWConnectors.executeAction(session, "wbol", `/${contentId}`, "PATCH", { name: "Updated" });
		assert.equal(update.rows[0].name, "Updated");
		assert.equal(content.localize(session, "name"), "Updated");
	} finally {
		STWIndex.delete(contentId);
	}
});

test("tree content renders path-based rows using the configured key", async () => {
	const session = new STWSession("tree-path-session", {}, null);
	const tree = new STWTree({ uuid: "tree-path", subtype: "Tree", layout: { en: "\\s('key=\"path\"')v(';;@@name')" } });
	const html = await tree.render(null, session, {
		fields: ["path", "name"],
		rows: [{ path: "parent", name: "Parent" }, { path: "parent/child", name: "Child" }]
	});
	assert.match(html, /parent/);
	assert.match(html, /child/);
	assert.doesNotMatch(html, /\[object Promise\]/);
});

test("WBOL lists registered content types only for developers", async () => {
	await import("../stwContents/stwError.js");
	const request = (method = "GET") => new Request("http://localhost/wbol/content-types", { method });
	const response = await handleWbolApi(request(), { roles: ["developer"] });
	assert.equal(response.status, 200);
	const types = await response.json();
	assert.ok(types.some((row) => row.value === "Text"));
	assert.ok(types.some((row) => row.value === "Table"));
	assert.ok(types.some((row) => row.value === "Error"));
	assert.ok(types.every((row) => !["Page", "Portal"].includes(row.value)));
	assert.equal((await handleWbolApi(request(), { roles: ["seo"] })).status, 403);
	assert.equal((await handleWbolApi(request("PATCH"), { roles: ["developer"] })).status, 405);
});

test("element icons follow their type and content subtype through API type changes", async () => {
	const portal = new STWPortal({ uuid: "icon-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "icon-area", visibility: { developer: true } });
	const content = new STWText({ uuid: "icon-content", type: "Content", subtype: "Text", icon: "user" });
	area.parent = portal;
	content.parent = area;
	portal.children.push(area);
	area.children.push(content);
	STWIndex.set(area.uuid, area);
	STWIndex.set(content.uuid, content);
	const session = { roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const call = (path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}), session
	);
	try {
		assert.equal(portal.icon, "globe");
		assert.equal(area.icon, "folder");
		assert.equal(new STWPage({ uuid: "icon-page" }).icon, "file-lines");
		assert.equal(content.icon, "align-left");
		assert.equal(new STWBPMN({ uuid: "icon-bpmn", type: "Content", subtype: "Bpmn" }).icon, "diagram-project");
		assert.equal(new STWContent({ uuid: "icon-unknown", subtype: "Unknown" }).icon, "rectangle");
		assert.equal((await (await call(content.uuid)).json()).icon, "align-left");
		const tree = await (await call("")).json();
		assert.equal(tree.children[0].children[0].icon, "align-left");
		assert.equal((await call(content.uuid, "PATCH", { icon: "user" })).status, 400);
		assert.equal((await call("", "POST", {
			parentId: area.uuid, element: { type: "Text", uuid: "icon-new", icon: "user" }
		})).status, 400);
		const updated = await call(content.uuid, "PATCH", { type: "Table" });
		assert.equal(updated.status, 200);
		assert.equal((await updated.json()).icon, "table");
		assert.equal(STWIndex.get(content.uuid).icon, "table");
	} finally {
		STWIndex.delete(content.uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("Studio search result records retain order and exclude inaccessible elements", async () => {
	const portal = new STWPortal({ uuid: "search-test-portal", langs: ["en", "fr"] });
	const visible = new STWText({
		uuid: "search-visible", subtype: "Text", name: { en: "Name", fr: "Nom" },
		visibility: { developer: true }
	});
	const hidden = new STWContent({
		uuid: "search-hidden", subtype: "Text", name: { en: "Hidden" },
		visibility: { developer: false, seo: false }
	});
	const area = new STWArea({ uuid: "search-area", name: { en: "Area", fr: "Zone" }, visibility: { developer: true } });
	visible.parent = hidden.parent = area.parent = portal;
	portal.children.push(visible, hidden, area);
	STWIndex.set(visible.uuid, visible);
	STWIndex.set(hidden.uuid, hidden);
	STWIndex.set(area.uuid, area);
	const session = { roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const encode = ids => Buffer.from(encodeURIComponent(JSON.stringify(ids))).toString("base64url");
	const call = (ids, requestSession = session) => handleWbolApi(
		new Request(`http://localhost/wbol/search-results?ids=${ids}&locale=fr`), requestSession
	);
	try {
		const response = await call(encode([visible.uuid, hidden.uuid, area.uuid, "missing"]));
		assert.deepEqual(await response.json(), [
			{ name: "Nom", uuid: visible.uuid, type: "Content", subtype: "Text", icon: "align-left" },
			{ name: "Zone", uuid: area.uuid, type: "Area", subtype: "Area", icon: "folder" }
		]);
		const records = await STWConnectors.query(session, "wbol",
			`/search-results?ids=${encode([visible.uuid, hidden.uuid])}&locale=fr`, { throwOnError: true });
		assert.deepEqual(records.fields, ["name", "uuid", "type", "subtype", "icon"]);
		assert.deepEqual(records.rows, [{ name: "Nom", uuid: visible.uuid, type: "Content", subtype: "Text", icon: "align-left" }]);
		assert.equal((await call(encode([visible.uuid]), { roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]), portal })).status, 403);
		assert.equal((await call("not-valid!")).status, 400);
	} finally {
		STWIndex.delete(visible.uuid);
		STWIndex.delete(hidden.uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("dropdown connector queries render one to three columns and propagate failures", async () => {
	const placeholders = new Map([["@@type", "two"], ["@@stwlanguage", "en"]]);
	const session = { placeholders, baseurl: "", tz: "UTC" };
	const twoColumns = new STWLayout('D(\'type;@@type;json;[{"id":"one","name":"One"},{"id":"two","name":"Two & more"}]\')');
	const html = (await twoColumns.render([], placeholders, session)).HTML;
	assert.match(html, /<option value="two" selected>Two &amp; more<\/option>/);
	assert.doesNotMatch(html, /<option value=""><\/option>/);

	const grouped = new STWLayout('d(\'type;@@type;json;[{"id":"two","name":"Two","group":"A & B"}]\')');
	const groupedHtml = (await grouped.render([], placeholders, session)).HTML;
	assert.match(groupedHtml, /<option value=""><\/option>/);
	assert.match(groupedHtml, /<optgroup label="A &amp; B"><option value="two" selected>Two<\/option><\/optgroup>/);

	const empty = new STWLayout("D('type;@@type;json;[]')");
	assert.match((await empty.render([], placeholders, session)).HTML, /<select[^>]*><\/select>/);
	const tooManyColumns = new STWLayout('D(\'type;@@type;json;[{"a":1,"b":2,"c":3,"d":4}]\')');
	await assert.rejects(tooManyColumns.render([], placeholders, session), /one to three columns/);

	const query = STWConnectors.query;
	STWConnectors.query = async (choiceSession, connector, command) => {
		assert.equal(connector, "example");
		assert.equal(command, 'SELECT "label"; @@type');
		assert.equal(choiceSession.placeholders.get("@@type"), "two");
		return { fields: ["name"], rows: [{ name: "two" }] };
	};
	try {
		const oneColumn = new STWLayout('D(\'type;@@type;example;SELECT "label"; @@type\')');
		assert.match((await oneColumn.render([], placeholders, session)).HTML, /<option value="two" selected>two<\/option>/);
		STWConnectors.query = async () => { throw new Error("Connector unavailable"); };
		const invalid = new STWLayout("D('type;@@type;missing;query')");
		await assert.rejects(invalid.render([], placeholders, session), /Choice query failed: Connector unavailable/);
	} finally {
		STWConnectors.query = query;
	}
});

test("checkboxes, radios and multi-selects use connector choice records", async () => {
	const placeholders = new Map([["@@tags", "one,two"], ["@@choice", "two"], ["@@stwlanguage", "en"]]);
	const session = { placeholders, baseurl: "", tz: "UTC" };
	const render = async (layout) => (await new STWLayout(layout).render([], placeholders, session)).HTML;
	const rows = '[{"value":"one","label":"One & more","group":"A & B"},{"value":"two","label":"Two","group":"A & B"}]';
	const checkbox = await render(`c('tags;@@tags;json;${rows}')`);
	assert.match(checkbox, /<legend>A &amp; B<\/legend>/);
	assert.match(checkbox, /type="checkbox" value="one" checked> One &amp; more/);
	assert.match(checkbox, /type="checkbox" value="two" checked> Two/);
	assert.match(checkbox, /onchange="[^"]*&quot;hidden&quot;[^"]*"/);

	const radio = await render(`r('choice;@@choice;json;${rows}')`);
	assert.match(radio, /type="radio" value="one"> One &amp; more/);
	assert.match(radio, /type="radio" value="two" checked> Two/);

	for (const symbol of ["s", "S"]) {
		const html = await render(`${symbol}('tags;@@tags;json;${rows}')`);
		assert.match(html, /<select[^>]* multiple/);
		assert.match(html, /<optgroup label="A &amp; B">/);
		assert.match(html, /<option value="one" selected>One &amp; more<\/option>/);
		assert.match(html, /<option value="two" selected>Two<\/option>/);
		if (symbol === "s") assert.match(html, /<option value=""><\/option>/);
		else assert.doesNotMatch(html, /<option value=""><\/option>/);
	}

	const oneColumn = await render('c(\'tags;@@tags;json;[{"value":"one"},{"value":"two"}]\')');
	assert.match(oneColumn, /type="checkbox" value="one" checked> one/);
	assert.match(oneColumn, /type="checkbox" value="two" checked> two/);
	const twoColumns = await render('r(\'choice;@@choice;json;[{"value":"two","label":"Two"}]\')');
	assert.match(twoColumns, /type="radio" value="two" checked> Two/);
	const inline = await render("c('tags;1;1;one;two')");
	assert.match(inline, /type="checkbox" value="1"/);

	const query = STWConnectors.query;
	STWConnectors.query = async () => { throw new Error("Connector unavailable"); };
	try {
		for (const symbol of ["c", "r", "s", "S"]) {
			await assert.rejects(render(`${symbol}('tags;@@tags;missing;query')`), /Choice query failed: Connector unavailable/);
		}
	} finally {
		STWConnectors.query = query;
	}
});

test("GET action requests execute on the server and redirect with 303", async () => {
	const id = `action-${Date.now()}`;
	const content = new STWContent({ uuid: id, slug: { en: "action" } });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const portal = STWPortal.instance;
	const session = {
		sessionId: "search-session",
		portal,
		roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]]),
		sockets: new Map()
	};
	try {
		const layout = new STWLayout("b('.;stwsearch')");
		const html = (await layout.render([], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		assert.ok(token);
		const parameters = new URLSearchParams({
			stwAction: "stwsearch",
			stwActionToken: token,
			stwOrigin: id,
			stwRedirect: "http://localhost/action?old=1",
			term: "widgets"
		});
		const response = await handleHttp(
			new Request(`http://localhost/action?${parameters}`),
			session,
			session.sessionId
		);
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("location"), "http://localhost/action?term=widgets");
	} finally {
		STWIndex.delete(id);
	}
});

test("POST action requests execute and return a GET redirect", async () => {
	const id = `logout-${Date.now()}`;
	const content = new STWContent({ uuid: id, slug: { en: "logout" } });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const portal = STWPortal.instance;
	const session = {
		sessionId: "logout-session",
		portal,
		roles: ["user"],
		user: "alice",
		name: "Alice",
		dev: true,
		placeholders: new Map([
			["@@stwlanguage", "en"],
			["@@stwlogin", "alice"],
			["@@stwloginname", "Alice"],
			["@@stwloginid", "123"]
		]),
		sockets: new Map()
	};
	try {
		const layout = new STWLayout("b('http://localhost/;stwlogoff')");
		const html = (await layout.render([], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		assert.ok(token);
		const formData = new FormData();
		formData.set("stwAction", "stwlogoff");
		formData.set("stwActionToken", token);
		formData.set("stwOrigin", id);
		formData.set("stwRedirect", "http://localhost/");
		const response = await handleHttp(
			new Request("http://localhost/logout", { method: "POST", body: formData }),
			session,
			session.sessionId,
			(current, preserveIdentity) => {
				assert.equal(Boolean(preserveIdentity), false);
				return { sessionId: `${current.sessionId}-rotated` };
			}
		);
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("location"), "http://localhost/");
		assert.match(response.headers.get("set-cookie") ?? "", /sessionId=logout-session-rotated/);
		assert.equal(session.user, "guest");
		assert.equal(session.roles[0], "guest");
		assert.deepEqual(Object.fromEntries(
			["@@stwlogin", "@@stwloginname", "@@stwloginid"].map((key) => [key, session.placeholders.get(key)])
		), {
			"@@stwlogin": "guest",
			"@@stwloginname": "Guest",
			"@@stwloginid": "-3"
		});
	} finally {
		STWIndex.delete(id);
	}
});

test("connector-backed form submission returns action errors to the client", async () => {
	const id = `submit-error-${Date.now()}`;
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: "submit-error-session",
		portal: STWPortal.instance,
		roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]]),
		sockets: new Map()
	};
	const executeAction = STWConnectors.executeAction;
	const consoleError = console.error;
	STWConnectors.executeAction = async () => {
		throw new Error("SMTP unavailable");
	};
	console.error = () => {};
	try {
		const layout = new STWLayout("b('.;stwsubmit;smtpApi;send')");
		const html = (await layout.render([], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		assert.ok(token);
		const formData = new FormData();
		formData.set("stwAction", "stwsubmit");
		formData.set("stwActionToken", token);
		formData.set("stwOrigin", id);
		formData.set("stwRedirect", "http://localhost/");
		formData.set("to", "user@example.test");
		formData.set("subject", "Test");
		formData.set("text", "Test message");

		const response = await handleHttp(
			new Request("http://localhost/submit", { method: "POST", body: formData }),
			session,
			session.sessionId
		);
		assert.equal(response.status, 400);
		assert.equal(await response.text(), "SMTP unavailable");
	} finally {
		console.error = consoleError;
		STWConnectors.executeAction = executeAction;
		STWIndex.delete(id);
	}
});

test("form submission without a connector reports an error", async () => {
	const id = "submit-missing-connector";
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("guest", true);
	STWIndex.set(id, content);
	const session = new STWSession("submit-missing-session", {}, STWPortal.instance);
	const token = signAction({ action: "stwsubmit", args: [], origin: id, redirect: "http://localhost/" }, session.sessionId);
	const formData = new FormData();
	formData.set("stwAction", "stwsubmit");
	formData.set("stwActionToken", token);
	formData.set("stwOrigin", id);
	const consoleError = console.error;
	try {
		console.error = () => {};
		const response = await handleHttp(new Request("http://localhost/submit", { method: "POST", body: formData }), session, session.sessionId);
		assert.equal(response.status, 400);
		assert.equal(await response.text(), "stwsubmit requires a connector");
	} finally {
		console.error = consoleError;
		STWIndex.delete(id);
	}
});

test("actions require signed tokens and RBV visibility", async () => {
	const id = `hidden-action-${Date.now()}`;
	const content = new STWContent({ uuid: id, subtype: "Text", slug: { en: "hidden-action" } });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: "hidden-session",
		portal: STWPortal.instance,
		roles: ["guest"],
		user: "alice",
		name: "Alice",
		dev: false,
		placeholders: new Map([["USER", "alice"], ["AUTHENTICATED", "true"], ["@@stwlanguage", "en"]]),
		sockets: new Map()
	};
	const token = signAction({
		action: "stwlogoff",
		args: [],
		origin: id,
		redirect: "http://localhost/"
	}, session.sessionId);
	try {
		for (const signed of [true, false]) {
			const formData = new FormData();
			formData.set("stwAction", "stwlogoff");
			formData.set("stwOrigin", id);
			if (signed) formData.set("stwActionToken", token);
			const response = await handleHttp(
				new Request("http://localhost/hidden-action", { method: "POST", body: formData }),
				session,
				session.sessionId
			);
			assert.equal(response.status, signed ? 403 : 400);
			assert.equal(session.user, "alice");
		}
	} finally {
		STWIndex.delete(id);
	}
});

test("WBOL parser reads connector definitions from the webbase", () => {
	const portal = WBOL(`<webbase uuid="portal" langs="en">
		<name><text xml:lang="en" slug="portal">Portal</text></name>
		<connectors>
			<connector id="main" queryLanguage="SQL" connection-string="mysql://main" />
			<connector id="archive">postgres://archive</connector>
		</connectors>
		<visibility><role id="user" /><role id="developer" /></visibility>
		<children />
	</webbase>`);
	assert.deepEqual(portal.connectors, {
		main: "mysql://main",
		archive: "postgres://archive"
	});
	assert.deepEqual(portal.visibility, { root: true, user: false, developer: false });
});

test("the reserved wbol slug is rejected when elements are created or updated", () => {
	assert.throws(() => new STWElement({ uuid: "reserved-one", slug: { en: "wbol" } }), /slug 'wbol' is reserved/i);
	assert.throws(() => new STWElement({ uuid: "reserved-two", slug: { en: "W-BOL" } }), /slug 'wbol' is reserved/i);

	const element = new STWElement({ uuid: "reserved-element", slug: { en: "home" } });
	assert.throws(() => element.updateLocalizedField({}, "slug", { en: "wbol" }), /slug 'wbol' is reserved/i);
	assert.equal(element.slug.get("en"), "home");

	const content = new STWContent({ uuid: "reserved-content", subtype: "Text", slug: { en: "home" } });
	assert.throws(() => content.localize({ placeholders: new Map([["@@stwlanguage", "en"]]) }, "slug", "wbol"), /slug 'wbol' is reserved/i);
	assert.equal(content.slug.get("en"), "home");
	content.localize({ placeholders: new Map([["@@stwlanguage", "en"]]) }, "slug", "news-item.v2");
	assert.equal(content.slug.get("en"), "news-item.v2");
	element.updateLocalizedField({}, "slug", { en: "news-item.v2" });
	assert.equal(element.slug.get("en"), "news-item.v2");
	assert.equal(validateChanges(content, "en", { slug: "news-item.v2" }).slug.get("en"), "news-item.v2");
});

test("WBOL element API requires the developer role", async () => {
	const request = new Request("http://localhost/wbol/not-an-element");
	for (const role of ["root", "administrator", "leaddeveloper", "user"]) {
		const response = await handleWbolApi(request, { roles: [role] });
		assert.equal(response.status, 403, `${role} must not grant development access`);
	}

	const developerResponse = await handleWbolApi(request, { roles: ["developer"] });
	assert.equal(developerResponse.status, 404, "developer may access element routes");
});

test("hashPassword creates a salted PBKDF2 password verifier", async () => {
	const verifier = await STWSecurity.hashPassword("password");

	assert.match(verifier, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
});

test("Docker configuration persists in the data directory across restarts", async () => {
	const dir = await mkdtemp(join(tmpdir(), "webspinner-docker-config-"));
	const env = { ...process.env, SPINNER_ENV: "docker" };
	delete env.ALLOW_DEV;
	try {
		await mkdir(join(dir, ".data"));
		await writeFile(join(dir, ".env.docker"), "ALLOW_DEV=true\n");
		await writeFile(join(dir, ".data", ".env.docker"), "ALLOW_DEV=false\n");
		const configUrl = new URL("../stwComponents/stwConfig.js", import.meta.url).href;
		const securityUrl = new URL("../stwComponents/stwSecurity.js", import.meta.url).href;
		const run = (script) => {
			const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
				cwd: dir, env, encoding: "utf8"
			});
			assert.equal(result.status, 0, result.stderr);
			return result.stdout.trim();
		};
		assert.equal(run(`import { envGet } from ${JSON.stringify(configUrl)};
			import { STWSecurity } from ${JSON.stringify(securityUrl)};
			console.log(envGet("ALLOW_DEV"));
			await STWSecurity.updateConfiguration({ ALLOW_DEV: "true" });`), "false");
		assert.equal(run(`import { envGet } from ${JSON.stringify(configUrl)};
			console.log(envGet("ALLOW_DEV"));`), "true");
		assert.match(await readFile(join(dir, ".data", ".env.docker"), "utf8"), /ALLOW_DEV=true/);
		assert.equal(await readFile(join(dir, ".env.docker"), "utf8"), "ALLOW_DEV=true\n");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("successful logon requests a session rotation while preserving the verified identity", async () => {
	const previousUsersPath = process.env.USERS;
	const securityDir = await mkdtemp(join(tmpdir(), "webspinner-logon-rotation-"));
	try {
		process.env.USERS = join(securityDir, "users.json");
		await STWSecurity.createUser("alice", "Alice", "password", ["user"], "");
		const session = { placeholders: new Map() };
		const formData = new FormData();
		formData.set("username", "alice");
		formData.set("password", "password");

		const result = await new STWActionRouter().execute({
			action: "stwlogon",
			args: [],
			formData,
			session,
			url: "http://localhost/"
		});

		assert.equal(result.ok, true);
		assert.equal(result.rotateSession, true);
		assert.equal(result.preserveIdentity, true);
		assert.equal(session.user, "alice");
		assert.deepEqual(session.roles, ["user"]);
	} finally {
		if (previousUsersPath === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsersPath;
		await rm(securityDir, { recursive: true, force: true });
	}
});

test("changePassword verifies the current password and persists the replacement", async () => {
	const previousUsersPath = process.env.USERS;
	const securityDir = await mkdtemp(join(tmpdir(), "webspinner-change-password-"));
	try {
		process.env.USERS = join(securityDir, "users.json");
		await STWSecurity.createUser("alice", "Alice", "old-password", ["user"], "");
		await STWSecurity.changePassword("alice", "old-password", "new-password");

		const session = { placeholders: new Map() };
		assert.equal(await STWSecurity.authenticate(session, "alice", "old-password"), false);
		assert.equal(await STWSecurity.authenticate(session, "alice", "new-password"), true);
	} finally {
		if (previousUsersPath === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsersPath;
		await rm(securityDir, { recursive: true, force: true });
	}
});

test("placeholder user passwords can be replaced with valid verifiers", async () => {
	const usersPath = new URL("../.data/users.json", import.meta.url);
	const users = JSON.parse(await readFile(usersPath, "utf8"));

	for (const user of users) {
		if (user.password === "salt:hash") {
			user.password = await STWSecurity.hashPassword("password");
		}
	}

	assert.ok(users.every((user) => user.password !== "salt:hash"));
});

test("authentication resolves role inheritance and filters privileged roles using default-off security flags", async () => {
	const previousEnvironment = {
		USERS: process.env.USERS,
		ALLOW_DEV: process.env.ALLOW_DEV,
		ALLOW_ROOT: process.env.ALLOW_ROOT
	};
	const securityDir = await mkdtemp(join(tmpdir(), "webspinner-role-gates-"));
	const password = "test-password";
	try {
		process.env.USERS = join(securityDir, "users.json");
		delete process.env.ALLOW_DEV;
		delete process.env.ALLOW_ROOT;
		await STWSecurity.createUser("privileged", "Privileged", password, ["root"], "");
		await STWSecurity.createUser("lead", "Lead", password, ["leaddeveloper"], "");
		const users = JSON.parse(await readFile(process.env.USERS, "utf8"));
		users.find((user) => user.user === "lead").id = 123;
		await writeFile(process.env.USERS, JSON.stringify(users));

		const authenticate = async (user = "privileged") => {
			const session = { placeholders: new Map() };
			assert.equal(await STWSecurity.authenticate(session, user, password), true);
			return session;
		};
		let session = await authenticate();
		assert.deepEqual(session.roles, ["user", "administrator"], "unset flags must disable root and development roles");
		assert.equal(session.dev, false);

		process.env.ALLOW_DEV = "true";
		session = await authenticate();
		assert.deepEqual(session.roles, ["user", "leaddeveloper", "administrator", "developer", "seo"]);
		assert.equal(session.dev, true);

		process.env.ALLOW_DEV = "false";
		process.env.ALLOW_ROOT = "true";
		session = await authenticate();
		assert.deepEqual(session.roles, ["root", "user", "administrator"]);
		assert.equal(session.dev, false);

		process.env.ALLOW_ROOT = "false";
		session = await authenticate("lead");
		assert.deepEqual(session.roles, ["user"], "development roles must be disabled together");
		assert.equal(session.dev, false);

		process.env.ALLOW_DEV = "true";
		session = await authenticate("lead");
		assert.deepEqual(session.roles, ["leaddeveloper", "developer", "seo", "user"]);
		assert.equal(session.dev, true);
		assert.deepEqual(Object.fromEntries(
			["@@stwlogin", "@@stwloginname", "@@stwloginid"].map((key) => [key, session.placeholders.get(key)])
		), {
			"@@stwlogin": "lead",
			"@@stwloginname": "Lead",
			"@@stwloginid": "123"
		});

		const guestSession = { placeholders: new Map() };
		assert.equal(await STWSecurity.authenticate(guestSession, "guest", ""), true);
		assert.deepEqual(Object.fromEntries(guestSession.placeholders), {
			"@@stwlogin": "guest",
			"@@stwloginname": "Guest",
			"@@stwloginid": "-3"
		});

		assert.equal(await STWSecurity.authenticate(session, "lead", "wrong-password"), false);
		assert.deepEqual(Object.fromEntries(
			["@@stwlogin", "@@stwloginname", "@@stwloginid"].map((key) => [key, session.placeholders.get(key)])
		), {
			"@@stwlogin": "guest",
			"@@stwloginname": "Guest",
			"@@stwloginid": "-3"
		});

		process.env.ALLOW_ROOT = "yes";
		await assert.rejects(authenticate(), /ALLOW_ROOT must be "true" or "false"/);
	} finally {
		for (const [name, value] of Object.entries(previousEnvironment)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		await rm(securityDir, { recursive: true, force: true });
	}
});

test("LeadDeveloper and root can edit the portal without changing its visibility", async () => {
	const portal = new STWPortal({
		uuid: "portal-lead-edit-test",
		langs: ["en"],
		name: { en: "Original" },
		slug: { en: "original" },
		mainpage: "original-home"
	});
	const request = (roles, method, body) => handleWbolApi(
		new Request(`http://localhost/wbol/${portal.uuid}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		{ roles, placeholders: new Map([["@@stwlanguage", "en"]]), portal }
	);
	try {
		for (const roles of [["developer"], ["seo"], ["administrator"], ["leaddeveloper"], ["root"]]) {
			assert.equal((await request(roles, "GET")).status, 403);
			assert.equal((await request(roles, "PATCH", { name: "Denied" })).status, 403);
		}
		for (const roles of [["developer", "leaddeveloper"], ["developer", "root"]]) {
			assert.equal((await request(roles, "GET")).status, 200);
			assert.equal((await request(roles, "PATCH", {
				name: "Updated", slug: "updated", mainpage: "new-home"
			})).status, 200);
			assert.equal((await request(roles, "PATCH", { visibility: { developer: true } })).status, 403);
		}
		assert.equal(portal.name.get("en"), "Updated");
		assert.equal(portal.slug.get("en"), "updated");
		assert.equal(portal.mainpage, "new-home");
		assert.deepEqual(Object.fromEntries(portal.visibility), { root: true });
		assert.equal(portal.isVisible({ roles: ["leaddeveloper", "developer"], portal }, "developer") & 1, 0);
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("WBOL developer and LeadDeveloper routes enforce their RBV permissions", async () => {
	const portalId = `portal-${Date.now()}`;
	const tabsId = `tabs-${Date.now()}`;
	const portal = new STWPortal({
		uuid: portalId,
		langs: ["en", "fr", "de"],
		connectors: { main: "json" },
		visibility: { developer: true }
	});
	const tabs = new STWTabs({
		uuid: tabsId,
		subtype: "Tabs",
		name: { fr: "Parametres", en: "Settings" },
		slug: { en: "settings", fr: "reglages" },
		layout: { fr: "l('Francais')", en: "l('English')" },
		visibility: { developer: true },
		options: [{ name: { en: "General" }, ref: "general" }]
	});
	portal.children.push(tabs);
	tabs.parent = portal;
	STWIndex.set(tabsId, tabs);
	const session = { roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]]), portal };
	const callAs = (requestSession, path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		requestSession
	);
	const call = (path, method = "GET", body) => callAs(session, path, method, body);
	const previousRolesPath = process.env.ROLES;
	const previousUsersPath = process.env.USERS;
	const securityDir = await mkdtemp(join(tmpdir(), "webspinner-wbol-api-"));

	try {
		process.env.ROLES = join(securityDir, "roles.json");
		process.env.USERS = join(securityDir, "users.json");
		let response = await call(`${tabsId}/visibility`);
		assert.deepEqual(await response.json(), { developer: true });
		response = await call(`${tabsId}/visibility`, "PATCH", { developer: true });
		assert.equal(response.status, 403, "developer users cannot change RBV");
		response = await callAs({ roles: ["leaddeveloper"] }, `${tabsId}/visibility`, "PATCH", { seo: true });
		assert.deepEqual(await response.json(), { developer: true, seo: true });
		response = await call(tabsId, "PATCH", { visibility: { guest: true } });
		assert.equal(response.status, 403, "element updates cannot bypass visibility permissions");
		tabs.visibility.set("root", true);
		tabs.visibility.set("administrator", false);
		response = await callAs({ roles: ["leaddeveloper"] }, `${tabsId}/visibility`, "PUT", { developer: true });
		assert.deepEqual(await response.json(), { developer: true, root: true, administrator: false });
		tabs.visibility.delete("root");
		tabs.visibility.delete("administrator");
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/visibility`);
		assert.deepEqual(await response.json(), { developer: false, root: true });
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/visibility`, "PATCH", { root: true });
		assert.equal(response.status, 403, "LeadDeveloper cannot assign root visibility");
		response = await callAs({ roles: ["leaddeveloper"] }, `${tabsId}/visibility`, "PATCH", { administrator: true });
		assert.equal(response.status, 403, "LeadDeveloper cannot assign administrator visibility");
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/visibility`, "PATCH", { developer: true });
		assert.equal(response.status, 403, "the portal cannot grant visibility to non-root roles");
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/visibility`, "PUT", { developer: false });
		assert.deepEqual(await response.json(), { developer: false, root: true });
		response = await call("");
		assert.equal(response.status, 200);
		assert.deepEqual((await response.json()).children.map((child) => child.uuid), [tabsId]);
		const fallbackElement = await (await call(`${tabsId}?locale=de`)).json();
		assert.equal(fallbackElement.name, "Settings");
		assert.equal(fallbackElement.layout, "l('English')");
		assert.equal((await (await call(`${tabsId}?locale=de&fallback=false`)).json()).name, "");

		response = await call(`${tabsId}?locale=fr`, "PATCH", {
			name: "Parametres generaux",
			slug: "preferences"
		});
		assert.equal(response.status, 200);
		let updatedElement = await response.json();
		assert.equal(session.placeholders.get("@@stwlanguage"), "en");
		assert.equal(updatedElement.name, "Parametres generaux");
		assert.equal(updatedElement.slug, "preferences");
		assert.deepEqual(Object.fromEntries(tabs.name), { en: "Settings", fr: "Parametres generaux" });
		assert.deepEqual(Object.fromEntries(tabs.slug), { en: "settings", fr: "preferences" });
		response = await call(`${tabsId}?locale=de`, "PATCH", { name: "Einstellungen" });
		assert.equal(response.status, 200);
		updatedElement = await response.json();
		assert.equal(updatedElement.name, "Einstellungen");
		assert.deepEqual(Object.fromEntries(tabs.name), { en: "Settings", fr: "Parametres generaux", de: "Einstellungen" });
		response = await call(`${tabsId}?locale=it`, "PATCH", { name: "Impostazioni" });
		assert.equal(response.status, 400);
		response = await call(tabsId, "PATCH", { name: "Default locale update" });
		updatedElement = await response.json();
		assert.equal(updatedElement.name, "Default locale update");
		assert.deepEqual(Object.fromEntries(tabs.name), {
			en: "Default locale update",
			fr: "Parametres generaux",
			de: "Einstellungen"
		});

		response = await call(`${tabsId}?locale=fr`);
		const localizedElement = await response.json();
		assert.equal(localizedElement.name, "Parametres generaux");
		assert.equal(localizedElement.slug, "preferences");
		assert.equal(localizedElement.type, "Tabs");
		assert.equal(localizedElement.layout, "l('Francais')");
		response = await call(`?uuid=${tabsId}`);
		assert.equal(response.status, 400);

		response = await call(`${tabsId}/options`);
		assert.deepEqual((await response.json()).map((option) => option.ref), ["general"]);
		response = await call(`${tabsId}/options`, "PUT", [
			{ name: { en: "Details", fr: "Details-fr" }, ref: "details", parameters: "mode=edit" }
		]);
		assert.equal(response.status, 200);
		assert.deepEqual((await response.json()).map((option) => option.name.en), ["Details"]);
		response = await call(`${tabsId}/options?locale=fr`, "PATCH", { path: [0], name: "Details francais" });
		assert.equal(response.status, 200);
		let updatedOptions = await response.json();
		assert.deepEqual(updatedOptions[0].name, { en: "Details", fr: "Details francais" });
		response = await call(`${tabsId}/options?locale=de`, "PATCH", { path: [0], name: "Details deutsch" });
		updatedOptions = await response.json();
		assert.deepEqual(updatedOptions[0].name, { en: "Details", fr: "Details francais", de: "Details deutsch" });

		response = await call(`${portalId}/connectors`);
		assert.equal(response.status, 403, "developer users cannot manage the root-only portal");
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/connectors`);
		assert.deepEqual(await response.json(), { main: "json" });
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/connectors`, "PUT", { main: "objects" });
		assert.deepEqual(await response.json(), { main: "objects" });
		response = await callAs({ roles: ["administrator"] }, `${portalId}/connectors`);
		assert.equal(response.status, 403);

		response = await call(`${portalId}/roles`);
		assert.equal(response.status, 403);
		response = await call(`${portalId}/roles`, "POST", { role: "editors" });
		assert.equal(response.status, 403);
		response = await call(`${portalId}/roles`, "POST", { role: "developer" });
		assert.equal(response.status, 403);
		portal.visibility.set("developer", true);
		response = await call(`${portalId}/roles`);
		assert.ok((await response.json()).includes("developer"));
		response = await call(`${portalId}/roles`, "POST", { role: "blocked" });
		assert.equal(response.status, 403, "portal route cannot bypass role management permissions");
		response = await callAs({ roles: ["leaddeveloper"] }, `${portalId}/roles`, "POST", { role: "portal-role" });
		assert.equal(response.status, 201);
		response = await call("", "POST", {
			parentId: portalId,
			element: { type: "Page", children: [{ type: "Text", visibility: { guest: true } }] }
		});
		assert.equal(response.status, 403, "nested element creation cannot bypass visibility permissions");
		response = await call("", "POST", {
			parentId: portalId,
			element: { type: "Page", visibility: { guest: true } }
		});
		assert.equal(response.status, 403, "element creation cannot bypass visibility permissions");
		portal.visibility.delete("developer");

		tabs.visibility.delete("developer");
		response = await call(`${tabsId}/options`);
		assert.equal(response.status, 403, "a child inherits the portal's Developer-role denial");
	} finally {
		STWIndex.delete(tabsId);
		STWIndex.delete(portalId);
		if (previousRolesPath === undefined) delete process.env.ROLES;
		else process.env.ROLES = previousRolesPath;
		if (previousUsersPath === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsersPath;
		await rm(securityDir, { recursive: true, force: true });
	}
});

test("WBOL tree reports effective visibility for requested roles without changing access", async () => {
	const portal = new STWPortal({ uuid: "tree-visibility-portal" });
	const area = new STWArea({ uuid: "tree-visibility-area", visibility: { developer: true, foo: true, fee: false } });
	const page = new STWPage({ uuid: "tree-visibility-page" });
	const denied = new STWPage({ uuid: "tree-visibility-denied", visibility: { foo: false, fee: false } });
	const content = new STWContent({ uuid: "tree-visibility-content", subtype: "Text", section: "main" });
	const hidden = new STWPage({ uuid: "tree-visibility-hidden", visibility: { developer: false, foo: true } });
	area.parent = portal;
	page.parent = area;
	denied.parent = area;
	content.parent = denied;
	hidden.parent = area;
	portal.children.push(area);
	area.children.push(page, denied, hidden);
	denied.children.push(content);
	content.blocked = "alice";
	const session = { roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const call = async (query = "") => {
		const response = await handleWbolApi(new Request(`http://localhost/wbol${query}`), session);
		assert.equal(response.status, 200);
		return response.json();
	};
	try {
		const tree = await call("?roles=foo+fee");
		const [returnedArea] = tree.children;
		const [returnedPage, returnedDenied] = returnedArea.children;
		const [returnedContent] = returnedDenied.children;
		assert.equal(tree.visibility, 0);
		assert.equal(returnedArea.visibility, 1);
		assert.equal(returnedPage.visibility, 3);
		assert.equal(returnedDenied.visibility, 0);
		assert.equal(returnedContent.visibility, 2);
		assert.equal(returnedArea.blocked, "");
		assert.equal(returnedContent.blocked, "alice");
		assert.equal(returnedContent.section, "main");
		assert.equal("section" in returnedArea, false);
		assert.deepEqual(returnedArea.children.map((child) => child.uuid), [page.uuid, denied.uuid]);

		const defaultTree = await call();
		assert.equal(defaultTree.children[0].visibility, 1);
		assert.equal(defaultTree.children[0].children[1].children[0].visibility, 3);
		assert.equal((await call("?roles=")).children[0].visibility, 1);
		assert.equal((await call("?roles=fee")).children[0].visibility, 0);
		assert.equal((await call("?roles=fee+foo")).children[0].visibility, 1);
		portal.mainpage = page.uuid;
		assert.equal((await call("?roles=fee")).children[0].children[0].visibility, 1);
		assert.deepEqual(session.roles, ["developer"]);
		const forbidden = await handleWbolApi(new Request("http://localhost/wbol?roles=developer"), { roles: ["guest"], portal });
		assert.equal(forbidden.status, 403);
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("tab instances route selections independently and preserve panels when closing other tabs", async () => {
	const tabs = new STWTabs({
		uuid: "isolated-tabs", options: [{ ref: "one" }, { ref: "two" }]
	});
	tabs.getLayout = () => ({ render: async () => ({ settings: new Map() }) });
	const elements = new Map(["one", "two"].map(id => {
		const element = new STWContent({ uuid: id, name: { en: id } });
		element.isVisible = () => 1;
		return [id, element];
	}));
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]), portal: { find: (_, ref) => elements.get(ref) } };
	const request = new Request("http://localhost/");
	const first = await tabs.render(request, session, { fields: [] });
	const second = await tabs.render(request, session, { fields: [] });
	assert.notEqual(first.match(/<article id="([^"]+)"/)[1], second.match(/<article id="([^"]+)"/)[1]);
	const script = first.match(/<script name="STWTabs"[^>]*>([\s\S]*?)<\/script>/)[1];
	const sent = [];
	let counter = 0;
	const context = {
		document: { createElement: () => ({}) },
		crypto: { randomUUID: () => String(++counter) },
		_newId: (id, prefix) => prefix + id,
		stwWS: { send: message => sent.push(JSON.parse(message)) }
	};
	runInNewContext(script, context);
	function makeInstance() {
		const panel = { hidden: false, replacements: [], replaceChildren(...children) { this.replacements.push(children); } };
		let listener;
		function createTab(ref, selected) {
			const node = { selected, removed: false };
			Object.assign(node, {
				classList: {
					contains: name => name === "stwSelected" && node.selected,
					add: () => { node.selected = true; },
					remove: () => { node.selected = false; }
				},
				hasAttribute: name => name === "data-ref", getAttribute: () => ref,
				closest: () => node, remove: () => { node.removed = true; },
				click: () => listener({ target: node, currentTarget: dl, stopImmediatePropagation() {} })
			});
			return node;
		}
		const one = createTab("one", true), two = createTab("two", false);
		one.nextElementSibling = two;
		two.previousElementSibling = one;
		const dl = {
			classList: {
				toggle() {},
				contains: () => false
			},
			addEventListener: (_, fn) => { listener = fn; },
			querySelector: selector => selector === "dd" ? panel : [one, two].find(node => node.selected && !node.removed)
		};
		context.fnSTWTabs({ closest: () => ({ querySelector: () => dl }) });
		return { one, two, panel, listener: event => listener({ ...event, currentTarget: dl, stopImmediatePropagation() {} }) };
	}
	const a = makeInstance(), b = makeInstance();
	a.two.click();
	b.two.click();
	assert.deepEqual(sent.map(message => message.options.placeholder), ["c1", "c2"]);
	a.two.click();
	assert.equal(sent.length, 2);
	assert.equal(a.panel.hidden, true);
	a.two.click();
	assert.equal(a.panel.hidden, false);
	assert.equal(a.panel.replacements.length, 1);
	a.two.click();
	a.one.click();
	assert.equal(a.panel.hidden, false);
	assert.equal(sent.at(-1).resource, "one");
	a.listener({ target: { tagName: "I", classList: { contains: () => true }, closest: () => a.one } });
	assert.equal(a.one.removed, true);
	assert.equal(a.panel.replacements.length, 3);
	assert.equal(b.panel.replacements.length, 1);
	b.two.click();
	assert.equal(b.panel.hidden, true);
	b.listener({ target: { tagName: "I", classList: { contains: () => true }, closest: () => b.two } });
	assert.equal(b.two.removed, true);
	assert.equal(b.panel.hidden, false);
	assert.equal(b.one.selected, true);
	assert.equal(sent.at(-1).resource, "one");
});

test("saving a Studio editor closes only that editor and refreshes the tree", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const listeners = {};
	let closed = 0, refreshed = 0;
	const context = {
		window: { addEventListener() {}, location: { href: "http://localhost/stws", assign: () => assert.fail("page reloaded") } },
		document: { addEventListener: (type, listener) => { listeners[type] = listener; } },
		sessionStorage: { getItem: () => "x1" },
		FormData: class { set() {} has() { return false; } },
		URL, fetch: async () => ({ ok: true }),
		_stwRefreshStudioTree: () => { refreshed++; }
	};
	context.window.self = context.window.top = context.window;
	runInNewContext(source, context);
	await listeners.submit({
		target: { id: "stwFA", querySelector: () => null, closest: () => ({ close: () => { closed++; } }), action: "" },
		submitter: { dataset: { stwActionToken: "token" }, value: "stwupdate", closest: () => null },
		preventDefault() {}
	});
	assert.equal(closed, 1);
	assert.equal(refreshed, 1);
});

test("overlapping content resource loads initialize each connected script once", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const calls = [], resources = [];
	const nodes = [];
	const node = (type, name) => ({
		type, isConnected: true, src: "", textContent: "", attributes: [],
		getAttribute: attribute => attribute === "href" ? "/leaflet.css" : null,
		onload: () => calls.push(name),
		remove() { this.isConnected = false; }
	});
	const root = {
		querySelectorAll: selector => nodes.filter(item => item.isConnected &&
			item.type === (selector === "script" ? "script" : "link"))
	};
	const context = {
		window: { addEventListener() {} },
		document: {
			body: root, baseURI: "http://localhost/", addEventListener() {},
			head: { querySelectorAll: () => [], appendChild: resource => resources.push(resource) },
			createElement: () => ({
				listeners: {}, setAttribute() {},
				addEventListener(type, listener) { this.listeners[type] = listener; }
			})
		},
		URL, Event, sessionStorage: { getItem: () => "x1" }
	};
	runInNewContext(source, context);
	const link = node("link", "stylesheet"), first = node("script", "first");
	nodes.push(link, first);
	const loading = context._stwLoadContentResources();
	await Promise.resolve();
	const overlapping = context._stwLoadContentResources();
	nodes.push(node("script", "second"));
	resources[0].listeners.load();
	await Promise.all([loading, overlapping]);
	assert.deepEqual(calls, ["stylesheet", "first", "second"]);
	assert.equal(resources.length, 1);
});

test("content resource loads skip replaced scripts and continue after failures", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const calls = [], resources = [];
	const nodes = [];
	const node = (type, name) => ({
		type, isConnected: true, src: "", textContent: "", attributes: [],
		getAttribute: attribute => attribute === "href" ? `/${name}.css` : null,
		onload: () => calls.push(name),
		remove() { this.isConnected = false; }
	});
	const root = {
		querySelectorAll: selector => nodes.filter(item => item.isConnected &&
			item.type === (selector === "script" ? "script" : "link"))
	};
	const context = {
		window: { addEventListener() {} },
		document: {
			body: root, baseURI: "http://localhost/", addEventListener() {},
			head: { querySelectorAll: () => [], appendChild: resource => resources.push(resource) },
			createElement: () => ({
				listeners: {}, setAttribute() {},
				addEventListener(type, listener) { this.listeners[type] = listener; }
			})
		},
		URL, sessionStorage: { getItem: () => "x1" }, Event
	};
	runInNewContext(source, context);
	const link = node("link", "stylesheet"), stale = node("script", "stale");
	nodes.push(link, stale);
	const loading = context._stwLoadContentResources();
	await Promise.resolve();
	stale.remove();
	nodes.push(node("script", "replacement"));
	const overlapping = context._stwLoadContentResources();
	resources[0].listeners.load();
	await Promise.all([loading, overlapping]);
	assert.deepEqual(calls, ["stylesheet", "replacement"]);

	nodes.push(node("link", "failed"));
	const failed = context._stwLoadContentResources();
	const rejection = assert.rejects(failed, /Failed to load content link/);
	await Promise.resolve();
	nodes.push(node("script", "after-failure"));
	const next = context._stwLoadContentResources();
	resources[1].listeners.error();
	await Promise.all([rejection, next]);
	assert.deepEqual(calls, ["stylesheet", "replacement", "after-failure"]);
});

test("content rendering errors replace their content, while editor errors remain in their dialogs", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const dialogs = [];
	const insertions = [], removed = [];
	const node = id => ({
		id,
		insertAdjacentHTML: (position, html) => insertions.push({ id, position, html }),
		remove: () => removed.push(id)
	});
	const pending = node("pending"), existing = node("existing"), hidden = node("hidden"), section = node("main");
	section.querySelectorAll = () => [];
	const body = {
		querySelectorAll: () => [],
		insertAdjacentHTML() {
			const dialog = {
				dataset: {}, addEventListener() {},
				showModal() { this.modal = true; },
				show() { this.modeless = true; }
			};
			dialogs.push(dialog);
			this.lastElementChild = dialog;
		}
	};
	const document = {
		body, addEventListener() {},
		getElementById: id => ({ pending, existing, hidden, main: section })[id]
	};
	const window = { addEventListener() {}, location: { protocol: "http:", host: "localhost" } };
	window.self = window.top = window;
	let socket;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const context = {
		window, document, WebSocket: FakeWebSocket, sessionStorage: { getItem: () => "x1" },
		MutationObserver: class { observe() {} }
	};
	runInNewContext(source, context);
	context.stwStartWebsocket();
	await socket.onmessage({ data: JSON.stringify({
		method: "PUT", error: true, placeholder: "pending", body: "<article>Error</article>"
	}) });
	await socket.onmessage({ data: JSON.stringify({
		method: "PUT", error: true, id: "existing", section: "main", body: "<article>Replacement</article>"
	}) });
	await socket.onmessage({ data: JSON.stringify({
		method: "PUT", error: true, id: "new", section: "main", sequence: 1, body: "<article>New</article>"
	}) });
	await socket.onmessage({ data: JSON.stringify({ method: "DELETE", error: true, id: "hidden", body: "" }) });
	assert.deepEqual(removed, ["pending", "existing", "hidden"]);
	assert.deepEqual(insertions.map(({ id, position }) => [id, position]), [
		["pending", "afterend"], ["existing", "afterend"], ["main", "afterbegin"]
	]);
	assert.equal(dialogs.length, 0);
	await socket.onmessage({ data: JSON.stringify({
		method: "PUT", error: true, section: "modeless", studioBlockToken: "lock-token", body: "<article>Error</article>"
	}) });
	assert.equal(dialogs.length, 1);
	assert.equal(dialogs[0].modeless, true);
	assert.equal(dialogs[0].dataset.stwBlockToken, "lock-token");
});

test("modeless Studio editors with the same content id open independently", async () => {
	const source = await readFile("./public/scripts/stwClient.js", "utf8");
	const dialogs = [];
	const released = [], alerts = [];
	const body = {
		querySelectorAll: () => [],
		insertAdjacentHTML() {
			const dialog = { dataset: {}, addEventListener() {}, show() { this.open = true; } };
			dialogs.push(dialog);
			this.lastElementChild = dialog;
		}
	};
	const document = {
		body, location: { pathname: "/stws" },
		addEventListener() {}, querySelectorAll: () => [],
		getElementById: () => ({ insertAdjacentHTML: () => assert.fail("existing editor was replaced") })
	};
	const window = {
		addEventListener() {}, alert: message => alerts.push(message),
		location: { protocol: "http:", host: "localhost", search: "" }
	};
	window.self = window.top = window;
	let socket;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const context = {
		window, document, WebSocket: FakeWebSocket,
		sessionStorage: { getItem: () => "x1" },
		_stwReleaseBlock: async token => released.push(token),
		MutationObserver: class { observe() {} }
	};
	runInNewContext(source, context);
	context.stwStartWebsocket();
	for (const token of ["first", "second"]) {
		await socket.onmessage({ data: JSON.stringify({
			method: "PUT", id: "editor", section: "modeless", studioBlockToken: token, body: "<article></article>"
		}) });
	}
	assert.equal(dialogs.length, 2);
	assert.deepEqual(dialogs.map(dialog => dialog.dataset.stwBlockToken), ["first", "second"]);
	assert.ok(dialogs.every(dialog => dialog.open && dialog.dataset.stwEditor === "true"));
	await socket.onmessage({ data: JSON.stringify({ method: "DELETE", id: "editor", studioBlockToken: "failed" }) });
	assert.deepEqual(released, ["failed"]);
	assert.deepEqual(alerts, ["Could not open the Studio editor."]);
	assert.equal(dialogs.length, 2);
});

test("Studio broadcasts lock transitions only to authorized connections", async () => {
	const portal = new STWPortal({ uuid: "broadcast-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "broadcast-area", visibility: { developer: true } });
	const page = new STWPage({ uuid: "broadcast-page" });
	area.parent = portal;
	page.parent = area;
	STWIndex.set(page.uuid, page);
	const alice = { user: "alice", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const bob = { user: "bob", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const guest = { user: "guest", roles: ["guest"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const aliceMessages = [], bobMessages = [], guestMessages = [];
	const connect = (session, messages) => registerStudioConnection({
		readyState: 1,
		send: (message, callback) => { messages.push(JSON.parse(message)); callback(); }
	}, session);
	const disconnect = [connect(alice, aliceMessages), connect(bob, bobMessages), connect(guest, guestMessages)];
	const call = (path, method) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, { method }), alice);
	try {
		const first = await (await call(`${page.uuid}/block`, "POST")).json();
		const second = await (await call(`${page.uuid}/block`, "POST")).json();
		assert.deepEqual(aliceMessages, [{ method: "STW_BLOCK", id: page.uuid, blocked: true, own: true }]);
		assert.deepEqual(bobMessages, [{ method: "STW_BLOCK", id: page.uuid, blocked: true, own: false }]);
		assert.deepEqual(guestMessages, []);
		await call(`${page.uuid}/block?token=${first.token}`, "DELETE");
		assert.equal(bobMessages.length, 1);
		await call(`${page.uuid}/block?token=${second.token}`, "DELETE");
		assert.deepEqual(bobMessages[1], { method: "STW_BLOCK", id: page.uuid, blocked: false, own: false });
	} finally {
		disconnect.forEach(remove => remove());
		STWIndex.delete(page.uuid);
	}
});

test("Studio block updates change the matching tree badge", async () => {
	const source = await readFile("./public/scripts/stwClientStudio.js", "utf8");
	const badge = { hidden: true, setAttribute(name, value) { this[name] = value; } };
	const anchor = {
		dataset: { uuid: "page-1" },
		closest: () => ({ firstElementChild: { querySelector: () => badge } })
	};
	const sent = [];
	let tree = null;
	const context = {
		window: { addEventListener() {}, location: { search: "" } },
		WebSocket: { OPEN: 1 },
		stwWS: { readyState: 1, send: message => sent.push(JSON.parse(message)) },
		document: {
			addEventListener() {},
			getElementById: () => tree
		}
	};
	runInNewContext(source, context);
	context._stwStudioBlockChanged({ id: "page-1", blocked: true, own: false });
	tree = { querySelectorAll: () => [anchor] };
	context._stwStudioApplyBlockStates();
	assert.equal(badge.hidden, false);
	assert.match(badge.className, /fa-lock$/);
	context._stwStudioBlockChanged({ id: "page-1", blocked: true, own: true });
	assert.match(badge.className, /fa-lock-open$/);
	context._stwStudioBlockChanged({ id: "page-1", blocked: false, own: false });
	assert.equal(badge.hidden, true);
	context._stwRefreshStudioTree();
	assert.equal(sent[0].resource, "c6TC0s1xSa5NgDIgMyCbIhL");
});

test("WBOL element blocks protect edits until every owner token is released", async () => {
	const portal = new STWPortal({ uuid: "block-test-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "block-test-area", visibility: { developer: true, seo: true } });
	const page = new STWPage({ uuid: "block-test-page" });
	area.parent = portal;
	page.parent = area;
	portal.children.push(area);
	area.children.push(page);
	STWIndex.set(area.uuid, area);
	STWIndex.set(page.uuid, page);
	const alice = { user: "alice", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const bob = { user: "bob", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const seo = { user: "seo", roles: ["seo"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const call = (session, path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}), session
	);
	try {
		const first = await (await call(alice, `${page.uuid}/block`, "POST")).json();
		const second = await (await call(alice, `${page.uuid}/block`, "POST")).json();
		assert.equal(first.blocked, "alice");
		assert.ok(first.token);
		assert.notEqual(first.token, second.token);
		assert.deepEqual(await (await call(bob, `${page.uuid}/block`, "POST")).json(), { blocked: "alice", token: null });
		assert.equal((await (await call(seo, page.uuid)).json()).blocked, "alice");
		assert.equal((await call(bob, page.uuid, "PATCH", { name: "Blocked" })).status, 409);
		assert.equal((await call(bob, area.uuid, "DELETE")).status, 409);
		assert.equal((await call(bob, `${page.uuid}/block?token=${first.token}`, "DELETE")).status, 404);
		assert.equal((await call(alice, `${page.uuid}/block?token=${first.token}`, "DELETE")).status, 204);
		assert.equal(page.blocked, "alice");
		assert.equal((await call(alice, page.uuid, "PATCH", { name: "Allowed" })).status, 200);
		assert.equal((await call(alice, `${page.uuid}/block?token=${second.token}`, "DELETE")).status, 204);
		assert.equal(page.blocked, "");
		assert.equal((await call(bob, page.uuid, "PATCH", { name: "Released" })).status, 200);
		const seoBlock = await (await call(seo, `${page.uuid}/block`, "POST")).json();
		assert.equal(seoBlock.blocked, "seo");
		assert.ok(seoBlock.token);
		assert.equal((await call(seo, `${page.uuid}/block?token=${seoBlock.token}`, "DELETE")).status, 204);
	} finally {
		STWIndex.delete(page.uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("SEO users can edit only locale-sensitive metadata on SEO-visible elements", async () => {
	const portalId = `seo-portal-${Date.now()}`;
	const seoId = `seo-content-${Date.now()}`;
	const hiddenId = `hidden-content-${Date.now()}`;
	const portal = new STWPortal({
		uuid: portalId,
		langs: ["en", "fr", "de"],
		visibility: { seo: true }
	});
	const content = new STWText({
		uuid: seoId,
		subtype: "Text",
		section: "main",
		name: { en: "Original", fr: "Originale" },
		slug: { en: "original", fr: "originale" },
		description: { en: "Old description" },
		visibility: { seo: true }
	});
	const hidden = new STWContent({
		uuid: hiddenId,
		subtype: "Text",
		name: { en: "Hidden" }
	});
	portal.children.push(content, hidden);
	content.parent = portal;
	content.blocked = "editor";
	hidden.parent = portal;
	STWIndex.set(seoId, content);
	STWIndex.set(hiddenId, hidden);
	const session = { user: "editor", roles: ["seo"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const call = (path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		session
	);
	try {
		const treeResponse = await call("");
		assert.equal(treeResponse.status, 200);
		const tree = await treeResponse.json();
		assert.deepEqual(tree.children.map((child) => child.uuid), [seoId]);
		assert.equal(tree.children[0].visibility, 1);
		assert.equal(tree.children[0].blocked, "editor");
		assert.equal(tree.children[0].section, "main");
		assert.equal(tree.children[0].icon, "align-left");
		assert.equal("options" in tree.children[0], false);
		const otherRoles = await (await call("?roles=guest")).json();
		assert.deepEqual(otherRoles.children.map((child) => child.uuid), [seoId]);
		assert.equal(otherRoles.children[0].visibility, 2);

		let response = await call(seoId);
		assert.equal(response.status, 200);
		const localized = await (await call(`${seoId}?locale=de`)).json();
		assert.equal(localized.name, "Original");
		assert.equal(localized.icon, "align-left");
		const exact = await (await call(`${seoId}?locale=de&fallback=false`)).json();
		assert.equal(exact.name, "");
		assert.equal(exact.slug, "");
		assert.equal(exact.description, "");
		response = await call(seoId, "PATCH", {
			name: { en: "Search optimized", fr: "Optimisee pour la recherche", de: "Suchoptimiert" },
			slug: { en: "search-optimized", fr: "optimisee-recherche", de: "suchoptimiert" },
			description: { en: "Updated description", fr: "Description mise a jour" }
		});
		assert.equal(response.status, 200);
		const updated = await response.json();
		assert.equal(updated.name, "Search optimized");
		assert.equal(updated.slug, "search-optimized");
		assert.equal(updated.description, "Updated description");
		assert.equal("visibility" in updated, false);
		response = await call(`${seoId}?locale=fr`);
		const frenchElement = await response.json();
		assert.equal(frenchElement.name, "Optimisee pour la recherche");
		assert.equal(frenchElement.slug, "optimisee-recherche");
		assert.equal(frenchElement.description, "Description mise a jour");

		response = await call(seoId, "PATCH", { name: { en: "No unauthorized updates" }, position: 0 });
		assert.equal(response.status, 403);
		response = await call(seoId, "PATCH", { visibility: { developer: true } });
		assert.equal(response.status, 403);
		response = await call(hiddenId);
		assert.equal(response.status, 403);
		response = await call(`${seoId}/options`);
		assert.equal(response.status, 403);
		response = await call("", "POST", { parentId: portalId, element: { type: "Area" } });
		assert.equal(response.status, 403);
		response = await call(seoId, "DELETE");
		assert.equal(response.status, 403);
	} finally {
		STWIndex.delete(seoId);
		STWIndex.delete(hiddenId);
		STWIndex.delete(portalId);
	}
});

test("deployed project webbaselets are visible as specified and protected from edits", async () => {
	const oldDeployed = process.env.DEPLOYED;
	const portal = new STWPortal({ uuid: "deployed-test-portal", langs: ["en"] });
	const common = new STWArea({ uuid: "deployed-test-common" });
	const studio = new STWArea({ uuid: "deployed-test-studio", visibility: { developer: true } });
	const commonTabs = new STWTabs({ uuid: "deployed-test-tabs", subtype: "Tabs", options: [] });
	const studioPage = new STWPage({ uuid: "deployed-test-page" });
	common.parent = portal;
	studio.parent = portal;
	commonTabs.parent = common;
	studioPage.parent = studio;
	common.children.push(commonTabs);
	studio.children.push(studioPage);
	portal.children.push(common, studio);
	registerWebbaselet(common, "common");
	registerWebbaselet(studio, "studio");
	for (const element of [common, studio, commonTabs, studioPage]) STWIndex.set(element.uuid, element);
	const session = { roles: ["developer", "leaddeveloper"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const call = (path, method = "GET", body) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body)
	}), session);
	try {
		process.env.DEPLOYED = "true";
		let tree = await (await call("")).json();
		assert.ok(tree.children.some((item) => item.uuid === common.uuid && item.children[0].uuid === commonTabs.uuid));
		assert.equal(tree.children.some((item) => item.uuid === studio.uuid), false);
		assert.equal((await call(common.uuid)).status, 200);
		const commonResponse = await call(commonTabs.uuid);
		assert.equal(commonResponse.status, 200);
		assert.equal((await commonResponse.json()).readonly, "true");
		assert.equal((await call(commonTabs.uuid, "PATCH", { name: "Changed" })).status, 403);
		assert.equal((await call(studioPage.uuid, "DELETE")).status, 403);
		assert.equal((await call("", "POST", { parentId: common.uuid, element: { type: "Page" } })).status, 403);
		assert.equal((await call(`${commonTabs.uuid}/visibility`, "PATCH", { user: true })).status, 403);
		assert.equal((await call(`${commonTabs.uuid}/options`, "PUT", [])).status, 403);
		assert.throws(() => captureRevision(commonTabs), /read-only/);
		assert.throws(() => applyPersistentChanges(commonTabs, "en", { name: "Changed" }, {}), /read-only/);
		commonTabs.visibility.set("test-managed-role", true);
		assert.equal((await call("roles/test-managed-role", "PATCH", { role: "renamed" })).status, 403);
		assert.equal((await call("roles/test-managed-role", "DELETE")).status, 403);
		process.env.DEPLOYED = "false";
		tree = await (await call("")).json();
		assert.ok(tree.children.some((item) => item.uuid === studio.uuid && item.children[0].uuid === studioPage.uuid));
		assert.equal((await (await call(commonTabs.uuid)).json()).readonly, undefined);
		assert.equal((await call(commonTabs.uuid, "PATCH", { name: "Changed" })).status, 200);
		assert.equal((await call(studioPage.uuid, "PATCH", { name: "Changed" })).status, 200);
		delete process.env.DEPLOYED;
		assert.equal((await call(commonTabs.uuid, "PATCH", { name: "Denied" })).status, 403);
	} finally {
		if (oldDeployed === undefined) delete process.env.DEPLOYED;
		else process.env.DEPLOYED = oldDeployed;
		for (const element of [portal, common, studio, commonTabs, studioPage]) STWIndex.delete(element.uuid);
	}
});

test("role assignments respect administrator, LeadDeveloper, and root boundaries", async () => {
	const previousRolesPath = process.env.ROLES;
	const previousUsersPath = process.env.USERS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-role-assignment-"));
	const element = new STWContent({ uuid: `role-test-${Date.now()}`, subtype: "Text" });
	STWIndex.set(element.uuid, element);
	try {
		process.env.ROLES = join(directory, "roles.json");
		process.env.USERS = join(directory, "users.json");
		await writeFile(process.env.USERS, "[]");

		const listedRoles = await handleWbolApi(
			new Request("http://localhost/wbol/roles/visibility"),
			{ roles: ["developer"] }
		);
		const roles = await listedRoles.json();
		for (const role of ["root", "administrator", "guest", "user", "developer", "leaddeveloper", "seo"]) {
			assert.ok(roles.includes(role), `mandatory role ${role} is listed`);
		}
		for (const role of ["administrators", "guests", "users", "developers", "leaddevelopers"]) {
			assert.equal(roles.includes(role), false, `legacy role ${role} is no longer listed`);
		}
		assert.ok(roles.includes("seo"));
		assert.equal(roles.includes("translators"), false);

		const request = (path, method, body, roles) => handleWbolApi(
			new Request(`http://localhost/wbol/${path}`, {
				method,
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body)
			}),
			{ roles }
		);
		const managementRoles = await request("roles", "GET", undefined, ["leaddeveloper"]);
		const customRoles = await managementRoles.json();
		for (const role of ["root", "administrator", "guest", "user", "developer", "leaddeveloper", "seo"]) {
			assert.equal(customRoles.includes(role), false, `mandatory role ${role} is hidden in management`);
		}
		for (const role of ["administrator", "developer"]) {
			assert.equal((await request("roles", "GET", undefined, [role])).status, 403);
			assert.equal((await request("roles", "POST", { role: "blocked" }, [role])).status, 403);
		}
		assert.equal((await request("roles/visibility", "GET", undefined, ["guest"])).status, 403);
		assert.equal((await request("roles", "POST", { role: "editors" }, ["leaddeveloper"])).status, 201);
		assert.ok((await (await request("roles", "GET", undefined, ["leaddeveloper"])).json()).includes("editors"));
		assert.ok((await (await request("roles/visibility", "GET", undefined, ["developer"])).json()).includes("editors"));
		assert.equal((await request("users", "POST", { user: "editor", password: "pass", roles: ["editors"] }, ["administrator"])).status, 201);
		assert.equal((await request(`${element.uuid}/visibility`, "PATCH", { editors: true }, ["leaddeveloper"])).status, 200);
		assert.equal((await request("roles/developer", "PATCH", { role: "renamed" }, ["leaddeveloper"])).status, 409);
		assert.equal((await request("roles/developer", "DELETE", undefined, ["leaddeveloper"])).status, 409);
		assert.equal((await request("roles/editors", "PATCH", { role: "writers" }, ["leaddeveloper"])).status, 200);
		assert.equal(element.visibility.get("writers"), true);
		assert.equal((await STWSecurity.listUsers()).find((user) => user.user === "editor").roles, "writers");
		assert.equal((await request("roles/writers", "DELETE", undefined, ["leaddeveloper"])).status, 204);
		assert.equal(element.visibility.has("writers"), false);
		assert.equal((await STWSecurity.listUsers()).find((user) => user.user === "editor").roles, "");
		assert.equal((await request("roles", "POST", { role: "root-managed" }, ["root"])).status, 201);
		assert.equal((await request("roles/root-managed", "DELETE", undefined, ["root"])).status, 204);

		for (const role of ["root", "developer", "leaddeveloper", "seo"]) {
			const response = await request("users", "POST", { user: `admin-${role}`, password: "pass", roles: [role] }, ["administrator"]);
			assert.equal(response.status, 403, `administrator cannot assign ${role}`);
		}

		const created = await request("users", "POST", { user: "developer", password: "pass", roles: ["user"] }, ["administrator"]);
		assert.equal(created.status, 201);
		const assigned = await request("users/developer", "PATCH", { roles: ["developer", "leaddeveloper"] }, ["root"]);
		assert.equal(assigned.status, 200);
		assert.equal((await assigned.json()).roles, "developer,leaddeveloper");

		const rootSeoAssignment = await request("users/developer", "PATCH", { roles: ["developer", "leaddeveloper", "seo"] }, ["root"]);
		assert.equal(rootSeoAssignment.status, 200, "root can manage any role");

		const leadAssignment = await request("users/developer/seo", "PATCH", { enabled: true }, ["leaddeveloper"]);
		assert.deepEqual(await leadAssignment.json(), { user: "developer", role: "seo", enabled: true });
		const administratorRemoval = await request("users/developer", "PATCH", { roles: ["user"] }, ["administrator"]);
		assert.equal(administratorRemoval.status, 403, "administrator cannot revoke SEO assignments");
		const leadDeveloperRevocation = await request("users/developer/developer", "PATCH", { enabled: false }, ["leaddeveloper"]);
		assert.deepEqual(await leadDeveloperRevocation.json(), { user: "developer", role: "developer", enabled: false });
		const leadDeveloperGrant = await request("users/developer/developer", "PATCH", { enabled: true }, ["leaddeveloper"]);
		assert.deepEqual(await leadDeveloperGrant.json(), { user: "developer", role: "developer", enabled: true });
		const leadRevocation = await request("users/developer/seo", "PATCH", { enabled: false }, ["leaddeveloper"]);
		assert.deepEqual(await leadRevocation.json(), { user: "developer", role: "seo", enabled: false });
		const leadGrant = await request("users/developer/seo", "PATCH", { enabled: true }, ["leaddeveloper"]);
		assert.deepEqual(await leadGrant.json(), { user: "developer", role: "seo", enabled: true });
		const administratorSeoRoute = await request("users/developer/seo", "PATCH", { enabled: true }, ["administrator"]);
		assert.equal(administratorSeoRoute.status, 403);
		const administratorDeveloperRoute = await request("users/developer/developer", "PATCH", { enabled: true }, ["administrator"]);
		assert.equal(administratorDeveloperRoute.status, 403);
		const rootSeoRoute = await request("users/developer/seo", "PATCH", { enabled: true }, ["root"]);
		assert.equal(rootSeoRoute.status, 200);
	} finally {
		STWIndex.delete(element.uuid);
		if (previousRolesPath === undefined) delete process.env.ROLES;
		else process.env.ROLES = previousRolesPath;
		if (previousUsersPath === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsersPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("Node connector runs WBPL-expanded queries and actions and reports failures", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const previousSecret = process.env.STW_TEST_CONNECTOR_SECRET;
	const previousDeployed = process.env.DEPLOYED;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-node-connector-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, JSON.stringify([{ id: "node", name: "Node scripts", type: "node", host: process.execPath }]));
	process.env.CONNECTORS = connectorsPath;
	process.env.STW_TEST_CONNECTOR_SECRET = "not for the launcher";
	process.env.DEPLOYED = "true";
	try {
		await STWConnectors.resetRuntime();
		const session = { placeholders: new Map([["@value", "hello"]]) };
		const query = await STWConnectors.execute(session, {
			connector: "node",
			query: 'const value = "@value"; console.log(JSON.stringify([{ value }]))'
		});
		assert.deepEqual(query.rows, [{ value: "hello" }]);
		const api = new STWAPI({
			uuid: "node-api", subtype: "Api", connector: "node",
			query: 'const value = "@value"; console.log(JSON.stringify({ mime: "text/plain", content: value }))'
		});
		api.visibility.set("guest", true);
		const response = await api.serve(null, { ...session, roles: ["guest"], portal: STWPortal.instance });
		assert.equal(await response.text(), "hello");
		const action = await STWConnectors.executeAction(session, "node",
			'const value = "@value"; console.log(JSON.stringify({ value }))', "POST");
		assert.deepEqual(action.rows, [{ value: "hello" }]);
		const environment = await STWConnectors.execute(session, {
			connector: "node", query: 'console.log(JSON.stringify({ exposed: "STW_TEST_CONNECTOR_SECRET" in process.env }))'
		});
		assert.deepEqual(environment.rows, [{ exposed: false }]);
		await assert.rejects(STWConnectors.execute(session, {
			connector: "node", query: 'throw new Error("node failure")'
		}), /node failure/);
		STWConnectors.connectors.set("unconfigured", { id: "unconfigured", name: "unconfigured", type: "node" });
		await assert.rejects(STWConnectors.execute(session, {
			connector: "unconfigured", query: "console.log(1)"
		}), /requires an absolute launcher path/);
		process.env.DEPLOYED = "false";
		const unrestricted = await STWConnectors.execute(session, {
			connector: "unconfigured",
			query: 'console.log(JSON.stringify({ value: process.env.STW_TEST_CONNECTOR_SECRET }))'
		});
		assert.deepEqual(unrestricted.rows, [{ value: "not for the launcher" }]);
		STWConnectors.connectors.set("ignored-launcher", {
			id: "ignored-launcher", name: "ignored-launcher", type: "node", host: join(directory, "missing-launcher")
		});
		const unrestrictedAction = await STWConnectors.executeAction(session, "ignored-launcher",
			'console.log(JSON.stringify({ value: process.env.STW_TEST_CONNECTOR_SECRET }))', "POST");
		assert.deepEqual(unrestrictedAction.rows, [{ value: "not for the launcher" }]);
		process.env.DEPLOYED = "invalid";
		await assert.rejects(STWConnectors.execute(session, {
			connector: "unconfigured", query: "console.log(1)"
		}), /DEPLOYED must be "true" or "false"/);
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		if (previousSecret === undefined) delete process.env.STW_TEST_CONNECTOR_SECRET;
		else process.env.STW_TEST_CONNECTOR_SECRET = previousSecret;
		if (previousDeployed === undefined) delete process.env.DEPLOYED;
		else process.env.DEPLOYED = previousDeployed;
		await rm(directory, { recursive: true, force: true });
	}
});

test("only root can configure a Node launcher", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const previousDeployed = process.env.DEPLOYED;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-node-admin-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	process.env.DEPLOYED = "true";
	try {
		await STWConnectors.resetRuntime();
		const create = (roles, connector) => handleWbolApi(new Request("http://localhost/wbol/connectors", {
			method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(connector)
		}), { roles });
		const connector = { id: "node", name: "node", type: "node", host: process.execPath };
		assert.equal((await create(["leaddeveloper"], connector)).status, 403);
		assert.equal((await create(["root"], { ...connector, host: "node" })).status, 400);
		assert.equal((await create(["root"], { id: "node-local", type: "node" })).status, 400);
		assert.equal((await create(["root"], connector)).status, 201);
		const response = await handleWbolApi(new Request("http://localhost/wbol/connectors/node", {
			method: "PATCH", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ type: "api", host: "https://example.test" })
		}), { roles: ["leaddeveloper"] });
		assert.equal(response.status, 403);
		const changeLauncher = await handleWbolApi(new Request("http://localhost/wbol/connectors/node", {
			method: "PATCH", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ host: process.execPath })
		}), { roles: ["leaddeveloper"] });
		assert.equal(changeLauncher.status, 403);
		const remove = await handleWbolApi(new Request("http://localhost/wbol/connectors/node", {
			method: "DELETE"
		}), { roles: ["leaddeveloper"] });
		assert.equal(remove.status, 403);
		process.env.DEPLOYED = "false";
		assert.equal((await create(["root"], { id: "node-local", type: "node" })).status, 201);
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		if (previousDeployed === undefined) delete process.env.DEPLOYED;
		else process.env.DEPLOYED = previousDeployed;
		await rm(directory, { recursive: true, force: true });
	}
});

test("LeadDeveloper manages non-Node connectors while developers can list names", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connectors-api-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, JSON.stringify([
		{ id: "sample", name: "Sample API", type: "api", host: "https://api.example.test", password: "secret" }
	]));
	process.env.CONNECTORS = connectorsPath;
	try {
		const response = await handleWbolApi(new Request("http://localhost/wbol/connectors"), { roles: ["root"] });
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), [{
			id: "sample",
			name: "Sample API",
			type: "api",
			host: "https://api.example.test",
			hasPassword: true
		}]);
		const names = await handleWbolApi(new Request("http://localhost/wbol/connectors/names"), { roles: ["developer"] });
		assert.equal(names.status, 200);
		assert.deepEqual((await names.json()).filter((item) => item.id !== "assistant"), [
			{ id: "json", name: "json" }, { id: "wbol", name: "wbol" }, { id: "sample", name: "Sample API" }
		]);
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/connectors/names"), { roles: ["guest"] })).status, 403);
		const lead = { roles: ["leaddeveloper"] };
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/connectors"), lead)).status, 200);
		const update = (method, path, body) => handleWbolApi(new Request(`http://localhost/wbol/connectors${path}`, {
			method, headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		}), lead);
		const created = await update("POST", "", { id: "extra", type: "api", host: "https://example.test" });
		assert.equal(created.status, 201);
		assert.equal((await created.json()).name, "extra");
		assert.equal((await update("POST", "", { id: "extra", name: "Other", type: "api", host: "https://example.test" })).status, 409);
		for (const id of ["json", "wbol", "assistant", "names", "reconnect"]) {
			assert.equal((await update("POST", "", { id, type: "api", host: "https://example.test" })).status, 400);
		}
		assert.equal((await update("PATCH", "/extra", { id: "changed" })).status, 400);
		assert.equal((await update("PATCH", "/extra", { name: "Renamed connector" })).status, 200);
		assert.equal(STWConnectors.connectors.get("extra").name, "Renamed connector");
		assert.equal(STWConnectors.connectors.has("Renamed connector"), false);
		const renamedChoices = await handleWbolApi(new Request("http://localhost/wbol/connectors/names"), { roles: ["developer"] });
		assert.ok((await renamedChoices.json()).some(({ id, name }) => id === "extra" && name === "Renamed connector"));
		assert.equal((await update("POST", "", { id: "another", name: "Renamed connector", type: "api", host: "https://example.test" })).status, 201);
		assert.equal((await update("DELETE", "/another")).status, 204);
		const referencingContent = new STWText({ uuid: "connector-id-reference-test", connector: "extra" });
		STWIndex.set(referencingContent.uuid, referencingContent);
		try {
			assert.equal((await update("DELETE", "/extra")).status, 409);
		} finally {
			STWIndex.delete(referencingContent.uuid);
		}
		assert.equal((await update("PATCH", "/extra", { host: "https://other.example.test" })).status, 200);
		assert.equal((await update("PATCH", "/extra", { type: "node", host: process.execPath })).status, 403);
		assert.equal((await update("DELETE", "/extra")).status, 204);
		const saveConfigurations = STWConnectors.saveConfigurations;
		STWConnectors.saveConfigurations = async (configurations) => {
			await writeFile(connectorsPath, JSON.stringify(configurations));
		};
		try {
			const windowsSql = await update("POST", "", {
				id: "windows-sql", type: "mssql", host: "localhost", database: "AdventureWorks2025",
				windowsAuth: true, odbcDriver: "ODBC Driver 18 for SQL Server"
			});
			assert.equal(windowsSql.status, 201);
			const windowsConfig = await windowsSql.json();
			assert.equal(windowsConfig.windowsAuth, true);
			assert.equal(windowsConfig.odbcDriver, "ODBC Driver 18 for SQL Server");
			assert.equal((await update("POST", "", {
				id: "invalid-windows-auth", type: "api", host: "https://example.test", windowsAuth: true
			})).status, 400);
		} finally {
			STWConnectors.saveConfigurations = saveConfigurations;
		}
		const administratorResponse = await handleWbolApi(
			new Request("http://localhost/wbol/connectors"),
			{ roles: ["administrator"] }
		);
		assert.equal(administratorResponse.status, 403);
		const legacyResponse = await handleWbolApi(
			new Request("http://localhost/wbol/datasources"),
			{ roles: ["leaddeveloper", "developer"] }
		);
		assert.equal(legacyResponse.status, 404);
		await writeFile(connectorsPath, JSON.stringify([
			{ id: "duplicate", name: "First", type: "api", host: "https://example.test" },
			{ id: "duplicate", name: "Second", type: "api", host: "https://example.test" }
		]));
		await assert.rejects(STWConnectors.getConfigurations(), /Duplicate connector ID: duplicate/);
		await STWConnectors.resetRuntime();
		await assert.rejects(STWConnectors.initialize(true), /Duplicate connector ID: duplicate/);
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("IMAP and SMTP connector settings validate and redact credentials", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-mail-connectors-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	try {
		const session = { roles: ["root"] };
		const create = async (value) => await handleWbolApi(
			new Request("http://localhost/wbol/connectors", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(value)
			}),
			session
		);
		const imap = await create({
			id: "imapApi", name: "imapApi",
			type: "imap",
			host: "imap.example.test",
			user: "mailbox@example.test",
			passwordEnv: "WEBSPINNER_TEST_IMAP_PASSWORD"
		});
		assert.equal(imap.status, 201);
		const imapConfiguration = await imap.json();
		assert.equal(imapConfiguration.port, 993);
		assert.equal(imapConfiguration.secure, true);
		assert.equal(imapConfiguration.hasPassword, true);
		assert.equal("password" in imapConfiguration, false);

		const smtp = await create({
			id: "smtpApi", name: "smtpApi",
			type: "smtp",
			host: "smtp.example.test",
			port: 587,
			secure: false,
			user: "mailer",
			passwordEnv: "WEBSPINNER_TEST_SMTP_PASSWORD",
			from: "noreply@example.test"
		});
		assert.equal(smtp.status, 201);
		const smtpConfiguration = await smtp.json();
		assert.equal(smtpConfiguration.secure, false);
		assert.equal(smtpConfiguration.from, "noreply@example.test");
		assert.equal(smtpConfiguration.hasPassword, true);

		const insecureImap = await create({
			id: "insecureImap", name: "insecureImap",
			type: "imap",
			host: "imap.example.test",
			user: "mailbox@example.test",
			password: "secret",
			secure: false
		});
		assert.equal(insecureImap.status, 400);
		const missingFrom = await create({
			id: "missingFrom", name: "missingFrom",
			type: "smtp",
			host: "smtp.example.test",
			user: "mailer",
			password: "secret"
		});
		assert.equal(missingFrom.status, 400);
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("LeadDeveloper connector reconnect resets and attempts every configured connector", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const originalConnectDatabase = STWConnectors.connectDatabase;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connector-retry-"));
	const connectorsPath = join(directory, "connectors.json");
	const originalConfigurations = [
		{ id: "mysqlsample", name: "mysqlsample", type: "mysql", host: "old-db.example.test", user: "portal", database: "portal" },
		{ id: "pgsample", name: "pgsample", type: "postgres", host: "pg.example.test", user: "portal", database: "portal" }
	];
	await writeFile(connectorsPath, JSON.stringify(originalConfigurations));
	process.env.CONNECTORS = connectorsPath;
	const connectCalls = [];
	const closed = [];
	let failReconnect = false;
	STWConnectors.connectDatabase = async (configuration) => {
		connectCalls.push(configuration);
		if (configuration.name === "mysqlsample" && failReconnect && configuration.host === "new-db.example.test") {
			throw new Error("IP access denied");
		}
		return {
			type: configuration.type,
			client: {
				end: async () => closed.push(configuration.name),
				close: async () => closed.push(configuration.name)
			}
		};
	};
	try {
		await STWConnectors.resetRuntime();
		await STWConnectors.initialize();
		const originalPeerConnection = STWConnectors.connectors.get("pgsample");
		assert.equal(connectCalls.length, 2);

		const rootSession = { roles: ["root"] };
		const leadDeveloperSession = { roles: ["leaddeveloper"] };
		const statusResponse = await handleWbolApi(new Request("http://localhost/wbol/connectors"), rootSession);
		assert.equal(statusResponse.status, 200);
		const [connector] = (await statusResponse.json()).filter(({ name }) => name === "mysqlsample");
		assert.equal("password" in connector, false);
		assert.equal("connectionStatus" in connector, false);

		const administratorResponse = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/reconnect", { method: "POST" }),
			{ roles: ["administrator"] }
		);
		assert.equal(administratorResponse.status, 403);
		const forbidden = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/reconnect", { method: "POST" }),
			{ roles: ["developer"] }
		);
		assert.equal(forbidden.status, 403);

		const changedConfigurations = originalConfigurations.map((configuration) =>
			configuration.name === "mysqlsample"
				? { ...configuration, host: "new-db.example.test" }
				: configuration
		);
		await writeFile(connectorsPath, JSON.stringify(changedConfigurations));
		failReconnect = true;
		const failedReconnect = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/reconnect", { method: "POST" }),
			leadDeveloperSession
		);
		assert.equal(failedReconnect.status, 503);
		assert.deepEqual(await failedReconnect.json(), {
			reconnected: false,
			errors: ['Connector "mysqlsample" failed to initialize: IP access denied']
		});
		assert.equal(STWConnectors.connectors.has("mysqlsample"), false);
		assert.notEqual(STWConnectors.connectors.get("pgsample"), originalPeerConnection);
		assert.equal(STWConnectors.connectors.get("pgsample").type, "postgres");
		assert.deepEqual(connectCalls.slice(2).map(({ name }) => name), ["mysqlsample", "pgsample"]);
		assert.deepEqual(closed, ["mysqlsample", "pgsample"]);

		failReconnect = false;
		const successfulReconnect = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/reconnect", { method: "POST" }),
			leadDeveloperSession
		);
		assert.equal(successfulReconnect.status, 200);
		assert.deepEqual(await successfulReconnect.json(), { reconnected: true });
		assert.deepEqual(connectCalls.slice(4).map(({ name }) => name), ["mysqlsample", "pgsample"]);
		assert.equal(connectCalls[4].host, "new-db.example.test");
		assert.equal(STWConnectors.connectors.get("mysqlsample").type, "mysql");
		assert.equal(STWConnectors.connectors.get("pgsample").type, "postgres");
		assert.deepEqual(closed, ["mysqlsample", "pgsample", "pgsample"]);
	} finally {
		await STWConnectors.resetRuntime();
		STWConnectors.connectDatabase = originalConnectDatabase;
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("IMAP connector limits reads, parses messages safely, and closes each connection", async () => {
	const queries = [];
	let released = 0;
	let loggedOut = 0;
	let clientOptions;
	const client = {
		usable: false,
		mailbox: { exists: 3 },
		async connect() { this.usable = true; },
		async getMailboxLock(mailbox) {
			assert.equal(mailbox, "INBOX");
			return { release() { released++; } };
		},
		async *fetch(range, query) {
			assert.equal(range, "1:*");
			assert.deepEqual(query, { uid: true, envelope: true, flags: true, internalDate: true, size: true });
			for (const uid of [1, 2, 3]) {
				yield {
					uid,
					envelope: { from: [{ name: "Sender", address: "sender@example.test" }], subject: `<subject ${uid}>`, date: new Date("2026-01-01T00:00:00Z") },
					flags: new Set(["\\Seen"]),
					size: 120
				};
			}
		},
		async fetchOne(uid, query, options) {
			queries.push({ uid, query, options });
			if (query.size) return { uid, size: 120 };
			return {
				uid,
				size: 120,
				envelope: { subject: "Fallback" },
				flags: new Set(),
				internalDate: new Date("2026-01-01T00:00:00Z"),
				source: Buffer.from([
					"From: Sender <sender@example.test>",
					"To: reader@example.test",
					"Subject: <script>alert(1)</script>",
					"Date: Thu, 01 Jan 2026 00:00:00 +0000",
					"Content-Type: text/html; charset=utf-8",
					"",
					"<p>Hello <b>reader</b></p>"
				].join("\r\n"))
			};
		},
		async logout() { this.usable = false; loggedOut++; },
		close() { this.usable = false; }
	};
	const config = { host: "imap.example.test", user: "reader", password: "secret", secure: true };
	const session = { placeholders: new Map([["@uid", "42"]]) };
	const createClient = (options) => {
		clientOptions = options;
		return client;
	};

	const listed = await executeImapQuery(session, config, '{"action":"list","mailbox":"INBOX","limit":3}', { createClient });
	assert.equal(clientOptions.secure, true);
	assert.equal(clientOptions.auth.pass, "secret");
	assert.deepEqual(listed.rows.map(({ uid }) => uid), ["3", "2", "1"]);
	assert.match(listed.rows[0].subject, /&lt;subject 3&gt;/);
	assert.equal(released, 1);
	assert.equal(loggedOut, 1);

	const message = await executeImapQuery(session, config, '{"action":"get","mailbox":"INBOX","uid":"@uid"}', { createClient });
	assert.equal(queries[0].uid, 42);
	assert.equal(queries[0].options.uid, true);
	assert.match(message.rows[0].subject, /&lt;script&gt;/);
	assert.match(message.rows[0].text, /Hello reader/);
	assert.doesNotMatch(message.rows[0].text, /<script>/);
	assert.deepEqual(message.fields.slice(0, 4), ["from", "to", "date", "text"]);
	assert.equal(released, 2);
	assert.equal(loggedOut, 2);

	assert.throws(() => parseImapCommand('{"action":"delete","uid":"42"}'), /must be 'list' or 'get'/);
	assert.throws(() => parseImapCommand('{"action":"list","limit":1000}'), /limit must be an integer/);
	await assert.rejects(executeImapQuery(session, { ...config, secure: false }, '{"action":"list"}', { createClient }), /require TLS/);
});

test("SMTP connector sends constrained plain-text messages with configured identity", async () => {
	let transportOptions;
	let sent;
	let closed = false;
	const result = await executeSmtpAction({
		host: "smtp.example.test",
		port: 587,
		secure: false,
		user: "mailer",
		password: "secret",
		from: "noreply@example.test"
	}, "send", {
		to: "reader@example.test",
		subject: "Hello",
		text: "Message body"
	}, {
		createTransport(options) {
			transportOptions = options;
			return {
				async sendMail(message) {
					sent = message;
					return { messageId: "message@example.test" };
				},
				close() { closed = true; }
			};
		}
	});
	assert.equal(transportOptions.secure, false);
	assert.equal(transportOptions.requireTLS, true);
	assert.equal(sent.from, "noreply@example.test");
	assert.equal(sent.to, "reader@example.test");
	assert.equal(sent.text, "Message body");
	assert.equal("html" in sent, false);
	assert.equal(result.rows[0].status, "sent");
	assert.equal(closed, true);

	await assert.rejects(executeSmtpAction({
		host: "smtp.example.test", user: "mailer", password: "secret", from: "noreply@example.test"
	}, "send", { to: "victim@example.test\r\nBcc: other@example.test", subject: "Hello", text: "Body" }), /single valid email address/);
	await assert.rejects(executeSmtpAction({
		host: "smtp.example.test", user: "mailer", password: "secret", from: "noreply@example.test"
	}, "send", { to: "reader@example.test", subject: "Bad\r\nSubject", text: "Body" }), /no line breaks/);
});

test("CRUD actions use the connector capability instead of a MySQL type check", async () => {
	const originalSupportsCrud = STWConnectors.supportsCrud;
	const originalExecuteCrud = STWConnectors.executeCrud;
	const originalExecuteAction = STWConnectors.executeAction;
	let executed = false;
	STWConnectors.supportsCrud = async () => true;
	STWConnectors.executeCrud = async (session, content, operation) => {
		executed = true;
		assert.equal(content.connector, "relational");
		assert.equal(operation, "insert");
		assert.equal(session.placeholders.get("@@displayname"), "Ada");
		return { fields: ["name"], affectedRows: 1, keyValue: 42 };
	};
	STWConnectors.executeAction = async () => {
		throw new Error("Database CRUD should not use the API action path");
	};
	try {
		const formData = new FormData();
		formData.set("name", "Ada");
		formData.set("DisplayName", "Ada");
		const session = { placeholders: new Map() };
		const result = await new STWActionRouter().execute({
			action: "stwinsert",
			args: ["relational", "SELECT * FROM customers"],
			content: {},
			formData,
			session,
			url: "/customers",
			req: { url: "/customers" }
		});
		assert.equal(executed, true);
		assert.equal(result.ok, true);
		assert.equal(session.placeholders.get("@@stwkeyvalue"), 42);
	} finally {
		STWConnectors.supportsCrud = originalSupportsCrud;
		STWConnectors.executeCrud = originalExecuteCrud;
		STWConnectors.executeAction = originalExecuteAction;
	}
});

test("SQL CRUD generates provider-specific commands for MySQL, PostgreSQL, and SQL Server", async () => {
	const previousPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-crud-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	try {
		for (const type of ["mysql", "postgres", "mssql"]) {
			await STWConnectors.resetRuntime();
			let statement = "";
			let parameters = [];
			const client = createFakeSqlClient(type, (query, values) => {
				statement = query;
				parameters = values;
			});
			STWConnectors.connectors.set(type, { type, client });
			assert.equal(await STWConnectors.supportsCrud(type), true);
			const result = await STWConnectors.executeCrud(
				{ placeholders: new Map() },
				{ connector: type, query: "SELECT * FROM customers" },
				"insert",
				{ name: "Ada" },
				"id"
			);
			assert.deepEqual(result, { fields: { name: "Ada" }, affectedRows: 1, keyValue: 42 });
			assert.deepEqual(parameters, ["Ada"]);
			if (type === "mysql") {
				assert.match(statement, /INSERT INTO `customers` \(`name`\) VALUES \(\?\)/);
			} else if (type === "postgres") {
				assert.match(statement, /INSERT INTO "customers" \("name"\) VALUES \(\$1\) RETURNING "id"/);
			} else {
				assert.match(statement, /INSERT INTO \[customers\] \(\[name\]\) OUTPUT INSERTED\.\[id\] VALUES \(@p0\)/);
			}
			const updated = await STWConnectors.executeCrud(
				{ placeholders: new Map() },
				{ connector: type, query: "SELECT * FROM customers" },
				"update",
				{ id: "42", name: "Ada" },
				"id"
			);
			assert.deepEqual(updated, { fields: { name: "Ada" }, affectedRows: 1, keyValue: "42" });
			assert.deepEqual(parameters, ["Ada", "42"]);
			if (type === "mysql") assert.match(statement, /UPDATE `customers` SET `name` = \? WHERE `id` = \?/);
			else if (type === "postgres") assert.match(statement, /UPDATE "customers" SET "name" = \$1 WHERE "id" = \$2/);
			else assert.match(statement, /UPDATE \[customers\] SET \[name\] = @p0 WHERE \[id\] = @p1/);

			const deleted = await STWConnectors.executeCrud(
				{ placeholders: new Map() },
				{ connector: type, query: "SELECT * FROM customers" },
				"delete",
				{ id: "42" },
				"id"
			);
			assert.deepEqual(deleted, { fields: { id: "42" }, affectedRows: 1, keyValue: "42" });
			assert.deepEqual(parameters, ["42"]);
			if (type === "mysql") assert.match(statement, /DELETE FROM `customers` WHERE `id` = \?/);
			else if (type === "postgres") assert.match(statement, /DELETE FROM "customers" WHERE "id" = \$1/);
			else assert.match(statement, /DELETE FROM \[customers\] WHERE \[id\] = @p0/);
		}
	} finally {
		await STWConnectors.resetRuntime();
		if (previousPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("MongoDB CRUD uses the native collection command and shared key contract", async () => {
	const previousPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-mongodb-crud-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	let update;
	try {
		await STWConnectors.resetRuntime();
		STWConnectors.connectors.set("documents", {
			type: "mongodb",
			client: { close: async () => {} },
			database: {
				collection(name) {
					assert.equal(name, "customers");
					return {
						updateOne: async (filter, changes) => {
							update = { filter, changes };
							return { modifiedCount: 1 };
						}
					};
				}
			}
		});
		assert.equal(await STWConnectors.supportsCrud("documents"), true);
		const result = await STWConnectors.executeCrud(
			{ placeholders: new Map() },
			{ connector: "documents", query: '{"collection":"customers","filter":{"status":"active"}}' },
			"update",
			{ _id: "507f1f77bcf86cd799439011", name: "Ada" }
		);
		assert.deepEqual(result, {
			fields: { name: "Ada" },
			affectedRows: 1,
			keyValue: "507f1f77bcf86cd799439011"
		});
		assert.equal(update.filter.status, "active");
		assert.equal(update.filter._id.toHexString(), "507f1f77bcf86cd799439011");
		assert.deepEqual(update.changes, { $set: { name: "Ada" } });
	} finally {
		await STWConnectors.resetRuntime();
		if (previousPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousPath;
		await rm(directory, { recursive: true, force: true });
	}
});

function createFakeSqlClient(type, capture) {
	if (type === "mysql") {
		return {
			execute: async (query, values) => {
				capture(query, values);
				if (query.includes("LIMIT 0")) return [[], [{ name: "id" }, { name: "name" }]];
				return [{ affectedRows: 1, insertId: 42 }, []];
			},
			end: async () => {}
		};
	}
	if (type === "postgres") {
		return {
			query: async (query, values) => {
				capture(query, values);
				if (query.endsWith("LIMIT 0")) {
					return { rowCount: 0, rows: [], fields: [{ name: "id" }, { name: "name" }] };
				}
				return { rowCount: 1, rows: [{ id: 42 }], fields: [{ name: "id" }] };
			},
			end: async () => {}
		};
	}
	return {
		request() {
			const values = [];
			return {
				input(name, value) {
					values.push([name, value]);
					return this;
				},
				query: async (query) => {
					capture(query, values.map(([, value]) => value));
					const recordset = [];
					recordset.columns = query.includes("TOP 0") ? { id: {}, name: {} } : { id: {} };
					if (!query.includes("TOP 0")) recordset.push({ id: 42 });
					return { recordset, rowsAffected: [query.includes("TOP 0") ? 0 : 1] };
				}
			};
		},
		close: async () => {}
	};
}
