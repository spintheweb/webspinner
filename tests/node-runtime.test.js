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
 * @license AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createTcpServer } from "node:net";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import WebSocket from "ws";
import { isValidId, newId } from "../stwComponents/stwIds.js";
import { getCookies, runCommand, serveFile, setCookie, toRequest } from "../stwComponents/stwNode.js";
import { WBOL } from "../stwComponents/stwWBOL.js";
import { STWContent } from "../stwElements/stwContent.js";
import { decodeSlugSegment, normalizeSlug, STWElement } from "../stwElements/stwElement.js";
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWPage } from "../stwElements/stwPage.js";
import { STWTabs } from "../stwContents/stwTabs.js";
import { STWTable } from "../stwContents/stwTable.js";
import { STWList } from "../stwContents/stwList.js";
import { STWMenus } from "../stwContents/stwMenus.js";
import { STWAccordion } from "../stwContents/stwAccordion.js";
import { STWLanguages } from "../stwContents/stwLanguages.js";
import { STWForm } from "../stwContents/stwForm.js";
import { STWGeomap } from "../stwContents/stwGeomap.js";
import { STWGraph } from "../stwContents/stwGraph.js";
import { STWImagemap, parseAreaDescriptor, formatAreaDescriptor } from "../stwContents/stwImagemap.js";
import { STWCalendar } from "../stwContents/stwCalendar.js";
import { STWBreadcrumbs } from "../stwContents/stwBreadcrumbs.js";
import { STWKeypad } from "../stwContents/stwKeypad.js";
import { STWChart } from "../stwContents/stwChart.js";
import { STWBPMN } from "../stwContents/stwBPMN.js";
import { STWPivot } from "../stwContents/stwPivot.js";
import { STWShortcut } from "../stwContents/stwShortcut.js";
import { STWAPI } from "../stwContents/stwAPI.js";
import { STWResource } from "../stwContents/stwResource.js";
import { STWText } from "../stwContents/stwText.js";
import { STWTree } from "../stwContents/stwTree.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { handleWbolApi, registerRestartHandler, releaseSessionBlocks } from "../stwComponents/stwWBOLApi.js";
import { changedWebbaselets, isProtectedWebbaselet, registerWebbaselet, webbaseletPath } from "../stwComponents/stwWebbaselets.js";
import { initializeWebbaseSave, initializeWebbaseletSave, saveWebbase } from "../stwComponents/stwWBOLSave.js";
import { approveLinkedWebbaselet, linkedEntries, linkedRoot, loadLinkedWebbaselets } from "../stwComponents/stwLinkedWebbaselets.js";
import { getWBOLExportSources, getWBOLFragmentSizes, exportWBOL, registerWBOLExportSource } from "../stwComponents/stwWBOLExport.js";
import { applyPersistentChanges, captureRevision } from "../stwComponents/stwAssistantPersistence.js";
import { STWLayout, EmbedFetchError } from "../stwComponents/stwWBLL.js";
import { PlaceholderMap, WBPL } from "../stwComponents/stwWBPL.js";
import { signAction, verifyAction } from "../stwComponents/stwActionToken.js";
import { STWActionRouter } from "../stwComponents/stwActions.js";
import { handleHttp } from "../stwComponents/stwHttpHandler.js";
import { processUploads } from "../stwComponents/stwUploads.js";
import { handleAuthenticationAdminApi, handleOidcRequest, resetOidcCache } from "../stwComponents/stwOidc.js";
import { handleStudioFiles } from "../stwComponents/stwStudioFiles.js";
import { STWConnectors, parseConnectorConnection, resolveApiUrl, resolveConnectorConfiguration } from "../stwComponents/stwConnectors.js";
import { executeImapQuery, executeSmtpAction, parseImapCommand } from "../stwComponents/stwMailConnector.js";
import { STWSecurity, resolveRoles, resetLoginRateLimits } from "../stwComponents/stwSecurity.js";
import { STWSession } from "../stwComponents/stwSession.js";
import { readSessionTimeout, startSessionCleanup, touchSession } from "../stwComponents/stwSessionLifecycle.js";
import { localizedEntry, negotiateLanguage, parseAcceptLanguage, translate } from "../stwComponents/stwLocalization.js";
import { invalidateLanguageReview, localizedReviewSnapshot } from "../stwComponents/stwLanguageReview.js";
import { handleWebSocket } from "../stwComponents/stwWebSocket.js";
import { registerStudioConnection } from "../stwComponents/stwStudioEvents.js";
import {
	buildChatPayload,
	collectWebbaseContext,
	ensureAssistantRunning,
	executeAssistant,
	handleAssistantApi,
	resolveAssistantEndpoint,
	stopManagedAssistant
} from "../stwComponents/stwAssistant.js";
import { collectConnectorSchemas } from "../stwComponents/stwConnectorSchema.js";
import { executeQueryBuilderCommand } from "../stwComponents/stwStudioQueryBuilder.js";
import { validateChanges, validateMoves } from "../stwComponents/stwAssistantPersistence.js";

test("webbaseletPath resolves fixed filenames from WEBBASELETS directory or URL", () => {
	const previous = process.env.WEBBASELETS;
	try {
		delete process.env.WEBBASELETS;
		assert.equal(webbaseletPath("common"), join("./webbaselets", "stwCommon.wbol"));
		assert.equal(webbaseletPath("studio"), join("./webbaselets", "stwStudio.wbol"));
		process.env.WEBBASELETS = "./custom-webbaselets";
		assert.equal(webbaseletPath("common"), join("./custom-webbaselets", "stwCommon.wbol"));
		assert.equal(webbaseletPath("studio"), join("./custom-webbaselets", "stwStudio.wbol"));
		process.env.WEBBASELETS = "https://example.test/webbaselets";
		assert.equal(webbaseletPath("common"), "https://example.test/webbaselets/stwCommon.wbol");
		assert.equal(webbaseletPath("studio"), "https://example.test/webbaselets/stwStudio.wbol");
		process.env.WEBBASELETS = "https://example.test/webbaselets/";
		assert.equal(webbaseletPath("common"), "https://example.test/webbaselets/stwCommon.wbol");
		assert.throws(() => webbaseletPath("unknown"), TypeError);
	} finally {
		if (previous === undefined) delete process.env.WEBBASELETS;
		else process.env.WEBBASELETS = previous;
	}
});

test("manual WBOL edits require a Webspinner restart even under the debugger", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-restart-"));
	const webbase = join(directory, "webbase.wbol");
	const common = join(directory, "stwCommon.wbol");
	const studio = join(directory, "stwStudio.wbol");
	const definition = (tag, id, name) =>
		`<${tag} uuid="${id}"><name><text xml:lang="en">${name}</text></name></${tag}>`;
	await Promise.all([
		writeFile(webbase, definition("webbase", "w-restart", "Before")),
		writeFile(common, definition("webbaselet", "a-common", "Before")),
		writeFile(studio, definition("webbaselet", "a-studio", "Before"))
	]);
	const script = `
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { STWPortal } from "./stwElements/stwPortal.js";
import { STWIndex } from "./stwElements/stwIndex.js";
import { isDebugging } from "./stwComponents/stwConfig.js";
import { saveWebbase } from "./stwComponents/stwWBOLSave.js";
assert.equal(isDebugging, true);
const portal = STWPortal.instance;
const ids = ["w-restart", "a-common", "a-studio"];
assert.deepEqual(portal.children.map(element => element.uuid), ["a-common", "a-studio"]);
const expected = process.env.RESTART_PHASE === "before" ? "Before" : "After";
for (const id of ids) assert.equal(STWIndex.get(id).name.get("en"), expected);
if (process.env.RESTART_PHASE === "before") {
	const definition = (tag, id) => '<' + tag + ' uuid="' + id + '"><name><text xml:lang="en">After</text></name></' + tag + '>';
	await Promise.all([
		writeFile(process.env.WEBBASE, definition("webbase", ids[0])),
		writeFile(join(process.env.WEBBASELETS, "stwCommon.wbol"), definition("webbaselet", ids[1])),
		writeFile(join(process.env.WEBBASELETS, "stwStudio.wbol"), definition("webbaselet", ids[2]))
	]);
	await new Promise(resolve => setTimeout(resolve, 750));
	assert.equal(STWPortal.instance, portal);
	for (const id of ids) assert.equal(STWIndex.get(id).name.get("en"), "Before");
	assert.throws(() => saveWebbase(portal), /restart Webspinner before saving/);
}
`;
	try {
		for (const phase of ["before", "after"]) {
			const result = spawnSync(process.execPath, ["--inspect=0", "--input-type=module", "-e", script], {
				cwd: new URL("..", import.meta.url),
				env: {
					...process.env,
					ALLOW_DEV: "true",
					PORTAL_URL: "",
					WEBBASE: webbase,
					WEBBASELETS: directory,
					RESTART_PHASE: phase
				},
				encoding: "utf8",
				timeout: 15000
			});
			assert.equal(result.status, 0, `${result.error || ""}\n${result.stdout}\n${result.stderr}`);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("server and browser identifiers have a fixed width", async (t) => {
	const uuids = [
		"00000000-0000-4000-8000-000000000001",
		"ffffffff-ffff-4fff-bfff-ffffffffffff"
	];
	const randomUUID = t.mock.method(crypto, "randomUUID", () => uuids[0]);
	const client = await readFile(new URL("../stwScripts/stwClient.js", import.meta.url), "utf8");
	const source = client.match(/function _newId\(uuid, type = "x"\) \{[\s\S]*?\n\}/)?.[0];
	assert.ok(source);
	const browserNewId = runInNewContext(`${source}; _newId`);
	const results = uuids.map(uuid => {
		randomUUID.mock.mockImplementation(() => uuid);
		const serverId = newId("c");
		assert.match(serverId, /^c[0-9a-zA-Z]{22}$/);
		assert.equal(browserNewId(uuid, "c"), serverId);
		const element = { uuid: serverId };
		STWIndex.set(serverId, element);
		try {
			assert.equal(STWPortal.prototype.find.call({}, null, serverId), element);
		} finally {
			STWIndex.delete(serverId);
		}
		return serverId;
	});
	assert.notEqual(results[0], results[1]);
	assert.equal(browserNewId("00000000-0000-0000-0000-000000000000"), "x" + "0".repeat(22));
	assert.throws(() => newId("content"), /single letter/);
	assert.throws(() => browserNewId(uuids[0], ""), /single letter/);
});

test("client resource contents serve localized source only to visible sessions", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const session = new STWSession("resource-test", {}, portal);
	session.setLanguage("en");
	session.roles = ["developer"];
	const script = new STWResource({ uuid: "resource-script", subtype: "Resource", slug: { en: "app.js" }, layout: { en: "window.ready = true;" } });
	const style = new STWResource({ uuid: "resource-style", subtype: "Resource", slug: { en: "app.css" }, layout: { en: ".example { color: red; }" } });
	for (const content of [script, style]) {
		content.isVisible = current => current.roles.includes("developer") ? 1 : 0;
		content.pathname = () => `/resources/${content.uuid}`;
	}
	portal.find = (_session, path) => path.endsWith("resource-script") ? script : style;
	try {
		for (const [content, mime, source] of [
			[script, "text/javascript; charset=utf-8", "window.ready = true;"],
			[style, "text/css; charset=utf-8", ".example { color: red; }"]
		]) {
			const response = await handleHttp(new Request(`http://localhost/resources/${content.uuid}`), session, session.sessionId);
			assert.equal(response.status, 200);
			assert.equal(response.headers.get("content-type"), mime);
			assert.equal(response.headers.get("x-content-type-options"), "nosniff");
			assert.equal(await response.text(), source);
			const payload = await (await content.serve(new Request("http://localhost/"), session)).json();
			assert.match(payload.body, content === script ? /<script src=/ : /<link rel="stylesheet"/);
		}
		session.roles = ["guest"];
		assert.equal((await handleHttp(new Request("http://localhost/resources/resource-script"), session, session.sessionId)).status, 403);
		assert.equal((await style.serve(new Request("http://localhost/"), session)).status, 204);
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("Studio file editing limits file types and detects conflicting changes", async () => {
	const directory = await mkdtemp(join("public", "stw-files-test-"));
	const name = directory.replaceAll("\\", "/").replace(/^public\//, "");
	const file = `${name}/theme.CSS`;
	const path = join(directory, "theme.CSS");
	await writeFile(path, "original");
	const request = (target, method = "GET", body, roles = ["developer"]) => handleStudioFiles(
		new Request(`http://localhost/wbol/studio-files?file=${encodeURIComponent(target)}`, {
			method,
			...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
		}),
		{ roles }
	);
	try {
		assert.equal((await request(file, "GET", undefined, ["seo"])).status, 403);
		assert.equal((await request(`${name}/other.json`)).status, 400);
		assert.equal((await request("../outside.css")).status, 400);
		const loaded = await (await request(file)).json();
		assert.equal(loaded.contents, "original");
		let response = await request(file, "PUT", { contents: "updated", revision: loaded.revision });
		assert.equal(response.status, 200);
		assert.equal(await readFile(path, "utf8"), "updated");
		response = await request(file, "PUT", { contents: "stale", revision: loaded.revision });
		assert.equal(response.status, 409);
		assert.equal(await readFile(path, "utf8"), "updated");
		const latest = await (await request(file)).json();
		const concurrent = await Promise.all([
			request(file, "PUT", { contents: "first", revision: latest.revision }),
			request(file, "PUT", { contents: "second", revision: latest.revision })
		]);
		assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409]);
		for (const extension of [".css", ".js", ".html", ".htm", ".txt"]) {
			await writeFile(join(directory, `test${extension}`), "content");
			const routed = await handleHttp(
				new Request(`http://localhost/wbol/studio-files?file=${encodeURIComponent(`${name}/test${extension}`)}`),
				{ roles: ["developer"] }
			);
			assert.equal(routed.status, 200);
		}
		const image = await serveFile(new Request("http://localhost/test.webp"), join(directory, "test.webp"));
		assert.equal(image.status, 404);
		await writeFile(join(directory, "test.webp"), "image");
		const servedImage = await serveFile(new Request("http://localhost/test.webp"), join(directory, "test.webp"));
		assert.equal(servedImage.headers.get("content-type"), "image/webp");
		assert.equal((await request(file, "DELETE")).status, 405);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("API content returns connector resources over HTTP without a WebSocket", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const api = new STWAPI({ uuid: "api-test", subtype: "Api", section: "main", connector: "json" });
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

test("sectioned API content displays escaped response text without changing its HTTP resource", async () => {
	const api = new STWAPI({
		uuid: "api-page-text", subtype: "Api", section: "main", connector: "json",
		layout: { en: "\\s('caption=\"Response\"')" }
	});
	api.visibility.set("guest", true);
	const session = new STWSession("api-page-text-session", {}, STWPortal.instance);
	const request = new Request("http://localhost/api-page-text");
	for (const [mime, text, encoding] of [
		["application/json", "{\n  \"value\": \"<&>\"\n}", "utf8"],
		["text/html", "<script>alert(1)</script><b>Text & more</b>", "utf8"],
		["text/csv", "name,value\none,2\n", "utf8"],
		["application/xml", "<root>Text &amp; more</root>", "base64"]
	]) {
		api.query = JSON.stringify({
			mime, content: encoding === "base64" ? Buffer.from(text).toString("base64") : text, encoding
		});
		const result = await (await api.serve(request, session)).json();
		assert.equal(result.method, "PUT");
		assert.equal(result.section, "main");
		assert.equal(result.error, false);
		assert.match(result.body, /<h1>Response<\/h1>/);
		const document = new DOMParser().parseFromString(result.body, "text/html");
		assert.equal(document.getElementsByTagName("pre")[0].textContent, text);
		assert.equal(document.getElementsByTagName("script").length, 0);
		const resource = await api.serveResource(request, session);
		assert.equal(resource.headers.get("content-type").split(";")[0], mime);
		assert.equal(await resource.text(), text);
	}
	api.query = "[]";
	const empty = await (await api.serve(request, session)).json();
	assert.equal(empty.error, false);
	assert.equal(empty.body, "");
	const consoleError = console.error;
	const errors = [];
	try {
		console.error = (...args) => errors.push(args);
		api.query = JSON.stringify({ mime: "text/plain", content: 42 });
		const failed = await (await api.serve(request, session)).json();
		assert.equal(failed.error, true);
		assert.equal(failed.method, "DELETE");
		assert.equal(errors.length, 1);
	} finally {
		console.error = consoleError;
	}
});

test("WebSocket refreshes render only sectioned API content and shortcuts", async () => {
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
		api.section = "main";
		api.visibility.set("guest", true);
		shortcut.section = "footer";
		shortcut.visibility.set("guest", true);
		STWConnectors.command = async () => {
			calls++;
			return { fields: ["mime", "content"], rows: [{ mime: "text/html", content: "<b>Literal</b>" }] };
		};
		messages.length = 0;
		await handlers.get("message")(Buffer.from(JSON.stringify({ method: "PATCH", resource: "/page", options: {}, search: {} })));
		assert.equal(calls, 2);
		assert.deepEqual(messages.map(({ method, section, error }) => ({ method, section, error })), [
			{ method: "PUT", section: "main", error: false },
			{ method: "PUT", section: "footer", error: false }
		]);
		for (const message of messages)
			assert.match(message.body, /<pre>&lt;b&gt;Literal&lt;\/b&gt;<\/pre>/);
		api.visibility.set("guest", false);
		messages.length = 0;
		await handlers.get("message")(Buffer.from(JSON.stringify({ method: "PATCH", resource: "/page", options: {}, search: {} })));
		assert.equal(calls, 2);
		assert.ok(messages.every(message => message.method === "DELETE"));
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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

test("pivot renders recordset payload, infers field types, and parses WBLL settings", async () => {
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const records = {
		fields: ["Region", "Year", "Sales", "Units"],
		rows: [
			{ Region: "North", Year: 2024, Sales: "120.5", Units: 3 },
			{ Region: "South", Year: 2025, Sales: 80, Units: 2 }
		]
	};

	const emptyPivot = new STWPivot({ uuid: "piv-empty", subtype: "Pivot" });
	assert.equal(await emptyPivot.render(null, session, { fields: ["Region"], rows: [] }), "");

	// WBLL \s(...) injects a default numeric rows=25 for tables; pivot must ignore it when rows is omitted.
	const captionOnly = new STWPivot({ uuid: "piv-cap", subtype: "Pivot", layout: { en: `\\s('caption="Sales Pivot"')` } });
	const capHtml = await captionOnly.render(null, session, records);
	const capPayload = JSON.parse(Buffer.from(capHtml.match(/data-stw-pivot="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.deepEqual(capPayload.config.rows, []);

	const pivot = new STWPivot({
		uuid: "piv-cfg",
		subtype: "Pivot",
		layout: { en: `\\s('rows="region" cols="year" values="sales:sum,units:avg" filters="region" totals="false" heatmap="row" sortRows="value-desc" mode="compact"')` }
	});
	const html = await pivot.render(null, session, records);
	assert.match(html, /class="stwPivotHost"/);
	assert.match(html, /<script name="STWPivot" onload="fnSTWPivot\(this\)">/);
	const payload = JSON.parse(Buffer.from(html.match(/data-stw-pivot="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(payload.id, "piv-cfg");
	assert.equal(payload.locale, "en");
	assert.deepEqual(payload.fields, ["Region", "Year", "Sales", "Units"]);
	assert.deepEqual(payload.fieldTypes, { Region: "string", Year: "number", Sales: "number", Units: "number" });
	assert.deepEqual(payload.rows, [["North", 2024, "120.5", 3], ["South", 2025, 80, 2]]);
	assert.deepEqual(payload.config, {
		mode: "compact",
		rows: ["Region"],
		cols: ["Year"],
		values: [{ field: "Sales", agg: "sum" }, { field: "Units", agg: "avg" }],
		filters: ["Region"],
		totals: false,
		heatmap: "row",
		sortRows: "value-desc",
		sortCols: "label-asc",
		defaultAggregator: "sum"
	});
});

test("pivot validates settings and rejects unknown fields or unsupported modes", async () => {
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const records = { fields: ["Region", "Sales"], rows: [{ Region: "North", Sales: 10 }] };
	const create = settings => new STWPivot({ uuid: "piv-err", subtype: "Pivot", layout: { en: `\\s('${settings}')` } });

	await assert.rejects(() => create(`mode="chart"`).render(null, session, records), /Unsupported pivot mode/);
	await assert.rejects(() => create(`heatmap="diagonal"`).render(null, session, records), /Unsupported pivot heatmap/);
	await assert.rejects(() => create(`aggregator="median"`).render(null, session, records), /Unsupported pivot aggregator/);
	await assert.rejects(() => create(`rows="MissingField"`).render(null, session, records), /Pivot field not found: MissingField/);
	await assert.rejects(() => create(`values="Sales:bogus"`).render(null, session, records), /Unsupported pivot aggregator: bogus/);
});

test("pivot client runtime builds interactive matrix, aggregates, filters, swaps, drills down, and exports CSV", async () => {
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const records = {
		fields: ["Region", "Category", "Year", "Sales"],
		rows: [
			{ Region: "North", Category: "A", Year: "2024", Sales: 100 },
			{ Region: "North", Category: "B", Year: "2024", Sales: 50 },
			{ Region: "North", Category: "A", Year: "2025", Sales: 200 },
			{ Region: "South", Category: "A", Year: "2024", Sales: 80 },
			{ Region: "South", Category: "B", Year: "2025", Sales: 120 }
		]
	};
	const pivot = new STWPivot({
		uuid: "piv-ui",
		subtype: "Pivot",
		layout: { en: `\\s('rows="Region" cols="Year" values="Sales:sum"')` }
	});
	const html = await pivot.render(null, session, records);
	const source = html.match(/<script name="STWPivot"[^>]*>([\s\S]*?)<\/script>/)[1];
	const encoded = html.match(/data-stw-pivot="([^"]+)"/)[1];

	// Minimal DOM implementation sufficient to exercise fnSTWPivot end-to-end
	class MiniNode {
		constructor(tag, text) {
			this.tagName = tag ? tag.toUpperCase() : "#text";
			this._text = text ?? "";
			this.children = [];
			this.parentElement = null;
			this.attributes = new Map();
			this.dataset = {};
			this.style = {};
			this.listeners = new Map();
			this.hidden = false;
			this.checked = false;
			this.selected = false;
			this.value = "";
			this.isConnected = true;
			this.classList = {
				add: (...cls) => {
					const cur = new Set((this.className || "").split(/\s+/).filter(Boolean));
					cls.forEach(c => cur.add(c));
					this.className = [...cur].join(" ");
				},
				remove: (...cls) => {
					const cur = new Set((this.className || "").split(/\s+/).filter(Boolean));
					cls.forEach(c => cur.delete(c));
					this.className = [...cur].join(" ");
				},
				toggle: (c, force) => {
					const has = (this.className || "").split(/\s+/).includes(c);
					const next = force === undefined ? !has : Boolean(force);
					if (next) this.classList.add(c); else this.classList.remove(c);
					return next;
				},
				contains: c => (this.className || "").split(/\s+/).includes(c)
			};
		}
		get className() { return this.attributes.get("class") || ""; }
		set className(v) { this.attributes.set("class", String(v)); }
		get childNodes() { return this.children; }
		get textContent() {
			if (this.tagName === "#text") return this._text;
			return this.children.length ? this.children.map(c => c.textContent).join("") : this._text;
		}
		set textContent(v) { this.children = []; this._text = String(v ?? ""); }
		setAttribute(k, v) {
			this.attributes.set(k, String(v));
			if (k.startsWith("data-")) {
				const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
				this.dataset[camel] = String(v);
			}
			if (k === "value") this.value = String(v);
		}
		getAttribute(k) { return this.attributes.get(k) ?? null; }
		append(...nodes) {
			for (const n of nodes) {
				if (!n) continue;
				n.parentElement = this;
				this.children.push(n);
			}
		}
		replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
		remove() {
			if (this.parentElement) {
				const i = this.parentElement.children.indexOf(this);
				if (i >= 0) this.parentElement.children.splice(i, 1);
				this.parentElement = null;
			}
			this.isConnected = false;
		}
		contains(target) {
			let cur = target;
			while (cur) { if (cur === this) return true; cur = cur.parentElement; }
			return false;
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, []);
			this.listeners.get(type).push(fn);
		}
		dispatch(type, event = {}) {
			event.target ||= this;
			event.currentTarget = this;
			event.stopPropagation ||= () => {};
			event.preventDefault ||= () => {};
			for (const fn of this.listeners.get(type) || []) fn(event);
		}
		click() { this.dispatch("click"); }
		focus() {}
		getBoundingClientRect() { return { top: 0, bottom: 20, left: 0, right: 100, width: 600, height: 300 }; }
		matches(sel) {
			if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
			if (sel.startsWith("[") && sel.endsWith("]")) {
				const inner = sel.slice(1, -1);
				const eq = inner.indexOf("=");
				if (eq < 0) return this.attributes.has(inner);
				return this.attributes.get(inner.slice(0, eq)) === inner.slice(eq + 1).replace(/^"|"$/g, "");
			}
			return this.tagName.toLowerCase() === sel.toLowerCase();
		}
		querySelectorAll(sel) {
			const out = [];
			const walk = node => {
				for (const child of node.children) {
					if (child.tagName !== "#text") {
						if (child.matches(sel)) out.push(child);
						walk(child);
					}
				}
			};
			walk(this);
			return out;
		}
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
		closest(sel) {
			let cur = this;
			while (cur) { if (cur.tagName !== "#text" && cur.matches(sel)) return cur; cur = cur.parentElement; }
			return null;
		}
	}

	const storage = new Map();
	let exportedCsv = "";
	const body = new MiniNode("body");
	const host = new MiniNode("div");
	host.setAttribute("data-stw-pivot", encoded);
	body.append(host);

	const context = {
		atob: str => Buffer.from(str, "base64").toString("binary"),
		TextDecoder,
		Uint8Array,
		Intl,
		setTimeout,
		Blob: class FakeBlob { constructor(parts) { exportedCsv = parts.join(""); } },
		URL: { createObjectURL: () => "blob:pivot", revokeObjectURL: () => {} },
		sessionStorage: {
			getItem: k => storage.get(k) ?? null,
			setItem: (k, v) => storage.set(k, v),
			removeItem: k => storage.delete(k)
		},
		document: {
			body,
			createElement: tag => new MiniNode(tag),
			createTextNode: text => new MiniNode(null, text),
			addEventListener: () => {},
			removeEventListener: () => {}
		}
	};
	runInNewContext(source, context);
	context.fnSTWPivot({ parentElement: host });

	const readTable = () => {
		const table = host.querySelector(".stwPivotTable");
		const rows = table.querySelectorAll("tr");
		return rows.map(tr => tr.children.map(cell => cell.textContent));
	};

	// Verify initial pivot table (Region x Year, Sum(Sales) + Totals)
	assert.deepEqual(readTable(), [
		["Region", "2024", "2025", "Total"],
		["North", "150", "200", "350"],
		["South", "80", "120", "200"],
		["Total", "230", "320", "550"]
	]);

	// Verify cell drill-down on North / 2024 (2 underlying records)
	const firstDataCell = host.querySelector("tbody").children[0].children[1];
	firstDataCell.click();
	const drill = host.querySelector(".stwPivotDrill");
	assert.equal(drill.hidden, false);
	assert.match(drill.querySelector(".stwPivotDrillHead").textContent, /Region = North · Year = 2024 \(2 records\)/);
	assert.equal(drill.querySelector(".stwPivotDrillTable").querySelector("tbody").children.length, 2);

	// Verify CSV export captures the current rendered matrix
	const csvBtn = host.querySelector(".stwPivotToolbar").querySelectorAll("button").find(b => b.textContent.includes("CSV"));
	csvBtn.click();
	assert.equal(exportedCsv, "Region,2024,2025,Total\r\nNorth,150,200,350\r\nSouth,80,120,200\r\nTotal,230,320,550");

	// Verify Swap transposes Rows <-> Columns
	const swapBtn = host.querySelector(".stwPivotToolbar").querySelectorAll("button").find(b => b.textContent.includes("Swap"));
	swapBtn.click();
	assert.deepEqual(readTable(), [
		["Year", "North", "South", "Total"],
		["2024", "150", "80", "230"],
		["2025", "200", "120", "320"],
		["Total", "350", "200", "550"]
	]);

	// Verify changing aggregator to pctTotal
	const aggSelect = host.querySelector(".stwPivotAggSelect");
	aggSelect.value = "pctTotal";
	aggSelect.dispatch("change", { target: aggSelect });
	assert.equal(readTable()[3][3], "100.0%");

	// Verify state persisted in sessionStorage and Reset restores original config
	assert.ok(storage.has("stwPivot:piv-ui"));
	const resetBtn = host.querySelector(".stwPivotToolbar").querySelectorAll("button").find(b => b.textContent.includes("Reset"));
	resetBtn.click();
	assert.equal(storage.has("stwPivot:piv-ui"), false);
	assert.deepEqual(readTable(), [
		["Region", "2024", "2025", "Total"],
		["North", "150", "200", "350"],
		["South", "80", "120", "200"],
		["Total", "230", "320", "550"]
	]);

	// Verify multi-level rows (add Category to Rows via quick-assign) and multi-measure (add Sales to Values)
	const poolChips = host.querySelector(".stwPivotPool").querySelectorAll(".stwPivotChip");
	const categoryChip = poolChips.find(c => c.dataset.pivotField === "Category");
	categoryChip.querySelector(".stwPivotQuickAssign").children[0].click(); // R
	const salesChip = poolChips.find(c => c.dataset.pivotField === "Sales");
	salesChip.querySelector(".stwPivotQuickAssign").children[2].click(); // V (second Sales measure)
	const aggSelects = host.querySelectorAll(".stwPivotAggSelect");
	assert.equal(aggSelects.length, 2);
	aggSelects[1].value = "count";
	aggSelects[1].dispatch("change", { target: aggSelects[1] });
	const multiTable = readTable();
	assert.deepEqual(multiTable[0], ["", "2024", "2025", "Total"]);
	assert.equal(multiTable[1][0], "Region");
	assert.equal(multiTable[1][1], "Category");
	assert.equal(multiTable[1][2], "Sum(Sales)");
	assert.equal(multiTable[1][3], "Count(Sales)");

	// Verify per-field value filtering via popover
	const regionFilterBtn = host.querySelector("[data-pivot-filter=\"Region\"]");
	regionFilterBtn.click();
	const popover = host.querySelector(".stwPivotPopover");
	assert.ok(popover);
	const items = popover.querySelectorAll(".stwPivotPopoverItem");
	const northCheckbox = items.find(i => i.textContent.includes("North")).querySelector("input");
	northCheckbox.checked = false;
	northCheckbox.dispatch("change", { target: northCheckbox });
	assert.match(host.querySelector(".stwPivotCount").textContent, /2 \/ 5 rows/);

	// Verify heatmap shading sets backgroundColor on numeric cells
	const heatSelect = host.querySelectorAll(".stwPivotSelect")[0];
	heatSelect.value = "all";
	heatSelect.dispatch("change", { target: heatSelect });
	const shadedCells = host.querySelectorAll(".stwPivotVal").filter(td => Boolean(td.style.backgroundColor));
	assert.ok(shadedCells.length > 0);
});

test("chart text respects the portal font size as the chart resizes", async () => {
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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

test("WBLL bare labels show the active field name without advancing the field cursor", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"], ["@@lastname", "Smith"], ["@@phone", "555-1234"]]);
	const { HTML } = await new STWLayout(String.raw`l('Contact last name')f\nl\tf`).render(["lastname", "phone"], placeholders);
	assert.match(HTML, /<label[^>]*>phone/);
	assert.match(HTML, /555-1234/);
	assert.doesNotMatch(HTML, /<label[^>]*>555-1234/);
	const wrapped = (await new STWLayout("l f").render(["phone"], placeholders)).HTML;
	assert.match(wrapped, /<label[^>]*>phone/);
	assert.match(wrapped, /555-1234/);
	assert.throws(() => new STWLayout("L f"), SyntaxError);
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const map = new STWGeomap({ uuid: "invalid", subtype: "Geomap", layout: { en: `\\s('mode="satellite" ')` } });
	await assert.rejects(map.render(null, session, { fields: [], rows: [] }), /Unsupported Geomap mode: satellite/);
});

test("Geomap renders connector rows as markers with row-specific popup layouts", async () => {
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const map = new STWGeomap({
		uuid: "markers", subtype: "Geomap",
		layout: { en: `\\s('field="LATLNG" ')y('@@name')\\r y('@@value')j('globalThis.popupLoaded = true;')` }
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const createMap = layout => new STWGeomap({ uuid: "bad-coordinates", subtype: "Geomap", layout: { en: layout } });
	const records = value => ({ fields: ["latlng"], rows: [{ latlng: value }] });
	await assert.rejects(createMap("").render(null, session, records("0,0")), /requires a coordinate field/);
	await assert.rejects(createMap(`\\s('field="other"')`).render(null, session, records("0,0")), /coordinate field not found: other/);
	for (const value of ["", ",0", "91,0", "0,181", "NaN,0", "1,2,3", null])
		await assert.rejects(createMap(`\\s('field="latlng"')`).render(null, session, records(value)), /Invalid coordinates in Geomap record 1/);
});

test("Geomap centers a single marker and gives popup actions their own form", async () => {
	const session = { sessionId: "geomap-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "localhost", tz: "UTC" };
	const map = new STWGeomap({
		uuid: "single-marker", subtype: "Geomap",
		layout: { en: `\\s('field="latlng"')b('/;stwsubmit')t('Submit')` }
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
	for (const format of ["text", "wysiwyg", "javascript", "html", "css", "json", "wbll", "sql"])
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
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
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

test("tabs check closable settings only on WBLL child layouts", async () => {
	const text = new STWText({
		uuid: "tabs-plain-text", subtype: "Text", name: { en: "Text" }, layout: { en: "Text body" }
	});
	const table = new STWTable({
		uuid: "tabs-closable-table", subtype: "Table", name: { en: "Table" }, layout: { en: `\\s('closable')` }
	});
	text.isVisible = () => 1;
	table.isVisible = () => 1;
	STWIndex.set(text.uuid, text);
	STWIndex.set(table.uuid, table);
	const tabs = new STWTabs({
		uuid: "tabs-raw-and-wbll-layouts",
		subtype: "Tabs",
		options: [{ ref: text.uuid }, { ref: table.uuid }],
		layout: { en: "" }
	});
	const session = {
		placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: (_session, ref) => STWIndex.get(ref) }
	};
	try {
		const html = await tabs.render(new Request("http://localhost/"), session, { fields: [] });
		assert.match(html, new RegExp(`data-ref="${text.uuid}"`));
		assert.match(html, new RegExp(`data-ref="${table.uuid}"[^>]*><span class="stwTabLabel">Table</span><i class="fa-light fa-xmark">`));
		assert.equal((html.match(/<i class="fa-light fa-xmark"><\/i>/g) || []).length, 1);
	} finally {
		STWIndex.delete(text.uuid);
		STWIndex.delete(table.uuid);
	}
});

test("accordion option names expand session and first-record placeholders", async () => {
	const target = new STWContent({ uuid: "accordion-target", subtype: "Text", name: { en: "Fallback @person" } });
	target.isVisible = () => 1;
	const accordion = new STWAccordion({
		uuid: "accordion-placeholders", subtype: "Accordion", connector: "json",
		query: JSON.stringify([{ icon: "<i>save</i>" }, { icon: "second" }]),
		options: [
			{ ref: target.uuid, name: { en: "Heading @person @@icon @@missing" } },
			{ ref: target.uuid }
		]
	});
	accordion.isVisible = () => 1;
	accordion.pathname = () => "/accordion";
	const session = {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"], ["@person", "Alice"]]),
		portal: { find: () => target }
	};
	const request = new Request("http://localhost/");
	let result = await (await accordion.serve(request, session)).json();
	assert.equal(result.error, false);
	assert.match(result.body, /Heading Alice <i>save<\/i>/);
	assert.match(result.body, /Fallback Alice/);
	assert.doesNotMatch(result.body, /@@missing|second/);
	accordion.query = JSON.stringify([{ icon: "" }]);
	result = await (await accordion.serve(request, session)).json();
	assert.match(result.body, /Heading Alice\s*<\/dt>/);
	assert.doesNotMatch(result.body, /<i>save<\/i>/);
	assert.equal(session.placeholders.has("@@icon"), false);
});

test("accordion instances remember their open panels", async () => {
	const target = new STWContent({ uuid: "accordion-panel", subtype: "Text", name: { en: "Panel" } });
	target.isVisible = () => 1;
	const accordion = new STWAccordion({ uuid: "remembered-accordion", options: [{ ref: target.uuid }, { ref: target.uuid }] });
	const html = await accordion.render(new Request("http://localhost/"), {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]), portal: { find: () => target }
	});
	const script = html.match(/<script name="STWAccordion"[^>]*>([\s\S]*?)<\/script>/)[1];
	const storage = new Map();
	const context = { sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } };
	const mount = id => {
		let listener;
		const panels = [true, false].map(open => {
			const classes = new Set([open ? "fa-angle-down" : "fa-angle-right"]);
			const icon = { className: "fa-light", classList: {
				contains: name => classes.has(name),
				toggle: (name, force) => force ? classes.add(name) : classes.delete(name)
			} };
			const dt = { getAttribute: () => target.uuid, querySelector: () => icon, nextElementSibling: { style: {} } };
			dt.closest = () => dt;
			return { dt, icon, dd: dt.nextElementSibling, click: () => listener({ target: dt, stopImmediatePropagation() {} }) };
		});
		const list = { querySelectorAll: () => panels.map(panel => panel.dt), addEventListener: (_, fn) => { listener = fn; } };
		context.self = { document: { getElementById: () => ({ querySelector: () => list }) } };
		runInNewContext(`fnSTWAccordion(${JSON.stringify(id)})`, context);
		return panels;
	};
	runInNewContext(script, context);
	const [first, second] = mount("accordion-a");
	second.click();
	first.click();
	assert.equal(first.dd.style.display, "none");
	assert.equal(second.dd.style.display, "block");
	const [redrawnFirst, redrawnSecond] = mount("accordion-a");
	assert.equal(redrawnFirst.dd.style.display, "none");
	assert.ok(redrawnFirst.icon.classList.contains("fa-angle-right"));
	assert.equal(redrawnSecond.dd.style.display, "block");
	assert.equal(mount("accordion-b")[1].dd.style.display, undefined);
});

test("accordion and tabs honor closable boolean settings and overrides", async () => {
	const fixed = new STWTable({
		uuid: "acc-fixed-panel", subtype: "Table", name: { en: "Fixed" }, layout: { en: `\\s('closable="false"')` }
	});
	const collapsible = new STWTable({
		uuid: "acc-closable-panel", subtype: "Table", name: { en: "Closable" }, layout: { en: `\\s('closable="true"')` }
	});
	const plain = new STWTable({
		uuid: "acc-plain-panel", subtype: "Table", name: { en: "Plain" }, layout: { en: "" }
	});
	for (const el of [fixed, collapsible, plain]) {
		el.isVisible = () => 1;
		STWIndex.set(el.uuid, el);
	}
	const session = {
		roles: ["guest"],
		placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: (_session, ref) => STWIndex.get(ref) }
	};
	try {
		// Accordion defaults to closable=true; child closable="false" removes angle icon and stays open.
		const accDefault = new STWAccordion({
			uuid: "acc-closable-default",
			options: [{ ref: plain.uuid }, { ref: fixed.uuid }]
		});
		const defaultHtml = await accDefault.render(new Request("http://localhost/"), session);
		assert.match(defaultHtml, new RegExp(`data-ref="${plain.uuid}"><i class="fa-light fa-angle-down"></i>Plain</dt>`));
		assert.match(defaultHtml, new RegExp(`data-ref="${fixed.uuid}">Fixed</dt><dd style="display:block">`));

		// Accordion-level closable="false" applies to plain children while child closable="true" overrides it.
		const accLocked = new STWAccordion({
			uuid: "acc-closable-locked",
			layout: { en: `\\s('closable="false"')` },
			options: [{ ref: plain.uuid }, { ref: collapsible.uuid }]
		});
		const lockedHtml = await accLocked.render(new Request("http://localhost/"), session);
		assert.match(lockedHtml, new RegExp(`data-ref="${plain.uuid}">Plain</dt><dd>`));
		assert.match(lockedHtml, new RegExp(`data-ref="${collapsible.uuid}"><i class="fa-light fa-angle-right"></i>Closable</dt>`));

		// Clicking a non-closable accordion header does not collapse its panel.
		const script = defaultHtml.match(/<script name="STWAccordion"[^>]*>([\s\S]*?)<\/script>/)[1];
		let listener;
		const fixedDd = { style: { display: "block" } };
		const fixedDt = { getAttribute: () => fixed.uuid, querySelector: () => null, nextElementSibling: fixedDd };
		fixedDt.closest = () => fixedDt;
		const list = { querySelectorAll: () => [fixedDt], addEventListener: (_, fn) => { listener = fn; } };
		const ctx = {
			sessionStorage: { getItem: () => "[]", setItem() {} },
			self: { document: { getElementById: () => ({ querySelector: () => list }) } }
		};
		runInNewContext(script, ctx);
		runInNewContext(`fnSTWAccordion("acc-closable-default")`, ctx);
		listener({ target: fixedDt, stopImmediatePropagation() {} });
		assert.equal(fixedDd.style.display, "block");

		// Tabs default to closable=false and honor explicit closable="true" / closable="false".
		const tabs = new STWTabs({
			uuid: "tabs-closable-explicit",
			options: [{ ref: plain.uuid }, { ref: fixed.uuid }, { ref: collapsible.uuid }],
			layout: { en: "" }
		});
		const tabsHtml = await tabs.render(new Request("http://localhost/"), session, { fields: [] });
		assert.doesNotMatch(tabsHtml, new RegExp(`data-ref="${plain.uuid}"[^>]*><span class="stwTabLabel">Plain</span><i class="fa-light fa-xmark">`));
		assert.doesNotMatch(tabsHtml, new RegExp(`data-ref="${fixed.uuid}"[^>]*><span class="stwTabLabel">Fixed</span><i class="fa-light fa-xmark">`));
		assert.match(tabsHtml, new RegExp(`data-ref="${collapsible.uuid}"[^>]*><span class="stwTabLabel">Closable</span><i class="fa-light fa-xmark">`));
	} finally {
		for (const el of [fixed, collapsible, plain]) STWIndex.delete(el.uuid);
	}
});

test("content options apply role visibility and still enforce referenced content visibility", async () => {
	const visible = new STWContent({ uuid: "option-visible", subtype: "Text" });
	const hidden = new STWContent({ uuid: "option-hidden", subtype: "Text" });
	visible.isVisible = () => 1;
	hidden.isVisible = () => 0;
	const targets = new Map([[visible.uuid, visible], [hidden.uuid, hidden]]);
	const session = {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: (_session, ref) => targets.get(ref) }
	};
	const request = new Request("http://localhost/");
	const options = [
		{ name: { en: "Denied option" }, ref: visible.uuid, visibility: { guest: false, developer: true } },
		{ name: { en: "Visible option" }, ref: visible.uuid },
		{ name: { en: "Hidden target" }, ref: hidden.uuid }
	];
	for (const Type of [STWTabs, STWAccordion]) {
		const content = new Type({ uuid: "options-test", options });
		const render = () => content.render(request, session, { fields: [], rows: [] });
		let html = await render();
		assert.doesNotMatch(html, /Denied option|Hidden target/);
		assert.match(html, /Visible option/);
		if (Type === STWAccordion) assert.match(html, /fa-angle-down/);
		session.roles.push("developer");
		html = await render();
		assert.match(html, /Denied option/);
		assert.doesNotMatch(html, /Hidden target/);
		session.roles.pop();
	}
	const menu = new STWMenus({
		uuid: "nested-options-test",
		options: [
			{ name: { en: "Group" }, options: [
				{ name: { en: "Nested denied" }, ref: "/denied", visibility: { guest: false } },
				{ name: { en: "Nested visible" }, ref: "/visible" },
				{ name: { en: "Hidden target" }, ref: hidden.uuid }
			] },
			{ name: { en: "Hidden group" }, visibility: { guest: false }, options: [
				{ name: { en: "Hidden child" }, ref: visible.uuid, visibility: { guest: true } }
			] }
		]
	});
	const html = await menu.render(request, session);
	assert.match(html, /Nested visible/);
	assert.doesNotMatch(html, /Nested denied|Hidden group|Hidden child|option-hidden/);
});

test("menus hide non-clickable groups without visible options while preserving spacers", async () => {
	const hidden = new STWContent({ uuid: "menu-hidden", subtype: "Text" });
	hidden.isVisible = () => 0;
	const session = {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: (_session, ref) => ref === hidden.uuid ? hidden : undefined }
	};
	const menu = new STWMenus({
		uuid: "empty-menu-groups", subtype: "Menus",
		options: [
			{ name: { en: "Empty" } },
			{ name: { en: "Hidden children" }, options: [
				{ name: { en: "Denied" }, ref: "/denied", visibility: { guest: false } },
				{ name: { en: "Hidden target" }, ref: hidden.uuid },
				{ name: { en: "Empty nested" }, options: [{}] }
			] },
			{ name: { en: "Link fallback" }, ref: "/fallback", options: [
				{ name: { en: "Denied" }, ref: "/denied", visibility: { guest: false } }
			] },
			{},
			{ name: { en: "Visible group" }, options: [{ name: { en: "Visible link" }, ref: "/visible" }] }
		]
	});
	const html = await menu.render(new Request("http://localhost/"), session);
	assert.doesNotMatch(html, /Empty|Hidden children|Denied|Hidden target/);
	assert.match(html, /<a href="\/fallback">Link fallback<\/a>/);
	assert.match(html, /data-stw-menu-spacer><\/li>.*Visible group.*Visible link/);

	menu.layout = new Map([["en", new STWLayout("\\s('mode=\"vertical\"')")]]);
	menu.options = menu.options.slice(0, 2);
	const emptyVertical = await menu.render(new Request("http://localhost/"), session);
	assert.doesNotMatch(emptyVertical, /fa-bars|Empty|Hidden children/);
});

test("menus honor the explicit vertical mode setting", async () => {
	const menu = new STWMenus({
		uuid: "vertical-mode-menu", subtype: "Menus",
		options: [{
			name: { en: "Group" },
			options: [{ name: { en: "Home" }, ref: "/home" }]
		}, { name: { en: "-" } }, { name: { en: "Other" }, ref: "/other" }]
	});
	menu.layout = new Map([["en", new STWLayout("\\s('caption=\"Menus\" mode=\"vertical\"')")]]);
	const session = {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: () => undefined }
	};
	const html = await menu.render(new Request("http://localhost/"), session);
	assert.match(html, /class="stwMenusNav stwVerticalMenu" data-stw-menu="vertical"/);
	assert.match(html, /<li class="stwMenuRoot"><menu class="stwMenuItems">/);
	assert.doesNotMatch(html, /fa-bars|aria-label="Menu"/);
	assert.match(html, /fa-angle-right" data-stw-menu-arrow/);
	assert.match(html, /<li><hr><\/li>/);

	const modalHtml = await menu.render(new Request("http://localhost/"), session, [], new Map(), { section: "modal" });
	assert.match(modalHtml, /<nav class="stwModalVerticalMenu"><menu><li>/);
	assert.doesNotMatch(modalHtml, /fa-bars|class="stwMenuRoot"/);
	assert.match(modalHtml, /Group.*<menu>.*Home/);

	menu.layout = new Map([["en", new STWLayout("\\s('mode=\"horizontal\"')")]]);
	const horizontalHtml = await menu.render(new Request("http://localhost/"), session);
	assert.match(horizontalHtml, /class="stwMenusNav" data-stw-menu="horizontal"/);
	assert.match(horizontalHtml, /fa-angle-down" data-stw-menu-arrow/);

	menu.layout = new Map([["en", new STWLayout("")]]);
	const responsiveHtml = await menu.render(new Request("http://localhost/"), session);
	assert.match(responsiveHtml, /class="stwMenusNav" data-stw-menu="responsive"/);
	assert.match(responsiveHtml, /fa-angle-down" data-stw-menu-arrow/);
});

test("modal menus render empty and dash options as separators, including through shortcuts", async () => {
	const options = [
		{ name: { en: "Before" }, ref: "#before" },
		{},
		{ name: { en: "-" } },
		{ name: { en: "After" }, ref: "#after" }
	];
	const session = {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: () => undefined }
	};
	const request = new Request("http://localhost/");
	const menu = new STWMenus({ uuid: "separator-menu", subtype: "Menus", section: "modal", options });
	let html = await menu.render(request, session);
	assert.match(html, /Before.*<li><hr><\/li>.*After/);
	assert.doesNotMatch(html, /<li><hr><\/li><li><hr><\/li>/);
	menu.section = "header";
	html = await menu.render(request, session);
	assert.doesNotMatch(html, /<hr>/);
	assert.equal((html.match(/class="stwNotOption" style="flex-grow:1"/g) || []).length, 2);

	menu.isVisible = () => 1;
	menu.pathname = () => "/separator-menu";
	const shortcut = new STWShortcut({ uuid: "separator-shortcut", subtype: "Shortcut", section: "modal", ref: menu.uuid });
	shortcut.isVisible = () => 1;
	const command = STWConnectors.command;
	STWConnectors.command = async () => ({ fields: [], rows: [] });
	STWIndex.set(menu.uuid, menu);
	try {
		const result = await (await shortcut.serve(request, session)).json();
		assert.equal(result.section, "modal");
		assert.match(result.body, /Before.*<li><hr><\/li>.*After/);
		assert.doesNotMatch(result.body, /<li><hr><\/li><li><hr><\/li>/);
		menu.section = "modal";
		shortcut.section = "header";
		const horizontal = await (await shortcut.serve(request, session)).json();
		assert.equal(horizontal.section, "header");
		assert.doesNotMatch(horizontal.body, /<hr>/);
		assert.equal((horizontal.body.match(/class="stwNotOption" style="flex-grow:1"/g) || []).length, 2);
	} finally {
		STWIndex.delete(menu.uuid);
		STWConnectors.command = command;
	}
});

test("vertical and modal menus clean up leading, trailing, and stacked separators server- and client-side", async () => {
	const session = {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: () => undefined }
	};
	const request = new Request("http://localhost/");
	const menu = new STWMenus({
		uuid: "cleaned-menu", subtype: "Menus", section: "modal",
		options: [
			{},
			{ name: { en: "Top hidden" }, ref: "#top-hidden", visibility: { guest: false } },
			{ name: { en: "-" } },
			{ name: { en: "First" }, ref: "#first" },
			{},
			{ name: { en: "Mid hidden" }, ref: "#mid-hidden", visibility: { guest: false } },
			{ name: { en: "-" } },
			{
				name: { en: "Group" },
				options: [
					{},
					{ name: { en: "Sub hidden top" }, ref: "#sub-top", visibility: { guest: false } },
					{ name: { en: "-" } },
					{ name: { en: "Sub A" }, ref: "#sub-a" },
					{},
					{ name: { en: "Sub hidden mid" }, ref: "#sub-mid", visibility: { guest: false } },
					{ name: { en: "-" } },
					{ name: { en: "Sub B" }, ref: "#sub-b" },
					{},
					{ name: { en: "Sub hidden bottom" }, ref: "#sub-bottom", visibility: { guest: false } }
				]
			},
			{},
			{ name: { en: "Bottom hidden" }, ref: "#bottom-hidden", visibility: { guest: false } },
			{ name: { en: "-" } }
		]
	});
	const html = await menu.render(request, session);
	assert.doesNotMatch(html, /Top hidden|Mid hidden|Sub hidden|Bottom hidden/);
	assert.doesNotMatch(html, /<menu><li><hr><\/li>|<li><hr><\/li><\/menu>|<li><hr><\/li><li><hr><\/li>/);
	assert.match(html, /<menu><li><div><a href="#first">First<\/a><\/div><\/li><li><hr><\/li><li>.*<menu><li><div><a href="#sub-a">Sub A<\/a><\/div><\/li><li><hr><\/li><li><div><a href="#sub-b">Sub B<\/a><\/div><\/li><\/menu><\/li><\/menu>/);

	const source = await menuClientSource();
	const context = { window: { location: { pathname: "/home" }, matchMedia: () => ({ matches: true }) } };
	runInNewContext(source, context);

	const makeList = specs => {
		const list = { children: [] };
		for (const spec of specs) {
			const item = {
				id: spec.id,
				hidden: Boolean(spec.hidden),
				firstElementChild: spec.hr ? { tagName: "HR" } : null,
				hasAttribute: name => Boolean(spec.attrs?.includes(name)),
				remove() {
					const idx = list.children.indexOf(this);
					if (idx !== -1) list.children.splice(idx, 1);
				}
			};
			list.children.push(item);
		}
		return list;
	};

	const modalList = makeList([
		{ id: "hr-top", hr: true },
		{ id: "hidden-top", hidden: true },
		{ id: "hr-top-2", hr: true },
		{ id: "copy" },
		{ id: "paste", hidden: true },
		{ id: "hr-mid-1", hr: true },
		{ id: "new-area", hidden: true },
		{ id: "new-page", hidden: true },
		{ id: "hr-mid-2", hr: true },
		{ id: "delete" },
		{ id: "hr-bottom", hr: true },
		{ id: "hidden-bottom", hidden: true }
	]);
	context.stwCleanMenu({ querySelectorAll: () => [modalList] });
	assert.deepEqual(modalList.children.map(item => item.id), ["copy", "hr-mid-2", "delete"]);

	const responsiveList = makeList([
		{ id: "hr-1", hr: true },
		{ id: "a" },
		{ id: "hr-2", hr: true },
		{ id: "hidden-mid", hidden: true },
		{ id: "hr-3", hr: true },
		{ id: "b" },
		{ id: "hr-4", hr: true }
	]);
	const nav = {
		dataset: { stwMenu: "vertical" },
		classList: { contains: () => true, toggle: () => true },
		querySelector: () => ({ classList: { remove() {} }, querySelectorAll: () => [] }),
		querySelectorAll: selector => selector === "menu" ? [responsiveList] : []
	};
	context._stwUpdatePortalLayout([nav]);
	assert.deepEqual(
		responsiveList.children.filter(item => !item.hidden).map(item => item.id),
		["a", "hr-3", "b"]
	);
});

async function menuClientSource() {
	const html = await new STWMenus({
		uuid: "responsive-menu", subtype: "Menus", options: [{ name: { en: "Home" }, ref: "#home" }]
	}).render(new Request("http://localhost/"), {
		roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]), portal: { find: () => undefined }
	});
	return html.match(/<script name="STWMenus" onload="stwInitMenus\(this\)">([\s\S]*?)<\/script>/)[1];
}

test("menus use the 1024px viewport breakpoint and restore authored modes", async () => {
	const source = await menuClientSource();
	const classes = (...initial) => {
		const values = new Set(initial);
		return {
			contains: name => values.has(name),
			add: name => values.add(name),
			remove: name => values.delete(name),
			toggle(name, force = !values.has(name)) {
				if (force) values.add(name);
				else values.delete(name);
				return force;
			}
		};
	};
	const menu = (mode = "responsive") => {
		const arrow = { classList: classes(mode === "vertical" ? "fa-angle-right" : "fa-angle-down") };
		const trigger = { expanded: "false", setAttribute(_name, value) { this.expanded = value; } };
		const root = {
			classList: classes(), querySelectorAll: selector => selector === "[aria-expanded]" ? [trigger] : []
		};
		const separator = { hidden: false, hasAttribute: name => name === "data-stw-menu-spacer" };
		const action = { hasAttribute: () => false };
		const list = { children: [separator, action] };
		const result = {
			dataset: { stwMenu: mode }, classList: classes(...(mode === "vertical" ? ["stwVerticalMenu"] : [])),
			arrow, trigger, root, separator,
			querySelector: () => root,
			querySelectorAll: selector => selector === "menu" ? [list] : [arrow]
		};
		trigger.closest = () => root;
		return result;
	};
	const responsive = menu(), fixedHorizontal = menu("horizontal"), vertical = menu("vertical");
	const context = {
		window: {
			innerWidth: 1025, location: { pathname: "/home" },
			matchMedia(query) {
				assert.equal(query, "(max-width: 1024px)");
				return { matches: this.innerWidth <= 1024 };
			}
		}
	};
	runInNewContext(source, context);
	const update = () => context._stwUpdatePortalLayout([responsive, fixedHorizontal, vertical]);
	update();
	assert.equal(responsive.classList.contains("stwVerticalMenu"), false);
	assert.equal(fixedHorizontal.classList.contains("stwVerticalMenu"), false);
	assert.equal(vertical.classList.contains("stwVerticalMenu"), true);
	assert.equal(responsive.separator.hidden, false);

	context.window.innerWidth = 1024;
	update();
	assert.equal(responsive.classList.contains("stwVerticalMenu"), true);
	assert.equal(responsive.arrow.classList.contains("fa-angle-right"), true);
	assert.equal(responsive.separator.hidden, true);
	assert.equal(fixedHorizontal.classList.contains("stwVerticalMenu"), false);
	assert.equal(fixedHorizontal.arrow.classList.contains("fa-angle-down"), true);
	assert.equal(fixedHorizontal.separator.hidden, false);
	context.window.innerWidth = 1023;
	update();
	assert.equal(responsive.classList.contains("stwVerticalMenu"), true);
	assert.equal(fixedHorizontal.classList.contains("stwVerticalMenu"), false);
	assert.equal(vertical.classList.contains("stwVerticalMenu"), true);

	context.stwToggleMenu({ type: "keydown", key: "Enter", currentTarget: responsive.trigger, preventDefault() {} });
	assert.equal(responsive.root.classList.contains("stwMenuOpen"), true);
	assert.equal(responsive.trigger.expanded, "true");
	context.stwToggleMenu({ type: "keydown", key: " ", currentTarget: responsive.trigger, preventDefault() {} });
	assert.equal(responsive.root.classList.contains("stwMenuOpen"), false);

	context.window.innerWidth = 1025;
	update();
	assert.equal(responsive.classList.contains("stwVerticalMenu"), false);
	assert.equal(fixedHorizontal.classList.contains("stwVerticalMenu"), false);
	assert.equal(vertical.classList.contains("stwVerticalMenu"), true);
	assert.equal(responsive.arrow.classList.contains("fa-angle-down"), true);
	assert.equal(responsive.separator.hidden, false);

	context.window.innerWidth = 1024;
	context.window.location.pathname = "/stws";
	update();
	assert.equal(responsive.classList.contains("stwVerticalMenu"), false);
	assert.equal(fixedHorizontal.classList.contains("stwVerticalMenu"), false);

	const menusCss = await readFile(new URL("../stwStyles/stwMenus.css", import.meta.url), "utf8");
	assert.match(menusCss, /\.stwMenusNav\[data-stw-menu="vertical"\]\s+\.stwMenuRoot\s*>\s*\.stwMenuItems\s*\{[^}]*display:\s*block;[^}]*position:\s*static/);
	assert.match(menusCss, /@media \(max-width: 1024px\)[\s\S]*\.stwMenusNav:not\(\.stwVerticalMenu\)\s+\.stwMenuRoot\s*>\s*\.stwMenuItems\s*\{[^}]*flex-wrap:\s*wrap/);
	assert.match(menusCss, /@media \(max-width: 1024px\)[\s\S]*\.stwMenusNav\.stwVerticalMenu\s+\.stwMenuItems\s+li\s*>\s*menu\s*\{[^}]*position:\s*static/);
	assert.match(menusCss, /\.stwMenusNav:not\(\.stwVerticalMenu,\s*\.stwModalVerticalMenu\)\s*>\s*menu\s*\{[^}]*border-bottom:\s*thin solid Canvas;/);
	assert.match(menusCss, /\.stwMenus li\.stwNotOption \.stwMenusNav\s*>\s*menu[\s\S]*?border-bottom:\s*0;/);
});

test("section backgrounds resolve transparent and translucent colors for articles and menus", async () => {
	const client = await readFile("./stwScripts/stwClient.js", "utf8");
	const source = client.slice(client.indexOf("function _stwBackgroundAlpha"), client.indexOf("let _stwSectionBackgroundObserver"));
	const context = { window: { getComputedStyle: element => ({ backgroundColor: element.color }) } };
	runInNewContext(source, context);
	const body = { color: "rgb(0, 0, 200)", parentElement: null };
	const section = { color: "rgb(200, 0, 0)", parentElement: body };
	assert.equal(context._stwSectionBackground(section), "rgb(200, 0, 0)");
	section.color = "rgba(200, 0, 0, 0.5)";
	assert.equal(context._stwSectionBackground(section), "color-mix(in srgb, rgb(from rgba(200, 0, 0, 0.5) r g b / 1) 50%, rgb(0, 0, 200))");
	for (const transparent of ["rgba(0, 0, 0, 0)", "color(srgb 1 0 0 / 0)", "transparent"]) {
		section.color = transparent;
		assert.equal(context._stwSectionBackground(section), "rgb(0, 0, 200)");
	}
});

test("section background updates follow section style and theme changes", async () => {
	const client = await readFile("./stwScripts/stwClient.js", "utf8");
	const source = client.slice(client.indexOf("function _stwBackgroundAlpha"), client.indexOf("function setup()"));
	const frames = [], listeners = new Map();
	let observer;
	let background = "";
	const section = {
		color: "rgb(100, 0, 0)", parentElement: null,
		style: {
			getPropertyValue: () => background,
			setProperty: (_name, value) => { background = value; }
		},
		matches: () => true
	};
	const context = {
		window: {
			getComputedStyle: element => ({ backgroundColor: element.color }),
			matchMedia: () => ({ addEventListener: (_event, handler) => listeners.set("theme", handler) }),
			addEventListener: (event, handler) => listeners.set(event, handler)
		},
		document: { documentElement: {}, querySelectorAll: () => [section] },
		requestAnimationFrame: callback => frames.push(callback),
		MutationObserver: class {
			constructor(callback) { observer = callback; }
			observe() {}
		}
	};
	runInNewContext(source, context);
	context._stwObserveSectionBackgrounds();
	context._stwObserveSectionBackgrounds();
	assert.equal(frames.length, 1);
	frames.shift()();
	assert.equal(background, "rgb(100, 0, 0)");
	section.color = "rgba(0, 0, 0, 0)";
	observer([{ type: "attributes", target: section }]);
	frames.shift()();
	assert.equal(background, "Canvas");
	section.color = "rgb(0, 100, 0)";
	listeners.get("theme")();
	frames.shift()();
	assert.equal(background, "rgb(0, 100, 0)");
});

test("menu scripts observe only while menu contents are present and restart without duplication", async () => {
	const source = await menuClientSource();
	const listeners = new Set(), observers = [], frames = [], updates = [];
	let present = false;
	const menu = {};
	const events = prefix => ({
		addEventListener: type => listeners.add(`${prefix}:${type}`),
		removeEventListener: type => listeners.delete(`${prefix}:${type}`)
	});
	const observer = class {
		constructor(callback) {
			this.callback = callback;
			observers.push(this);
		}
		observe() {}
		disconnect() { this.disconnected = true; }
	};
	const screen = { ...events("screen"), matches: false };
	const context = {
		window: { location: { pathname: "/home" }, matchMedia: () => screen },
		document: {
			body: {}, ...events("document"),
			querySelector: () => present ? menu : null,
			querySelectorAll: () => present ? [menu] : []
		},
		MutationObserver: observer,
		requestAnimationFrame: callback => frames.push(callback)
	};
	runInNewContext(source, context);
	context._stwUpdatePortalLayout = menus => updates.push(menus.length);
	context.stwInitMenus();
	assert.equal(observers.length, 0);

	present = true;
	context.stwInitMenus();
	context.stwInitMenus();
	assert.equal(observers.length, 1);
	assert.equal(frames.length, 1);
	frames.shift()();
	assert.equal(listeners.size, 3);

	present = false;
	observers[0].callback();
	frames.shift()();
	assert.ok(observers.every(instance => instance.disconnected));
	assert.equal(listeners.size, 0);

	present = true;
	context.stwInitMenus();
	assert.equal(observers.length, 2);
	frames.shift()();
	assert.deepEqual(updates, [1, 0, 1]);
});

test("Ace multiline editors synchronize their textarea and form reset", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const form = new EventTarget();
	class Textarea extends EventTarget {
		constructor() {
			super();
			this.dataset = { stwEditor: "html" };
			this.tagName = "TEXTAREA";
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
	let wrapMode;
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
			setUseWrapMode: enabled => { wrapMode = enabled; },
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
		stwStudioWBLLMode: () => "wbll-mode",
		stwAceModes: {
			wbll: () => "wbll-mode",
			jsonata: () => "jsonata-mode",
			xpath: () => "xpath-mode"
		},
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
	assert.equal(wrapMode, true);
	assert.equal(value, "original");
	await window.stwSetEditorLanguage(textarea, "sql");
	assert.equal(mode, "ace/mode/sql");
	assert.equal(textarea.dataset.stwEditor, "sql");
	await window.stwSetEditorLanguage(textarea, "wbll");
	assert.equal(mode, "wbll-mode");
	assert.equal(textarea.dataset.stwEditor, "wbll");
	await window.stwSetEditorLanguage(textarea, "jsonata");
	assert.equal(mode, "jsonata-mode");
	assert.equal(textarea.dataset.stwEditor, "jsonata");
	await window.stwSetEditorLanguage(textarea, "xpath");
	assert.equal(mode, "xpath-mode");
	assert.equal(textarea.dataset.stwEditor, "xpath");
	await window.stwSetEditorLanguage(textarea, "graphql");
	assert.equal(mode, "ace/mode/graphqlschema");
	assert.equal(textarea.dataset.stwEditor, "graphql");
	await window.stwSetEditorLanguage(textarea, "dax");
	assert.equal(mode, "ace/mode/text");
	assert.equal(textarea.dataset.stwEditor, "dax");
	await window.stwSetEditorLanguage(textarea, "LDAP");
	assert.equal(mode, "ace/mode/text");
	assert.equal(textarea.dataset.stwEditor, "ldap");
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
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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

test("modal menu positioning follows pointer or keyboard triggers and fits the viewport", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const window = { addEventListener() {}, innerWidth: 800, innerHeight: 600, location: { search: "?page=1" } };
	window.self = window.top = window;
	const sent = [];
	const context = {
		window, document: { addEventListener() {} }, sessionStorage: { getItem: () => "x1" },
		WebSocket: { OPEN: 1 }, socket: { readyState: 1, send: data => sent.push(JSON.parse(data)) }
	};
	runInNewContext(source, context);
	runInNewContext("stwWS = socket", context);
	const target = {
		ownerDocument: { defaultView: window },
		getBoundingClientRect: () => ({ right: 100, bottom: 80 })
	};
	const pointer = context.stwMenuPosition({ currentTarget: target, detail: 1, clientX: 790, clientY: 590 });
	context.stwOpenModalMenu("menu-resource", pointer);
	assert.deepEqual(sent[0], {
		method: "PATCH", resource: "menu-resource",
		options: { placeholder: "", menuPosition: { x: 790, y: 590 } }, search: "?page=1"
	});
	const dialog = {
		ownerDocument: { defaultView: window }, style: {},
		getBoundingClientRect: () => ({ width: 200, height: 120 })
	};
	context._stwPositionModalMenu(dialog, pointer);
	assert.equal(dialog.style.left, "586px");
	assert.equal(dialog.style.top, "466px");
	const keyboard = context.stwMenuPosition({ currentTarget: target, detail: 0 });
	context._stwPositionModalMenu(dialog, keyboard);
	assert.equal(dialog.style.left, "104px");
	assert.equal(dialog.style.top, "84px");
	const frame = {
		ownerDocument: { defaultView: window }, offsetWidth: 200, offsetHeight: 100, clientLeft: 1, clientTop: 1,
		getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 200 })
	};
	target.ownerDocument.defaultView = { top: window, frameElement: frame };
	const embedded = context.stwMenuPosition({ currentTarget: target, detail: 1, clientX: 10, clientY: 20 });
	assert.equal(embedded.x, 122);
	assert.equal(embedded.y, 92);
	assert.throws(() => context.stwOpenModalMenu("menu-resource", { x: NaN, y: 10 }), /Invalid menu trigger position/);
});

test("modal menus dismiss on Escape or an outside click without changing other dialogs", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const dialogs = [];
	let socket;
	const document = {
		addEventListener() {},
		getElementById: () => null,
		querySelector: () => dialogs.at(-1),
		body: { insertAdjacentHTML() {
			const handlers = {};
			dialogs.push({
				handlers, dataset: {}, addEventListener: (type, handler) => { (handlers[type] ||= []).push(handler); },
				showModal() { this.open = true; }, focus() { this.focused = true; },
				getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 300 }),
				close() { this.open = false; }
			});
		} }
	};
	const window = { addEventListener() {}, location: { protocol: "http:", host: "localhost" } };
	window.self = window.top = window;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const context = { window, document, WebSocket: FakeWebSocket, sessionStorage: { getItem: () => "x1" } };
	runInNewContext(source, context);
	context._stwSetupContent = async () => {};
	context.stwStartWebsocket();
	await socket.onmessage({ data: JSON.stringify({ method: "PUT", section: "modal", modalMenu: true, body: "<article></article>" }) });
	const menu = dialogs[0];
	assert.equal(menu.dataset.stwModalMenu, "true");
	assert.equal(menu.focused, true);
	menu.handlers.keydown[0]({ key: "Enter", defaultPrevented: false, preventDefault() { throw new Error("Unexpected cancellation"); } });
	assert.equal(menu.open, true);
	const pointer = (x, y, target = menu) => ({ target, button: 0, detail: 1, clientX: x, clientY: y });
	menu.handlers.pointerdown[0](pointer(120, 120));
	menu.handlers.click[0](pointer(50, 50));
	assert.equal(menu.open, true, "dragging from inside to outside does not dismiss");
	menu.handlers.pointerdown[0](pointer(50, 50));
	menu.handlers.click[0](pointer(120, 120));
	assert.equal(menu.open, true, "releasing inside does not dismiss");
	menu.handlers.pointerdown[0](pointer(50, 50, {}));
	menu.handlers.click[0](pointer(50, 50, {}));
	assert.equal(menu.open, true, "menu descendants outside the dialog do not dismiss");
	menu.handlers.pointerdown[0](pointer(50, 50));
	menu.handlers.click[0](pointer(50, 50));
	assert.equal(menu.open, false, "clicking the backdrop dismisses the menu");
	menu.showModal();
	let prevented = false;
	menu.handlers.keydown[0]({ key: "Escape", defaultPrevented: false, preventDefault() { prevented = true; } });
	assert.equal(prevented, true);
	assert.equal(menu.open, false);
	await socket.onmessage({ data: JSON.stringify({ method: "PUT", section: "modal", body: "<article></article>" }) });
	assert.equal(dialogs[1].dataset.stwModalMenu, undefined);
	assert.equal(dialogs[1].handlers.keydown, undefined);
});

test("Studio dialogs mount on top document while portal dialogs stay in their own document", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	for (const section of ["modal", "modeless"]) {
		const topDialogs = [];
		const iframeDialogs = [];
		const makeDoc = (dialogs) => ({
			addEventListener() {},
			getElementById: id => dialogs.map(dialog => dialog.article).find(article => article.id === id),
			querySelector: () => dialogs[0],
			body: {
				insertAdjacentHTML(_position, html) {
					const dialog = {
						dataset: {},
						addEventListener() {},
						showModal() { this.open = true; },
						show() { this.open = true; }
					};
					dialog.article = makeArticle(html, dialog);
					dialog.firstElementChild = dialog.article;
					dialogs.unshift(dialog);
				}
			}
		});
		function makeArticle(html, dialog) {
			const idMatch = /\bid="([^"]+)"/.exec(html);
			return {
				id: idMatch?.[1] || "", html, dataset: {}, parentElement: dialog,
				closest: selector => selector === "dialog" ? dialog : null,
				insertAdjacentHTML(_position, replacement) {
					dialog.article = makeArticle(replacement, dialog);
					dialog.firstElementChild = dialog.article;
					this.nextElementSibling = dialog.article;
				},
				remove() {}
			};
		}
		const topDocument = makeDoc(topDialogs);
		const iframeDocument = makeDoc(iframeDialogs);
		const topWindow = { document: topDocument };
		topWindow.self = topWindow.top = topWindow;
		const makeSocket = (embedded) => {
			let socket;
			const doc = embedded ? iframeDocument : topDocument;
			const win = { addEventListener() {}, location: { protocol: "http:", host: "localhost" }, top: topWindow };
			win.self = win;
			if (!embedded) win.top = win;
			class FakeWebSocket {
				static OPEN = 1;
				static CONNECTING = 0;
				constructor() { socket = this; }
			}
			const context = { window: win, document: doc, WebSocket: FakeWebSocket, sessionStorage: { getItem: () => "x1" } };
			runInNewContext(source, context);
			context._stwSetupContent = async () => {};
			context.stwStartWebsocket();
			return socket;
		};
		const topSocket = makeSocket(false);
		const previewSocket = makeSocket(true);

		// Studio dialog (/stws/...) reuses topDocument and never mounts inside preview iframe.
		await topSocket.onmessage({ data: JSON.stringify({
			method: "PUT", id: "studio-dlg", section, pathname: "/stws/settings", search: "?a=1",
			body: `<article id="studio-dlg">Studio 0</article>`
		}) });
		await previewSocket.onmessage({ data: JSON.stringify({
			method: "PUT", id: "studio-dlg", section, pathname: "/stws/settings", search: "?a=2",
			body: `<article id="studio-dlg">Studio 1</article>`
		}) });
		assert.equal(topDialogs.length, 1, `studio ${section}`);
		assert.equal(iframeDialogs.length, 0, `studio should not mount in iframe (${section})`);
		assert.match(topDialogs[0].article.html, /Studio 1/);
		assert.equal(topDialogs[0].dataset.stwSection, section);
		assert.equal(topDialogs[0].dataset.stwInitialSearch, "?a=1");
		assert.equal(topDialogs[0].dataset.stwSearch, "?a=2");

		// Portal dialog (/shop/...) mounts in preview iframe's own document, leaving topDocument untouched.
		await previewSocket.onmessage({ data: JSON.stringify({
			method: "PUT", id: "order-details", section, pathname: "/shop/order-details", search: "?id=7",
			body: `<article id="order-details">Portal 0</article>`
		}) });
		assert.equal(topDialogs.length, 1, `portal ${section} should not mount in topDocument`);
		assert.equal(iframeDialogs.length, 1, `portal ${section} should mount in iframe`);
		assert.equal(iframeDialogs[0].open, true);
		assert.equal(iframeDialogs[0].article.dataset.stwPathname, "/shop/order-details");
		assert.equal(iframeDialogs[0].article.dataset.stwSearch, "?id=7");
	}
});

test("In-dialog query and mutation actions refresh targeted content via WebSocket PATCH without page navigation", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const submitListeners = [];
	const clickListeners = [];
	const sent = [];
	const fetched = [];
	let reloaded = 0;
	let assigned = null;

	const makeArticle = (id, pathname, search, extra = {}) => ({
		id,
		dataset: { stwPathname: pathname, ...(search !== undefined ? { stwSearch: search } : {}), ...extra },
		closest(selector) {
			if (selector === "article[id]") return this;
			return null;
		}
	});
	const rootArticle = makeArticle("c-dialog", "/widgets/picker", "?pickercontent=c-table&idAttivita=5");
	const embeddedArticle = makeArticle("c-table", "/registry/countries", undefined);
	const pageArticle = makeArticle("c-page", "/shop/items", "?page=2");

	const dialog = {
		open: true,
		dataset: { stwSection: "modal", stwSearch: "?pickercontent=c-table&idAttivita=5", stwInitialSearch: "?pickercontent=c-table&idAttivita=5" },
		closed: 0,
		close() { this.closed++; this.open = false; },
		contains: (node) => node === rootArticle || node === embeddedArticle,
		querySelector: (selector) => selector === ":scope > article[id]" ? rootArticle : null,
		querySelectorAll: (selector) => selector === "article[id]" ? [rootArticle, embeddedArticle] : []
	};

	const document = {
		addEventListener(type, handler) {
			if (type === "submit") submitListeners.push(handler);
			if (type === "click") clickListeners.push(handler);
		},
		querySelectorAll: (selector) => selector === "article[id]" ? [rootArticle, embeddedArticle, pageArticle] : []
	};
	const window = {
		addEventListener() {},
		alert(msg) { throw new Error("stwMessage alert: " + msg); },
		location: {
			href: "https://example.test/shop/items?page=2",
			origin: "https://example.test",
			protocol: "https:",
			host: "example.test",
			reload() { reloaded++; },
			assign(url) { assigned = url; }
		}
	};
	window.self = window.top = window;

	class FakeFormData {
		constructor(entries = []) { this._entries = entries.map(([k, v]) => [k, v]); }
		entries() { return this._entries[Symbol.iterator](); }
		has(key) { return this._entries.some(([k]) => k === key); }
		get(key) { return this._entries.find(([k]) => k === key)?.[1]; }
		set(key, value) {
			const idx = this._entries.findIndex(([k]) => k === key);
			if (idx >= 0) this._entries[idx][1] = value;
			else this._entries.push([key, value]);
		}
	}

	let formEntries = [];
	const context = {
		window, document, URL, URLSearchParams,
		FormData: class { constructor() { return new FakeFormData(formEntries); } },
		File: class {},
		WebSocket: class FakeWS { static OPEN = 1; static CONNECTING = 0; constructor() { this.readyState = 1; } send(raw) { sent.push(JSON.parse(raw)); } },
		sessionStorage: { getItem: () => "x1", setItem() {}, removeItem() {} },
		fetch: async (url, req) => {
			fetched.push({ url: String(url), method: req.method, redirect: req.body?.get("stwRedirect") });
			return { ok: true, status: 200, url: "https://example.test/widgets/picker?idAttivita=5&slug=updated", headers: { get: () => "" } };
		}
	};
	runInNewContext(source, context);
	context.stwStartWebsocket();

	const makeForm = (article = rootArticle) => ({
		id: "stwFEc-dialog",
		resets: 0,
		reset() { this.resets++; },
		querySelector() { return null; },
		getAttribute() { return ""; },
		closest(sel) {
			if (sel === "dialog") return dialog;
			if (sel === "article[id]") return article;
			return null;
		}
	});

	// 1. stwfilter targeting embedded article refreshes only that article in place with base search preserved.
	formEntries = [["txt", "Ita"]];
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwfilter",
			dataset: { stwActionToken: "tok", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "/registry/countries" : null,
			closest: () => null
		}
	});
	assert.deepEqual(sent.at(-1), {
		method: "PATCH",
		resource: "c-table",
		options: { placeholder: "" },
		search: "?pickercontent=c-table&idAttivita=5&txt=Ita"
	});
	assert.equal(reloaded, 0);
	assert.equal(assigned, null);
	assert.equal(fetched.length, 0);

	// 2. stwfilter with blank target refreshes dialog root with section preserved.
	formEntries = [["txt", "Ger"], ["idAttivita", ""]];
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwfilter",
			dataset: { stwActionToken: "tok", stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "" : null,
			closest: () => null
		}
	});
	assert.deepEqual(sent.at(-1), {
		method: "PATCH",
		resource: "c-dialog",
		options: { placeholder: "", section: "modal" },
		search: "?pickercontent=c-table&txt=Ger"
	});
	assert.equal(reloaded, 0);
	assert.equal(assigned, null);

	// 3. stwsearch with blank target replaces search params instead of merging base search.
	formEntries = [["txt", "Spa"]];
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwsearch",
			dataset: { stwActionToken: "tok", stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "" : null,
			closest: () => null
		}
	});
	assert.deepEqual(sent.at(-1), {
		method: "PATCH",
		resource: "c-dialog",
		options: { placeholder: "", section: "modal" },
		search: "?txt=Spa"
	});

	// 4. stwreset with blank target restores the dialog's initial search.
	const resetForm = makeForm();
	clickListeners[0]({
		preventDefault() {},
		target: {
			form: resetForm,
			dataset: { stwActionToken: "tok", stwCurrentUrl: "true", stwParams: "[]" },
			getAttribute: (name) => name === "formaction" ? "" : null,
			closest(sel) {
				if (sel.includes("stwreset")) return this;
				if (sel === "dialog") return dialog;
				return null;
			}
		}
	});
	assert.equal(resetForm.resets, 1);
	assert.deepEqual(sent.at(-1), {
		method: "PATCH",
		resource: "c-dialog",
		options: { placeholder: "", section: "modal" },
		search: "?pickercontent=c-table&idAttivita=5"
	});
	assert.equal(reloaded, 0);

	// 5. Mutation action (stwupdate) uses dialog's own query string, keeps dialog open, and refreshes with response search.
	formEntries = [["name", "Updated"]];
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwupdate",
			dataset: { stwActionToken: "tok", stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "" : null,
			closest: () => null
		}
	});
	assert.equal(fetched.length, 1);
	assert.equal(new URL(fetched[0].redirect).search, "?pickercontent=c-table&idAttivita=5");
	assert.equal(dialog.open, true);
	assert.equal(dialog.closed, 0);
	assert.deepEqual(sent.at(-1), {
		method: "PATCH",
		resource: "c-dialog",
		options: { placeholder: "", section: "modal" },
		search: "?idAttivita=5&slug=updated"
	});
	assert.equal(reloaded, 0);
	assert.equal(assigned, null);

	// 6. Explicit page destination (no matching article) and stwlogoff still navigate normally.
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwupdate",
			dataset: { stwActionToken: "tok", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "/shop/orders" : null,
			closest: () => null
		}
	});
	assert.equal(assigned, "https://example.test/widgets/picker?idAttivita=5&slug=updated");

	assigned = null;
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwlogoff",
			dataset: { stwActionToken: "tok", stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "" : null,
			closest: () => null
		}
	});
	assert.equal(assigned, "https://example.test/widgets/picker?idAttivita=5&slug=updated");

	// 7. Mutation targeting an article outside the dialog refreshes that article and closes the dialog.
	assigned = null;
	dialog.open = true;
	dialog.closed = 0;
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwdelete",
			dataset: { stwActionToken: "tok", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "/shop/items" : null,
			closest: () => null
		}
	});
	assert.deepEqual(sent.at(-1), {
		method: "PATCH",
		resource: "c-page",
		options: { placeholder: "" },
		search: "?idAttivita=5&slug=updated"
	});
	assert.equal(dialog.open, false);
	assert.equal(dialog.closed, 1);
	assert.equal(assigned, null);

	// 8. Non-refresh 204 response inside an open dialog closes the dialog without navigating away.
	assigned = null;
	dialog.open = true;
	dialog.closed = 0;
	context.fetch = async (url, req) => {
		fetched.push({ url: String(url), method: req.method, redirect: req.body?.get("stwRedirect") });
		return { ok: true, status: 204, url: "https://example.test/shop/missing-list", headers: { get: () => "" } };
	};
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwdelete",
			dataset: { stwActionToken: "tok", stwParams: "[]", stwOrigin: "c-dialog" },
			getAttribute: (name) => name === "formaction" ? "/shop/missing-list" : null,
			closest: () => null
		}
	});
	assert.equal(dialog.open, false);
	assert.equal(dialog.closed, 1);
	assert.equal(assigned, null);
});

test("Escape closes the focused or modal dialog unless handled or its cancel event is prevented", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const listeners = [];
	let openModal = null;
	const document = {
		addEventListener: (type, handler) => { if (type === "keydown") listeners.push(handler); },
		querySelector: selector => selector === "dialog[open]:modal" ? openModal : null
	};
	const window = { addEventListener() {}, location: { protocol: "http:", host: "localhost" } };
	window.self = window.top = window;
	runInNewContext(source, { window, document, Event, sessionStorage: { getItem: () => "x1" } });
	const dialog = (keep = false) => ({
		open: true,
		dispatchEvent(event) { if (keep) event.preventDefault(); return !event.defaultPrevented; },
		close() { this.open = false; }
	});
	const press = (target, defaultPrevented = false) => {
		const event = { key: "Escape", target, defaultPrevented, preventDefault() { this.defaultPrevented = true; } };
		for (const listener of listeners) listener(event);
		return event;
	};
	const modeless = dialog();
	const field = { closest: selector => selector === "dialog[open]" ? modeless : null };
	press(field, true);
	assert.equal(modeless.open, true, "handled Escape keys are left alone");
	assert.equal(press(field).defaultPrevented, true);
	assert.equal(modeless.open, false);
	const kept = dialog(true);
	press({ closest: () => kept });
	assert.equal(kept.open, true, "a prevented cancel event keeps the dialog open");
	openModal = dialog();
	press({ closest: () => null });
	assert.equal(openModal.open, false, "the open modal closes when focus is outside it");
	openModal = null;
	assert.equal(press({}).defaultPrevented, false);
});

test("dialog headings drag within the viewport without intercepting controls", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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
		classList: { contains: name => name === "stwDialogExpanded" && dialog.expanded },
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
	dialog.expanded = true;
	heading.captured = undefined;
	handlers.pointerdown(event(400, 300));
	assert.equal(heading.captured, undefined, "expanded dialogs do not start dragging");
	handlers.pointerdown(event(0, 0, { target: { closest: () => null } }));
	assert.ok(!classes.has("stwDragging"));
});

test("captioned modal dialogs render expand/close icons in stwContent.js and toggle without losing dragged position", async () => {
	const makeContent = (section, caption = true, expandable = false) => new STWForm({
		uuid: `c-${section}-${caption}-${expandable}`,
		subtype: "Form",
		section,
		layout: { en: caption ? `\\s('caption="Details"${expandable ? " expandable" : ""}')t('Body')` : `t('Body')` }
	});
	const sess = { placeholders: new Map([["@@stwlanguage", "en"]]), roles: ["guest"], isVisible: () => 1 };
	const modalEl = makeContent("modal", true, true); const plainModalEl = makeContent("modal", true); plainModalEl.isVisible = () => 1; plainModalEl.pathname = () => "/pm"; modalEl.isVisible = () => 1; modalEl.pathname = () => "/m";
	const modelessEl = makeContent("modeless", true); modelessEl.isVisible = () => 1; modelessEl.pathname = () => "/ml";
	const uncaptionedModal = makeContent("modal", false); uncaptionedModal.isVisible = () => 1; uncaptionedModal.pathname = () => "/mu";
	const mainEl = makeContent("main", true); mainEl.isVisible = () => 1; mainEl.pathname = () => "/mn";

	const modalBody = (await (await modalEl.serve(null, sess)).json()).body;
	assert.match(modalBody, /<h1>Details <i class="fa-light fa-expand stwDialogExpand"[^>]*><\/i> <i class="fa-light fa-xmark"[^>]*><\/i><\/h1>/);
	const modelessBody = (await (await modelessEl.serve(null, sess)).json()).body;
	const plainModalBody = (await (await plainModalEl.serve(null, sess)).json()).body;
	assert.doesNotMatch(plainModalBody, /stwDialogExpand/, "expandable defaults to false");
	assert.match(plainModalBody, /<h1>Details <i class="fa-light fa-xmark"/);
	assert.doesNotMatch(modelessBody, /stwDialogExpand/);
	assert.match(modelessBody, /<h1>Details <i class="fa-light fa-xmark"[^>]*><\/i><\/h1>/);
	const uncaptionedBody = (await (await uncaptionedModal.serve(null, sess)).json()).body;
	assert.doesNotMatch(uncaptionedBody, /<h1>|fa-xmark|stwDialogExpand/);
	const mainBody = (await (await mainEl.serve(null, sess)).json()).body;
	assert.doesNotMatch(mainBody, /fa-xmark|stwDialogExpand/);

	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const classes = new Set(), iconClasses = new Set(["fa-expand"]);
	const classList = set => ({
		contains: name => set.has(name),
		toggle(name, force) {
			const enabled = force ?? !set.has(name);
			if (enabled) set.add(name); else set.delete(name);
			return enabled;
		}
	});
	const expandIcon = {
		classList: classList(iconClasses),
		dataset: { stwLabelExpand: "Expand dialog", stwLabelRestore: "Restore dialog" },
		setAttribute(name, value) { this[name] = value; }
	};
	const dialog = {
		classList: classList(classes),
		style: { left: "200px", top: "150px" },
		querySelector: () => expandIcon
	};
	expandIcon.closest = (sel) => sel === "dialog" ? dialog : null;
	const window = { addEventListener() {} };
	window.self = window.top = window;
	const context = {
		window, document: { addEventListener() {} }, sessionStorage: { getItem: () => "x1" }
	};
	runInNewContext(source, context);
	let stopped = false;
	context.stwToggleDialogExpand({ currentTarget: expandIcon, stopPropagation() { stopped = true; } });
	assert.ok(stopped);
	assert.ok(classes.has("stwDialogExpanded"));
	assert.equal(expandIcon["aria-label"], "Restore dialog");
	assert.ok(iconClasses.has("fa-compress"));
	context.stwToggleDialogExpand({ currentTarget: expandIcon, stopPropagation() {} });
	assert.equal(classes.has("stwDialogExpanded"), false);
	assert.equal(expandIcon["aria-label"], "Expand dialog");
	assert.deepEqual(dialog.style, { left: "200px", top: "150px" });

	classes.add("stwDialogExpanded");
	context._stwSyncDialogExpandState(dialog);
	assert.equal(expandIcon["aria-label"], "Restore dialog", "replacement captions reflect the dialog state");
});

test("studio pages cannot be framed, including when requested by UUID", async () => {
	const area = new STWArea({ uuid: "a-frame-test", slug: { en: "stws" } });
	const page = new STWPage({ uuid: "p0pW96J9Jr3ZXfO7Adwq3zZ", slug: { en: "interface" }, visibility: { developer: true } });
	area.parent = { pathname: () => "" };
	page.parent = area;
	const session = { roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"]]), portal: { mainpage: "" } };

	const response = await page.serve(new Request("http://localhost/p0pW96J9Jr3ZXfO7Adwq3zZ"), session);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");

	area.slug.set("en", "other");
	const ordinaryResponse = await page.serve(new Request("http://localhost/other/interface"), session);
	assert.equal(ordinaryResponse.headers.get("content-security-policy"), null);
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
			assert.match(data.uuid, new RegExp(`^${type[0].toLowerCase()}[0-9a-zA-Z]{22}$`));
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

test("generated portal IDs use the webbase prefix and are indexed", () => {
	const portal = new STWPortal({ type: "Portal" });
	try {
		assert.match(portal.uuid, /^w[0-9a-zA-Z]{22}$/);
		assert.equal(STWIndex.get(portal.uuid), portal);
	} finally {
		STWIndex.delete(portal.uuid);
	}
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
		const feedback = [];
		let proposals = 0;
		const mock = async (url, options) => {
			const body = JSON.parse(options.body);
			if (url === "http://127.0.0.1:11435/feedback") {
				feedback.push(body);
				return new Response(null, { status: 204 });
			}
			assert.equal(url, "http://127.0.0.1:11435/chat");
			assert.equal(body.element.uuid, "ctest");
			assert.ok(["Old", "New"].includes(body.element.name));
			assert.equal(body.element.children, undefined);
			return Response.json({ answer: "Suggested edit", changes: { name: "New", layout: "New layout", query: '{"value":"new"}' }, proposalId: `prop-${++proposals}` });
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
		assert.deepEqual(feedback, [{ id: "prop-1", outcome: "accepted" }]);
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
		// A new exchange supersedes the pending, never-applied proposal.
		await run(session, "/chat", "POST", chat);
		assert.deepEqual(feedback, [
			{ id: "prop-1", outcome: "accepted" }, { id: "prop-2", outcome: "rejected" }
		]);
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

test("assistant API scopes strictly to webbase.wbol, shares connector schemas without row data, and persists targetUuid changes", async () => {
	const webbaseSource = `<?xml version="1.0"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="w-scope" langs="en">
<name><text xml:lang="en" slug="">My Portal</text></name>
<visibility><role id="developer" visibility="true"/></visibility>
<children>
<content uuid="c-offices" type="Table" class="stwTable">
<name><text xml:lang="en" slug="offices">Offices</text></name>
<query connector="sqlschema" parameters="region=eu">SELECT id, city FROM offices</query>
<layout><text xml:lang="en">\\s('key="id"')l('City')e</text></layout>
<visibility><role id="developer" visibility="true"/></visibility>
</content>
</children>
</webbase>`;
	const studioSource = `<?xml version="1.0"?>
<webbaselet xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="a-studio-only">
<name><text xml:lang="en" slug="stws">Studio</text></name>
<children>
<content uuid="c-studio-internal" type="Text">
<name><text xml:lang="en" slug="internal">Internal</text></name>
<layout><text xml:lang="en">Studio text</text></layout>
<visibility><role id="developer" visibility="true"/></visibility>
</content>
</children>
</webbaselet>`;

	const dir = await mkdtemp(join(tmpdir(), "stw-assistant-scope-"));
	const webbaseFile = join(dir, "webbase.wbol");
	const connectorsFile = join(dir, "connectors.json");
	const oldEnv = { ...process.env };
	const queriedSql = [];
	let mongoFindCalled = false;
	try {
		await writeFile(webbaseFile, webbaseSource);
		await writeFile(connectorsFile, JSON.stringify([
			{ id: "sqlschema", name: "Main SQL", connection: "mysql://secret-user@127.0.0.1/app", password: "secret-password" },
			{ id: "mongoschema", name: "Docs", connection: "mongodb://127.0.0.1/docs" }
		]));
		process.env.WEBBASE = webbaseFile;
		process.env.CONNECTORS = connectorsFile;
		process.env.STW_ASSISTANT_TOKEN = "y".repeat(32);
		process.env.PORTAL_URL = "";
		process.env.ALLOW_AI = "true";

		await STWConnectors.resetRuntime();
		STWConnectors.connectors.set("sqlschema", {
			type: "mysql",
			client: {
				query: async (sql) => {
					queriedSql.push(sql);
					if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
						return [[{ name: "offices", kind: "BASE TABLE" }]];
					}
					if (sql.includes("INFORMATION_SCHEMA.COLUMNS")) {
						return [[
							{ tbl: "offices", col: "id", dtype: "int", nullable: "NO", ckey: "PRI" },
							{ tbl: "offices", col: "city", dtype: "varchar", nullable: "YES", ckey: "" }
						]];
					}
					throw new Error(`Unexpected SQL data query: ${sql}`);
				},
				end: async () => {}
			}
		});
		STWConnectors.connectors.set("mongoschema", {
			type: "mongodb",
			client: { close: async () => {} },
			database: {
				listCollections: () => ({
					toArray: async () => [{
						name: "tickets",
						type: "collection",
						options: { validator: { $jsonSchema: { required: ["_id"], properties: { _id: { bsonType: "objectId" }, title: { bsonType: "string" } } } } }
					}]
				}),
				collection: () => ({
					findOne: async () => { mongoFindCalled = true; return { secret: "data" }; }
				})
			}
		});

		const portal = new STWPortal(WBOL(webbaseSource));
		const studioArea = new STWArea(WBOL(studioSource));
		studioArea.parent = portal;
		portal.children.push(studioArea);
		registerWebbaselet(studioArea, "studio");

		const session = { roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]), states: new Map() };

		// 1. Webbase context includes visible webbase.wbol elements and excludes stwStudio webbaselet.
		const ctx = collectWebbaseContext(session);
		assert.deepEqual(ctx.elements.map((e) => e.uuid), ["c-offices"]);

		// 2. Connector schema inspector reads only configured connectors' metadata (no built-ins, no row data, no credentials).
		const schemas = await collectConnectorSchemas();
		assert.deepEqual(schemas.map((c) => c.id), ["sqlschema", "mongoschema"]);
		assert.equal(schemas.some((c) => c.type === "builtin"), false);
		const sqlSchema = schemas.find((c) => c.id === "sqlschema");
		assert.equal(sqlSchema.password, undefined);
		assert.equal(sqlSchema.user, undefined);
		assert.deepEqual(sqlSchema.tables, [{
			name: "offices",
			kind: "table",
			columns: [
				{ name: "id", type: "int", pk: true },
				{ name: "city", type: "varchar", nullable: true }
			]
		}]);
		assert.ok(queriedSql.every((q) => /INFORMATION_SCHEMA/i.test(q)));
		const mongoSchema = schemas.find((c) => c.id === "mongoschema");
		assert.equal(mongoFindCalled, false);
		assert.deepEqual(mongoSchema.collections, [{
			name: "tickets",
			kind: "collection",
			columns: [
				{ name: "_id", type: "objectId", nullable: false },
				{ name: "title", type: "string", nullable: true }
			]
		}]);

		// 3. Attempting to target a Studio webbaselet element via /wbol/assistant/chat is rejected.
		const rejectStudio = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ consent: "yes", uuid: "c-studio-internal", message: "Edit studio" })
			}),
			session,
			{ fetchImpl: async () => { throw new Error("Should not call model"); } }
		);
		assert.equal(rejectStudio.status, 409);
		assert.match((await rejectStudio.json()).error, /webbase\.wbol/);

		// 4. Full chat -> proposal (via targetUuid without pre-selecting uuid) -> apply -> persists params, cssClass, section, and sequence.
		let sentPayload;
		const mockFetch = async (url, options) => {
			if (url.endsWith("/feedback")) return new Response(null, { status: 204 });
			sentPayload = JSON.parse(options.body);
			return Response.json({
				answer: "Updated Offices params, CSS class, section, and sequence.",
				targetUuid: "c-offices",
				changes: { params: "region=global", cssClass: "stwTable stwCompact", section: "main", sequence: "2" },
				proposalId: "prop-scope-1"
			});
		};
		const stateRes = await handleAssistantApi(new Request("http://localhost/wbol/assistant/state"), session);
		const stateJson = await stateRes.json();
		assert.equal(stateJson.enabled, true);
		assert.deepEqual(stateJson.scope.elements.map((e) => e.uuid), ["c-offices"]);
		assert.deepEqual(stateJson.scope.connectors.map((c) => c.id), ["sqlschema", "mongoschema"]);

		const chatRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ consent: "yes", uuid: "", message: "Make Offices compact" })
			}),
			session,
			{ fetchImpl: mockFetch }
		);
		assert.equal(chatRes.status, 200);
		assert.deepEqual(sentPayload.webbase.elements.map((e) => e.uuid), ["c-offices"]);
		assert.ok(sentPayload.connectors.some((c) => c.id === "sqlschema" && c.tables?.[0]?.name === "offices"));
		const chatJson = await chatRes.json();
		assert.equal(chatJson.proposal.uuid, "c-offices");
		assert.equal(chatJson.proposal.changes.length, 4);

		const applyRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/apply", { method: "POST", body: "{}" }),
			session,
			{ fetchImpl: mockFetch }
		);
		assert.equal(applyRes.status, 200);
		const persisted = WBOL(await readFile(webbaseFile, "utf8")).children[0];
		assert.equal(persisted.params, "region=global");
		assert.equal(persisted.class, "stwTable stwCompact");
		assert.equal(persisted.section, "main");
		assert.equal(persisted.sequence, "2");
		assert.equal(STWIndex.get("c-offices").params, "region=global");
		assert.equal(STWIndex.get("c-offices").cssClass, "stwTable stwCompact");
		assert.equal(STWIndex.get("c-offices").section, "main");
		assert.equal(STWIndex.get("c-offices").sequence, "2");

		// Invalid section/sequence or non-content targets are rejected.
		assert.throws(() => validateChanges(STWIndex.get("c-offices"), "en", { section: "bogus" }), /Section must be empty/);
		assert.throws(() => validateChanges(STWIndex.get("c-offices"), "en", { sequence: "abc" }), /Sequence must be a valid decimal/);
		assert.throws(() => validateChanges(portal, "en", { section: "main" }), /Only content elements/);

		// 5. A running chat can be cancelled: it rejects, and history and proposal stay untouched.
		const historyBefore = (await (await handleAssistantApi(new Request("http://localhost/wbol/assistant/state"), session)).json()).messages.length;
		let modelCallStarted;
		const started = new Promise((resolve) => { modelCallStarted = resolve; });
		const hangingFetch = (url, options) => {
			if (url.endsWith("/feedback")) return Promise.resolve(new Response(null, { status: 204 }));
			return new Promise((_, reject) => {
				options.signal.addEventListener("abort", () => reject(options.signal.reason));
				modelCallStarted();
			});
		};
		const pendingChat = handleAssistantApi(
			new Request("http://localhost/wbol/assistant/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ consent: "yes", uuid: "", message: "Take your time" })
			}),
			session,
			{ fetchImpl: hangingFetch }
		);
		await started;
		const cancelRes = await handleAssistantApi(new Request("http://localhost/wbol/assistant/cancel", { method: "POST", body: "{}" }), session);
		assert.equal(cancelRes.status, 200);
		assert.deepEqual(await cancelRes.json(), { ok: true, cancelled: true });
		const cancelledChat = await pendingChat;
		assert.equal(cancelledChat.status, 409);
		assert.equal((await cancelledChat.json()).cancelled, true);
		const stateAfter = await (await handleAssistantApi(new Request("http://localhost/wbol/assistant/state"), session)).json();
		assert.equal(stateAfter.messages.length, historyBefore);
		assert.equal(stateAfter.proposal, null);
		const secondCancel = await handleAssistantApi(new Request("http://localhost/wbol/assistant/cancel", { method: "POST", body: "{}" }), session);
		assert.deepEqual(await secondCancel.json(), { ok: true, cancelled: false });

		const resetRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/reset", { method: "POST", body: "{}" }),
			session,
			{ fetchImpl: mockFetch }
		);
		assert.equal(resetRes.status, 200);
		assert.deepEqual((await resetRes.json()).messages, []);
	} finally {
		await STWConnectors.resetRuntime();
		STWIndex.delete("c-offices");
		STWIndex.delete("c-studio-internal");
		STWIndex.delete("a-studio-only");
		STWIndex.delete("w-scope");
		for (const key of ["WEBBASE", "CONNECTORS", "STW_ASSISTANT_TOKEN", "PORTAL_URL", "ALLOW_AI"]) {
			if (oldEnv[key] === undefined) delete process.env[key];
			else process.env[key] = oldEnv[key];
		}
		await rm(dir, { recursive: true, force: true });
	}
});

test("assistant applies combined creates, reparenting moves (including parentRefId), and multi-element edits atomically", async () => {
	const webbaseSource = `<?xml version="1.0"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="w-multi" langs="en">
<name><text xml:lang="en">Portal</text></name>
<visibility><role id="developer" visibility="true"/></visibility>
<children>
<area uuid="a-registry" origin="w-multi">
<name><text xml:lang="en" slug="registry">Registry</text></name>
<visibility><role id="developer" visibility="true"/></visibility>
<children>
<area uuid="a-sub" origin="w-multi">
<name><text xml:lang="en" slug="sub">Sub</text></name>
</area>
<page uuid="p-customers" origin="w-multi">
<name><text xml:lang="en" slug="customers">Customers</text></name>
<children>
<content uuid="c-customers-list" origin="w-multi" type="Table" section="main" sequence="1">
<name><text xml:lang="en" slug="customers">Customers</text></name>
<query connector="sql">SELECT id, name FROM customers</query>
<layout><text xml:lang="en">l('Name')f</text></layout>
</content>
<content uuid="c-customer-form" origin="w-multi" type="Form" section="rightPanel" sequence="2">
<name><text xml:lang="en" slug="customer">Customer</text></name>
<query connector="sql">SELECT * FROM customers WHERE id = '@id'</query>
<layout><text xml:lang="en">l('Name')e</text></layout>
</content>
</children>
</page>
</children>
</area>
</children>
</webbase>`;
	const dir = await mkdtemp(join(tmpdir(), "stw-assistant-multi-"));
	const webbaseFile = join(dir, "webbase.wbol");
	const oldEnv = { ...process.env };
	const createdIds = [];
	try {
		await writeFile(webbaseFile, webbaseSource);
		process.env.WEBBASE = webbaseFile;
		process.env.STW_ASSISTANT_TOKEN = "z".repeat(32);
		process.env.PORTAL_URL = "";
		process.env.ALLOW_AI = "true";

		const portal = new STWPortal(WBOL(webbaseSource));
		const session = { roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]), states: new Map() };
		const mockFetch = async (url) => {
			if (url.endsWith("/feedback")) return new Response(null, { status: 204 });
			return Response.json({
				answer: "Added Customer page, moved Customer form into it, and updated Customers table and page name.",
				changes: {},
				creates: [{ refId: "pg-customer", parentUuid: "a-registry", type: "Page", name: "Customer", slug: "customer" }],
				moves: [{ uuid: "c-customer-form", parentRefId: "pg-customer", section: "main", sequence: "1" }],
				edits: [
					{ uuid: "c-customers-list", changes: { layout: "l('Customer')a('/registry/customer')t('@@name')" } },
					{ uuid: "p-customers", changes: { name: "Customers Directory" } }
				],
				proposalId: "prop-multi-1"
			});
		};

		// Cycle prevention and non-content section move rejection.
		assert.throws(() => validateMoves(portal, "en", [{ uuid: "a-registry", parentUuid: "a-sub" }]), /cycle/i);
		assert.throws(() => validateMoves(portal, "en", [{ uuid: "p-customers", parentUuid: "a-registry", section: "main" }]), /Only content elements/);

		const sub = STWIndex.get("a-sub");
		const create = { refId: "new-area", parentUuid: "a-sub", type: "Area", name: "New area", slug: "new-area" };
		const move = { uuid: "p-customers", parentUuid: "a-sub" };
		const postProposal = async (proposal) => handleAssistantApi(
			new Request("http://localhost/wbol/assistant/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ consent: "yes", uuid: "a-registry", message: "Update the portal" })
			}),
			session,
			{ fetchImpl: async () => Response.json({ answer: "Proposed changes", changes: {}, ...proposal }) }
		);
		sub.visibility.set("developer", false);
		for (const proposal of [
			{ creates: [create] },
			{ moves: [move] },
			{ creates: [create, { parentRefId: "new-area", type: "Page", name: "Nested", slug: "nested" }] },
			{ creates: [create], moves: [{ uuid: "p-customers", parentRefId: "new-area" }] }
		]) {
			const response = await postProposal(proposal);
			assert.equal(response.status, 409);
			assert.match((await response.json()).error, /Element is unavailable/);
		}
		sub.visibility.delete("developer");
		for (const proposal of [{ creates: [create] }, { moves: [move] }]) {
			assert.equal((await postProposal(proposal)).status, 200);
			sub.visibility.set("developer", false);
			const denied = await handleAssistantApi(
				new Request("http://localhost/wbol/assistant/apply", { method: "POST", body: "{}" }),
				session,
				{ fetchImpl: mockFetch }
			);
			assert.equal(denied.status, 409);
			assert.match((await denied.json()).error, /Element is unavailable/);
			assert.equal(await readFile(webbaseFile, "utf8"), webbaseSource);
			sub.visibility.delete("developer");
		}

		const chatRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					consent: "yes",
					uuid: "a-registry",
					message: "Add page Customer to Registry, move Customer form there, and link Customers rows to it"
				})
			}),
			session,
			{ fetchImpl: mockFetch }
		);
		assert.equal(chatRes.status, 200);
		const chatJson = await chatRes.json();
		assert.equal(chatJson.proposal.creates.length, 1);
		assert.equal(chatJson.proposal.moves.length, 1);
		assert.equal(chatJson.proposal.moves[0].fromParentName, "Customers");
		assert.equal(chatJson.proposal.moves[0].targetParentName, "Customer");
		assert.equal(chatJson.proposal.edits.length, 2);

		const applyRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/apply", { method: "POST", body: "{}" }),
			session,
			{ fetchImpl: mockFetch }
		);
		assert.equal(applyRes.status, 200);

		const registry = STWIndex.get("a-registry");
		const createdPage = registry.children.find((child) => child.localize(session, "slug") === "customer");
		assert.ok(createdPage);
		createdIds.push(createdPage.uuid);
		assert.equal(createdPage.children.map((c) => c.uuid).includes("c-customer-form"), true);
		assert.equal(STWIndex.get("c-customer-form").parent, createdPage);
		assert.equal(STWIndex.get("c-customer-form").section, "main");
		assert.equal(STWIndex.get("c-customer-form").sequence, "1");
		assert.equal(STWIndex.get("p-customers").children.map((c) => c.uuid).includes("c-customer-form"), false);
		assert.equal(STWIndex.get("p-customers").name.get("en"), "Customers Directory");
		assert.equal(STWIndex.get("c-customers-list").layout.get("en").wbll, "l('Customer')a('/registry/customer')t('@@name')");

		// Verify persisted XML round-trips the created page, moved form, and both edits.
		const persisted = WBOL(await readFile(webbaseFile, "utf8"));
		const persistedRegistry = persisted.children[0];
		const persistedCustomerPage = persistedRegistry.children.find((c) => c.uuid === createdPage.uuid);
		const persistedCustomersPage = persistedRegistry.children.find((c) => c.uuid === "p-customers");
		assert.ok(persistedCustomerPage);
		assert.deepEqual(persistedCustomerPage.children.map((c) => c.uuid), ["c-customer-form"]);
		assert.equal(persistedCustomerPage.children[0].section, "main");
		assert.equal(persistedCustomerPage.children[0].sequence, "1");
		assert.deepEqual(persistedCustomersPage.children.map((c) => c.uuid), ["c-customers-list"]);
		assert.equal(persistedCustomersPage.name.en, "Customers Directory");
		assert.equal(persistedCustomersPage.children[0].layout.en, "l('Customer')a('/registry/customer')t('@@name')");
	} finally {
		for (const id of [...createdIds, "c-customers-list", "c-customer-form", "p-customers", "a-sub", "a-registry", "w-multi"]) {
			STWIndex.delete(id);
		}
		for (const key of ["WEBBASE", "STW_ASSISTANT_TOKEN", "PORTAL_URL", "ALLOW_AI"]) {
			if (oldEnv[key] === undefined) delete process.env[key];
			else process.env[key] = oldEnv[key];
		}
		await rm(dir, { recursive: true, force: true });
	}
});

test("assistant lazy auto-launch, endpoint resolution, and root /wbol/assistant/admin control panel", async () => {
	const envKeys = [
		"ALLOW_AI", "STW_ASSISTANT_TOKEN", "STW_ASSISTANT_PORT", "STW_ASSISTANT_URL",
		"STW_ASSISTANT_PROVIDER", "STW_ASSISTANT_MODEL", "STW_ASSISTANT_AUTOSTART",
		"STW_ASSISTANT_CLOUD_OK", "STW_ASSISTANT_MAX_CLOUD_PRIVACY", "GEMINI_API_KEY",
		"OLLAMA_HOST", "MAIL_PASSWORD", "STW_ASSISTANT_KNOWLEDGE", "STW_TRAINING_KNOWLEDGE_DIR"
	];
	const oldEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
	const origReadCfg = STWSecurity.readConfiguration;
	const origUpdateCfg = STWSecurity.updateConfiguration;
	const storedEnv = {
		ALLOW_AI: "false",
		STW_ASSISTANT_PROVIDER: "gemini",
		STW_ASSISTANT_MODEL: "gemini-4-hydrogen",
		STW_ASSISTANT_PORT: "11435",
		STW_ASSISTANT_AUTOSTART: "true",
		STW_ASSISTANT_TOKEN: "a".repeat(64),
		GEMINI_API_KEY: "super-secret-gemini-key"
	};
	STWSecurity.readConfiguration = async () => ({ ...storedEnv });
	STWSecurity.updateConfiguration = async (patch) => { Object.assign(storedEnv, patch); };
	try {
		Object.assign(process.env, storedEnv);
		delete process.env.STW_ASSISTANT_URL;
		process.env.MAIL_PASSWORD = "do-not-leak-mail-secret";
		process.env.STW_ASSISTANT_KNOWLEDGE = "/mounted/knowledge.json";
		process.env.STW_TRAINING_KNOWLEDGE_DIR = "/mounted/cards";

		// Endpoint resolution: default loopback vs remote STW_ASSISTANT_URL
		assert.deepEqual(resolveAssistantEndpoint(), {
			baseUrl: "http://127.0.0.1:11435",
			port: 11435,
			isLoopback: true,
			customUrl: ""
		});
		process.env.STW_ASSISTANT_URL = "http://gpu-assistant.lan:11435/";
		assert.equal(resolveAssistantEndpoint().isLoopback, false);
		assert.equal(resolveAssistantEndpoint().baseUrl, "http://gpu-assistant.lan:11435");

		// Remote unreachable endpoint never spawns locally
		let spawnCalls = 0;
		const downFetch = async () => { throw new Error("ECONNREFUSED"); };
		await assert.rejects(
			ensureAssistantRunning({ fetchImpl: downFetch, spawnImpl: () => { spawnCalls++; } }),
			/unreachable/
		);
		assert.equal(spawnCalls, 0);

		// Loopback with STW_ASSISTANT_AUTOSTART=false never spawns
		delete process.env.STW_ASSISTANT_URL;
		process.env.STW_ASSISTANT_AUTOSTART = "false";
		await assert.rejects(
			ensureAssistantRunning({ fetchImpl: downFetch, spawnImpl: () => { spawnCalls++; } }),
			/STW_ASSISTANT_AUTOSTART is disabled/
		);
		assert.equal(spawnCalls, 0);

		// 401 token mismatch fails fast without spawning
		process.env.STW_ASSISTANT_AUTOSTART = "true";
		await assert.rejects(
			ensureAssistantRunning({
				fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
				spawnImpl: () => { spawnCalls++; }
			}),
			/token mismatch/i
		);
		assert.equal(spawnCalls, 0);

		// Single-flight auto-launch passes allowlisted env only (no MAIL_PASSWORD) and deduplicates concurrent callers
		let running = false;
		let capturedEnv = null;
		const fakeSpawn = (_cmd, _args, options) => {
			spawnCalls++;
			capturedEnv = options.env;
			const listeners = {};
			const child = {
				pid: 42424,
				exitCode: null,
				killed: false,
				stderr: { on() {} },
				on(ev, fn) { listeners[ev] = fn; },
				once(ev, fn) { listeners[ev] = fn; },
				kill() {
					child.killed = true;
					child.exitCode = 0;
					running = false;
					listeners.exit?.(0, null);
				}
			};
			setTimeout(() => { running = true; }, 20);
			return child;
		};
		const toggleFetch = async (url) => {
			if (String(url).endsWith("/health") && running) {
				return new Response(JSON.stringify({
					ok: true, provider: "gemini", model: "gemini-4-hydrogen",
					knowledge: { source: "bundle", version: "beta-1", cardCount: 3 }
				}), { status: 200 });
			}
			throw new Error("ECONNREFUSED");
		};
		const [h1, h2] = await Promise.all([
			ensureAssistantRunning({ fetchImpl: toggleFetch, spawnImpl: fakeSpawn }),
			ensureAssistantRunning({ fetchImpl: toggleFetch, spawnImpl: fakeSpawn })
		]);
		assert.equal(spawnCalls, 1);
		assert.equal(h1.running, true);
		assert.equal(h2.running, true);
		assert.equal(capturedEnv.STW_ASSISTANT_TOKEN, "a".repeat(64));
		assert.equal(capturedEnv.GEMINI_API_KEY, "super-secret-gemini-key");
		assert.equal(capturedEnv.MAIL_PASSWORD, undefined);
		assert.equal(capturedEnv.STW_ASSISTANT_KNOWLEDGE, "/mounted/knowledge.json");
		assert.equal(capturedEnv.STW_TRAINING_KNOWLEDGE_DIR, "/mounted/cards");

		// /wbol/assistant/admin enforces root role and never leaks raw secrets
		const devSession = { roles: ["developer"] };
		const rootSession = { roles: ["root"] };
		const denied = await handleAssistantApi(new Request("http://localhost/wbol/assistant/admin"), devSession, { fetchImpl: toggleFetch });
		assert.equal(denied.status, 403);

		const getRes = await handleAssistantApi(new Request("http://localhost/wbol/assistant/admin"), rootSession, { fetchImpl: toggleFetch });
		assert.equal(getRes.status, 200);
		const adminText = await getRes.text();
		assert.doesNotMatch(adminText, /super-secret-gemini-key/);
		assert.doesNotMatch(adminText, new RegExp("a".repeat(64)));
		const adminData = JSON.parse(adminText);
		assert.equal(adminData.running, true);
		assert.equal(adminData.managed, true);
		assert.equal(adminData.config.hasApiKey, true);
		assert.equal(adminData.config.hasToken, true);
		assert.deepEqual(adminData.knowledge, { source: "bundle", version: "beta-1", cardCount: 3 });

		// PATCH hot-applies config to process.env, persists, and restarts managed assistant
		const patchRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/admin", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ALLOW_AI: "true", STW_ASSISTANT_MODEL: "gemini-4-neon", GEMINI_API_KEY: "" })
			}),
			rootSession,
			{ fetchImpl: toggleFetch, spawnImpl: fakeSpawn }
		);
		assert.equal(patchRes.status, 200);
		assert.equal(process.env.ALLOW_AI, "true");
		assert.equal(process.env.STW_ASSISTANT_MODEL, "gemini-4-neon");
		// Blank GEMINI_API_KEY kept existing stored key
		assert.equal(process.env.GEMINI_API_KEY, "super-secret-gemini-key");

		// POST stop stops the managed child cleanly
		const stopRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/admin", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "stop" })
			}),
			rootSession,
			{ fetchImpl: toggleFetch }
		);
		assert.equal(stopRes.status, 200);
		const stopped = await stopRes.json();
		assert.equal(stopped.running, false);

		// stwCommon.wbol AI Assistant Control Panel is present, root-only, and renders cleanly
		const portal = STWPortal.instance;
		await portal.readyWebbaselets();
		const panel = portal.find(new STWSession("ai-panel-lookup", {}, portal), "c1FZgoPu6iNiYDD3wvf8OOX");
		assert.ok(panel);
		for (const [role, expected] of [["root", true], ["developer", false], ["administrator", false], ["guest", false]]) {
			const s = new STWSession(`ai-panel-${role}`, {}, portal);
			s.roles = [role];
			assert.equal(Boolean(panel.isVisible(s) & 1), expected, `panel visibility for ${role}`);
		}
		const rootRenderSession = new STWSession("ai-panel-render", {}, portal);
		rootRenderSession.roles = ["root"];
		const panelRes = await panel.serve(new Request("http://localhost/stwc/admin/configuration"), rootRenderSession);
		assert.equal(panelRes.status, 200);
		const panelPayload = await panelRes.json();
		assert.match(panelPayload.body, /data-stw-ai-status/);
		assert.match(panelPayload.body, /name="STW_ASSISTANT_PROVIDER"/);
		assert.match(panelPayload.body, /name="GEMINI_API_KEY"/);
	} finally {
		await stopManagedAssistant();
		STWSecurity.readConfiguration = origReadCfg;
		STWSecurity.updateConfiguration = origUpdateCfg;
		for (const key of envKeys) {
			if (oldEnv[key] === undefined) delete process.env[key];
			else process.env[key] = oldEnv[key];
		}
	}
});

test("assistant compacts large multi-connector schemas and webbase payloads within byte budget", () => {
	const makeCols = (count) => Array.from({ length: count }, (_, i) => ({
		name: `column_name_${i}`,
		type: i === 0 ? "int" : "nvarchar",
		...(i === 0 ? { pk: true } : { nullable: true })
	}));
	const makeTables = (prefix, count) => Array.from({ length: count }, (_, i) => ({
		name: `${prefix}_table_${i}`,
		kind: i % 10 === 0 ? "view" : "table",
		columns: makeCols(30)
	}));
	const connectors = [
		{ id: "used_sql", name: "Used SQL", type: "mssql", language: "sql", tables: makeTables("used", 60) },
		{ id: "big_db_1", name: "Big DB 1", type: "mssql", language: "sql", tables: makeTables("db1", 80) },
		{ id: "big_db_2", name: "Big DB 2", type: "mssql", language: "sql", tables: makeTables("db2", 80) },
		{ id: "big_db_3", name: "Big DB 3", type: "mysql", language: "sql", tables: makeTables("db3", 80) }
	];
	const webbase = {
		locale: "en",
		langs: ["en", "it"],
		webbaseName: "Portal",
		elements: Array.from({ length: 55 }, (_, i) => ({
			uuid: `c-el-${i}`,
			type: "Content",
			subtype: "Table",
			name: `Element ${i}`,
			path: `/page/el-${i}`,
			connector: i === 0 ? "used_sql" : "json",
			query: i === 0 ? "SELECT * FROM used_table_0" : JSON.stringify({ data: "x".repeat(1500) }),
			layout: "l('Col')f".repeat(40),
			metadata: JSON.stringify({ description: "d".repeat(300) })
		}))
	};
	const rawSize = Buffer.byteLength(JSON.stringify({ messages: [{ role: "user", content: "What do you know?" }], element: null, webbase, connectors }), "utf8");
	assert.ok(rawSize > 500000, `expected raw payload > 500KB, got ${rawSize}`);
	const compacted = buildChatPayload({
		messages: [{ role: "user", content: "What do you know?" }],
		element: { uuid: "c-el-0", name: "Element 0", query: "SELECT * FROM used_table_0" },
		webbase,
		connectors
	});
	const compactedSize = Buffer.byteLength(compacted, "utf8");
	assert.ok(compactedSize <= 48000, `expected compacted payload <= 48000 bytes, got ${compactedSize}`);
	const parsed = JSON.parse(compacted);
	assert.equal(parsed.webbase.elements.length, 55);
	assert.equal(parsed.connectors.length, 4);
	assert.equal(parsed.connectors[0].id, "used_sql");
	assert.equal(parsed.connectors[0].tables[0].name, "used_table_0");
	assert.equal(parsed.element.uuid, "c-el-0");
});

test("cookie helpers parse and set session cookies", () => {
	const cookies = getCookies(new Headers({ cookie: "sessionId=a%20b; theme=dark" }));
	assert.deepEqual(cookies, { sessionId: "a b", theme: "dark" });

	const headers = new Headers();
	setCookie(headers, { name: "sessionId", value: "a b", httpOnly: true, secure: true, sameSite: "Lax" });
	assert.equal(headers.get("set-cookie"), "sessionId=a%20b; Path=/; HttpOnly; Secure; SameSite=Lax");
});

test("session preserves identity WBPL placeholders when request placeholders are reset", () => {
	const previousAllowAi = process.env.ALLOW_AI;
	process.env.ALLOW_AI = "false";
	try {
		const session = new STWSession("session", {}, null);
		assert.deepEqual(Object.fromEntries(session.placeholders), {
			"@@stwlanguage": "en",
			"@@stwdefaultlanguage": "en",
			"@@stwversion": "1.0.0",
			"@@stwlogin": "guest",
			"@@stwloginname": "Guest",
			"@@stwloginid": "-3",
			"@@stwroles": "guest",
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
	} finally {
		if (previousAllowAi === undefined) delete process.env.ALLOW_AI;
		else process.env.ALLOW_AI = previousAllowAi;
	}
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

test("@@stwversion placeholder reflects package.json version and survives request reset", async () => {
	const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
	const session = new STWSession("version-test", {}, null);
	assert.equal(session.placeholders.get("@@stwversion"), pkg.version);
	session.setPlaceholders(new Request("http://localhost/?page=home"));
	assert.equal(session.placeholders.get("@@stwversion"), pkg.version);
});

test("@@stwnow placeholder resolves realtime local ISO timestamp without Z and works in WBPL/WBLL", async () => {
	const ISO_LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
	const session = new STWSession("now-test", {}, null);
	assert.equal(session.placeholders.has("@@stwnow"), true);
	assert.equal(session.placeholders.has("@@STWNOW"), true);
	assert.match(session.placeholders.get("@@stwnow"), ISO_LOCAL_RE);
	assert.match(session.getPlaceholder("@@stwnow"), ISO_LOCAL_RE);
	assert.equal([...session.placeholders.keys()].includes("@@stwnow"), false);

	session.setPlaceholders(new Request("http://localhost/?page=home"));
	const copied = new PlaceholderMap(session.placeholders);
	assert.match(copied.get("@@stwnow"), ISO_LOCAL_RE);

	assert.match(WBPL("'@@stwnow'", new Map()), /^'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}'$/);
	const [left, right] = WBPL("@@stwnow|@@STWNOW", new Map()).split("|");
	assert.equal(left, right);
	assert.match(left, ISO_LOCAL_RE);

	const ph = new PlaceholderMap();
	ph.set("@@stwnow", "2026-01-02T03:04:05");
	assert.equal(ph.get("@@stwnow"), "2026-01-02T03:04:05");
	assert.equal(WBPL("@@stwnow", ph), "2026-01-02T03:04:05");
	assert.equal(ph.delete("@@stwnow"), true);
	assert.match(ph.get("@@stwnow"), ISO_LOCAL_RE);

	const { HTML } = await new STWLayout("v(';;@@stwnow')h('fDataUltimaModifica;@@stwnow')e('datetime-local;fCreated;@@stwnow')").render([], session.placeholders, session);
	assert.match(HTML, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
	assert.doesNotMatch(HTML, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/);
});

test("@@stwroles placeholder reflects effective session roles and expands in WBPL lists", async () => {
	const session = new STWSession("roles-test", {}, null);
	assert.equal(session.placeholders.get("@@stwroles"), "guest");

	session.roles = ["user", "Livello_3", "CSA"];
	session.setPlaceholders(new Request("http://localhost/"));
	assert.equal(session.placeholders.get("@@stwroles"), "user,Livello_3,CSA");
	assert.equal(
		WBPL("('CSA' IN ('@@stwroles'...) OR 'root' IN ('@@stwroles'...))", session.placeholders),
		"('CSA' IN ('user','Livello_3','CSA') OR 'root' IN ('user','Livello_3','CSA'))"
	);

	const router = new STWActionRouter();
	await router.handleLogoff({ session, url: "http://localhost/" });
	assert.equal(session.placeholders.get("@@stwroles"), "guest");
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

test("WBPL supports unquoted value lists and evaluates optional brackets before braces", () => {
	assert.equal(
		WBPL("SELECT * FROM t WHERE id IN (@ids...)", new PlaceholderMap([["@ids", "1, 2, 3"]])),
		"SELECT * FROM t WHERE id IN (1,2,3)"
	);
	assert.equal(
		WBPL("WHERE id IN (@@ids...)", new PlaceholderMap([["@@ids", 0]])),
		"WHERE id IN (0)"
	);
	assert.equal(
		WBPL("SELECT * FROM t {WHERE [id IN (@ids...)]} ORDER BY id", new PlaceholderMap([["@ids", " , "]])),
		"SELECT * FROM t  ORDER BY id"
	);
	assert.equal(
		WBPL("WHERE tag IN ('@tags'...)", new PlaceholderMap([["@tags", "O'Brien,Ada"]])),
		"WHERE tag IN ('O''Brien','Ada')"
	);

	const twoClause = "SELECT * FROM t {WHERE [a = @a] AND [b = @b]} ORDER BY id";
	assert.equal(
		WBPL(twoClause, new PlaceholderMap([["@a", 1], ["@b", 2]])),
		"SELECT * FROM t WHERE a = 1 AND b = 2 ORDER BY id"
	);
	assert.equal(
		WBPL(twoClause, new PlaceholderMap([["@a", 1], ["@b", ""]])),
		"SELECT * FROM t WHERE a = 1 ORDER BY id"
	);
	assert.equal(
		WBPL(twoClause, new PlaceholderMap([["@a", ""], ["@b", 2]])),
		"SELECT * FROM t WHERE b = 2 ORDER BY id"
	);
	assert.equal(
		WBPL(twoClause, new PlaceholderMap([["@a", ""], ["@b", ""]])),
		"SELECT * FROM t  ORDER BY id"
	);

	const threeClause = "SELECT * FROM t {WHERE [a = @a] AND [b = @b] AND [c = @c]} ORDER BY id";
	assert.equal(
		WBPL(threeClause, new PlaceholderMap([["@a", 1], ["@b", ""], ["@c", ""]])),
		"SELECT * FROM t WHERE a = 1 ORDER BY id"
	);
	assert.equal(
		WBPL(threeClause, new PlaceholderMap([["@a", ""], ["@b", 2], ["@c", ""]])),
		"SELECT * FROM t WHERE b = 2 ORDER BY id"
	);

	const grouped = "SELECT * FROM t WHERE x = 1 {AND ([a = @a] OR [b = @b])} ORDER BY id";
	assert.equal(
		WBPL(grouped, new PlaceholderMap([["@a", 1], ["@b", ""]])),
		"SELECT * FROM t WHERE x = 1 AND (a = 1) ORDER BY id"
	);
	assert.equal(
		WBPL(grouped, new PlaceholderMap([["@a", ""], ["@b", 2]])),
		"SELECT * FROM t WHERE x = 1 AND (b = 2) ORDER BY id"
	);
	assert.equal(
		WBPL(grouped, new PlaceholderMap([["@a", ""], ["@b", ""]])),
		"SELECT * FROM t WHERE x = 1  ORDER BY id"
	);

	const commaSet = "UPDATE t {SET [a = @a], [b = @b]} WHERE id = 1";
	assert.equal(
		WBPL(commaSet, new PlaceholderMap([["@a", 1], ["@b", ""]])),
		"UPDATE t SET a = 1 WHERE id = 1"
	);
	assert.equal(
		WBPL(commaSet, new PlaceholderMap([["@a", ""], ["@b", 2]])),
		"UPDATE t SET b = 2 WHERE id = 1"
	);
	assert.equal(
		WBPL(commaSet, new PlaceholderMap([["@a", ""], ["@b", ""]])),
		"UPDATE t  WHERE id = 1"
	);

	assert.equal(
		WBPL("SELECT [fId] FROM [t] {WHERE [fId = @id]}", new PlaceholderMap([["@id", 42]])),
		"SELECT [fId] FROM [t] WHERE fId = 42"
	);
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

test("table column ordering persists compact stwOrderBy cookie and reloads via WebSocket", async () => {
	const table = new STWTable({
		uuid: "cTableOrder00000000001",
		subtype: "Table",
		layout: { en: "l('Name;1')fl('LastName;')fl('Plain')f" }
	});
	const records = {
		fields: ["Name", "LastName", "Plain"],
		rows: [{ Name: "Ada", LastName: "Lovelace", Plain: "1" }]
	};

	const initialSession = new STWSession("session-order-1", {}, null);
	initialSession.setPlaceholders(new Request("http://localhost/customers?txt=Ada&stworderby=ignored"));
	assert.equal(initialSession.placeholders.get("@stworderby"), undefined);
	const initialHtml = await table.render(
		new Request("http://localhost/customers?txt=Ada"),
		initialSession,
		records
	);
	assert.match(initialHtml, /<th[^>]*>Name<span class="stwOrderBy" data-orderby="1"><i class="fa-light fa-fw fa-angle-up"><\/i><i class="fa-light fa-fw fa-angle-down"><\/i><\/span><\/th>/);
	assert.match(initialHtml, /<th[^>]*>LastName<span class="stwOrderBy" data-orderby="LastName"><i class="fa-light fa-fw fa-angle-up"><\/i><i class="fa-light fa-fw fa-angle-down"><\/i><\/span><\/th>/);
	assert.match(initialHtml, /<th[^>]*>Plain<\/th>/);
	assert.match(initialHtml, /<table data-stw-search="\?txt=Ada">/);

	const makeIcon = (dir, orderby, initiallyActive = false) => {
		const classes = new Set(["fa-light", "fa-fw", `fa-angle-${dir}`, ...(initiallyActive ? ["stwOrdered"] : [])]);
		const icon = {
			classList: {
				contains: name => classes.has(name),
				add: name => classes.add(name),
				remove: name => classes.delete(name)
			},
			closest: selector => {
				if (selector.includes("i.fa-angle-up")) return icon;
				if (selector === ".stwOrderBy") return { dataset: { orderby } };
				return null;
			}
		};
		return icon;
	};

	const readCookieMap = (cookieString) => {
		const part = cookieString.split("; ").find(item => item.startsWith("stwOrderBy="));
		if (!part) return null;
		const raw = part.split(";", 1)[0].slice("stwOrderBy=".length);
		if (!raw) return null;
		return JSON.parse(decodeURIComponent(raw));
	};

	const runClick = (html, icon, initialCookie = "", locationSearch = "") => {
		let onClick;
		const sent = [];
		const tableDataset = {};
		const searchMatch = /<table[^>]*data-stw-search="([^"]*)"/.exec(html);
		if (searchMatch) tableDataset.stwSearch = searchMatch[1].replaceAll("&amp;", "&");
		const resourceMatch = /<table[^>]*data-stw-resource="([^"]*)"/.exec(html);
		if (resourceMatch) tableDataset.stwResource = resourceMatch[1];
		const element = {
			addEventListener(eventName, handler) {
				if (eventName === "click") onClick = handler;
			},
			querySelector: selector => (selector === "table" ? { dataset: tableDataset } : null),
			querySelectorAll: () => [icon]
		};
		const document = { getElementById: () => element, cookie: initialCookie };
		const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)[1];
		const context = {
			self: { document, location: { search: locationSearch } },
			document,
			URLSearchParams,
			stwWS: { readyState: 1, send: payload => sent.push(JSON.parse(payload)) }
		};
		runInNewContext(script, context);
		context.fnSTWTable(table.uuid);
		onClick({ target: icon });
		return { sent, cookie: document.cookie };
	};

	// Click angle-up on Name (data-orderby="1"): persists stwOrderBy cookie and keeps ?txt=Ada clean
	const upIcon = makeIcon("up", "1");
	const upResult = runClick(initialHtml, upIcon);
	assert.deepEqual(upResult.sent, [{
		method: "PATCH",
		resource: table.uuid,
		options: { placeholder: table.uuid, orderby: "1 asc" },
		search: "?txt=Ada"
	}]);
	assert.deepEqual(readCookieMap(upResult.cookie), { [table.uuid]: "1 asc" });
	assert.equal(upIcon.classList.contains("stwOrdered"), true);

	// Re-render with Cookie: stwOrderBy=... marks angle-up as stwOrdered without leaking raw JSON
	const ascRequest = new Request(`http://localhost/${table.uuid}?txt=Ada`, {
		headers: { cookie: upResult.cookie.split(";", 1)[0] }
	});
	const ascSession = new STWSession("session-order-2", {}, null);
	ascSession.setPlaceholders(ascRequest);
	assert.equal(ascSession.placeholders.get("@stworderby"), undefined);
	assert.equal(ascSession.getOrderBy(table.uuid), "1 asc");
	const ascHtml = await table.render(ascRequest, ascSession, records);
	assert.match(ascHtml, /data-orderby="1"><i class="fa-light fa-fw fa-angle-up stwOrdered"><\/i><i class="fa-light fa-fw fa-angle-down"><\/i>/);

	// Click angle-down on Name: switches cookie and WS override to 1 desc
	const downIcon = makeIcon("down", "1");
	const downResult = runClick(ascHtml, downIcon, upResult.cookie.split(";", 1)[0]);
	assert.deepEqual(downResult.sent, [{
		method: "PATCH",
		resource: table.uuid,
		options: { placeholder: table.uuid, orderby: "1 desc" },
		search: "?txt=Ada"
	}]);
	assert.deepEqual(readCookieMap(downResult.cookie), { [table.uuid]: "1 desc" });

	// Shortcut-mounted table stores its own key in the same cookie without overwriting table 1
	const shortcutHtml = await table.render(
		new Request("http://localhost/customers"),
		initialSession,
		records,
		null,
		{ uuid: "cShortcutOrder00000001" }
	);
	const shortcutResult = runClick(shortcutHtml, makeIcon("up", "LastName"), downResult.cookie.split(";", 1)[0]);
	assert.deepEqual(shortcutResult.sent, [{
		method: "PATCH",
		resource: "cShortcutOrder00000001",
		options: { placeholder: table.uuid, orderby: "LastName asc" },
		search: ""
	}]);
	assert.deepEqual(readCookieMap(shortcutResult.cookie), {
		[table.uuid]: "1 desc",
		cShortcutOrder00000001: "LastName asc"
	});

	// Click already-active angle-down: removes only table 1 from cookie and sends orderby: ""
	const activeDownIcon = makeIcon("down", "1", true);
	const clearedWithSibling = runClick(ascHtml, activeDownIcon, shortcutResult.cookie.split(";", 1)[0]);
	assert.deepEqual(clearedWithSibling.sent, [{
		method: "PATCH",
		resource: table.uuid,
		options: { placeholder: table.uuid, orderby: "" },
		search: "?txt=Ada"
	}]);
	assert.deepEqual(readCookieMap(clearedWithSibling.cookie), {
		cShortcutOrder00000001: "LastName asc"
	});
	assert.equal(activeDownIcon.classList.contains("stwOrdered"), false);

	// Clearing the final entry expires the stwOrderBy cookie
	const finalCleared = runClick(shortcutHtml, makeIcon("up", "LastName", true), clearedWithSibling.cookie.split(";", 1)[0]);
	assert.equal(readCookieMap(finalCleared.cookie), null);
	assert.match(finalCleared.cookie, /Expires=Thu, 01 Jan 1970/);
});

test("multi-table @stworderby isolates sibling tables and applies live WebSocket overrides", async () => {
	const portal = STWPortal.instance;
	const originalResolve = portal.resolve;
	const originalFind = portal.find;
	const originalCommand = STWConnectors.command;
	const t1 = new STWTable({
		uuid: "cMultiOrderTable000001",
		subtype: "Table",
		section: "main",
		sequence: 1,
		layout: { en: "l('Name;name')f" },
		visibility: { guest: true }
	});
	const t2 = new STWTable({
		uuid: "cMultiOrderTable000002",
		subtype: "Table",
		section: "main",
		sequence: 2,
		layout: { en: "l('Title;title')f" },
		visibility: { guest: true }
	});
	const page = new STWPage({ uuid: "pMultiOrderPage0000001", subtype: "Page", visibility: { guest: true } });
	page.contents = () => [t1.uuid, t2.uuid];
	page.isVisible = () => 1;
	const seen = new Map();
	const makeSocket = () => {
		const handlers = new Map();
		const messages = [];
		return {
			handlers,
			messages,
			socket: {
				on: (event, handler) => handlers.set(event, handler),
				send: message => messages.push(JSON.parse(message))
			}
		};
	};
	const initialCookie = `stwOrderBy=${encodeURIComponent(JSON.stringify({
		[t1.uuid]: "name asc",
		[t2.uuid]: "title desc"
	}))}`;
	try {
		portal.resolve = (_session, path) => {
			if (path === "/multi") return { element: page, node: page, trail: [], isVisible: () => true };
			if (path === t1.uuid) return { element: t1, node: t1, trail: [], isVisible: () => true };
			if (path === t2.uuid) return { element: t2, node: t2, trail: [], isVisible: () => true };
			return null;
		};
		portal.find = (_session, id) => ({ [t1.uuid]: t1, [t2.uuid]: t2 })[id] || null;
		STWConnectors.command = async (session, content) => {
			seen.set(content.uuid, session.placeholders.get("@stworderby") ?? "");
			return { fields: ["name", "title"], rows: [{ name: "Ada", title: "Lead" }] };
		};
		const session = new STWSession("multi-order-session", {}, portal);
		const ws1 = makeSocket();
		handleWebSocket(new Request("http://localhost/?tab=multi-order-1", {
			headers: { cookie: initialCookie }
		}), ws1.socket, session, new Map());

		// Initial HEAD serves each table with its own cookie-backed @stworderby
		await ws1.handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD", resource: "/multi", options: {}
		})));
		assert.equal(seen.get(t1.uuid), "name asc");
		assert.equal(seen.get(t2.uuid), "title desc");

		// Live PATCH overrides stale handshake cookie for t1 without affecting t2
		seen.clear();
		await ws1.handlers.get("message")(Buffer.from(JSON.stringify({
			method: "PATCH", resource: t1.uuid, options: { placeholder: t1.uuid, orderby: "name desc" }, search: "?q=a"
		})));
		assert.equal(seen.get(t1.uuid), "name desc");

		// Subsequent filter/search PATCH on the same socket keeps the live override
		seen.clear();
		await ws1.handlers.get("message")(Buffer.from(JSON.stringify({
			method: "PATCH", resource: t1.uuid, options: { placeholder: t1.uuid }, search: "?q=b"
		})));
		assert.equal(seen.get(t1.uuid), "name desc");

		// Clearing via options.orderby: "" overrides the stale handshake cookie back to empty
		seen.clear();
		await ws1.handlers.get("message")(Buffer.from(JSON.stringify({
			method: "PATCH", resource: t1.uuid, options: { placeholder: t1.uuid, orderby: "" }, search: ""
		})));
		assert.equal(seen.get(t1.uuid), "");

		// Fresh socket with updated cookie restores persisted sort on initial HEAD
		seen.clear();
		const ws2 = makeSocket();
		handleWebSocket(new Request("http://localhost/?tab=multi-order-2", {
			headers: { cookie: `stwOrderBy=${encodeURIComponent(JSON.stringify({ [t1.uuid]: "name desc" }))}` }
		}), ws2.socket, session, new Map());
		await ws2.handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD", resource: "/multi", options: {}
		})));
		assert.equal(seen.get(t1.uuid), "name desc");
		assert.equal(seen.get(t2.uuid), "");
	} finally {
		portal.resolve = originalResolve;
		portal.find = originalFind;
		STWConnectors.command = originalCommand;
	}
});

test("table search and filter buttons reload only the table content over WebSocket", async () => {
	const table = new STWTable({
		uuid: "cTableSearch0000000001",
		subtype: "Table",
		layout: { en: "l('Name;1')e l('City')e b(';stwsearch') b(';stwfilter')" }
	});
	const records = {
		fields: ["Name", "City"],
		rows: [{ Name: "Ada", City: "London" }]
	};

	const session = new STWSession("session-table-search", {}, null);
	const request = new Request("http://localhost/customers?orderby=1+asc&City=Paris");
	session.setPlaceholders(request);
	const html = await table.render(request, session, records);

	const runSubmit = (renderedHtml, { action, entries, params = "[]", wsReady = 1 }) => {
		let onSubmit;
		const sent = [];
		const tableDataset = {};
		const searchMatch = /<table[^>]*data-stw-search="([^"]*)"/.exec(renderedHtml);
		if (searchMatch) tableDataset.stwSearch = searchMatch[1].replaceAll("&amp;", "&");
		const resourceMatch = /<table[^>]*data-stw-resource="([^"]*)"/.exec(renderedHtml);
		if (resourceMatch) tableDataset.stwResource = resourceMatch[1];
		const searchForm = {
			addEventListener(eventName, handler) {
				if (eventName === "submit") onSubmit = handler;
			}
		};
		const element = {
			addEventListener() {},
			querySelector(selector) {
				if (selector === "table") return { dataset: tableDataset };
				if (selector === 'form[id^="stwFS"]') return searchForm;
				return null;
			},
			querySelectorAll: () => []
		};
		const document = { getElementById: () => element };
		const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(renderedHtml)[1];
		class MockFormData {
			constructor(form, submitter) {
				this.form = form;
				this.submitter = submitter;
			}
			entries() { return entries[Symbol.iterator](); }
		}
		const context = {
			self: { document, location: { search: "" } },
			document,
			FormData: MockFormData,
			URLSearchParams,
			stwWS: { readyState: wsReady, send: payload => sent.push(JSON.parse(payload)) }
		};
		runInNewContext(script, context);
		context.fnSTWTable(table.uuid);
		let prevented = false;
		let stopped = false;
		onSubmit({
			submitter: { value: action, dataset: { stwParams: params } },
			preventDefault() { prevented = true; },
			stopPropagation() { stopped = true; }
		});
		return { sent, prevented, stopped };
	};

	// stwsearch replaces existing query params with non-empty submitted fields
	const searchResult = runSubmit(html, {
		action: "stwsearch",
		entries: [["stwOrigin", table.uuid], ["Name", "Ada"], ["City", "   "]]
	});
	assert.equal(searchResult.prevented, true);
	assert.equal(searchResult.stopped, true);
	assert.deepEqual(searchResult.sent, [{
		method: "PATCH",
		resource: table.uuid,
		options: { placeholder: table.uuid },
		search: "?Name=Ada"
	}]);

	// stwfilter merges into current table search, preserves orderby, and deletes blank fields
	const filterResult = runSubmit(html, {
		action: "stwfilter",
		entries: [["stwOrigin", table.uuid], ["Name", "Ada"], ["City", ""]],
		params: JSON.stringify([["active", "1"]])
	});
	assert.equal(filterResult.prevented, true);
	assert.equal(filterResult.stopped, true);
	assert.deepEqual(filterResult.sent, [{
		method: "PATCH",
		resource: table.uuid,
		options: { placeholder: table.uuid },
		search: "?orderby=1+asc&active=1&Name=Ada"
	}]);

	// Shortcut-mounted table reloads via shortcut uuid while replacing table placeholder
	const shortcutHtml = await table.render(
		request,
		session,
		records,
		null,
		{ uuid: "cShortcutSearch0000001" }
	);
	const shortcutResult = runSubmit(shortcutHtml, {
		action: "stwfilter",
		entries: [["Name", "Grace"]]
	});
	assert.deepEqual(shortcutResult.sent, [{
		method: "PATCH",
		resource: "cShortcutSearch0000001",
		options: { placeholder: table.uuid },
		search: "?orderby=1+asc&City=Paris&Name=Grace"
	}]);

	// Without an open WebSocket, submission falls through to the standard handler
	const offlineResult = runSubmit(html, {
		action: "stwsearch",
		entries: [["Name", "Ada"]],
		wsReady: 3
	});
	assert.equal(offlineResult.prevented, false);
	assert.equal(offlineResult.stopped, false);
	assert.deepEqual(offlineResult.sent, []);
});

test("SQL action commands use WBPL for both placeholder forms", async () => {
	const initialize = STWConnectors.initialize;
	const executeBoundCommand = STWConnectors.executeBoundCommand;
	try {
		STWConnectors.initialize = async () => {};
		STWConnectors.connectors.set("case-sql", { type: "mysql" });
		STWConnectors.executeBoundCommand = async (_connector, query, values) => ({ query, values });
		const session = { placeholders: new Map([["@column", "customer_id"], ["@@customerid", "O'Brien"]]) };
		assert.deepEqual(await STWConnectors.executeAction(session, "case-sql",
			"UPDATE t SET @COLUMN='@@CustomerID' {, note='@missing'}", "POST"), {
			query: "UPDATE t SET customer_id='O''Brien' ", values: []
		});
	} finally {
		STWConnectors.initialize = initialize;
		STWConnectors.executeBoundCommand = executeBoundCommand;
		STWConnectors.connectors.delete("case-sql");
	}
});

test("stwsubmit preprocesses SQL using request and submitted form placeholders", async () => {
	const initialize = STWConnectors.initialize;
	const executeBoundCommand = STWConnectors.executeBoundCommand;
	try {
		STWConnectors.initialize = async () => {};
		STWConnectors.connectors.set("submit-sql", { type: "mssql" });
		STWConnectors.executeBoundCommand = async (_connector, query, values) => ({ query, values });
		const formData = new FormData();
		formData.set("Fee", "O'Brien");
		const session = {
			sessionId: "submit-sql-session",
			placeholders: new Map([["@what", "customer"], ["@@stwlanguage", "en"]])
		};
		const layout = new STWLayout("b(';stwsubmit;submit-sql;exec dbo.spFoo '@what', '@@fee' ')");
		const html = (await layout.render([], session.placeholders, session, "", "submit-form")).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		const result = await new STWActionRouter().execute({
			action: "stwsubmit",
			args: verifyAction(token, session.sessionId).args,
			formData, session, url: "http://localhost/", req: { url: "http://localhost/" }
		});
		assert.equal(result.ok, true);
		assert.deepEqual(result.data, { query: "exec dbo.spFoo 'customer', 'O''Brien'", values: [] });
	} finally {
		STWConnectors.initialize = initialize;
		STWConnectors.executeBoundCommand = executeBoundCommand;
		STWConnectors.connectors.delete("submit-sql");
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

test("empty non-default language layouts fall back to the default language while empty default layouts use content defaults", async () => {
	const portal = { langs: ["en", "it", "fr"] };
	const session = new STWSession("empty-layout-fallback", {}, portal);

	// Non-default language with empty or whitespace-only WBLL falls back to default language (en)
	session.setLanguage("it");
	const table = new STWTable({
		uuid: "empty-layout-table-1",
		subtype: "Table",
		layout: { en: "l('Name')f", it: "", fr: "   \n\t " }
	});
	assert.equal(table.getLayout(session, "lf").wbll, "l('Name')f");
	session.setLanguage("fr");
	assert.equal(table.getLayout(session, "lf").wbll, "l('Name')f");

	// Settings-only non-default layout is non-empty and combines with content defaultLayout
	const settingsOnly = new STWTable({
		uuid: "empty-layout-table-settings",
		subtype: "Table",
		layout: { en: "l('Name')f", it: "\\s('caption=\"Clienti\"')" }
	});
	session.setLanguage("it");
	assert.equal(settingsOnly.getLayout(session, "lf").wbll, "\\s('caption=\"Clienti\"')lf");

	// Empty default language stays empty (uses content defaultLayout) instead of falling through to another locale
	const defaultEmpty = new STWTable({
		uuid: "empty-layout-table-default-empty",
		subtype: "Table",
		layout: { en: "", it: "l('Nome')f", fr: "" }
	});
	session.setLanguage("en");
	assert.equal(defaultEmpty.getLayout(session, "lf").wbll, "lf");
	session.setLanguage("fr");
	assert.equal(defaultEmpty.getLayout(session, "lf").wbll, "lf");
	session.setLanguage("it");
	assert.equal(defaultEmpty.getLayout(session, "lf").wbll, "l('Nome')f");

	// Clearing a non-default layout via update() deletes the locale entry and falls back to default;
	// clearing the default layout keeps the empty entry so content defaults apply.
	const editable = new STWTable({
		uuid: "empty-layout-table-update",
		subtype: "Table",
		layout: { en: "l('Name')f", it: "l('Nome')f" }
	});
	session.setLanguage("it");
	editable.update(session, { layout: "" });
	assert.equal(editable.layout.has("it"), false);
	assert.equal(editable.getLayout(session, "lf").wbll, "l('Name')f");

	editable.update(session, { layout: "l('Nome')f" });
	session.setLanguage("en");
	editable.update(session, { layout: "" });
	assert.equal(editable.layout.has("en"), true);
	assert.equal(editable.getLayout(session, "lf").wbll, "lf");

	// String-based Text content follows the same rule for empty non-default vs empty default layouts
	const text = new STWText({
		uuid: "empty-layout-text",
		subtype: "Text",
		layout: { en: "<p>English</p>", it: "" }
	});
	session.setLanguage("it");
	assert.match(await text.render(null, session), /<p>English<\/p>/);
	session.setLanguage("en");
	text.update(session, { layout: "" });
	session.setLanguage("it");
	text.update(session, { layout: "<p>Italiano</p>" });
	session.setLanguage("en");
	assert.equal(await text.render(null, session), "");
});

test("localized WBOL properties prefer the session, default, then first available language", async () => {
	const session = new STWSession("localized-fallback", {}, { langs: ["de", "it", "fr"] });
	assert.equal(session.placeholders.get("@@stwlanguage"), "de");
	session.setLanguage("it");
	const element = new STWElement({
		type: "Page",
		name: { fr: "Francais", de: "Deutsch", it: "Italiano" },
		slug: { fr: "francais", de: "deutsch" },
		metadata: { fr: "{\"purpose\":\"Exemple\"}" }
	});
	assert.equal(element.localize(session, "name"), "Italiano");
	assert.equal(element.localize(session, "slug"), "deutsch");
	assert.equal(element.getData(session, "metadata"), "{\"purpose\":\"Exemple\"}");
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

test("language preferences preserve requested language and region", () => {
	const languages = ["it", "en", "pt-BR"];
	const preferred = parseAcceptLanguage("fr;q=1, pt-BR;q=0.8, en-US;q=0.9, it;q=0, de;q=0.5");
	assert.deepEqual(preferred, ["fr", "en-US", "pt-BR", "de"]);
	assert.equal(negotiateLanguage(languages, preferred, "it"), "fr");
	assert.equal(negotiateLanguage(languages, ["PT-br", "en-US"], "it"), "pt-BR");
	assert.equal(negotiateLanguage(languages, ["fr", "de"], "it"), "fr");
	assert.equal(negotiateLanguage(languages, [], "it"), "it");
});

test("localized source selection respects regional sources and authored overrides", () => {
	const session = new STWSession("regional-source", {}, { langs: ["it"] });
	const values = new Map([["it", "Indirizzo"], ["it-US", "Indirizzo US"], ["en-US", "US address"]]);
	session.setLanguage("ja-US");
	assert.deepEqual(localizedEntry(values, session), ["it-US", "Indirizzo US"]);
	session.setLanguage("en-US");
	assert.deepEqual(localizedEntry(values, session), ["en-US", "US address"]);
	session.setLanguage("ja-JP");
	assert.deepEqual(localizedEntry(values, session), ["it", "Indirizzo"]);
	values.delete("it");
	values.delete("it-US");
	assert.deepEqual(localizedEntry(values, session), ["en-US", "US address"]);
	assert.equal(translate("Indirizzo", "it", "ja-JP"), "Indirizzo");
});

test("untagged WBOL text uses each root's own default language", () => {
	const portal = WBOL('<webbase langs="it en"><name><text>Portale</text></name><children><page><name><text slug="pagina">Pagina</text></name><children><content><layout><text>testo</text></layout><options><option><text>Opzione</text></option></options></content></children></page></children></webbase>');
	assert.equal(portal.name.it, "Portale");
	assert.equal(portal.children[0].name.it, "Pagina");
	assert.equal(portal.children[0].children[0].layout.it, "testo");
	assert.equal(portal.children[0].children[0].options[0].name.it, "Opzione");
	const linked = WBOL('<webbaselet langs="en"><name><text>Testo</text></name></webbaselet>');
	assert.equal(linked.name.en, "Testo");
	const implicitPortalDefault = WBOL('<webbase><name><text>Portal</text></name></webbase>');
	assert.deepEqual(implicitPortalDefault.langs, ["en"]);
	assert.equal(implicitPortalDefault.name.en, "Portal");
	const implicitDefault = WBOL('<webbaselet><name><text>Default</text></name></webbaselet>');
	assert.deepEqual(implicitDefault.langs, ["en"]);
	assert.equal(implicitDefault.name.en, "Default");
});

test("webbaselet localized values use its own default for BCP 47 source selection", () => {
	const portal = { langs: ["de"] };
	const webbaselet = new STWArea({
		type: "Area",
		langs: ["en"],
		name: { en: "Module" },
		children: []
	});
	webbaselet.parent = portal;
	const content = new STWText({
		uuid: "webbaselet-locale-source",
		type: "Content",
		subtype: "Text",
		name: { en: "Message" },
		layout: {
			en: "<p>English</p>",
			"en-JP": "<p>English for Japan</p>",
			"de-JP": "<p>Deutsch für Japan</p>"
		}
	});
	content.parent = webbaselet;
	const session = new STWSession("webbaselet-locale-source", {}, portal);
	session.setLanguage("ja-JP");
	assert.equal(content.getLayout(session), "<p>English for Japan</p>");
});

test("changing the default language rejects untagged WBOL source", () => {
	const definition = WBOL('<webbase uuid="wUntaggedDefaultTest001" langs="it en"><name><text>Portale</text></name><children/></webbase>');
	const portal = new STWPortal(definition);
	const session = new STWSession("default-language-change", {}, portal);
	try {
		assert.throws(() => portal.update(session, { langs: ["en", "it"] }), /explicit xml:lang/);
		assert.deepEqual(portal.langs, ["it", "en"]);
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("language review is invalidated only when an authored override loses its source", () => {
	const portal = { langs: ["it", "ja-US"] };
	const element = new STWElement({ type: "Page", name: { it: "Indirizzo", "it-US": "Indirizzo US", "ja-US": "住所" } });
	let before = localizedReviewSnapshot(element);
	element.name.set("it", "Indirizzo nuovo");
	assert.equal(invalidateLanguageReview(element, portal, before), false);
	before = localizedReviewSnapshot(element);
	element.name.set("it-US", "Indirizzo USA");
	assert.equal(invalidateLanguageReview(element, portal, before), true);
	assert.equal(element.verified, false);
	const sourceOnly = new STWElement({ type: "Page", name: { it: "Prima" } });
	before = localizedReviewSnapshot(sourceOnly);
	sourceOnly.name.set("it", "Dopo");
	assert.equal(invalidateLanguageReview(sourceOnly, portal, before), false);

	const webbaselet = new STWArea({ type: "Area", langs: ["en"], children: [] });
	webbaselet.parent = portal;
	const localElement = new STWElement({
		type: "Page",
		name: { en: "Address", "en-JP": "Address for Japan", "ja-JP": "住所" }
	});
	localElement.parent = webbaselet;
	before = localizedReviewSnapshot(localElement);
	localElement.name.set("en-JP", "Updated address for Japan");
	assert.equal(invalidateLanguageReview(localElement, portal, before), true);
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

		const customLocale = await handleHttp(
			new Request("http://localhost/stw/language/de", {
				headers: { referer: "http://localhost/articles/current", cookie: "sessionId=language-route" }
			}),
			session,
			"language-route"
		);
		assert.equal(customLocale.status, 303);
		assert.equal(customLocale.headers.get("Location"), "http://localhost/articles/current");
		assert.equal(session.placeholders.get("@@stwlanguage"), "de");

		await handleHttp(
			new Request("http://localhost/stw/language/en_US", {
				headers: { referer: "http://localhost/articles/current", cookie: "sessionId=language-route" }
			}),
			session,
			"language-route"
		);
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

test("missing page navigations redirect home while missing assets return 404", async () => {
	const session = new STWSession("missing-navigation", {}, STWPortal.instance);
	const navigation = await handleHttp(new Request("http://localhost/stw-nonexistent-page", {
		headers: { Accept: "text/html" }
	}), session, session.sessionId);
	assert.equal(navigation.status, 303);
	assert.equal(navigation.headers.get("location"), "/");
	const asset = await handleHttp(new Request("http://localhost/stw-nonexistent-asset.js", {
		headers: { Accept: "text/html, */*", "Sec-Fetch-Dest": "script" }
	}), session, session.sessionId);
	assert.equal(asset.status, 404);
});

test("WebSocket associates trigger positions only with modal menus", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const session = new STWSession("modal-menu-position", {}, portal);
	const handlers = new Map(), messages = [];
	const socket = { on: (event, handler) => handlers.set(event, handler), send: message => messages.push(JSON.parse(message)) };
	const menu = new STWMenus({ uuid: "menu-position", subtype: "Menus", section: "modal" });
	const content = new STWContent({ uuid: "other-position", subtype: "Text", section: "modal" });
	const shortcut = new STWShortcut({ uuid: "shortcut-position", subtype: "Shortcut", ref: menu.uuid, section: "modal" });
	for (const element of [menu, content, shortcut]) {
		element.serve = async () => new Response(JSON.stringify({ method: "PUT", id: element.uuid, section: "modal", body: "", error: Boolean(element.testError) }));
	}
	const elements = new Map([menu, content, shortcut].map(element => [element.uuid, element]));
	STWIndex.set(menu.uuid, menu);
	portal.find = (_session, resource) => elements.get(resource);
	try {
		handleWebSocket(new Request("http://localhost/?tab=menu-position"), socket, session, new Map());
		for (const resource of [menu.uuid, content.uuid, shortcut.uuid]) {
			await handlers.get("message")(Buffer.from(JSON.stringify({
				method: "PATCH", resource, options: { placeholder: "", menuPosition: { x: 120, y: 80 } }
			})));
		}
		assert.deepEqual(messages[0].menuPosition, { x: 120, y: 80 });
		assert.equal(messages[0].modalMenu, true);
		assert.equal("menuPosition" in messages[1], false);
		assert.equal("modalMenu" in messages[1], false);
		assert.deepEqual(messages[2].menuPosition, { x: 120, y: 80 });
		assert.equal(messages[2].modalMenu, true);
		await handlers.get("message")(Buffer.from(JSON.stringify({
			method: "PATCH", resource: menu.uuid, options: { placeholder: "" }
		})));
		assert.equal(messages[3].modalMenu, true);
		assert.equal("menuPosition" in messages[3], false);
		menu.testError = true;
		await handlers.get("message")(Buffer.from(JSON.stringify({
			method: "PATCH", resource: menu.uuid, options: { placeholder: "", menuPosition: { x: 120, y: 80 } }
		})));
		assert.equal("menuPosition" in messages[4], false);
		assert.equal("modalMenu" in messages[4], false);
	} finally {
		STWIndex.delete(menu.uuid);
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("WebSocket identifies invisible Studio editor responses", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const session = new STWSession("invisible-editor", {}, portal);
	const handlers = new Map(), messages = [];
	const socket = { on: (event, handler) => handlers.set(event, handler), send: message => messages.push(JSON.parse(message)) };
	const content = new STWContent({ uuid: "invisible-editor-content", subtype: "Text" });
	let status = 204;
	content.serve = async () => new Response(null, { status });
	portal.find = (_session, resource) => resource === content.uuid ? content : undefined;
	try {
		handleWebSocket(new Request("http://localhost/?tab=invisible-editor"), socket, session, new Map());
		const request = { method: "PATCH", resource: content.uuid, options: { placeholder: "", studioBlockToken: "token" } };
		await handlers.get("message")(Buffer.from(JSON.stringify(request)));
		assert.equal(messages[0].visibilitySuppressed, true);
		status = 500;
		await handlers.get("message")(Buffer.from(JSON.stringify(request)));
		assert.equal("visibilitySuppressed" in messages[1], false);
		delete request.options.studioBlockToken;
		status = 204;
		await handlers.get("message")(Buffer.from(JSON.stringify(request)));
		assert.equal("visibilitySuppressed" in messages[2], false);
	} finally {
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
		assert.equal(session.placeholders.get("@@stwlanguage"), "fr-CA");
		assert.equal(languageAtLookup, "fr-CA");
		session.setPlaceholders(new Request("http://localhost/"));
		assert.equal(session.placeholders.get("@@stwlanguage"), "fr-CA");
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

test("Studio activation resets the session language once and localizes the preview URL", async () => {
	const portal = STWPortal.instance;
	const previousLanguages = portal.langs;
	const previousResolve = portal.resolve;
	const hadOwnResolve = Object.hasOwn(portal, "resolve");
	const session = new STWSession("studio-language", {}, portal);
	const handlers = new Map(), messages = [];
	const socket = { on: (event, handler) => handlers.set(event, handler), send: message => messages.push(JSON.parse(message)) };
	const studio = new STWPage({ uuid: "studio-language-page", type: "Page" });
	studio.contents = () => [];
	const preview = new STWPage({ uuid: "studio-preview-page", type: "Page" });
	try {
		portal.langs = ["en", "it"];
		portal.resolve = (_session, path) => {
			if (path === "/stws") return { element: studio, node: studio, isVisible: () => true };
			if (path === "/articoli") return {
				element: preview, node: preview, isVisible: () => true,
				pathname: current => current.placeholders.get("@@stwlanguage") === "en" ? "/articles" : "/articoli"
			};
			return null;
		};
		session.roles = ["developer"];
		session.setLanguage("it", true);
		handleWebSocket(new Request("http://localhost/?tab=studio-language"), socket, session, new Map());
		const head = options => handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD", resource: "/stws", options: { langs: ["it"], ...options }
		})));
		await head({ activateStudio: true, studioPreviewUrl: "http://localhost/articoli?item=1#detail" });
		assert.equal(session.placeholders.get("@@stwlanguage"), "en");
		assert.equal(session.languageExplicit, true);
		assert.equal(messages[0].studioActivated, true);
		assert.equal(messages[0].studioPreviewUrl, "http://localhost/articles?item=1#detail");

		session.setLanguage("it", true);
		await head({});
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");
		assert.equal(messages[1].studioActivated, undefined);

		session.roles = ["guest"];
		await head({ activateStudio: true });
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");
		assert.equal(messages[2].studioActivated, undefined);
		session.roles = ["developer"];
		await handlers.get("message")(Buffer.from(JSON.stringify({
			method: "HEAD", resource: "/articoli", options: { activateStudio: true }
		})));
		assert.equal(session.placeholders.get("@@stwlanguage"), "it");
		assert.equal(messages[3].studioActivated, undefined);
	} finally {
		portal.langs = previousLanguages;
		if (hadOwnResolve) portal.resolve = previousResolve;
		else delete portal.resolve;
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
	const page = new STWPage({ uuid: "preview-page", name: { en: "Preview page" } });
	const area = new STWArea({ uuid: "preview-area", mainpage: page.uuid });
	page.isVisible = area.isVisible = () => 1;
	page.contents = () => [];
	STWIndex.set(page.uuid, page);
	portal.find = (_session, path) => path === "/area" ? area : page;
	try {
		for (const [roles, resource, canStudio, hasPageId] of [
			[["developer"], "/", true, true],
			[["developer"], "/area", true, true],
			[["guest"], "/area", false, false]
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
			assert.deepEqual(messages, [{
				method: "AUTH",
				canStudio,
				pageName: "Preview page",
				portalName: portal.localize(session, "name"),
				...(hasPageId ? { pageId: page.uuid } : {})
			}]);
		}
	} finally {
		STWIndex.delete(page.uuid);
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("shared client sets the document title from the loaded page and portal names", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	let socket;
	const window = {
		addEventListener() {},
		location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/page", href: "http://localhost/page", search: "" }
	};
	window.self = window.top = window;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const document = { title: "Initial title", location: window.location, addEventListener() {}, querySelectorAll: () => [] };
	const context = {
		window, document, WebSocket: FakeWebSocket, URL,
		sessionStorage: { getItem: () => "x1" }
	};
	runInNewContext(source, context);
	context.stwStartWebsocket();
	await socket.onmessage({ data: JSON.stringify({
		method: "AUTH", canStudio: false, pageName: "About", portalName: "Spin the Web"
	}) });
	assert.equal(document.title, "About | Spin the Web");
});

test("WebSocket page renders preserve query placeholders across concurrent session resets", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const page = new STWPage({ uuid: "query-page" });
	page.isVisible = () => 1;
	page.contents = () => ["query-customer", "query-orders"];
	try {
		for (const method of ["HEAD", "PATCH"]) {
			const session = new STWSession(`query-${method}`, {}, portal);
			const handlers = new Map(), messages = [];
			const socket = {
				on: (event, handler) => handlers.set(event, handler),
				send: message => messages.push(JSON.parse(message))
			};
			const content = {
				section: "main",
				async serve(_request, requestSession) {
					session.setPlaceholders(new Request("http://localhost/stws?uuid=editor"));
					await Promise.resolve();
					return new Response(JSON.stringify({
						method: "PUT", id: "query-content", section: "main",
						customerNumber: requestSession.getPlaceholder("@customerNumber"),
						queryString: requestSession.getPlaceholder("@@query_string")
					}));
				}
			};
			portal.find = (_session, resource) => resource === "/registry/customer" ? page : content;
			handleWebSocket(new Request(`http://localhost/?tab=query-${method}`), socket, session, new Map());
			await handlers.get("message")(Buffer.from(JSON.stringify({
				method, resource: "/registry/customer", search: "?customerNumber=119",
				options: { langs: ["en"], tz: "UTC" }
			})));
			const rendered = messages.filter(message => message.method === "PUT");
			assert.equal(rendered.length, 2);
			for (const result of rendered) {
				assert.equal(result.customerNumber, "119", method);
				assert.equal(result.queryString, "customerNumber=119", method);
			}
			assert.equal(session.getPlaceholder("@@query_string"), "uuid=editor");
		}
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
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
		metadata: { en: "{\"purpose\":\"Product list\"}" },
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
		metadata: "{\"purpose\":\"Product list\"}",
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
	assert.equal(properties.metadata, "");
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
		{ id: "broken", name: "broken", connection: "mysql://portal@127.0.0.1/app" },
		{ id: "healthy", name: "healthy", connection: "postgres://portal@127.0.0.1/app" }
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

test("WBLL links keep local paths on the current origin", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"], ["@@value", "a & b"], ["@@query_string", "page=2"]]);
	const session = { placeholders, baseurl: "localhost", tz: "UTC" };
	const render = async layout => (await new STWLayout(layout).render([], placeholders, session)).HTML;

	assert.match(await render("a('/stwc/password-recovery')t('Recover')"), /href="\/stwc\/password-recovery"/);
	assert.match(await render("a('/search?old=1#results')p('term;@@value')t('Search')"), /href="\/search\?old=1&amp;term=a\+%26\+b#results"/);
	assert.match(await render("a('/search')q('.')t('Search')"), /href="\/search\?page=2"/);
	assert.match(await render("A('https://example.org/path')t('External')"), /href="https:\/\/example\.org\/path"/);
	assert.match(await render("a('//example.org/path')t('External')"), /href="https:\/\/example\.org\/path"/);
});

test("WBLL cursor shifts preserve chaining on anchors, buttons, and embeds", async () => {
	const tableFields = ["experimentAccession", "experimentDescription", "species"];
	const tablePlaceholders = new Map([
		["@@stwlanguage", "en"],
		["@@experimentaccession", "E-MTAB-4045"],
		["@@experimentdescription", "Soybean seeds"],
		["@@species", "Glycine max"]
	]);
	const tableSession = { sessionId: "wbll-cursor-session", placeholders: tablePlaceholders, baseurl: "localhost", tz: "UTC" };
	const tableLayout = new STWLayout("l('Accession')a('/experiment')p<f l('Description')f l('Species')f");
	const thead = await tableLayout.render(tableFields, tablePlaceholders, tableSession, "thead", "tbl-exp");
	const tbody = await tableLayout.render(tableFields, tablePlaceholders, tableSession, "tbody", "tbl-exp");
	assert.equal(thead.HTML, "<tr><th>Accession</th><th>Description</th><th>Species</th></tr>");
	assert.equal(
		tbody.HTML,
		'<tr><td><a href="/experiment?experimentAccession=E-MTAB-4045">E-MTAB-4045</a></td><td>Soybean seeds</td><td>Glycine max</td></tr>'
	);
	assert.doesNotMatch(tbody.HTML, /\/experiment<\/a>E-MTAB-4045/);

	const ticketPlaceholders = new Map([["@@stwlanguage", "en"], ["@@code", "42"]]);
	const ticketSession = { sessionId: "wbll-cursor-session", placeholders: ticketPlaceholders, baseurl: "localhost", tz: "UTC" };
	assert.equal(
		(await new STWLayout("a('/ticket')p<f('000000')").render(["code"], ticketPlaceholders, ticketSession)).HTML,
		'<a href="/ticket?code=42">000042</a>'
	);

	const urlPlaceholders = new Map([["@@stwlanguage", "en"], ["@@url", "https://example.test/item"], ["@@label", "Item"], ["@@third", "Third"]]);
	const urlSession = { sessionId: "wbll-cursor-session", placeholders: urlPlaceholders, baseurl: "localhost", tz: "UTC" };
	assert.equal(
		(await new STWLayout("a<f").render(["url", "label"], urlPlaceholders, urlSession)).HTML,
		'<a href="https://example.test/item">https://example.test/item</a>'
	);
	assert.equal(
		(await new STWLayout("a>t('Link from field')f").render(["url", "label", "third"], urlPlaceholders, urlSession)).HTML,
		'<a href="https://example.test/item">Link from field</a>Third'
	);

	assert.equal(
		(await new STWLayout("a('/experiment')>p<f").render(tableFields, tablePlaceholders, tableSession)).HTML,
		'<a href="/experiment?experimentDescription=Soybean+seeds">Soybean seeds</a>'
	);

	assert.equal(
		(await new STWLayout("a('/experiment')p<f\\a('class=\"acc\"')f").render(tableFields, tablePlaceholders, tableSession)).HTML,
		'<a href="/experiment?experimentAccession=E-MTAB-4045" class="acc">E-MTAB-4045</a>Soybean seeds'
	);

	assert.equal(
		(await new STWLayout("a('/experiment')f<f").render(tableFields, tablePlaceholders, tableSession)).HTML,
		'<a href="/experiment">E-MTAB-4045</a>E-MTAB-4045'
	);

	assert.equal(
		(await new STWLayout("A('/experiment')p<f").render(tableFields, tablePlaceholders, tableSession)).HTML,
		'<a href="/experiment?experimentAccession=E-MTAB-4045" target="_blank">E-MTAB-4045</a>'
	);

	const btnPlaceholders = new Map([["@@stwlanguage", "en"], ["@@id", "7"]]);
	const btnSession = { sessionId: "wbll-cursor-session", placeholders: btnPlaceholders, baseurl: "localhost", tz: "UTC" };
	const btnHTML = (await new STWLayout("b('/go;stwsubmit')>p('id;@@id')<t('Go')").render(["a", "id"], btnPlaceholders, btnSession, "", "btn-c")).HTML;
	assert.match(btnHTML, /formaction="\/go\?id=7"/);
	assert.match(btnHTML, />Go<\/button>/);

	const embedPlaceholders = new Map([["@@stwlanguage", "en"], ["@@id", "9"]]);
	const embedSession = {
		sessionId: "wbll-cursor-session",
		placeholders: embedPlaceholders,
		baseurl: "localhost",
		tz: "UTC",
		portal: { find: () => true }
	};
	const embedHTML = (await new STWLayout("o('/widget')>p('id;@@id')").render(["a", "id"], embedPlaceholders, embedSession, "", "emb-c")).HTML;
	assert.match(embedHTML, /<article id="[^"]+" href="\/widget\?id=9"><\/article>/);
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

test("action button destination handles blank reload, relative paths, and absolute URLs", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"]]);
	const session = { sessionId: "dest-session", placeholders, baseurl: "localhost", tz: "UTC" };

	const blankHTML = (await new STWLayout("b(';stwupdate')").render([], placeholders, session, "", "c-blank")).HTML;
	assert.match(blankHTML, /data-stw-current-url="true"/);
	assert.match(blankHTML, /formaction=""/);
	const blankToken = /data-stw-action-token="([^"]+)"/.exec(blankHTML)?.[1];
	assert.deepEqual(verifyAction(blankToken, session.sessionId), {
		action: "stwupdate",
		args: [],
		currentUrl: true,
		redirect: "",
		origin: "c-blank",
		params: []
	});

	const relHTML = (await new STWLayout("b('details;stwupdate')p('id;7')").render([], placeholders, session, "", "c-rel")).HTML;
	assert.doesNotMatch(relHTML, /data-stw-current-url/);
	assert.match(relHTML, /formaction="details\?id=7"/);

	const parentRelHTML = (await new STWLayout("b('../list;stwupdate')").render([], placeholders, session, "", "c-up")).HTML;
	assert.match(parentRelHTML, /formaction="\.\.\/list"/);

	const absHTML = (await new STWLayout("b('https://example.test/done;stwupdate')").render([], placeholders, session, "", "c-abs")).HTML;
	assert.doesNotMatch(absHTML, /data-stw-current-url/);
	assert.match(absHTML, /formaction="https:\/\/example\.test\/done"/);

	// Verify browser client reloads current page for blank destination and resolves relative destinations.
	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const submitListeners = [];
	const clickListeners = [];
	const fetched = [];
	let reloaded = 0;
	let assigned = null;
	const location = {
		href: "https://example.test/shop/items?cat=toys#row2",
		origin: "https://example.test",
		pathname: "/shop/items",
		search: "?cat=toys",
		reload() { reloaded++; },
		assign(url) { assigned = url; }
	};
	const storage = new Map();
	const context = {
		window: {
			location,
			addEventListener() {},
			alert(msg) { throw new Error(`Unexpected alert: ${msg}`); }
		},
		document: {
			addEventListener(type, fn) {
				if (type === "submit") submitListeners.push(fn);
				if (type === "click") clickListeners.push(fn);
			}
		},
		sessionStorage: {
			getItem(k) { return storage.get(k) ?? null; },
			setItem(k, v) { storage.set(k, String(v)); },
			removeItem(k) { storage.delete(k); }
		},
		crypto,
		File,
		FormData: class MockFormData extends Map {
			constructor() { super(); }
			entries() { return super.entries(); }
		},
		URL,
		fetch: async (url, request) => {
			fetched.push({ url: String(url), method: request.method, redirect: request.body?.get("stwRedirect") });
			return { ok: true, status: 200, url: String(url).split("#", 1)[0] };
		}
	};
	context.window.self = context.window;
	context.window.top = context.window;
	runInNewContext(clientSource, context);

	const makeForm = () => ({
		id: "stwFEc-blank",
		resets: 0,
		reset() { this.resets++; },
		querySelector() { return null; },
		getAttribute() { return ""; },
		closest() { return null; }
	});
	// All 10 actions produce identical blank/relative/absolute destination attributes.
	for (const action of ["stwinsert", "stwupdate", "stwdelete", "stwsearch", "stwfilter", "stwsubmit", "stwlogon", "stwlogoff", "stwpwdreset", "stwreset"]) {
		const bBlank = (await new STWLayout(`b(';${action}')`).render([], placeholders, session, "", "c-all")).HTML;
		assert.match(bBlank, /data-stw-current-url="true"/, action);
		assert.match(bBlank, /formaction=""/, action);
		const bRel = (await new STWLayout(`b('sub/page;${action}')`).render([], placeholders, session, "", "c-all")).HTML;
		assert.doesNotMatch(bRel, /data-stw-current-url/, action);
		assert.match(bRel, /formaction="sub\/page"/, action);
	}

	// Blank destination reloads current page instead of navigating to "/".
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwupdate",
			dataset: { stwActionToken: blankToken, stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-blank" },
			getAttribute(name) { return name === "formaction" ? "" : null; },
			closest() { return null; }
		}
	});
	assert.equal(fetched[0].redirect, "https://example.test/shop/items?cat=toys#row2");
	assert.equal(reloaded, 1);
	assert.equal(assigned, null);

	// Relative destination resolves against current URL path.
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwupdate",
			dataset: { stwActionToken: blankToken, stwParams: "[]", stwOrigin: "c-rel" },
			getAttribute(name) { return name === "formaction" ? "details" : null; },
			closest() { return null; }
		}
	});
	assert.equal(fetched[1].redirect, "https://example.test/shop/details");
	assert.equal(assigned, "https://example.test/shop/details");

	// GET search does not duplicate stale current-page query params into form submission URL.
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwsearch",
			dataset: { stwActionToken: blankToken, stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-search" },
			getAttribute(name) { return name === "formaction" ? "" : null; },
			closest() { return null; }
		}
	});
	const searchReqUrl = new URL(fetched[2].url);
	assert.equal(searchReqUrl.searchParams.has("cat"), false);
	assert.equal(searchReqUrl.searchParams.get("stwRedirect"), "https://example.test/shop/items?cat=toys#row2");

	// stwreset shares the same blank reload and relative/absolute destination behavior.
	const resetForm = makeForm();
	const blankResetBtn = {
		form: resetForm,
		dataset: { stwActionToken: blankToken, stwCurrentUrl: "true", stwParams: "[]" },
		getAttribute(name) { return name === "formaction" ? "" : null; },
		closest(sel) { return sel.includes("stwreset") ? this : null; }
	};
	clickListeners[0]({ target: blankResetBtn, preventDefault() {} });
	assert.equal(resetForm.resets, 1);
	assert.equal(reloaded, 2);

	assigned = null;
	const relResetBtn = {
		form: resetForm,
		dataset: { stwActionToken: blankToken, stwParams: "[]" },
		getAttribute(name) { return name === "formaction" ? "/shop/items" : null; },
		closest(sel) { return sel.includes("stwreset") ? this : null; }
	};
	clickListeners[0]({ target: relResetBtn, preventDefault() {} });
	assert.equal(resetForm.resets, 2);
	assert.equal(assigned, "https://example.test/shop/items");

	// Developer logon redirecting to /stws preserves the current page in stwStudioReturnUrl so Studio opens on that page.
	assigned = null;
	context.fetch = async (url, request) => {
		fetched.push({ url: String(url), method: request.method, redirect: request.body?.get("stwRedirect") });
		return { ok: true, status: 200, url: "https://example.test/stws" };
	};
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwlogon",
			dataset: { stwActionToken: blankToken, stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-logon" },
			getAttribute(name) { return name === "formaction" ? "" : null; },
			closest() { return null; }
		}
	});
	assert.equal(storage.get("stwStudioReturnUrl"), "https://example.test/shop/items?cat=toys#row2");
	assert.equal(assigned, "https://example.test/stws");

	// Logoff from top-level /stws deactivates developer mode and opens the previewed page directly.
	location.href = "https://example.test/stws";
	location.pathname = "/stws";
	location.search = "";
	context.window.stwStudioPreviewUrl = "https://example.test/shop/items?cat=toys";
	context.document.getElementById = () => ({
		isConnected: true,
		contentWindow: { location: { href: "https://example.test/shop/items?cat=toys" } }
	});
	assigned = null;
	context.fetch = async (url, request) => {
		fetched.push({ url: String(url), method: request.method, redirect: request.body?.get("stwRedirect") });
		return { ok: true, status: 200, url: request.body?.get("stwRedirect") || String(url) };
	};
	await submitListeners[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwlogoff",
			dataset: { stwActionToken: blankToken, stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-logoff" },
			getAttribute(name) { return name === "formaction" ? "" : null; },
			closest() { return null; }
		}
	});
	assert.equal(storage.has("stwStudioReturnUrl"), false);
	assert.equal(assigned, "https://example.test/shop/items?cat=toys");

	// Logoff from inside the Studio preview iframe exits Studio immediately on window.top and lands on the current page.
	const embeddedSubmits = [];
	const topStorage = new Map([["stwStudioReturnUrl", "https://example.test/shop/items?cat=toys"]]);
	const embeddedStorage = new Map([["stwStudioReturnUrl", "https://example.test/shop/items?cat=toys"]]);
	let topAssigned = null;
	const embeddedContext = {
		window: {
			location: {
				href: "https://example.test/shop/items?cat=toys",
				origin: "https://example.test",
				pathname: "/shop/items",
				search: "?cat=toys",
				reload() {},
				assign() { throw new Error("Expected top-level navigation to exit Studio"); }
			},
			top: {
				location: {
					origin: "https://example.test",
					pathname: "/stws",
					assign(url) { topAssigned = url; }
				},
				sessionStorage: {
					removeItem(k) { topStorage.delete(k); }
				}
			},
			addEventListener() {},
			alert(msg) { throw new Error(`Unexpected alert: ${msg}`); }
		},
		document: {
			addEventListener(type, fn) { if (type === "submit") embeddedSubmits.push(fn); }
		},
		sessionStorage: {
			getItem(k) { return embeddedStorage.get(k) ?? null; },
			setItem(k, v) { embeddedStorage.set(k, String(v)); },
			removeItem(k) { embeddedStorage.delete(k); }
		},
		crypto,
		File,
		FormData: class MockFormData extends Map {
			constructor() { super(); }
			entries() { return super.entries(); }
		},
		URL,
		fetch: async (url, request) => ({ ok: true, status: 200, url: request.body?.get("stwRedirect") || String(url) })
	};
	embeddedContext.window.self = embeddedContext.window;
	runInNewContext(clientSource, embeddedContext);
	await embeddedSubmits[0]({
		target: makeForm(),
		preventDefault() {},
		submitter: {
			value: "stwlogoff",
			dataset: { stwActionToken: blankToken, stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "c-logoff" },
			getAttribute(name) { return name === "formaction" ? "" : null; },
			closest() { return null; }
		}
	});
	assert.equal(topAssigned, "https://example.test/shop/items?cat=toys");
	assert.equal(topStorage.has("stwStudioReturnUrl"), false);
	assert.equal(embeddedStorage.has("stwStudioReturnUrl"), false);
});

test("table actions use shared table forms and reveal row or insert controls on edit", async () => {
	const placeholders = new Map([["@@id", "1"], ["@@name", "Ada"], ["@@stwlanguage", "en"]]);
	const session = { sessionId: "table-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const rowLayout = new STWLayout("\\s('key=\"id\"') l('Name')e b('/;stwupdate')b('/;stwdelete')");
	const rowHTML = (await rowLayout.render(["name"], placeholders, session, "tbody", "table-id")).HTML;
	assert.match(rowHTML, /fa-light fa-square-pen stwTableEditRow/);
	assert.match(rowHTML, /<template class="stwTableEditTemplate">/);
	assert.match(rowHTML, /data-stw-editing-row/);
	assert.match(rowHTML, /data-stw-editing-actions/);
	assert.match(rowHTML, /form="stwFEtable-id"/);
	assert.match(rowHTML, /<input type="hidden" name="id" value="1" form="stwFEtable-id">/);
	assert.match(rowHTML, /<\/template><\/td><td>Ada<\/td><\/tr>$/);
	assert.doesNotMatch(rowHTML, /stwFER/);

	const insertLayout = new STWLayout("\\s('key=\"id\"') l('Name')e b('/;stwinsert')");
	const insertResult = await insertLayout.render(["name"], placeholders, session, "thead", "table-id");
	assert.equal(insertResult.HTML, "<tr><th></th><th>Name</th></tr>");
	assert.match(insertResult.insertRow, /^<tr data-stw-insert-row><td><i class="fa-light fa-square-pen stwTableEditRow"/);
	assert.match(insertResult.insertRow, /<td colspan="1">&hellip;<\/td><\/tr>$/);
	assert.match(insertResult.insertRow, /data-stw-editing-row/);
	assert.match(insertResult.insertRow, /data-stw-editing-actions><td colspan="2">[\s\S]*value="stwinsert"/);
	assert.match(insertResult.insertRow, /form="stwFEtable-id"/);

	const searchLayout = new STWLayout("l('Name')e b('/;stwsearch')");
	const searchHTML = (await searchLayout.render(["name"], placeholders, session, "thead", "table-id")).HTML;
	assert.match(searchHTML, /form="stwFStable-id"/);

	const table = new STWTable({
		uuid: "table-id",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') l('Name')e b('/;stwupdate')b('/;stwdelete')b('/;stwinsert')" }
	});
	const tableHTML = await table.render(null, session, { fields: ["name"], rows: [{ name: "Ada" }] });
	assert.match(tableHTML, /id="stwFEtable-id"/);
	assert.match(tableHTML, /id="stwFStable-id"/);
	assert.match(tableHTML, /<tbody><tr data-stw-insert-row>/);
	assert.equal((tableHTML.match(/fa-square-pen stwTableEditRow/g) || []).length, 2);
	assert.doesNotMatch(tableHTML, /stwFERtable-id/);

	// Without a key setting, CUD controls are not enabled in the table.
	const unkeyed = new STWLayout("l('Name')e b('/;stwupdate')b('/;stwdelete')b('/;stwinsert')");
	const unkeyedHead = await unkeyed.render(["name"], placeholders, session, "thead", "table-nokey");
	assert.equal(unkeyedHead.insertRow, "");
	const unkeyedBody = (await unkeyed.render(["name"], placeholders, session, "tbody", "table-nokey")).HTML;
	assert.equal(unkeyedBody, "<tr><td>Ada</td></tr>");
});

test("table search and filter add two thead rows with only editable fields and search/filter buttons", async () => {
	const placeholders = new Map([
		["@@code", "A001"],
		["@@name", "Ada"],
		["@@role", "Admin"],
		["@@tags", "a"],
		["@@notes", "Secret notes"],
		["@@secret", "pw"],
		["@@doc", "file.txt"],
		["@@key", "42"],
		["@@status", "1"],
		["@@stwlanguage", "en"]
	]);
	const session = { sessionId: "search-table-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const fields = ["code", "name", "role", "tags", "notes", "secret", "doc", "key", "status"];
	const layout = new STWLayout([
		"l('Code')a('/item')f",
		"l('Name')f<e",
		"l('Role')d(';;1;Admin;User')",
		"l('Tags')c(';;2;a;Alpha;b;Beta')",
		"l('Notes')m",
		"l('Secret')w",
		"l('Doc')u",
		"l('Key')h",
		"l('Status')n('1;Open;Closed')i(';1;open.png;closed.png')t('raw')\\r",
		"b('.;stwsearch')"
	].join(" "));

	const theadHTML = (await layout.render(fields, placeholders, session, "thead", "tbl-search")).HTML;
	const rows = [...theadHTML.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]);
	assert.equal(rows.length, 3);
	assert.doesNotMatch(rows[0], /<tr\b[^>]*>[\s\S]*<tr\b/);

	// Row 1: column headers only.
	assert.equal((rows[0].match(/<th\b/g) || []).length, fields.length);

	// Row 2: one cell per column with only editable fields (e, d, c, m), blank defaults, and form="stwFS...".
	const cells = [...rows[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);
	assert.equal(cells.length, fields.length);
	assert.equal(cells[0], "");
	assert.match(cells[1], /^<input\b[^>]*name="name"[^>]*form="stwFStbl-search"[^>]*value="">$/);
	assert.doesNotMatch(cells[1], /\bhidden\b|Ada/);
	assert.match(cells[2], /^<select\b[^>]*name="role"[^>]*form="stwFStbl-search"/);
	assert.doesNotMatch(cells[2], /\bselected\b/);
	assert.match(cells[3], /^<input type="hidden"[^>]*name="tags"[^>]*form="stwFStbl-search"[^>]*value=""><fieldset class="stwChoices"/);
	assert.match(cells[4], /^<textarea\b[^>]*name="notes"[^>]*form="stwFStbl-search"[^>]*><\/textarea>$/);
	assert.equal(cells[5], "");
	assert.equal(cells[6], "");
	assert.equal(cells[7], "");
	assert.equal(cells[8], "");

	// Row 3: spans all columns and contains only the stwsearch button bound to stwFS.
	assert.match(rows[2], /^<tr><td colspan="9"><button\b[^>]*form="stwFStbl-search"[^>]*value="stwsearch"[^>]*>Search<\/button><\/td><\/tr>$/);

	// Data rows must not include the search button.
	const tbodyHTML = (await layout.render(fields, placeholders, session, "tbody", "tbl-search")).HTML;
	assert.doesNotMatch(tbodyHTML, /value="stwsearch"/);
});

test("table search/filter fields initialize from @fieldname querystring and cookie placeholders", async () => {
	const session = new STWSession("session-table-search-init", {}, null);
	const request = new Request("http://localhost/customers?customerName=Grace&role=User&tags=a,b&count=0", {
		headers: { cookie: "notes=FromCookie; status=open" }
	});
	session.setPlaceholders(request);
	const placeholders = new Map(session.placeholders);
	placeholders.set("@@id", "1");
	placeholders.set("@@customername", "RowValue");
	placeholders.set("@@role", "Admin");
	placeholders.set("@@tags", "b");
	placeholders.set("@@notes", "RowNotes");
	placeholders.set("@@status", "closed");
	placeholders.set("@@count", "99");

	const fields = ["customerName", "role", "tags", "notes", "status", "count"];
	const layout = new STWLayout([
		"\\s('key=\"id\"')",
		"l('Name')e('text;;DefaultName')",
		"l('Role')d(';Admin;1;Admin;User')",
		"l('Tags')c(';;2;a;Alpha;b;Beta')",
		"l('Notes')m",
		"l('Status')r(';;2;open;Open;closed;Closed')",
		"l('Count')e('number;;10')",
		"b('.;stwfilter')",
		"b('/;stwinsert')"
	].join(" "));

	const theadResult = await layout.render(fields, placeholders, session, "thead", "tbl-init");
	const rows = [...theadResult.HTML.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]);
	const filterCells = [...rows[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);

	// Leading empty key cell + 6 fields populated from @fieldname (querystring & cookies), ignoring @@row and args[2] defaults.
	assert.equal(filterCells.length, 7);
	assert.match(filterCells[1], /name="customerName"[^>]*value="Grace"/);
	assert.match(filterCells[2], /<option value="User" selected>User<\/option>/);
	assert.doesNotMatch(filterCells[2], /<option value="Admin" selected>/);
	assert.match(filterCells[3], /<input type="hidden"[^>]*name="tags"[^>]*value="a,b"/);
	assert.match(filterCells[3], /value="a" checked/);
	assert.match(filterCells[3], /value="b" checked/);
	assert.match(filterCells[4], /<textarea\b[^>]*name="notes"[^>]*>FromCookie<\/textarea>/);
	assert.match(filterCells[5], /<input type="hidden"[^>]*name="status"[^>]*value="open"/);
	assert.match(filterCells[5], /type="radio" value="open" checked/);
	assert.match(filterCells[6], /name="count"[^>]*value="0"/);

	// Insert row still uses args[2] defaults (not @fieldname).
	assert.match(theadResult.insertRow, /name="customerName"[^>]*form="stwFEtbl-init"[^>]*value="DefaultName"/);
	assert.match(theadResult.insertRow, /name="count"[^>]*form="stwFEtbl-init"[^>]*value="10"/);
});

test("table search/filter coexists cleanly with insert, update, delete, and preceding buttons", async () => {
	const placeholders = new Map([
		["@@id", "9"],
		["@@first", "Ada"],
		["@@last", "Lovelace"],
		["@@stwlanguage", "en"]
	]);
	const session = { sessionId: "combo-table-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const fields = ["first", "last"];
	const layout = new STWLayout(
		"\\s('key=\"id\"') b('.;stwfilter') b(';stwreset') l('First')e l('Last')e b('/;stwupdate') b('/;stwdelete') b('/;stwinsert')"
	);

	const theadResult = await layout.render(fields, placeholders, session, "thead", "tbl-combo");
	const rows = [...theadResult.HTML.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]);
	assert.equal(rows.length, 3); // header + filter inputs + filter button row
	assert.equal(rows[0], "<tr><th></th><th>First</th><th>Last</th></tr>");

	// Filter inputs row: leading empty key cell + both columns advance FldIndex properly.
	const filterCells = [...rows[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);
	assert.equal(filterCells.length, 3);
	assert.equal(filterCells[0], "");
	assert.match(filterCells[1], /name="first"[^>]*form="stwFStbl-combo"[^>]*value=""/);
	assert.match(filterCells[2], /name="last"[^>]*form="stwFStbl-combo"[^>]*value=""/);

	// Filter button row spans 1 + N columns and includes stwfilter and stwreset.
	assert.match(rows[2], /^<tr><td colspan="3">[\s\S]*value="stwfilter"[\s\S]*value="stwreset"[\s\S]*<\/td><\/tr>$/);
	assert.match(rows[2], /form="stwFStbl-combo"[^>]*type="reset"[^>]*value="stwreset"/);
	assert.doesNotMatch(rows[2], /value="stw(?:update|delete|insert)"/);

	// Insert trigger row starts with fa-square-pen, has colspan - 1 ellipsis, and template with Option 1 insert rows.
	assert.match(theadResult.insertRow, /^<tr data-stw-insert-row><td><i class="fa-light fa-square-pen stwTableEditRow"/);
	assert.match(theadResult.insertRow, /<td colspan="2">&hellip;<\/td><\/tr>$/);
	const insertTemplate = /<template class="stwTableEditTemplate">([\s\S]*)<\/template>/.exec(theadResult.insertRow)?.[1] || "";
	assert.match(insertTemplate, /<tr data-stw-editing-row><td><i class="fa-light fa-xmark stwTableCancelRow"/);
	assert.match(insertTemplate, /name="first"[^>]*form="stwFEtbl-combo"[^>]*value=""/);
	assert.match(insertTemplate, /name="last"[^>]*form="stwFEtbl-combo"[^>]*value=""/);
	assert.match(insertTemplate, /<tr data-stw-editing-actions><td colspan="3">[\s\S]*value="stwreset"[\s\S]*value="stwinsert"[\s\S]*<\/td><\/tr>$/);
	assert.doesNotMatch(insertTemplate, /value="stw(?:filter|update|delete)"/);

	// Data row shows read-only values in view mode, and Option 1 edit template with prefilled fields, hidden key, and update/delete/reset.
	const tbodyHTML = (await layout.render(fields, placeholders, session, "tbody", "tbl-combo")).HTML;
	assert.match(tbodyHTML, /<\/template><\/td><td>Ada<\/td><td>Lovelace<\/td><\/tr>$/);
	const editTemplate = /<template class="stwTableEditTemplate">([\s\S]*)<\/template>/.exec(tbodyHTML)?.[1] || "";
	assert.match(editTemplate, /<input type="hidden" name="id" value="9" form="stwFEtbl-combo">/);
	assert.match(editTemplate, /name="first"[^>]*form="stwFEtbl-combo"[^>]*value="Ada"/);
	assert.match(editTemplate, /name="last"[^>]*form="stwFEtbl-combo"[^>]*value="Lovelace"/);
	assert.match(editTemplate, /<tr data-stw-editing-actions><td colspan="3">[\s\S]*value="stwreset"[\s\S]*value="stwupdate"[\s\S]*value="stwdelete"[\s\S]*<\/td><\/tr>$/);
	assert.doesNotMatch(editTemplate, /value="stw(?:filter|insert)"/);
});

test("table ape renders as editable input in editing contexts and as apf link otherwise, and stwreset renders without creating a tbody action column", async () => {
	const placeholders = new Map([
		["@@code", "A001"],
		["@@price", "12"],
		["@@stwlanguage", "en"]
	]);
	const session = { sessionId: "ape-table-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const fields = ["code", "price"];
	const searchOnlyLayout = new STWLayout(
		"l('Code')a('/product')p('code;@@code')e l('Price')a('/price')p('code;@@code')e('number;price') b('.;stwsearch') b(';stwreset')"
	);

	const theadHTML = (await searchOnlyLayout.render(fields, placeholders, session, "thead", "tbl-ape")).HTML;
	const rows = [...theadHTML.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]);
	assert.equal(rows.length, 3);

	// Search editing row: both ape columns render as inputs, not anchors.
	const searchCells = [...rows[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);
	assert.equal(searchCells.length, 2);
	assert.match(searchCells[0], /^<input\b[^>]*name="code"[^>]*form="stwFStbl-ape"[^>]*value="">$/);
	assert.match(searchCells[1], /^<input\b[^>]*type="number"[^>]*name="price"[^>]*form="stwFStbl-ape"[^>]*value="">$/);
	assert.doesNotMatch(rows[1], /<a\b/);

	// Search button row renders both Search and Reset bound to stwFS.
	assert.match(rows[2], /^<tr><td colspan="2">[\s\S]*value="stwsearch"[\s\S]*type="reset"[\s\S]*value="stwreset"[\s\S]*<\/td><\/tr>$/);

	// Non-editing tbody row: ape renders like apf links, and stwreset alone does not create an action column.
	const tbodyHTML = (await searchOnlyLayout.render(fields, placeholders, session, "tbody", "tbl-ape")).HTML;
	const bodyCells = [...tbodyHTML.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);
	assert.equal(bodyCells.length, 2);
	assert.equal(bodyCells[0], `<a href="/product?code=A001">A001</a>`);
	assert.equal(bodyCells[1], `<a href="/price?code=A001">12</a>`);
	assert.doesNotMatch(tbodyHTML, /<input\b|<button\b/);

	// Insert & row-edit editing contexts: ape renders as an input in templates and as an apf link in view rows.
	const cudLayout = new STWLayout("\\s('key=\"code\"') l('Code')a('/product')p('code;@@code')e b('/;stwinsert') b('/;stwupdate') b(';stwreset')");
	const cudHead = await cudLayout.render(["code"], placeholders, session, "thead", "tbl-ape-ins");
	const insertTpl = /<template class="stwTableEditTemplate">([\s\S]*)<\/template>/.exec(cudHead.insertRow)?.[1] || "";
	assert.match(insertTpl, /<input\b[^>]*name="code"[^>]*form="stwFEtbl-ape-ins"[^>]*value="">/);
	assert.doesNotMatch(insertTpl, /<a\b/);
	assert.match(insertTpl, /value="stwinsert"[\s\S]*value="stwreset"/);

	const cudBody = (await cudLayout.render(["code"], placeholders, session, "tbody", "tbl-ape-ins")).HTML;
	assert.match(cudBody, /<\/template><\/td><td><a href="\/product\?code=A001">A001<\/a><\/td><\/tr>$/);
	const editTpl = /<template class="stwTableEditTemplate">([\s\S]*)<\/template>/.exec(cudBody)?.[1] || "";
	assert.match(editTpl, /<input\b[^>]*name="code"[^>]*form="stwFEtbl-ape-ins"[^>]*value="A001">/);
	assert.doesNotMatch(editTpl, /<a\b/);
	assert.doesNotMatch(editTpl, /<input type="hidden" name="code"/);
});

test("keyed insert-only table aligns data rows with empty leading cell and fnSTWTable edits one row at a time", async () => {
	const placeholders = new Map([
		["@@id", "7"],
		["@@name", "Ada"],
		["@@role", "Admin"],
		["@@stwlanguage", "en"]
	]);
	const session = { sessionId: "keyed-table-session", placeholders, baseurl: "localhost", tz: "UTC" };
	const fields = ["id", "name", "role"];

	const insertOnly = new STWLayout("\\s('key=\"id\"') l('ID')f l('Name')e l('Role')d(';;1;Admin;User') b('/;stwinsert')");
	const headResult = await insertOnly.render(fields, placeholders, session, "thead", "tbl-ins-only");
	assert.equal(headResult.HTML, "<tr><th></th><th>ID</th><th>Name</th><th>Role</th></tr>");
	assert.match(headResult.insertRow, /<td colspan="3">&hellip;<\/td><\/tr>$/);
	const bodyHTML = (await insertOnly.render(fields, placeholders, session, "tbody", "tbl-ins-only")).HTML;
	assert.equal(bodyHTML, "<tr><td></td><td>7</td><td>Ada</td><td>Admin</td></tr>");

	// Verify client-side fnSTWTable open/switch/cancel lifecycle.
	const table = new STWTable({
		uuid: "tbl-interactive",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') l('Name')e b('/;stwinsert') b('/;stwupdate')" }
	});
	const rendered = await table.render(null, session, { fields: ["name"], rows: [{ id: "1", name: "Ada" }] });
	const scriptMatch = /<script[^>]*>([\s\S]*)<\/script>/.exec(rendered);
	assert.ok(scriptMatch);

	const listeners = new Map();
	let activeEditRow = null;
	let activeActionsRow = null;
	let focused = false;
	const makeRow = (name) => {
		const row = {
			name,
			hidden: false,
			attrs: new Map(),
			setAttribute(k, v) { this.attrs.set(k, v); },
			removeAttribute(k) { this.attrs.delete(k); },
			after(fragment) {
				activeEditRow = fragment.editRow;
				activeActionsRow = fragment.actionsRow;
			},
			querySelector(sel) {
				if (sel === "template.stwTableEditTemplate") {
					return {
						content: {
							cloneNode() {
								const editRow = {
									owner: row,
									removed: false,
									remove() { this.removed = true; if (activeEditRow === this) activeEditRow = null; },
									querySelectorAll() { return []; },
									querySelector() { return { focus() { focused = true; } }; }
								};
								const actionsRow = {
									removed: false,
									remove() { this.removed = true; if (activeActionsRow === this) activeActionsRow = null; }
								};
								return {
									editRow,
									actionsRow,
									querySelector(s) { return s === "tr[data-stw-editing-row]" ? editRow : null; }
								};
							}
						}
					};
				}
				return null;
			}
		};
		return row;
	};
	const row1 = makeRow("insert");
	const row2 = makeRow("data");
	const tableEl = {
		addEventListener(type, fn) { listeners.set(type, fn); },
		querySelector(sel) {
			if (sel === "tr[data-stw-editing-row]") return activeEditRow;
			return null;
		},
		querySelectorAll(sel) {
			if (sel === "tr[data-stw-editing-row], tr[data-stw-editing-actions]")
				return [activeEditRow, activeActionsRow].filter(Boolean);
			if (sel === "tr[data-stw-edit-hidden]")
				return [row1, row2].filter((r) => r.attrs.has("data-stw-edit-hidden"));
			return [];
		}
	};
	const context = { self: { document: { getElementById: () => tableEl } } };
	runInNewContext(scriptMatch[1], context);
	context.fnSTWTable("tbl-interactive");

	const makeTrigger = (row, cls) => ({
		closest(sel) {
			if (sel === cls) return this;
			if (sel === "tr") return row;
			return null;
		}
	});
	// Click insert trigger -> hides row1, mounts edit + actions rows, focuses input.
	listeners.get("click")({ target: makeTrigger(row1, ".stwTableEditRow") });
	assert.equal(row1.hidden, true);
	assert.equal(activeEditRow.owner, row1);
	assert.equal(focused, true);

	// Click data row trigger -> cancels row1 first, opens row2.
	listeners.get("click")({ target: makeTrigger(row2, ".stwTableEditRow") });
	assert.equal(row1.hidden, false);
	assert.equal(row2.hidden, true);
	assert.equal(activeEditRow.owner, row2);

	// Press Escape -> cancels row2 and restores view row.
	let prevented = false;
	listeners.get("keydown")({ key: "Escape", preventDefault() { prevented = true; } });
	assert.equal(prevented, true);
	assert.equal(row2.hidden, false);
	assert.equal(activeEditRow, null);
	assert.equal(activeActionsRow, null);
});

test("table rows and WBPL preserve numeric key value 0 for view, update, and delete", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"]]);
	const session = { sessionId: "zero-key-session", placeholders, baseurl: "localhost", tz: "UTC" };

	assert.equal(WBPL("WHERE id = @@id", new Map([["@@id", 0]])), "WHERE id = 0");
	assert.equal(WBPL("SELECT * FROM items {WHERE [id = @@id]}", new Map([["@@id", 0]])), "SELECT * FROM items WHERE id = 0");

	const table = new STWTable({
		uuid: "tbl-zero",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') l('ID')f l('Name')e b(';stwupdate') b(';stwdelete')" }
	});
	const html = await table.render(null, session, {
		fields: ["id", "name"],
		rows: [{ id: 0, name: "Zero" }, { id: 1, name: "One" }]
	});
	const templates = [...html.matchAll(/<template class="stwTableEditTemplate">([\s\S]*?)<\/template>/g)].map((m) => m[1]);
	assert.equal(templates.length, 2);
	assert.match(templates[0], /<input type="hidden" name="id" value="0" form="stwFEtbl-zero">/);
	assert.match(templates[1], /<input type="hidden" name="id" value="1" form="stwFEtbl-zero">/);
	assert.match(html, /<\/template><\/td><td>0<\/td><td>Zero<\/td><\/tr>/);

	const editableKeyTable = new STWTable({
		uuid: "tbl-zero-ed",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') l('ID')e l('Name')e b(';stwupdate') b(';stwdelete')" }
	});
	const editableHtml = await editableKeyTable.render(null, session, {
		fields: ["id", "name"],
		rows: [{ id: 1, name: "One" }, { id: 0, name: "Zero" }]
	});
	const editableTemplates = [...editableHtml.matchAll(/<template class="stwTableEditTemplate">([\s\S]*?)<\/template>/g)].map((m) => m[1]);
	assert.match(editableTemplates[1], /name="id"[^>]*form="stwFEtbl-zero-ed"[^>]*value="0"/);
	assert.match(editableHtml, /<\/template><\/td><td>0<\/td><td>Zero<\/td><\/tr>/);
});

test("table break setting inserts group header rows with accurate colspan", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"]]);
	const session = { sessionId: "break-table-session", placeholders, baseurl: "localhost", tz: "UTC" };

	// Simple table: case-insensitive break="group" matching "Group", consecutive duplicates grouped, numeric 0 and HTML supported
	const simpleTable = new STWTable({
		uuid: "tbl-break-simple",
		subtype: "Table",
		layout: { en: "\\s('break=\"group\"') hl('Name')f l('Value')f" }
	});
	const simpleHtml = await simpleTable.render(null, session, {
		fields: ["id", "name", "value", "Group"],
		rows: [
			{ id: 1, name: "Alpha", value: "10", Group: "<b>Group A</b>" },
			{ id: 2, name: "Beta", value: "20", Group: "<b>Group A</b>" },
			{ id: 3, name: "Gamma", value: "30", Group: 0 }
		]
	});
	const simpleBreakMatches = [...simpleHtml.matchAll(/<tr class="stwTableBreakRow"><td colspan="(\d+)">([\s\S]*?)<\/td><\/tr>/g)];
	assert.equal(simpleBreakMatches.length, 2);
	assert.equal(simpleBreakMatches[0][1], "2");
	assert.equal(simpleBreakMatches[0][2], "<b>Group A</b>");
	assert.equal(simpleBreakMatches[1][1], "2");
	assert.equal(simpleBreakMatches[1][2], "0");

	// Editable table with key="id", stwinsert, stwupdate, and a non-CRUD row action button (leading edit col + 2 data cols + trailing action col = 4)
	const fullTable = new STWTable({
		uuid: "tbl-break-full",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\" break=\"grp\"') hl('Name')e l('Note')f b(';stwinsert') b(';stwupdate') b(';stwsubmit;data;select 1')t('Run')" }
	});
	const fullHtml = await fullTable.render(null, session, {
		fields: ["id", "name", "note", "grp"],
		rows: [
			{ id: 1, name: "One", note: "First", grp: "G1" },
			{ id: 2, name: "Two", note: "Second", grp: "G2" }
		]
	});
	const insertIdx = fullHtml.indexOf('data-stw-insert-row');
	const firstBreakIdx = fullHtml.indexOf('<tr class="stwTableBreakRow"><td colspan="4">G1</td></tr>');
	const secondBreakIdx = fullHtml.indexOf('<tr class="stwTableBreakRow"><td colspan="4">G2</td></tr>');
	assert.ok(insertIdx !== -1 && firstBreakIdx > insertIdx && secondBreakIdx > firstBreakIdx);

	// Unknown break field or empty rows emit no break rows
	const missingFieldTable = new STWTable({
		uuid: "tbl-break-missing",
		subtype: "Table",
		layout: { en: "\\s('break=\"missing\"') l('Name')f" }
	});
	const missingHtml = await missingFieldTable.render(null, session, {
		fields: ["name"],
		rows: [{ name: "Only" }]
	});
	assert.doesNotMatch(missingHtml, /stwTableBreakRow/);

	const emptyRowsHtml = await simpleTable.render(null, session, {
		fields: ["id", "name", "value", "Group"],
		rows: []
	});
	assert.doesNotMatch(emptyRowsHtml, /stwTableBreakRow/);
});

test("keyed table without CUD buttons renders all rows editable and a single thead stwupdate button", async () => {
	const placeholders = new Map([["@@stwlanguage", "en"]]);
	const session = { sessionId: "bulk-table-session", placeholders, baseurl: "localhost", tz: "UTC" };

	const table = new STWTable({
		uuid: "tbl-bulk",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') l('ID')f l('Name')e l('Role')d(';;1;Admin;User')" }
	});
	const html = await table.render(null, session, {
		fields: ["id", "name", "role"],
		rows: [
			{ id: 0, name: "Ada", role: "Admin" },
			{ id: 2, name: "Grace", role: "User" }
		]
	});

	// thead has column headers plus a single bulk update action row bound to stwFE.
	const thead = /<thead>([\s\S]*?)<\/thead>/.exec(html)?.[1] || "";
	const headRows = [...thead.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
	assert.equal(headRows.length, 2);
	assert.equal(headRows[0], "<tr><th>ID</th><th>Name</th><th>Role</th></tr>");
	assert.match(headRows[1], /^<tr data-stw-bulk-actions><td colspan="3"><button\b[^>]*name="stwAction"[^>]*form="stwFEtbl-bulk"[^>]*value="stwupdate"[^>]*data-stw-current-url="true"[^>]*>Update<\/button><\/td><\/tr>$/);
	assert.equal((html.match(/value="stwupdate"/g) || []).length, 1);

	// No per-row edit icon, cancel icon, template, or insert row.
	const tableMarkup = /<table>([\s\S]*?)<\/table>/.exec(html)?.[1] || "";
	assert.doesNotMatch(tableMarkup, /stwTableEditRow|stwTableCancelRow|stwTableEditTemplate|data-stw-insert-row/);

	// tbody renders every row directly editable with hidden key inside the first cell.
	const tbody = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] || "";
	const bodyRows = [...tbody.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
	assert.equal(bodyRows.length, 2);
	assert.match(bodyRows[0], /^<tr data-stw-bulk-row><td><input type="hidden" name="id" value="0" form="stwFEtbl-bulk">0<\/td>/);
	assert.match(bodyRows[0], /<input\b[^>]*name="name"[^>]*form="stwFEtbl-bulk"[^>]*value="Ada">/);
	assert.match(bodyRows[0], /<select\b[^>]*name="role"[^>]*form="stwFEtbl-bulk"/);
	assert.match(bodyRows[1], /^<tr data-stw-bulk-row><td><input type="hidden" name="id" value="2" form="stwFEtbl-bulk">2<\/td>/);
	assert.match(bodyRows[1], /<input\b[^>]*name="name"[^>]*form="stwFEtbl-bulk"[^>]*value="Grace">/);

	// When the key column is itself an editable input, no duplicate hidden key input is injected.
	const editableKeyTable = new STWTable({
		uuid: "tbl-bulk-key-ed",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') l('ID')e l('Name')e" }
	});
	const editableKeyHtml = await editableKeyTable.render(null, session, {
		fields: ["id", "name"],
		rows: [{ id: 5, name: "Linus" }]
	});
	assert.doesNotMatch(editableKeyHtml, /<input type="hidden" name="id"/);
	assert.match(editableKeyHtml, /<tr data-stw-bulk-row><td><input\b[^>]*name="id"[^>]*form="stwFEtbl-bulk-key-ed"[^>]*value="5"><\/td>/);

	// Coexists cleanly with search/filter rows in thead.
	const filterTable = new STWTable({
		uuid: "tbl-bulk-filter",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\"') b('.;stwfilter') l('Name')e l('Role')d(';;1;Admin;User')" }
	});
	const filterHtml = await filterTable.render(null, session, {
		fields: ["id", "name", "role"],
		rows: [{ id: 1, name: "Ada", role: "Admin" }]
	});
	const filterHead = /<thead>([\s\S]*?)<\/thead>/.exec(filterHtml)?.[1] || "";
	const filterHeadRows = [...filterHead.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
	assert.equal(filterHeadRows.length, 4);
	assert.match(filterHeadRows[2], /form="stwFStbl-bulk-filter"[^>]*value="stwfilter"/);
	assert.match(filterHeadRows[3], /^<tr data-stw-bulk-actions><td colspan="2"><button\b[^>]*form="stwFEtbl-bulk-filter"[^>]*value="stwupdate"/);

	// Disabled table suppresses the bulk update button row.
	const disabledTable = new STWTable({
		uuid: "tbl-bulk-disabled",
		subtype: "Table",
		layout: { en: "\\s('key=\"id\" disabled') l('Name')e" }
	});
	const disabledHtml = await disabledTable.render(null, session, {
		fields: ["id", "name"],
		rows: [{ id: 1, name: "Ada" }]
	});
	assert.doesNotMatch(disabledHtml, /data-stw-bulk-actions|value="stwupdate"/);
});

test("bulk table update submits only changed rows and saves all changes through STWActionRouter", async () => {
	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const submitListeners = [];
	const fetched = [];
	let reloaded = 0;
	const location = {
		href: "https://example.test/users",
		origin: "https://example.test",
		pathname: "/users",
		search: "",
		reload() { reloaded++; },
		assign() {}
	};
	const storage = new Map();
	const context = {
		window: {
			location,
			addEventListener() {},
			alert(msg) { throw new Error(`Unexpected alert: ${msg}`); }
		},
		document: {
			addEventListener(type, fn) {
				if (type === "submit") submitListeners.push(fn);
			}
		},
		sessionStorage: {
			getItem(k) { return storage.get(k) ?? null; },
			setItem(k, v) { storage.set(k, String(v)); },
			removeItem(k) { storage.delete(k); }
		},
		crypto,
		File,
		FormData: class MockFormData extends Map {
			constructor() { super(); }
			entries() { return super.entries(); }
		},
		URL,
		fetch: async (url, request) => {
			fetched.push({ url: String(url), method: request.method, body: request.body });
			return { ok: true, status: 200, url: String(url) };
		}
	};
	context.window.self = context.window;
	context.window.top = context.window;
	runInNewContext(clientSource, context);

	const makeRow = (controls) => ({
		querySelectorAll: () => controls,
		closest: (sel) => (sel === "table" ? table : null)
	});
	// Row 1: untouched (including a single select with no defaultSelected option).
	const row1Controls = [
		{ tagName: "INPUT", type: "hidden", name: "id", value: "1", defaultValue: "1" },
		{ tagName: "INPUT", type: "text", name: "name", value: "Ada", defaultValue: "Ada" },
		{
			tagName: "SELECT",
			name: "role",
			multiple: false,
			value: "",
			options: [
				{ value: "", selected: true, defaultSelected: false },
				{ value: "Admin", selected: false, defaultSelected: false }
			]
		}
	];
	// Row 2: name modified, role untouched.
	const row2Controls = [
		{ tagName: "INPUT", type: "hidden", name: "id", value: "2", defaultValue: "2" },
		{ tagName: "INPUT", type: "text", name: "name", value: "Grace Hopper", defaultValue: "Grace" },
		{
			tagName: "SELECT",
			name: "role",
			multiple: false,
			value: "User",
			options: [
				{ value: "", selected: false, defaultSelected: false },
				{ value: "Admin", selected: false, defaultSelected: false },
				{ value: "User", selected: true, defaultSelected: true }
			]
		}
	];
	// Row 3: select changed from blank to Admin.
	const row3Controls = [
		{ tagName: "INPUT", type: "hidden", name: "id", value: "3", defaultValue: "3" },
		{ tagName: "INPUT", type: "text", name: "name", value: "Alan", defaultValue: "Alan" },
		{
			tagName: "SELECT",
			name: "role",
			multiple: false,
			value: "Admin",
			options: [
				{ value: "", selected: false, defaultSelected: false },
				{ value: "Admin", selected: true, defaultSelected: false }
			]
		}
	];
	const table = {
		querySelectorAll(sel) {
			if (sel === "tbody tr[data-stw-bulk-row]") return [makeRow(row1Controls), makeRow(row2Controls), makeRow(row3Controls)];
			return [];
		}
	};
	const bulkActions = { hasAttribute: (attr) => attr === "data-stw-bulk-actions" };
	const form = {
		id: "stwFEtbl-bulk",
		querySelector: () => null,
		getAttribute: () => "",
		closest: () => null
	};
	const submitter = {
		value: "stwupdate",
		dataset: { stwActionToken: "tok", stwCurrentUrl: "true", stwParams: "[]", stwOrigin: "tbl-bulk" },
		getAttribute: (name) => (name === "formaction" ? "" : null),
		closest(sel) {
			if (sel === "[data-stw-bulk-actions]") return bulkActions;
			if (sel === "table") return table;
			return null;
		}
	};

	// When no rows changed, clicking Update does not send a request.
	row2Controls[1].value = "Grace";
	row3Controls[2].value = "";
	row3Controls[2].options[0].selected = true;
	row3Controls[2].options[1].selected = false;
	await submitListeners[0]({ target: form, preventDefault() {}, submitter });
	assert.equal(fetched.length, 0);

	// Modify row 2 and row 3 -> single PATCH with only those two rows in stwRows.
	row2Controls[1].value = "Grace Hopper";
	row3Controls[2].value = "Admin";
	row3Controls[2].options[0].selected = false;
	row3Controls[2].options[1].selected = true;
	await submitListeners[0]({ target: form, preventDefault() {}, submitter });
	assert.equal(fetched.length, 1);
	assert.equal(fetched[0].method, "PATCH");
	assert.equal(reloaded, 1);
	const submitted = JSON.parse(fetched[0].body.get("stwRows"));
	assert.deepEqual(submitted, [
		{ id: "2", name: "Grace Hopper", role: "User" },
		{ id: "3", name: "Alan", role: "Admin" }
	]);

	// Verify server-side STWActionRouter applies all rows in stwRows for CRUD and non-CRUD connectors.
	const originalSupportsCrud = STWConnectors.supportsCrud;
	const originalExecuteCrud = STWConnectors.executeCrud;
	const originalExecuteAction = STWConnectors.executeAction;
	const crudCalls = [];
	const actionCalls = [];
	try {
		STWConnectors.supportsCrud = async (connector) => connector === "sql";
		STWConnectors.executeCrud = async (session, target, operation, fields, key) => {
			crudCalls.push({ operation, fields, key, placeholderName: session.placeholders.get("@@name") });
			return { fields, affectedRows: 1, keyValue: fields[key] };
		};
		STWConnectors.executeAction = async (session, connector, command, method, fields) => {
			actionCalls.push({ connector, command, method, fields, placeholderId: session.placeholders.get("@@id") });
			return { fields, affectedRows: 1 };
		};

		const formData = new FormData();
		formData.set("stwRows", JSON.stringify([
			{ id: "2", name: "Grace Hopper", role: "User", stwIgnored: "x" },
			{ id: "3", name: "Alan", role: "Admin" }
		]));
		const session = { placeholders: new Map([["@@stwlanguage", "en"]]) };
		const router = new STWActionRouter();
		const crudResult = await router.execute({
			action: "stwupdate",
			args: [],
			content: {
				connector: "sql",
				query: "SELECT * FROM users",
				layout: new Map([["en", new STWLayout("\\s('key=id') l('Name')e l('Role')e")]])
			},
			formData,
			session,
			url: "/users",
			req: { url: "/users" }
		});
		assert.equal(crudResult.ok, true);
		assert.equal(crudResult.data.affectedRows, 2);
		assert.equal(session.placeholders.get("@@stwkeyvalue"), "3");
		assert.deepEqual(crudCalls, [
			{ operation: "update", fields: { id: "2", name: "Grace Hopper", role: "User" }, key: "id", placeholderName: "Grace Hopper" },
			{ operation: "update", fields: { id: "3", name: "Alan", role: "Admin" }, key: "id", placeholderName: "Alan" }
		]);

		const apiResult = await router.execute({
			action: "stwupdate",
			args: [],
			content: { connector: "api", query: "/users/@@id" },
			formData,
			session,
			url: "/users",
			req: { url: "/users" }
		});
		assert.equal(apiResult.ok, true);
		assert.equal(apiResult.data.affectedRows, 2);
		assert.deepEqual(actionCalls, [
			{ connector: "api", command: "/users/@@id", method: "PATCH", fields: { id: "2", name: "Grace Hopper", role: "User" }, placeholderId: "2" },
			{ connector: "api", command: "/users/@@id", method: "PATCH", fields: { id: "3", name: "Alan", role: "Admin" }, placeholderId: "3" }
		]);

		const badFormData = new FormData();
		badFormData.set("stwRows", "{bad json");
		const badResult = await router.execute({
			action: "stwupdate",
			args: [],
			content: { connector: "sql", query: "SELECT * FROM users" },
			formData: badFormData,
			session,
			url: "/users",
			req: { url: "/users" }
		});
		assert.equal(badResult.ok, false);
		assert.equal(badResult.error.name, "UpdateFailed");
	} finally {
		STWConnectors.supportsCrud = originalSupportsCrud;
		STWConnectors.executeCrud = originalExecuteCrud;
		STWConnectors.executeAction = originalExecuteAction;
	}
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

test("WBOL session resource exposes only current effective roles", async () => {
	const session = new STWSession("wbol-session-roles", {}, STWPortal.instance);
	for (const roles of [["guest"], ["user", "seo"], ["user", "developer", "leaddeveloper"]]) {
		session.roles = roles;
		const response = await handleWbolApi(new Request("http://localhost/wbol/session"), session);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		assert.deepEqual(await response.json(), { roles });
		const result = await STWConnectors.execute(session, {
			connector: "wbol", params: "/session", query: '{"developer": "developer" in roles}'
		}, { throwOnError: true });
		assert.equal(result.rows[0].developer, roles.includes("developer"));
	}
	const response = await handleWbolApi(new Request("http://localhost/wbol/session", { method: "POST" }), session);
	assert.equal(response.status, 405);
	assert.equal(response.headers.get("allow"), "GET");
});

test("the built-in wbol connector reads and updates WBOL content in-process", async () => {
	const portalId = `wbol-connector-portal-${Date.now()}`;
	const contentId = `wbol-connector-content-${Date.now()}`;
	const portal = new STWPortal({
		uuid: portalId,
		langs: ["en", "it"],
		name: { en: "Portal", it: "Portale" },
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
			uuid: portalId, type: "Portal", name: "Portale",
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

test("tree content renders path-based rows using the configured field", async () => {
	const session = new STWSession("tree-path-session", {}, null);
	const tree = new STWTree({ uuid: "tree-path", subtype: "Tree", layout: { en: "\\s('field=\"path\"')v(';;@@name')" } });
	const html = await tree.render(null, session, {
		fields: ["path", "name"],
		rows: [{ path: "parent", name: "Parent" }, { path: "parent/child", name: "Child" }]
	});
	assert.match(html, /parent/);
	assert.match(html, /child/);
	assert.doesNotMatch(html, /\[object Promise\]/);
});

test("tree contents start collapsed and restore their own expansion, selection and scroll", async () => {
	const tree = new STWTree({ uuid: "repeated-tree", subtype: "Tree", layout: { en: "t('@@name')" } });
	const html = await tree.render(null, new STWSession("tree-instance-session", {}, null), {
		fields: ["name", "children"],
		rows: [{ name: "Root", children: [{ name: "Parent", children: [{ name: "Child", children: [] }] }] }]
	});
	assert.match(html, /<li data-stw-key=""><div>[^<]*<\/div><ul><li data-stw-key="\/Parent">/);
	assert.match(html, /fa-angle-right[\s\S]*<ul style="display:none"><li data-stw-key="\/Parent\/Child">/);
	assert.doesNotMatch(html.split("<script")[0], /fa-angle-down/);
	const script = html.match(/<script name="STWTree" onload="([^"]+)">([\s\S]*?)<\/script>/);
	assert.ok(script);
	const storage = new Map();
	const context = {
		document: {},
		sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
		getComputedStyle: node => ({ overflowY: node.scrollable ? "auto" : "visible" }),
		setTimeout: callback => callback(),
		clearTimeout() {}
	};
	runInNewContext(script[2], context);
	const classList = (...names) => {
		const classes = new Set(names);
		return {
			contains: name => classes.has(name),
			add: name => classes.add(name),
			remove: name => classes.delete(name),
			toggle: (name, force) => (force ?? !classes.has(name)) ? classes.add(name) : classes.delete(name)
		};
	};
	const mount = id => {
		const scroller = { scrollable: true, scrollTop: 0, addEventListener: (type, listener) => { scroller.onscroll = listener; } };
		const article = { id, isConnected: true };
		scroller.parentElement = article;
		const icon = { classList: classList("fa-light", "fa-angle-right") };
		const branch = { style: { display: "none" } };
		const row = { classList: classList(), querySelector: () => icon };
		const li = { dataset: { stwKey: "/Parent" }, firstElementChild: row, querySelector: () => branch };
		row.parentElement = li;
		article.querySelectorAll = () => [li];
		article.querySelector = () => row.classList.contains("stwSelected") ? row : null;
		article.addEventListener = (type, listener) => { assert.equal(type, "click"); article.click = listener; };
		context.currentScript = { parentElement: scroller, closest: selector => { assert.equal(selector, "article"); return article; } };
		runInNewContext(`(function () { ${script[1]} }).call(currentScript)`, context);
		const click = target => article.click({
			currentTarget: article, target: Object.assign(target, { closest: () => li }),
			stopImmediatePropagation() {}, preventDefault() {}
		});
		return { scroller, icon, branch, row, click };
	};
	const first = mount("tree-a");
	const other = mount("tree-b");
	first.click(first.icon);
	assert.equal(first.branch.style.display, "block");
	assert.ok(first.icon.classList.contains("fa-angle-down"));
	assert.ok(first.row.classList.contains("stwSelected"));
	assert.equal(other.branch.style.display, "none");
	first.scroller.scrollTop = 42;
	first.scroller.onscroll();
	const redrawn = mount("tree-a");
	assert.equal(redrawn.branch.style.display, "block");
	assert.ok(redrawn.icon.classList.contains("fa-angle-down"));
	assert.ok(redrawn.row.classList.contains("stwSelected"));
	assert.equal(redrawn.scroller.scrollTop, 42);
	assert.equal(mount("tree-b").branch.style.display, "none");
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
			{ name: "Nom", uuid: visible.uuid, type: "Content", subtype: "Text", icon: "align-left", pathname: "/nom" },
			{ name: "Zone", uuid: area.uuid, type: "Area", subtype: "Area", icon: "folder", pathname: "/zone" }
		]);
		const records = await STWConnectors.query(session, "wbol",
			`/search-results?ids=${encode([visible.uuid, hidden.uuid])}&locale=fr`, { throwOnError: true });
		assert.deepEqual(records.fields, ["name", "uuid", "type", "subtype", "icon", "pathname"]);
		assert.deepEqual(records.rows, [{ name: "Nom", uuid: visible.uuid, type: "Content", subtype: "Text", icon: "align-left", pathname: "/nom" }]);
		assert.equal((await call(encode([visible.uuid]), { roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]), portal })).status, 403);
		assert.equal((await call("not-valid!")).status, 400);
	} finally {
		STWIndex.delete(visible.uuid);
		STWIndex.delete(hidden.uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("WBOL search endpoint searches accessible elements in memory with case, word, regex, and role boundaries", async () => {
	const portal = new STWPortal({
		uuid: "w-search-portal",
		langs: ["en", "fr"],
		name: { en: "Search Portal", fr: "Portail" },
		slug: { en: "", fr: "" }
	});
	const area = new STWArea({
		uuid: "a-search-area",
		name: { en: "Catalog", fr: "Catalogue" },
		slug: { en: "catalog", fr: "catalogue" },
		visibility: { developer: true, seo: true }
	});
	area.parent = portal;
	const devItem = new STWText({
		uuid: "c-search-dev",
		subtype: "Text",
		name: { en: "Widget List", fr: "Liste" },
		slug: { en: "widget-list", fr: "liste" },
		query: "SELECT * FROM SecretTable WHERE code = 'Alpha42'",
		layout: { en: "Hello widget" },
		visibility: { developer: true, seo: true }
	});
	devItem.parent = area;
	const hiddenItem = new STWText({
		uuid: "c-search-hidden",
		subtype: "Text",
		name: { en: "Hidden Widget", fr: "Cache" },
		slug: { en: "hidden-widget", fr: "cache" },
		visibility: { developer: false, seo: false }
	});
	hiddenItem.parent = area;
	area.children.push(devItem, hiddenItem);
	portal.children.push(area);
	STWIndex.set(portal.uuid, portal);
	STWIndex.set(area.uuid, area);
	STWIndex.set(devItem.uuid, devItem);
	STWIndex.set(hiddenItem.uuid, hiddenItem);

	const devSession = { roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const seoSession = { roles: ["seo"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const guestSession = { roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const search = (params, requestSession = devSession) =>
		handleWbolApi(new Request(`http://localhost/wbol/search?${new URLSearchParams(params)}`), requestSession);

	try {
		// Developer finds query text inside developer-visible content; hidden element is excluded.
		const queryMatch = await search({ q: "SecretTable", locale: "en" });
		assert.equal(queryMatch.status, 200);
		assert.deepEqual(await queryMatch.json(), [
			{ name: "Widget List", uuid: devItem.uuid, type: "Content", subtype: "Text", icon: "align-left", pathname: "/catalog/widget-list" }
		]);

		// Case sensitivity and whole-word matching.
		assert.deepEqual(await (await search({ q: "secrettable", locale: "en", case: "true" })).json(), []);
		assert.deepEqual(await (await search({ q: "Widget", locale: "en", word: "true" })).json(), [
			{ name: "Widget List", uuid: devItem.uuid, type: "Content", subtype: "Text", icon: "align-left", pathname: "/catalog/widget-list" }
		]);
		assert.deepEqual(await (await search({ q: "Widg", locale: "en", word: "true" })).json(), []);

		// Regular expression search and invalid regex reporting.
		assert.equal((await (await search({ q: "Alpha\\d+", locale: "en", regex: "true" })).json()).length, 1);
		assert.equal((await search({ q: "[invalid", locale: "en", regex: "true" })).status, 400);

		// SEO role matches SEO fields (localized name/slug/metadata) without leaking developer queries.
		assert.deepEqual(await (await search({ q: "Catalogue", locale: "fr" }, seoSession)).json(), [
			{ name: "Catalogue", uuid: area.uuid, type: "Area", subtype: "Area", icon: "folder", pathname: "/catalogue" }
		]);
		assert.deepEqual(await (await search({ q: "SecretTable", locale: "en" }, seoSession)).json(), []);

		// Empty query returns [], guest is forbidden, invalid locale is rejected.
		assert.deepEqual(await (await search({ q: "", locale: "en" })).json(), []);
		assert.equal((await search({ q: "Widget", locale: "en" }, guestSession)).status, 403);
		assert.equal((await search({ q: "Widget", locale: "en_US" })).status, 400);
	} finally {
		STWIndex.delete(devItem.uuid);
		STWIndex.delete(hiddenItem.uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("WBOL search filters by preview visibility roles, including empty query", async () => {
	const portal = new STWPortal({
		uuid: "w-role-search-portal",
		langs: ["en"],
		name: { en: "Role Search Portal" },
		slug: { en: "" },
		visibility: { developer: true, guest: true }
	});
	const area = new STWArea({
		uuid: "a-role-search-area",
		name: { en: "Public Area" },
		slug: { en: "public" },
		visibility: { developer: true, guest: true }
	});
	area.parent = portal;
	const guestItem = new STWText({
		uuid: "c-role-search-guest",
		subtype: "Text",
		name: { en: "Guest Widget" },
		slug: { en: "guest-widget" },
		visibility: { developer: true, guest: true }
	});
	guestItem.parent = area;
	const memberItem = new STWText({
		uuid: "c-role-search-member",
		subtype: "Text",
		name: { en: "Member Widget" },
		slug: { en: "member-widget" },
		visibility: { developer: true, guest: false, member: true }
	});
	memberItem.parent = area;
	const inaccessibleItem = new STWText({
		uuid: "c-role-search-inaccessible",
		subtype: "Text",
		name: { en: "Inaccessible Widget" },
		slug: { en: "inaccessible-widget" },
		visibility: { developer: false, guest: true }
	});
	inaccessibleItem.parent = area;
	area.children.push(guestItem, memberItem, inaccessibleItem);
	portal.children.push(area);
	for (const el of [portal, area, guestItem, memberItem, inaccessibleItem]) STWIndex.set(el.uuid, el);

	const devSession = { roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const search = (queryString, requestSession = devSession) =>
		handleWbolApi(new Request(`http://localhost/wbol/search?${queryString}`), requestSession);

	try {
		// Empty query with roles returns all accessible elements visible to the selected role set.
		const guestAll = await (await search("q=&locale=en&roles=guest")).json();
		assert.deepEqual(guestAll.map(item => item.uuid), [area.uuid, guestItem.uuid]);

		// Multiple roles return the union of visible accessible elements.
		const bothAll = await (await search("q=&locale=en&roles=guest&roles=member")).json();
		assert.deepEqual(bothAll.map(item => item.uuid), [area.uuid, guestItem.uuid, memberItem.uuid]);

		// Query combined with roles intersects text match with role visibility.
		const memberWidgets = await (await search("q=Widget&locale=en&roles=member")).json();
		assert.deepEqual(memberWidgets.map(item => item.uuid), [memberItem.uuid]);

		const guestWidgets = await (await search("q=Widget&locale=en&roles=guest")).json();
		assert.deepEqual(guestWidgets.map(item => item.uuid), [guestItem.uuid]);
	} finally {
		for (const el of [inaccessibleItem, memberItem, guestItem, area, portal]) STWIndex.delete(el.uuid);
	}
});

test("getWBOLFragmentSizes caches unchanged trees and invalidates automatically on element edits", () => {
	const xml = `<?xml version="1.0" encoding="utf-8"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="w-cache-test" langs="en" mainpage="p-cache-test">
	<name><text xml:lang="en">Cache Portal</text></name>
	<children>
		<area uuid="a-cache-test" origin="w-cache-test">
			<name><text xml:lang="en" slug="area">Area</text></name>
			<children>
				<page uuid="p-cache-test" origin="w-cache-test">
					<name><text xml:lang="en" slug="page">Page</text></name>
					<children>
						<content uuid="c-cache-test" origin="w-cache-test" type="text">
							<name><text xml:lang="en" slug="item">Item</text></name>
							<layout><text xml:lang="en">Short</text></layout>
						</content>
					</children>
				</page>
			</children>
		</area>
	</children>
</webbase>`;
	const portal = new STWPortal(WBOL(xml));
	const content = STWIndex.get("c-cache-test");
	try {
		const first = getWBOLFragmentSizes(portal);
		const second = getWBOLFragmentSizes(portal);
		assert.ok(first instanceof Map);
		assert.equal(first, second);
		const initialSize = first.get("c-cache-test");

		content.layout.set("en", "A much longer text layout to increase serialized byte size");
		const third = getWBOLFragmentSizes(portal);
		assert.notEqual(third, second);
		assert.ok(third.get("c-cache-test") > initialSize);
	} finally {
		for (const id of ["c-cache-test", "p-cache-test", "a-cache-test", "w-cache-test"]) STWIndex.delete(id);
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

test("trusted TLS proxy requests preserve the external origin for actions", async () => {
	const id = `proxy-action-${Date.now()}`;
	const content = new STWContent({ uuid: id, slug: { en: "action" } });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: "proxy-search-session", portal: STWPortal.instance, roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]]), sockets: new Map()
	};
	try {
		const html = (await new STWLayout("b('.;stwsearch')").render([], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		assert.ok(token);
		const query = new URLSearchParams({
			stwAction: "stwsearch", stwActionToken: token, stwOrigin: id,
			stwRedirect: "https://example.test/action", term: "widgets"
		});
		const incoming = {
			url: `/action?${query}`, method: "GET",
			headers: { host: "example.test", "x-forwarded-proto": "https" }
		};
		const request = toRequest(incoming, false, true);
		assert.equal(new URL(request.url).protocol, "https:");
		const response = await handleHttp(request, session, session.sessionId);
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("location"), "https://example.test/action?term=widgets");
		assert.equal(new URL(toRequest(incoming, false).url).protocol, "http:");
		assert.throws(() => toRequest({ ...incoming, headers: { ...incoming.headers, "x-forwarded-proto": "https,http" } }, false, true), /Invalid X-Forwarded-Proto/);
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

test("insert redirects resolve signed key parameters after the action", async () => {
	const id = "insert-key-redirect";
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: "insert-key-session", portal: STWPortal.instance, roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"], ["@@stwkeyvalue", "old"], ["@@prefix", "customer"]]),
		sockets: new Map()
	};
	const supportsCrud = STWConnectors.supportsCrud;
	const executeCrud = STWConnectors.executeCrud;
	STWConnectors.supportsCrud = async () => true;
	STWConnectors.executeCrud = async () => ({ fields: {}, affectedRows: 1, keyValue: "42 & x" });
	try {
		const layout = new STWLayout("b('/customers;stwinsert;db;SELECT id FROM customers')p('id;@@prefix-@@stwkeyvalue')");
		const html = (await layout.render([], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		const data = new FormData();
		data.set("stwAction", "stwinsert");
		data.set("stwActionToken", token);
		data.set("stwOrigin", id);
		data.set("stwRedirect", "http://localhost/customers?id=old");
		const response = await handleHttp(
			new Request("http://localhost/customers", { method: "PUT", body: data }), session, session.sessionId
		);
		assert.equal(response.status, 303);
		assert.equal(new URL(response.headers.get("location")).searchParams.get("id"), "customer-42 & x");
	} finally {
		STWConnectors.supportsCrud = supportsCrud;
		STWConnectors.executeCrud = executeCrud;
		STWIndex.delete(id);
	}
});

test("trusted TLS proxy accepts form actions and secures rotated cookies", async () => {
	const id = `proxy-logout-${Date.now()}`;
	const content = new STWContent({ uuid: id, slug: { en: "logout" } });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: "proxy-logout", portal: STWPortal.instance, roles: ["user"],
		user: "alice", name: "Alice", dev: true,
		placeholders: new Map([["@@stwlanguage", "en"]]), sockets: new Map()
	};
	try {
		const html = (await new STWLayout("b('/;stwlogoff')").render([], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		assert.ok(token);
		const formData = new FormData();
		formData.set("stwAction", "stwlogoff");
		formData.set("stwActionToken", token);
		formData.set("stwOrigin", id);
		formData.set("stwRedirect", "https://example.test/");
		const wire = new Request("https://example.test/logout", { method: "POST", body: formData });
		const incoming = Readable.from([Buffer.from(await wire.arrayBuffer())]);
		incoming.url = "/logout";
		incoming.method = "POST";
		incoming.headers = { host: "example.test", "x-forwarded-proto": "https", "content-type": wire.headers.get("content-type") };
		const response = await handleHttp(toRequest(incoming, false, true), session, session.sessionId,
			() => ({ sessionId: "proxy-logout-rotated" }));
		assert.equal(response.status, 303);
		assert.equal(response.headers.get("location"), "https://example.test/");
		assert.match(response.headers.get("set-cookie") ?? "", /sessionId=proxy-logout-rotated;.*Secure/);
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

test("u saves multiple files to numbered public paths and submits their paths as JSON", async () => {
	const id = `upload-${Date.now()}`;
	const folder = `stw-upload-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const uploadDirectory = join("public", folder);
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: `${id}-session`,
		portal: STWPortal.instance,
		roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]])
	};
	const executeAction = STWConnectors.executeAction;
	const consoleError = console.error;
	let submittedFields;
	try {
		console.error = () => {};
		await mkdir(uploadDirectory, { recursive: true });
		await writeFile(join(uploadDirectory, "record-42_Ref_1.pdf"), "old first");
		await writeFile(join(uploadDirectory, "record-42_Ref_2.pdf"), "old second");
		STWConnectors.executeAction = async (_session, _connector, _command, _method, fields) => {
			submittedFields = fields;
			return { accepted: true };
		};
		const placeholders = new Map(session.placeholders);
		placeholders.set("@@id", "record-42");
		const layout = new STWLayout(
			`b('.;stwsubmit;upload-test;store')u('documents;/${folder}/{@@id}_Ref.pdf')\\a('multiple')`
		);
		const html = (await layout.render(["documents"], placeholders, session, "", id)).HTML;
		assert.match(html, /type="file"[^>]*multiple/);
		assert.doesNotMatch(html, /type="file"[^>]*value=/);
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		assert.ok(token);
		assert.deepEqual(verifyAction(token, session.sessionId).uploads, [
			{ name: "documents", saveas: `/${folder}/record-42_Ref.pdf`, multiple: true }
		]);

		const formData = new FormData();
		formData.set("stwAction", "stwsubmit");
		formData.set("stwActionToken", token);
		formData.set("stwOrigin", id);
		formData.set("stwRedirect", "http://localhost/");
		formData.append("documents", new File(["first image"], "IMG_001.jpg", { type: "image/jpeg" }));
		formData.append("documents", new File(["second image"], "IMG_002.jpg", { type: "image/jpeg" }));
		const response = await handleHttp(
			new Request("http://localhost/upload", { method: "POST", body: formData }),
			session,
			session.sessionId
		);
		assert.equal(response.status, 303);
		const paths = [
			`/${folder}/record-42_Ref_1.pdf`,
			`/${folder}/record-42_Ref_2.pdf`
		];
		assert.deepEqual(JSON.parse(submittedFields.documents), paths);
		assert.equal(await readFile(join(uploadDirectory, "record-42_Ref_1.pdf"), "utf8"), "first image");
		assert.equal(await readFile(join(uploadDirectory, "record-42_Ref_2.pdf"), "utf8"), "second image");
	} finally {
		console.error = consoleError;
		STWConnectors.executeAction = executeAction;
		STWIndex.delete(id);
		await rm(uploadDirectory, { recursive: true, force: true });
	}
});

test("u rejects upload paths outside the public directory", async () => {
	const id = `upload-path-${Date.now()}`;
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: `${id}-session`,
		portal: STWPortal.instance,
		roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]])
	};
	const consoleError = console.error;
	try {
		console.error = () => {};
		const html = (await new STWLayout("u('document;/../outside.txt')b('.;stwsubmit;upload-test;store')")
			.render(["document"], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		const formData = new FormData();
		formData.set("stwAction", "stwsubmit");
		formData.set("stwActionToken", token);
		formData.set("stwOrigin", id);
		formData.append("document", new File(["payload"], "report.txt"));
		const response = await handleHttp(
			new Request("http://localhost/upload", { method: "POST", body: formData }),
			session,
			session.sessionId
		);
		assert.equal(response.status, 400);
		assert.equal(await response.text(), "Invalid upload destination.");
	} finally {
		console.error = consoleError;
		STWIndex.delete(id);
	}
});

test("u saves a single file by its original name and returns a usable public URL", async () => {
	const id = `upload-single-${Date.now()}`;
	const filename = `mobile photo ${id}.txt`;
	const uploadedFile = join("public", filename);
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = {
		sessionId: `${id}-session`,
		portal: STWPortal.instance,
		roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]])
	};
	const executeAction = STWConnectors.executeAction;
	let submittedFields;
	try {
		STWConnectors.executeAction = async (_session, _connector, _command, _method, fields) => {
			submittedFields = fields;
			return { accepted: true };
		};
		const html = (await new STWLayout(
			"u b('.;stwsubmit;upload-test;store')"
		).render(["document"], session.placeholders, session, "", id)).HTML;
		const token = /data-stw-action-token="([^"]+)"/.exec(html)?.[1];
		const formData = new FormData();
		formData.set("stwAction", "stwsubmit");
		formData.set("stwActionToken", token);
		formData.set("stwOrigin", id);
		formData.append("document", new File(["document contents"], filename));
		const response = await handleHttp(
			new Request("http://localhost/upload", { method: "POST", body: formData }),
			session,
			session.sessionId
		);
		assert.equal(response.status, 303);
		const publicPath = `/${filename.split(" ").map(encodeURIComponent).join("%20")}`;
		assert.equal(submittedFields.document, publicPath);
		const file = await serveFile(new Request("http://localhost"), `./public${publicPath}`);
		assert.equal(file.status, 200);
		assert.equal(await file.text(), "document contents");
	} finally {
		STWConnectors.executeAction = executeAction;
		STWIndex.delete(id);
		await rm(uploadedFile, { force: true });
	}
});

test("u rejects repeated files unless multiple is enabled", async () => {
	const formData = new FormData();
	formData.append("document", new File(["first"], "first.txt"));
	formData.append("document", new File(["second"], "second.txt"));
	await assert.rejects(
		processUploads(formData, [{ name: "document", saveas: "", multiple: false }]),
		/does not allow multiple uploads/
	);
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

test("password change action returns failures instead of redirecting", async () => {
	const id = "password-action-error";
	const content = new STWContent({ uuid: id, subtype: "Form" });
	content.visibility.set("user", true);
	STWIndex.set(id, content);
	const session = new STWSession("password-action-session", {}, STWPortal.instance);
	session.user = "alice";
	session.roles = ["user"];
	const token = signAction({ action: "stwpwdreset", args: [], origin: id, redirect: "http://localhost/profile" }, session.sessionId);
	const changePassword = STWSecurity.changePassword;
	const consoleError = console.error;
	STWSecurity.changePassword = async () => { throw new Error("Current password is incorrect"); };
	console.error = () => {};
	try {
		for (const [confirmation, expected] of [["different", "New passwords do not match"], ["new", "Current password is incorrect"]]) {
			const formData = new FormData();
			formData.set("stwAction", "stwpwdreset");
			formData.set("stwActionToken", token);
			formData.set("stwOrigin", id);
			formData.set("old", "wrong");
			formData.set("new1", "new");
			formData.set("new2", confirmation);
			const response = await handleHttp(new Request("http://localhost/profile", { method: "POST", body: formData }), session, session.sessionId);
			assert.equal(response.status, 400);
			assert.equal(await response.text(), expected);
		}
	} finally {
		console.error = consoleError;
		STWSecurity.changePassword = changePassword;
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

test("undefined or empty slugs default to normalized element names except on portals", async () => {
	const pageWithoutSlug = new STWPage({
		uuid: "pSlugDefaultNone0000001",
		name: { en: "My Page!", it: "La Mia Pagina" }
	});
	assert.equal(pageWithoutSlug.slug.get("en"), "mypage");
	assert.equal(pageWithoutSlug.slug.get("it"), "lamiapagina");

	const areaWithEmptySlug = new STWArea({
		uuid: "aSlugDefaultEmpty000001",
		name: { en: "Customer Zone", fr: "Espace Client" },
		slug: { en: "", fr: undefined }
	});
	assert.equal(areaWithEmptySlug.slug.get("en"), "customerzone");
	assert.equal(areaWithEmptySlug.slug.get("fr"), "espaceclient");

	const contentEmptyMap = new STWContent({
		uuid: "cSlugDefaultMap00000001",
		subtype: "Text",
		name: { en: "Hero Banner v2.1" },
		slug: {}
	});
	assert.equal(contentEmptyMap.slug.get("en"), "herobannerv2.1");

	const parsedPortal = new STWPortal(WBOL(`<?xml version="1.0" encoding="UTF-8"?>
<webbase xmlns="https://spintheweb.org/wbol" uuid="wSlugDefaultPortal00001" langs="en it" mainpage="pSlugDefaultXml00000001" version="1.0">
	<name><text xml:lang="en" slug="ignored">My Portal</text></name>
	<children>
		<page uuid="pSlugDefaultXml00000001">
			<name>
				<text xml:lang="en">Products &amp; Services</text>
				<text xml:lang="it" slug="">Prodotti e Servizi</text>
			</name>
		</page>
	</children>
</webbase>`));
	const parsedPage = parsedPortal.children[0];
	try {
		assert.equal(parsedPortal.slug, undefined);
		assert.equal(parsedPage.slug.get("en"), "productsservices");
		assert.equal(parsedPage.slug.get("it"), "prodottieservizi");

		const enSession = {
			roles: ["developer"],
			portal: parsedPortal,
			placeholders: new Map([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]])
		};
		assert.equal(parsedPortal.localize(enSession, "slug"), "");
		const exportedPortalName = parsedPortal.export().match(/<name>[\s\S]*?<\/name>/)?.[0];
		assert.ok(exportedPortalName);
		assert.doesNotMatch(exportedPortalName, /\bslug=/);
		parsedPage.update(enSession, { name: "About Us", slug: "" });
		assert.equal(parsedPage.slug.get("en"), "aboutus");

		parsedPage.updateLocalizedField(enSession, "slug", { en: "" });
		assert.equal(parsedPage.slug.get("en"), "aboutus");

		parsedPage.slug.set("en", "");
		assert.equal(parsedPage.localize(enSession, "slug"), "aboutus");
		parsedPage.slug.clear();
		assert.equal(parsedPage.localize(enSession, "slug"), "aboutus");

		parsedPage.visibility.set("developer", true);
		const patchRes = await handleWbolApi(
			new Request(`http://localhost/wbol/${parsedPage.uuid}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: "Contact Us", slug: "" })
			}),
			enSession
		);
		assert.equal(patchRes.status, 200);
		assert.equal((await patchRes.json()).slug, "contactus");
		assert.equal(parsedPage.slug.get("en"), "contactus");

		const reservedRes = await handleWbolApi(
			new Request(`http://localhost/wbol/${parsedPage.uuid}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: "WBOL", slug: "" })
			}),
			enSession
		);
		assert.equal(reservedRes.status, 400);
		assert.equal(parsedPage.name.get("en"), "Contact Us");
		assert.equal(parsedPage.slug.get("en"), "contactus");
	} finally {
		STWIndex.delete(parsedPortal.uuid);
		STWIndex.delete(parsedPage.uuid);
	}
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
	const previousAllowDev = process.env.ALLOW_DEV;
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
		assert.equal(result.redirect, "http://localhost/");

		for (const role of ["developer", "leaddeveloper"]) {
			await STWSecurity.createUser(role, role, "password", [role], "");
			formData.set("username", role);
			for (const allowed of [true, false]) {
				process.env.ALLOW_DEV = String(allowed);
				const developerSession = { placeholders: new Map() };
				const logon = await new STWActionRouter().execute({
					action: "stwlogon", args: [], formData, session: developerSession,
					url: "http://localhost/home"
				});
				assert.equal(logon.ok, true);
				assert.equal(logon.redirect, allowed ? "/stws" : "http://localhost/home");
				assert.equal(logon.rotateSession, true);
				assert.equal(logon.preserveIdentity, true);
			}
		}
	} finally {
		if (previousUsersPath === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsersPath;
		if (previousAllowDev === undefined) delete process.env.ALLOW_DEV;
		else process.env.ALLOW_DEV = previousAllowDev;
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
		await STWSecurity.createUser("agent", "Agent", password, ["ai_agent"], "");
		assert.deepEqual((await authenticate("agent")).roles, ["ai_agent"], "ai_agent is exclusive, does not imply user, and is not a development role");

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
			"@@stwloginid": "-3",
			"@@stwroles": "guest"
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
		mainpage: "original-home",
		children: [{ type: "Page", uuid: "original-home", name: { en: "Original home" } }, { type: "Page", uuid: "new-home", name: { en: "New home" } }]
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
			assert.equal((await request(roles, "PATCH", { slug: "updated" })).status, 400);
			assert.equal((await request(roles, "PATCH", {
				name: "Updated", mainpage: "new-home"
			})).status, 200);
			assert.equal((await request(roles, "PATCH", { visibility: { developer: true } })).status, 403);
		}
		assert.equal(portal.name.get("en"), "Updated");
		assert.equal(portal.slug, undefined);
		assert.equal(portal.mainpage, "new-home");
		const lead = ["developer", "leaddeveloper"];
		assert.equal((await request(lead, "PATCH", { langs: "en it,  fr en" })).status, 200);
		assert.deepEqual(portal.langs, ["en", "it", "fr"]);
		assert.equal((await request(lead, "PATCH", { langs: "" })).status, 200);
		assert.deepEqual(portal.langs, ["en"]);
		assert.equal((await request(lead, "PATCH", { langs: "en it fr" })).status, 200);
		for (const langs of ["en x!", ["en", 5]]) {
			assert.equal((await request(lead, "PATCH", { name: "Rejected", langs })).status, 400);
		}
		assert.deepEqual(portal.langs, ["en", "it", "fr"]);
		assert.equal(portal.name.get("en"), "Updated", "a rejected language list leaves the portal unchanged");
		assert.deepEqual(Object.fromEntries(portal.visibility), { root: true });
		assert.equal(portal.isVisible({ roles: ["leaddeveloper", "developer"], portal }, "developer") & 1, 0);
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("LeadDeveloper and root can add areas, pages, and contents directly to the portal", async () => {
	const portal = new STWPortal({
		uuid: "portal-lead-add-test",
		langs: ["en"],
		name: { en: "Portal" },
		slug: { en: "" },
		visibility: { root: true, developer: false, guest: false, user: false }
	});
	const createdIds = [];
	const call = (roles, path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		{
			sessionId: "portal-add-session",
			user: roles.includes("root") ? "root" : "lead",
			roles,
			placeholders: new Map([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]]),
			portal
		}
	);
	try {
		for (const roles of [["developer"], ["seo"], ["administrator"], ["leaddeveloper"], ["root"]]) {
			const denied = await call(roles, "", "POST", {
				parentId: portal.uuid,
				element: { type: "Area", slug: { en: "denied" } }
			});
			assert.equal(denied.status, 403);
		}
		for (const roles of [["developer", "leaddeveloper", "user"], ["developer", "root", "leaddeveloper", "user"]]) {
			for (const element of [
				{ type: "Area", slug: { en: "newarea" } },
				{ type: "Page", slug: { en: "newpage" } },
				{ type: "Content", subtype: "Text", slug: { en: "newcontent" } }
			]) {
				const createResponse = await call(roles, "", "POST", { parentId: portal.uuid, element });
				assert.equal(createResponse.status, 201, await createResponse.clone().text());
				const created = await createResponse.json();
				createdIds.push(created.uuid);
				assert.deepEqual(created.visibility, { developer: true });
				const treeResponse = await call(roles, "");
				assert.equal(treeResponse.status, 200);
				const tree = await treeResponse.json();
				assert.ok(tree.children.some((child) => child.uuid === created.uuid),
					`created ${element.type} must appear in the Studio tree`);
				const blockResponse = await call(roles, `/${created.uuid}/block`, "POST");
				assert.equal(blockResponse.status, 200);
				const { token } = await blockResponse.json();
				assert.equal((await call(roles, `/${created.uuid}`, "GET")).status, 200);
				assert.equal((await call(roles, `/${created.uuid}`, "PATCH", { name: `Edited ${element.type}` })).status, 200);
				assert.equal((await call(roles, `/${created.uuid}/block?token=${encodeURIComponent(token)}`, "DELETE")).status, 204);
			}
		}
		assert.equal(portal.visibility.get("developer"), false);
		assert.equal(portal.visibility.get("root"), true);
	} finally {
		for (const id of createdIds) STWIndex.delete(id);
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
		const exactElement = await (await call(`${tabsId}?locale=de&fallback=false`)).json();
		assert.equal(exactElement.name, "");
		assert.equal(exactElement.layout, "");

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
		response = await call(`${tabsId}?locale=it-IT`, "PATCH", { name: "Impostazioni" });
		assert.equal(response.status, 200);
		assert.equal((await response.json()).name, "Impostazioni");
		response = await call(tabsId, "PATCH", { name: "Default locale update" });
		updatedElement = await response.json();
		assert.equal(updatedElement.name, "Default locale update");
		assert.deepEqual(Object.fromEntries(tabs.name), {
			en: "Default locale update",
			fr: "Parametres generaux",
			de: "Einstellungen",
			"it-IT": "Impostazioni"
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
		const leadSession = { ...session, roles: ["developer", "leaddeveloper"] };
		updatedOptions[0].visibility.guest = false;
		assert.equal((await call(`${tabsId}/options`, "PUT", updatedOptions)).status, 403);
		assert.equal((await callAs(leadSession, `${tabsId}/options`, "PUT", updatedOptions)).status, 200);
		updatedOptions = await (await call(`${tabsId}/options`)).json();
		updatedOptions.push({ name: { en: "Second" }, ref: "second" });
		updatedOptions.reverse();
		response = await call(`${tabsId}/options`, "PUT", updatedOptions);
		assert.equal(response.status, 200, await response.clone().text());
		updatedOptions = await response.json();
		assert.equal(updatedOptions[1].visibility.guest, false);
		updatedOptions[1].visibility.guest = true;
		assert.equal((await call(`${tabsId}/options`, "PUT", updatedOptions)).status, 403);
		updatedOptions[1].visibility.root = true;
		assert.equal((await callAs(leadSession, `${tabsId}/options`, "PUT", updatedOptions)).status, 403);
		delete updatedOptions[1].visibility.root;
		updatedOptions[1].visibility["no-such-role"] = true;
		assert.equal((await callAs(leadSession, `${tabsId}/options`, "PUT", updatedOptions)).status, 400);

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
		response = await call("", "POST", {
			parentId: portalId,
			element: { type: "Menus", options: [{ options: [{ visibility: { guest: true } }] }] }
		});
		assert.equal(response.status, 403, "nested option creation cannot bypass visibility permissions");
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

test("tab instances route selections independently, remember them and preserve panels when closing other tabs", async () => {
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
	assert.match(first, /<span class="stwTabLabel">one<\/span>/);
	assert.match(first, /<span class="stwTabLabel">two<\/span>/);
	assert.notEqual(first.match(/<article id="([^"]+)"/)[1], second.match(/<article id="([^"]+)"/)[1]);
	const script = first.match(/<script name="STWTabs"[^>]*>([\s\S]*?)<\/script>/)[1];
	const sent = [];
	let counter = 0;
	const storage = new Map();
	const context = {
		sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
		location: { search: "" },
		document: { createElement: () => ({}) },
		crypto: { randomUUID: () => String(++counter) },
		_newId: (id, prefix) => prefix + id,
		stwWS: { readyState: 1, send: message => sent.push(JSON.parse(message)) }
	};
	runInNewContext(script, context);
	function makeInstance(id) {
		const panel = { hidden: false, replacements: [], replaceChildren(...children) { this.replacements.push(children); }, querySelector: () => ({ id: "initial-" + id }) };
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
			querySelector: selector => selector === "dd" ? panel : [one, two].find(node => node.selected && !node.removed),
			querySelectorAll: () => [one, two].filter(node => !node.removed)
		};
		context.fnSTWTabs({ closest: () => ({ id, querySelector: () => dl }) });
		return { one, two, panel, listener: event => listener({ ...event, currentTarget: dl, stopImmediatePropagation() {} }) };
	}
	const a = makeInstance("tabs-a"), b = makeInstance("tabs-b");
	assert.deepEqual(sent.splice(0).map(message => [message.resource, message.options.placeholder]), [["one", "initial-tabs-a"], ["one", "initial-tabs-b"]]);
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
	const restored = makeInstance("tabs-a");
	assert.equal(restored.two.selected, true);
	assert.equal(restored.one.selected, false);
	assert.deepEqual([sent.at(-1).resource, sent.at(-1).options.placeholder], ["two", "initial-tabs-a"]);
	restored.two.click();
	assert.equal(makeInstance("tabs-a").panel.hidden, true);
	assert.equal(makeInstance("tabs-b").one.selected, true);
});

test("saving a Studio editor closes only that editor and refreshes the tree", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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

test("breadcrumbs include panel controls by default and omit them in none mode", async () => {
	const root = { parent: null, isVisible: () => 1, pathname: () => "" };
	const section = { parent: root, isVisible: () => 1, pathname: () => "/section", localize: () => "Section" };
	const hidden = { parent: section, isVisible: () => 0, pathname: () => "/section/private", localize: () => "Private" };
	const page = { parent: hidden, isVisible: () => 1, pathname: () => "/section/private/page", localize: () => "Page" };
	const session = {
		roles: ["guest"],
		placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { find: (_session, path) => path === "/section/private/page" ? page : path === "/section" ? section : null }
	};
	const request = new Request("http://localhost/section/private/page");
	const render = async options => {
		const content = new STWBreadcrumbs({
			uuid: "breadcrumb-test", subtype: "Breadcrumbs", visibility: { guest: true }, ...options
		});
		const response = await content.serve(request, session);
		assert.equal(response.status, 200);
		const result = await response.json();
		assert.equal(result.error, false);
		return result.body;
	};
	const trail = '/<a href="/section">Section</a>/<span aria-current="page">Page</span>';
	const defaultHtml = await render({});
	assert.match(defaultHtml, /<button type="button" class="fa-light fa-sidebar" aria-label="Toggle left panel" aria-controls="leftPanel" onclick="toggleSidebar\(event\)"><\/button>/);
	assert.match(defaultHtml, /<button type="button" class="fa-light fa-sidebar-flip" aria-label="Toggle right panel" aria-controls="rightPanel" onclick="toggleSidebar\(event\)"><\/button>/);
	assert.ok(defaultHtml.indexOf("leftPanel") < defaultHtml.indexOf(trail));
	assert.ok(defaultHtml.indexOf(trail) < defaultHtml.indexOf("rightPanel"));
	assert.doesNotMatch(defaultHtml, />Private<\/a>/);

	const noneHtml = await render({ layout: { en: `\\s('mode="none" header="Header" footer="Footer"')` } });
	assert.ok(noneHtml.includes(trail));
	assert.match(noneHtml, /<header>Header<\/header>/);
	assert.match(noneHtml, /<footer>Footer<\/footer>/);
	assert.doesNotMatch(noneHtml, /fa-sidebar|toggleSidebar/);

	const recordHtml = await render({
		connector: "json", query: '[{"display":"none"}]',
		layout: { en: `\\s('mode="@@display"')` }
	});
	assert.ok(recordHtml.includes(trail));
	assert.doesNotMatch(recordHtml, /fa-sidebar|toggleSidebar/);

	session.placeholders.set("@@stwlanguage", "it");
	const localizedHtml = await render({ layout: { en: "", it: `\\s('mode="none"')` } });
	assert.doesNotMatch(localizedHtml, /fa-sidebar|toggleSidebar/);
	session.placeholders.set("@@stwlanguage", "en");

	session.placeholders.set("@@display", "show");
	const onceHtml = await render({ layout: { en: `\\s('mode="@@display"')k('display;none')` } });
	assert.match(onceHtml, /class="fa-light fa-sidebar"/);

	const direct = new STWBreadcrumbs({ uuid: "breadcrumb-direct", subtype: "Breadcrumbs", layout: { en: `\\s('mode="none"')` } });
	assert.doesNotMatch(await direct.render(request, session, { fields: [], rows: [] }), /fa-sidebar|toggleSidebar/);
	const single = await direct.render(new Request("http://localhost/section"), session, { fields: [], rows: [] });
	assert.match(single, /\/<span aria-current="page">Section<\/span>/);
	assert.doesNotMatch(single, /<a /);
	const empty = await direct.render(new Request("http://localhost/"), session, { fields: [], rows: [] });
	assert.doesNotMatch(empty, /aria-current|<a /);
});

test("breadcrumbs leave the last visible mounted entry unlinked", async () => {
	const entry = (slug, name, visible = 1) => ({
		node: {
			localize: (_session, field) => field === "slug" ? slug : name,
			pathSegment: () => slug,
			isVisible: () => visible
		},
		target: { isVisible: () => visible }
	});
	const session = {
		placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { resolve: () => ({ trail: [
			entry("support", "Support"),
			entry("private", "Private", 0),
			entry("list", "List")
		] }) }
	};
	const content = new STWBreadcrumbs({ uuid: "breadcrumb-mounted", subtype: "Breadcrumbs" });
	const html = await content.render(new Request("http://localhost/support/private/list"), session, { fields: [], rows: [] });
	assert.match(html, /\/<a href="\/support">Support<\/a>\/<span aria-current="page">List<\/span>/);
	assert.doesNotMatch(html, />Private<\/a>|href="\/support\/private\/list"/);

	const areaSession = {
		placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { resolve: () => ({ trail: [
			{ node: { type: "Area", mainpage: "", localize: (_s, f) => f === "slug" ? "admin" : "Admin", pathSegment: () => "admin", isVisible: () => 1 }, target: { type: "Area", mainpage: "", isVisible: () => 1 } },
			{ node: { type: "Area", mainpage: "p1", localize: (_s, f) => f === "slug" ? "users" : "Users", pathSegment: () => "users", isVisible: () => 1 }, target: { type: "Area", mainpage: "p1", isVisible: () => 1 } },
			entry("user", "User")
		] }) }
	};
	const areaHtml = await content.render(new Request("http://localhost/admin/users/user"), areaSession, { fields: [], rows: [] });
	assert.match(areaHtml, /<span>\/<a href="\/admin\/users">Users<\/a>\/<span aria-current="page">User<\/span><\/span>/);
	assert.doesNotMatch(areaHtml, />Admin</);
});

test("breadcrumb controls toggle only their own portal panels, including in the Studio preview", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const portalPanels = { leftPanel: { style: {} }, rightPanel: { style: {} } };
	const studioPanels = { leftPanel: { style: {} }, rightPanel: { style: {} } };
	const window = {
		addEventListener() {},
		location: { href: "http://localhost/quality" },
		parent: { document: { getElementById: id => studioPanels[id] } }
	};
	const context = {
		window, URL, console,
		sessionStorage: { getItem: () => "x1" }, history: { replaceState() {} },
		document: { addEventListener() {}, getElementById: id => portalPanels[id] }
	};
	runInNewContext(source, context);
	for (const embedded of [false, true]) {
		window.frameElement = embedded ? { id: "stwStudioPreview" } : null;
		const panels = portalPanels;
		for (const id of ["leftPanel", "rightPanel"]) {
			const event = {
				currentTarget: { classList: { contains: name => name === "fa-sidebar-flip" && id === "rightPanel" } },
				target: { className: {} }
			};
			context.toggleSidebar(event);
			assert.equal(panels[id].style.display, "none");
			assert.equal(studioPanels[id].style.display, undefined);
			context.toggleSidebar(event);
			assert.equal(panels[id].style.display, "");
		}
	}
});

test("denied form submissions do not alert or report success", async () => {
	const formSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const listeners = {}, alerts = [], warnings = [];
	let status = 403, navigations = 0;
	const window = {
		addEventListener() {}, alert: message => alerts.push(message),
		location: { href: "http://localhost/stws", assign: () => { navigations++; }, reload: () => { navigations++; } }
	};
	window.self = window.top = window;
	const context = {
		window, document: { addEventListener: (type, listener) => { listeners[type] = listener; } },
		console: { warn: message => warnings.push(message) },
		sessionStorage: { getItem: () => "x1" }, history: { replaceState() {} },
		FormData: class { set() {} has() { return false; } }, URL,
		fetch: async () => ({ status, ok: false, text: async () => "Form failure", json: async () => ({ error: "Role failure" }) })
	};
	runInNewContext(formSource, context);
	const submit = listeners.submit;
	const event = {
		target: { id: "stwFA", querySelector: () => null, closest: (sel) => sel === "dialog" ? null : assert.fail("denied form was closed"), action: "" },
		submitter: { dataset: { stwActionToken: "token" }, value: "stwupdate", closest: () => null },
		preventDefault() {}
	};
	await submit(event);
	assert.deepEqual(alerts, []);
	assert.equal(warnings.length, 1);
	assert.equal(navigations, 0);
	status = 500;
	await submit(event);
	assert.deepEqual(alerts, ["Form failure"]);
	assert.equal(navigations, 0);
});

test("overlapping content resource loads initialize each connected script once", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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

test("shared client requests Studio activation only on entry", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const storage = new Map([["stwStudioReturnUrl", "http://localhost/articoli?item=1"]]);
	const listeners = new Map(), messages = [];
	let socket, smallScreen = false;
	const window = {
		addEventListener: (name, listener) => listeners.set(name, listener),
		matchMedia: () => ({ matches: smallScreen }),
		location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/stws", href: "http://localhost/stws", search: "" }
	};
	window.self = window.top = window;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
		send(message) { messages.push(JSON.parse(message)); }
	}
	const context = {
		window, document: { location: window.location, addEventListener() {}, querySelectorAll: () => [] },
		WebSocket: FakeWebSocket, navigator: { language: "it", languages: ["it"] }, URL,
		sessionStorage: {
			getItem: key => storage.get(key) ?? null,
			setItem: (key, value) => storage.set(key, value),
			removeItem: key => storage.delete(key)
		},
		crypto
	};
	runInNewContext(source, context);
	context._stwLoadStyle = context._stwLoadScript = async () => {};
	listeners.get("load")();
	socket.onopen();
	assert.equal(messages[0].options.activateStudio, true);
	assert.equal(messages[0].options.studioPreviewUrl, "http://localhost/articoli?item=1");
	await socket.onmessage({ data: JSON.stringify({
		method: "AUTH", canStudio: true, studioActivated: true,
		studioPreviewUrl: "http://localhost/articles?item=1"
	}) });
	assert.equal(storage.get("stwStudioReturnUrl"), "http://localhost/articles?item=1");
	assert.equal(storage.get("stwStudioActive"), "true");
	context.stwStartWebsocket();
	socket.onopen();
	assert.equal(messages[1].options.activateStudio, undefined);

	window.location.pathname = "/articles";
	listeners.get("pageshow")();
	assert.equal(storage.has("stwStudioActive"), false);
	window.location.pathname = "/stws";
	smallScreen = true;
	context.stwStartWebsocket();
	socket.onopen();
	assert.equal(messages[2].options.activateStudio, undefined);
});

test("shared client waits for Studio resources before dispatching Studio events", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const calls = [];
	let finishStyle, finishScript, scriptStarted, socket;
	const style = new Promise(resolve => { finishStyle = resolve; });
	const script = new Promise(resolve => { finishScript = resolve; });
	const started = new Promise(resolve => { scriptStarted = resolve; });
	const window = {
		addEventListener() {},
		location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/stws", href: "http://localhost/stws" }
	};
	window.self = window.top = window;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const context = {
		window, document: { addEventListener() {} }, WebSocket: FakeWebSocket,
		sessionStorage: { getItem: () => "x1" }, URL
	};
	runInNewContext(source, context);
	context._stwLoadStyle = url => { calls.push(url); return style; };
	context._stwLoadScript = url => { calls.push(url); scriptStarted(); return script; };
	context.stwStartWebsocket();
	await socket.onmessage({ data: JSON.stringify({ method: "STW_BLOCK", id: "early" }) });
	await socket.onmessage({ data: JSON.stringify({ method: "STW_TREE_CHANGED" }) });
	await socket.onmessage({ data: JSON.stringify({ method: "STW_DELETED", ids: ["early", "child"] }) });
	const auth = socket.onmessage({ data: JSON.stringify({ method: "AUTH", canStudio: true }) });
	const block = socket.onmessage({ data: JSON.stringify({ method: "STW_BLOCK", id: "page" }) });
	assert.deepEqual(calls, ["/stws/style.css"]);
	finishStyle();
	await started;
	assert.deepEqual(calls, ["/stws/style.css", "/stws/script.js"]);
	context._stwStudioBlockChanged = data => calls.push(data.id);
	context._stwStudioElementsDeleted = ids => calls.push(`deleted:${ids.join(",")}`);
	context._stwStudioTreeChanged = () => calls.push("tree-changed");
	finishScript();
	await Promise.all([auth, block]);
	await socket.onmessage({ data: JSON.stringify({ method: "STW_DELETED", ids: ["later"] }) });
	await socket.onmessage({ data: JSON.stringify({ method: "STW_TREE_CHANGED" }) });
	assert.deepEqual(calls, ["/stws/style.css", "/stws/script.js", "deleted:early,child", "page", "deleted:later", "tree-changed"]);
});

test("shared client buffers early Studio tree changes", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const calls = [];
	let socket;
	const window = {
		addEventListener() {},
		location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/stws", href: "http://localhost/stws" }
	};
	window.self = window.top = window;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const context = { window, document: { addEventListener() {} }, WebSocket: FakeWebSocket, sessionStorage: { getItem: () => "x1" }, URL };
	runInNewContext(source, context);
	context._stwLoadStyle = async () => {};
	context._stwLoadScript = async () => {};
	context._stwStudioTreeChanged = () => calls.push("refresh");
	context.stwStartWebsocket();
	delete context._stwStudioTreeChanged;
	await socket.onmessage({ data: JSON.stringify({ method: "STW_TREE_CHANGED" }) });
	context._stwStudioTreeChanged = () => calls.push("refresh");
	await socket.onmessage({ data: JSON.stringify({ method: "AUTH", canStudio: true }) });
	assert.deepEqual(calls, ["refresh"]);
});

test("content rendering errors replace their content, while editor errors remain in their dialogs", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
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
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const dialogs = [];
	const released = [], alerts = [], releaseErrors = [];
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
		console: { warn() {}, error() {} },
		_stwReleaseBlock: async token => {
			released.push(token);
			if (token === "hidden") throw new Error("Release denied");
		},
		_stwStudioReportError: error => releaseErrors.push(error.message),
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
	await socket.onmessage({ data: JSON.stringify({ method: "DELETE", id: "editor", studioBlockToken: "hidden", visibilitySuppressed: true }) });
	assert.deepEqual(released, ["failed", "hidden"]);
	assert.deepEqual(releaseErrors, ["Release denied"]);
	assert.deepEqual(alerts, ["Could not open the Studio editor."]);
	assert.equal(dialogs.length, 2);
});

test("stwMessage uses stwCommon Message modal over WebSocket and falls back to alert", async () => {
	const source = await readFile("./stwScripts/stwClient.js", "utf8");
	const sent = [], alerts = [];
	let socket;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		readyState = 1;
		constructor() { socket = this; }
		send(payload) { sent.push(JSON.parse(payload)); }
	}
	const document = {
		body: { querySelectorAll: () => [], insertAdjacentHTML() {} },
		location: { pathname: "/home" },
		addEventListener() {},
		querySelectorAll: () => [],
		querySelector: () => null,
		getElementById: () => null
	};
	const window = {
		addEventListener() {},
		alert: message => alerts.push(message),
		location: { protocol: "http:", host: "localhost", search: "" }
	};
	window.self = window.top = window;
	const context = {
		window, document, WebSocket: FakeWebSocket, URLSearchParams,
		sessionStorage: { getItem: () => "xMsg1" },
		console: { warn() {}, error() {} },
		MutationObserver: class { observe() {} }
	};
	runInNewContext(source, context);

	// Offline / before socket connects: falls back to window.alert
	assert.equal(context.stwMessage("Offline error", "error"), false);
	assert.deepEqual(alerts, ["Offline error"]);
	assert.equal(sent.length, 0);

	// Connected socket: dispatches PATCH to stwCommon Message widget
	context.stwStartWebsocket();
	assert.equal(context.stwMessage("Webbase saved.", "success"), true);
	assert.deepEqual(sent[0], {
		method: "PATCH",
		resource: "c8HsLk3VqP0aWm2NyR6DfZ0",
		options: { placeholder: "" },
		search: "?severity=success&message=Webbase+saved."
	});
	assert.equal(alerts.length, 1);

	// Successful PUT clears pending fallback
	await socket.onmessage({ data: JSON.stringify({ method: "PUT", id: "c8HsLk3VqP0aWm2NyR6DfZ0", section: "message", body: "<article></article>" }) });
	assert.equal(alerts.length, 1);

	// DELETE response for Message widget falls back to window.alert
	assert.equal(context.stwMessage("Missing widget notice", "warning"), true);
	await socket.onmessage({ data: JSON.stringify({ method: "DELETE", id: "c8HsLk3VqP0aWm2NyR6DfZ0" }) });
	assert.deepEqual(alerts, ["Offline error", "Missing widget notice"]);

	// Server-side stwCommon Message widget renders for all standard roles and escapes quotes/HTML/newlines
	const portal = STWPortal.instance;
	await portal.readyWebbaselets();
	const widget = portal.find(new STWSession("msg-lookup", {}, portal), "c8HsLk3VqP0aWm2NyR6DfZ0");
	assert.ok(widget);
	for (const role of ["guest", "user", "administrator", "developer", "leaddeveloper", "seo", "root"]) {
		const session = new STWSession(`msg-${role}`, {}, portal);
		session.roles = [role];
		assert.ok(widget.isVisible(session) & 1, `Message widget should be visible to ${role}`);
	}
	const renderSession = new STWSession("msg-render", {}, portal);
	renderSession.roles = ["leaddeveloper"];
	const unsafe = 'Bad "quote" & <script>alert(1)</script>\nLine 2';
	const req = new Request(`http://localhost/stwc/widgets/message?severity=error&message=${encodeURIComponent(unsafe)}`);
	renderSession.setPlaceholders(req);
	const res = await widget.serve(req, renderSession);
	assert.equal(res.status, 200);
	const payload = await res.json();
	assert.equal(payload.section, "message");
	assert.match(payload.body, /fa-circle-xmark/);
	assert.match(payload.body, /Bad "quote" &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;\nLine 2/);
	assert.doesNotMatch(payload.body, /<script>alert\(1\)<\/script>/);
});

test("Studio broadcasts lock transitions only to authorized connections", async () => {
	const portal = new STWPortal({ uuid: "broadcast-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "broadcast-area", visibility: { developer: true } });
	const page = new STWPage({ uuid: "broadcast-page" });
	area.parent = portal;
	page.parent = area;
	portal.children.push(area);
	area.children.push(page);
	STWIndex.set(page.uuid, page);
	const alice = { sessionId: "alice-session", user: "alice", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const otherAlice = { ...alice, sessionId: "other-alice-session" };
	const bob = { sessionId: "bob-session", user: "bob", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const guest = { sessionId: "guest-session", user: "guest", roles: ["guest"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const aliceMessages = [], otherAliceMessages = [], bobMessages = [], guestMessages = [];
	const connect = (session, messages) => registerStudioConnection({
		readyState: 1,
		send: (message, callback) => { messages.push(JSON.parse(message)); callback(); }
	}, session);
	const disconnect = [connect(alice, aliceMessages), connect(otherAlice, otherAliceMessages), connect(bob, bobMessages), connect(guest, guestMessages)];
	const call = (path, method, session = alice) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, { method }), session);
	try {
		const first = await (await call(`${page.uuid}/block`, "POST")).json();
		assert.equal((await call(`${page.uuid}/block`, "POST")).status, 409);
		assert.deepEqual(aliceMessages, [{ method: "STW_BLOCK", id: page.uuid, blocked: true, own: true }]);
		assert.deepEqual(otherAliceMessages, [{ method: "STW_BLOCK", id: page.uuid, blocked: true, own: false }]);
		assert.deepEqual(bobMessages, [{ method: "STW_BLOCK", id: page.uuid, blocked: true, own: false }]);
		assert.deepEqual(guestMessages, []);
		assert.equal((await (await call(page.uuid, "GET")).json()).blockOwned, true);
		assert.equal((await (await call(page.uuid, "GET")).json()).locked, false);
		assert.equal((await (await call(page.uuid, "GET", otherAlice)).json()).blockOwned, false);
		assert.equal((await (await call(page.uuid, "GET", otherAlice)).json()).locked, true);
		assert.equal((await (await call("", "GET")).json()).children[0].children[0].blockOwned, true);
		assert.equal((await (await call("", "GET", otherAlice)).json()).children[0].children[0].blockOwned, false);
		const readonly = await (await call(`${page.uuid}/block`, "POST", otherAlice)).json();
		assert.equal(readonly.blocked, "alice");
		assert.equal(readonly.readonly, true);
		assert.ok(readonly.token);
		assert.equal((await call(`${page.uuid}/block?token=${first.token}`, "DELETE", otherAlice)).status, 404);
		assert.equal((await handleWbolApi(new Request(`http://localhost/wbol/${page.uuid}`, {
			method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}"
		}), otherAlice)).status, 409);
		await call(`${page.uuid}/block?token=${readonly.token}`, "DELETE", otherAlice);
		assert.equal(bobMessages.length, 1);
		await call(`${page.uuid}/block?token=${first.token}`, "DELETE");
		assert.deepEqual(bobMessages[1], { method: "STW_BLOCK", id: page.uuid, blocked: false, own: false });
		assert.deepEqual(aliceMessages[1], { method: "STW_BLOCK", id: page.uuid, blocked: false, own: false });
		await call(`${page.uuid}/block`, "POST");
		releaseSessionBlocks(alice);
		assert.equal(page.blocked, "");
		assert.deepEqual(otherAliceMessages.at(-1), { method: "STW_BLOCK", id: page.uuid, blocked: false, own: false });
	} finally {
		releaseSessionBlocks(alice);
		releaseSessionBlocks(otherAlice);
		disconnect.forEach(remove => remove());
		STWIndex.delete(page.uuid);
	}
});

test("Studio broadcasts deleted elements only to authorized sessions", async () => {
	const portal = new STWPortal({ uuid: "delete-event-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "delete-event-area", visibility: { developer: true, seo: true } });
	const page = new STWPage({ uuid: "delete-event-page" });
	const child = new STWContent({ uuid: "delete-event-child", subtype: "Text", visibility: { developer: true, seo: false } });
	area.parent = portal;
	page.parent = area;
	child.parent = page;
	portal.children.push(area);
	area.children.push(page);
	page.children.push(child);
	STWIndex.set(page.uuid, page);
	STWIndex.set(child.uuid, child);
	const alice = { sessionId: "delete-alice", user: "alice", roles: ["developer"], portal };
	const bob = { sessionId: "delete-bob", user: "bob", roles: ["developer"], portal };
	const seo = { sessionId: "delete-seo", user: "seo", roles: ["seo"], portal };
	const guest = { sessionId: "delete-guest", user: "guest", roles: ["guest"], portal };
	const messages = [[], [], [], []];
	const disconnect = [alice, bob, seo, guest].map((session, index) => registerStudioConnection({
		readyState: 1,
		send: (message, callback) => { messages[index].push(JSON.parse(message)); callback(); }
	}, session));
	const call = (session, id, method) => handleWbolApi(new Request(`http://localhost/wbol/${id}`, { method }), session);
	try {
		assert.ok((await (await call(alice, `${child.uuid}/block`, "POST")).json()).token);
		messages.forEach(items => { items.length = 0; });
		assert.equal((await call(bob, page.uuid, "DELETE")).status, 409);
		assert.ok(messages.every(items => items.length === 0));
		assert.equal((await call(alice, page.uuid, "DELETE")).status, 204);
		assert.deepEqual(messages[0], [{ method: "STW_DELETED", ids: [page.uuid, child.uuid] }]);
		assert.deepEqual(messages[1], [{ method: "STW_DELETED", ids: [page.uuid, child.uuid] }]);
		assert.deepEqual(messages[2], [{ method: "STW_DELETED", ids: [page.uuid] }]);
		assert.deepEqual(messages[3], []);
		assert.equal(STWIndex.has(page.uuid), false);
		assert.equal(STWIndex.has(child.uuid), false);
		assert.equal(area.children.length, 0);
	} finally {
		releaseSessionBlocks(alice);
		disconnect.forEach(remove => remove());
		STWIndex.delete(page.uuid);
		STWIndex.delete(child.uuid);
	}
});

test("Studio WBOL transfers enforce roles, preserve languages and reject UUID conflicts", async () => {
	const ids = { portal: newId("w"), area: newId("a"), page: newId("P"), content: newId("c"), menu: newId("c") };
	const source = `<webbase uuid="${ids.portal}" langs="en it"><name><text xml:lang="en" slug="portal">Portal</text></name>
<children><area uuid="${ids.area}" origin="${ids.portal}"><name><text xml:lang="en" slug="area">Area</text></name>
<visibility><role id="developer" visibility="true"/></visibility><children>
<page uuid="${ids.page}" origin="${ids.area}"><name><text xml:lang="en" slug="page">Page</text></name><children>
<content uuid="${ids.content}" origin="${ids.area}" type="text"><name><text xml:lang="en" slug="content">${ids.content}</text><text xml:lang="it" slug="contenuto">Contenuto</text></name>
<metadata><text xml:lang="en">{"description":"Preserved metadata"}</text></metadata>
<layout><text xml:lang="en">${ids.content}</text><text xml:lang="it">Italiano</text></layout></content>
<content uuid="${ids.menu}" origin="${ids.area}" type="menus"><name><text xml:lang="en" slug="menu">Menu</text></name>
<options><option ref="${ids.page}"/><option ref="/outside"/></options></content>
</children></page></children></area></children></webbase>`;
	const portal = new STWPortal(WBOL(source));
	const session = new STWSession("transfer", {}, portal);
	session.user = "alice";
	session.roles = ["user", "developer", "leaddeveloper"];
	const call = (path, method = "GET", body) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
	}), session);
	try {
		session.roles = ["developer"];
		assert.equal((await call(`${ids.area}/export`)).status, 403);
		assert.equal((await call(`${ids.portal}/import`, "POST", { wbol: source })).status, 403);
		session.roles = ["developer", "leaddeveloper"];
		const exported = await (await call(`${ids.area}/export`)).json();
		const contentExport = await (await call(`${ids.content}/export`)).json();
		const area = WBOL(exported.wbol);
		assert.equal(area.uuid, ids.area);
		assert.equal(area.children[0].children[0].layout.it, "Italiano");
		assert.equal((await call(`${ids.portal}/import`, "POST", { wbol: exported.wbol })).status, 409);
		assert.equal((await handleWbolApi(new Request(`http://localhost/wbol/${ids.portal}/import`, {
			method: "POST", headers: { "Content-Type": "application/json", Origin: "http://other.example" },
			body: JSON.stringify({ wbol: exported.wbol })
		}), session)).status, 403);
		const importedIds = Object.fromEntries(["area", "page", "content", "menu"].map(key => [key, newId(ids[key][0].toLowerCase())]));
		let importedXml = exported.wbol;
		for (const key of Object.keys(importedIds)) importedXml = importedXml.replaceAll(ids[key], importedIds[key]);
		const imports = await Promise.all([
			call(`${ids.portal}/import`, "POST", { wbol: importedXml }),
			call(`${ids.portal}/import`, "POST", { wbol: importedXml })
		]);
		assert.deepEqual(imports.map(response => response.status).sort(), [201, 409]);
		const importedArea = await imports.find(response => response.status === 201).json();
		assert.deepEqual(importedArea.ids, [importedIds.area]);
		assert.ok(importedArea.slugConflicts.some(item => item.slug === "area" && item.language === "en"));
		assert.equal((await call(`${ids.portal}/import`, "POST", {
			wbol: importedXml.replace("<children>", "<children/><children>")
		})).status, 400);
		assert.equal((await call(`${ids.portal}/import`, "POST", { wbol: source })).status, 400);
		const copiedResponse = await call(`${ids.area}/copy`, "POST", { parentId: ids.portal });
		assert.equal(copiedResponse.status, 201, await copiedResponse.clone().text());
		const copyResult = await copiedResponse.json();
		assert.ok(copyResult.slugConflicts.some(item => item.slug === "area"));
		const copied = STWIndex.get(copyResult.ids[0]);
		assert.notEqual(copied.uuid, ids.area);
		const copiedContent = copied.children[0].children[0];
		const copiedMenu = copied.children[0].children[1];
		assert.notEqual(copiedContent.uuid, ids.content);
		assert.equal(copiedContent.name.get("en"), ids.content);
		assert.equal(copiedContent.layout.get("en"), copiedContent.uuid);
		assert.equal(copiedContent.layout.get("it"), "Italiano");
		assert.equal(copiedMenu.options[0].ref, copied.children[0].uuid);
		assert.equal(copiedMenu.options[1].ref, "/outside");
		const copiedPage = copied.children[0];
		assert.match(copiedPage.uuid, /^p[0-9a-zA-Z]{22}$/);
		assert.equal((await call(`${ids.area}/copy`, "POST", { parentId: copiedPage.uuid })).status, 400);
		const copiedContentResponse = await call(`${ids.content}/copy`, "POST", { parentId: copiedPage.uuid });
		assert.equal(copiedContentResponse.status, 201, await copiedContentResponse.clone().text());
		const copiedContentResult = await copiedContentResponse.json();
		assert.ok(copiedContentResult.slugConflicts.some(item => item.slug === "content"));
		assert.equal(STWIndex.get(copiedContentResult.ids[0]).layout.get("en"), copiedContentResult.ids[0]);
		const savedXml = portal.export();
		assert.match(savedXml, /Preserved metadata/);
		const saved = WBOL(savedXml);
		assert.ok(saved.children.some(child => child.uuid === copied.uuid));
		assert.equal((await call(`${ids.page}/import`, "POST", { wbol: exported.wbol })).status, 409);
		assert.equal((await call(ids.area, "DELETE")).status, 204);
		assert.equal((await call(`${copiedPage.uuid}/import`, "POST", { wbol: exported.wbol })).status, 400);
		const imported = await call(`${copiedPage.uuid}/import`, "POST", { wbol: contentExport.wbol });
		assert.equal(imported.status, 201, await imported.clone().text());
		assert.deepEqual((await imported.json()).ids, [ids.content]);
		const importedContent = WBOL(portal.export()).children.find(child => child.uuid === copied.uuid)
			.children[0].children.find(child => child.uuid === ids.content);
		assert.equal(importedContent.origin, copied.uuid);
		assert.equal(importedContent.layout.it, "Italiano");
		const portalExport = await (await call(`${ids.portal}/export`)).json();
		assert.equal(WBOL(portalExport.wbol).type, "Portal");
	} finally {
		const remove = node => { node.children.forEach(remove); STWIndex.delete(node.uuid); };
		remove(portal);
	}
});

test("linked webbaselet loader resolves local overrides and preserves references", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-linked-"));
	const main = join(directory, "webbase.wbol");
	const linked = join(directory, "local.wbol");
	const source = `<webbase uuid="w-link" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<webbaselet uuid="a-link" src="https://example.invalid/module.wbol"/>
</children></webbase>`;
	const module = `<webbaselet uuid="a-link" langs="en" version="1.0"><name><text xml:lang="en" slug="module">Module</text></name></webbaselet>`;
	await writeFile(main, source);
	await writeFile(linked, module);
	const definition = WBOL(source);
	const portal = new STWPortal(definition);
	const previousWebbase = process.env.WEBBASE;
	const previousUrl = process.env.PORTAL_URL;
	process.env.WEBBASE = main;
	delete process.env.PORTAL_URL;
	try {
		initializeWebbaseSave(portal, main, source);
		await loadLinkedWebbaselets(portal, definition, main);
		assert.equal(portal.children[0].uuid, "a-link");
		assert.match(portal.export(), /<webbaselet uuid="a-link" src="https:\/\/example\.invalid\/module\.wbol"\/>/);
		portal.children[0].name.set("en", "Edited");
		saveWebbase(portal);
		assert.equal(WBOL(await readFile(linked, "utf8")).name.en, "Edited");
		assert.match(await readFile(main, "utf8"), /<webbaselet uuid="a-link" src="https:\/\/example\.invalid\/module\.wbol"\/>/);
		portal.children[0].name.set("en", "Edited again");
		await writeFile(linked, module);
		assert.throws(() => saveWebbase(portal), /file changed/);
	} finally {
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		STWIndex.delete("w-link");
		STWIndex.delete("a-link");
		await rm(directory, { recursive: true, force: true });
	}
});

test("project webbaselets save to their source files when not deployed", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-webbaselet-save-"));
	const main = join(directory, "webbase.wbol");
	const studioPath = join(directory, "studio.wbol");
	const source = `<webbase uuid="w-wblsave" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name></webbase>`;
	const module = `<webbaselet uuid="a-wblsave" langs="en" version="1.0"><name><text xml:lang="en" slug="studio">Studio</text></name></webbaselet>`;
	await writeFile(main, source);
	await writeFile(studioPath, module);
	const previous = { WEBBASE: process.env.WEBBASE, PORTAL_URL: process.env.PORTAL_URL, DEPLOYED: process.env.DEPLOYED };
	process.env.WEBBASE = main;
	delete process.env.PORTAL_URL;
	process.env.DEPLOYED = "false";
	const portal = new STWPortal(WBOL(source));
	try {
		initializeWebbaseSave(portal, main, source);
		// Register the webbaselet the way STWPortal.addWebbaselet does.
		const definition = WBOL(module);
		const area = new STWArea(definition);
		area.parent = portal;
		registerWebbaselet(area, "studio");
		portal.children.push(area);
		registerWBOLExportSource(portal, area, definition, undefined, true, studioPath);
		initializeWebbaseletSave(portal, area, "studio", studioPath, module);

		area.name.set("en", "Edited studio");
		assert.deepEqual(changedWebbaselets(portal), ["studio"]);
		process.env.DEPLOYED = "true";
		assert.throws(() => saveWebbase(portal), /unsaved changes: studio/);
		process.env.DEPLOYED = "false";
		saveWebbase(portal);
		assert.equal(WBOL(await readFile(studioPath, "utf8")).name.en, "Edited studio");
		assert.doesNotMatch(await readFile(main, "utf8"), /a-wblsave/);
		assert.deepEqual(changedWebbaselets(portal), []);

		area.name.set("en", "Edited twice");
		saveWebbase(portal);
		assert.equal(WBOL(await readFile(studioPath, "utf8")).name.en, "Edited twice");

		area.name.set("en", "Edited again");
		await writeFile(studioPath, module);
		assert.throws(() => saveWebbase(portal), /changed on disk/);
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		STWIndex.delete("w-wblsave");
		STWIndex.delete("a-wblsave");
		await rm(directory, { recursive: true, force: true });
	}
});

test("linked webbaselets preserve unavailable links, reject nested links, and save edited HTTPS sources locally", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-linked-remote-"));
	const main = join(directory, "webbase.wbol");
	const source = `<webbase uuid="w-link-remote" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<webbaselet uuid="a-missing" src="https://example.invalid/missing.wbol"/><webbaselet uuid="a-remote" src="https://example.invalid/module.wbol"/>
</children></webbase>`;
	const module = `<webbaselet uuid="a-remote" langs="en" version="1.0"><name><text xml:lang="en" slug="module">Remote</text></name></webbaselet>`;
	await writeFile(main, source);
	const previousWebbase = process.env.WEBBASE, previousUrl = process.env.PORTAL_URL;
	const previousFetch = globalThis.fetch, previousError = console.error;
	const fetched = [], errors = [];
	process.env.WEBBASE = main;
	delete process.env.PORTAL_URL;
	globalThis.fetch = async url => {
		url = String(url);
		fetched.push(url);
		return url.endsWith("missing.wbol")
			? { ok: false, status: 404, body: { cancel: async () => {} } }
			: { ok: true, url, headers: new Headers(), text: async () => module };
	};
	console.error = (...args) => errors.push(args.join(" "));
	const definition = WBOL(source);
	const portal = new STWPortal(definition);
	try {
		initializeWebbaseSave(portal, main, source);
		await loadLinkedWebbaselets(portal, definition, main);
		assert.equal(errors.length, 1);
		assert.deepEqual(fetched, ["https://example.invalid/missing.wbol", "https://example.invalid/module.wbol"]);
		assert.equal(portal.children[0].uuid, "a-remote");
		portal.children[0].name.set("en", "Edited remote");
		saveWebbase(portal);
		assert.equal(WBOL(await readFile(join(directory, "a-remote.wbol"), "utf8")).name.en, "Edited remote");
		assert.match(await readFile(main, "utf8"), /uuid="a-missing" src="https:\/\/example\.invalid\/missing\.wbol"/);
		for (const id of ["w-link-remote", "a-remote"]) STWIndex.delete(id);
		const reloadedDefinition = WBOL(await readFile(main, "utf8"));
		const reloaded = new STWPortal(reloadedDefinition);
		fetched.length = 0;
		await loadLinkedWebbaselets(reloaded, reloadedDefinition, main);
		assert.deepEqual(fetched, ["https://example.invalid/missing.wbol"]);
		assert.equal(reloaded.children[0].name.get("en"), "Edited remote");
	} finally {
		globalThis.fetch = previousFetch;
		console.error = previousError;
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		for (const id of ["w-link-remote", "a-remote"]) STWIndex.delete(id);
		await rm(directory, { recursive: true, force: true });
	}
});

test("linked loader skips malformed sources and refuses HTTPS downgrade redirects", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-linked-errors-"));
	const main = join(directory, "webbase.wbol");
	const source = `<webbase uuid="w-link-errors" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<webbaselet uuid="a-invalid" src="invalid.wbol"/><webbaselet uuid="a-redirect" src="https://example.invalid/redirect"/>
</children></webbase>`;
	await writeFile(main, source);
	await writeFile(join(directory, "invalid.wbol"), `<webbaselet uuid="a-invalid" langs="en" version="1.0"/>`);
	const previousFetch = globalThis.fetch, previousError = console.error, fetched = [], errors = [];
	globalThis.fetch = async url => {
		fetched.push(String(url));
		return { status: 302, headers: new Headers({ location: "http://example.invalid/insecure" }) };
	};
	console.error = (...args) => errors.push(args.join(" "));
	const definition = WBOL(source), portal = new STWPortal(definition);
	try {
		await loadLinkedWebbaselets(portal, definition, main);
		assert.equal(portal.children.length, 0);
		assert.deepEqual(fetched, ["https://example.invalid/redirect"]);
		assert.equal(errors.length, 2);
		assert.match(portal.export(), /uuid="a-invalid" src="invalid.wbol"/);
		assert.match(portal.export(), /uuid="a-redirect" src="https:\/\/example\.invalid\/redirect"/);
	} finally {
		globalThis.fetch = previousFetch;
		console.error = previousError;
		STWIndex.delete("w-link-errors");
		await rm(directory, { recursive: true, force: true });
	}
});

test("linked webbaselet development requires persistent independent approval", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-linked-approval-"));
	const main = join(directory, "webbase.wbol");
	const source = `<webbase uuid="w-approval" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<webbaselet uuid="a-approval" src="https://example.invalid/outer.wbol"/>
<webbaselet uuid="a-second" src="https://example.invalid/second.wbol"/>
</children></webbase>`;
	const outer = `<webbaselet uuid="a-approval" langs="en" version="1.0"><name><text xml:lang="en" slug="outer">Outer</text></name>
<visibility><role id="developer" visibility="true"/></visibility><children>
<page uuid="p-approval"><name><text xml:lang="en" slug="page">Page</text></name></page>
<page uuid="p-hidden"><name><text xml:lang="en" slug="hidden">Hidden</text></name><visibility><role id="developer" visibility="false"/></visibility></page>
</children></webbaselet>`;
	const second = `<webbaselet uuid="a-second" langs="en" version="1.0"><name><text xml:lang="en" slug="second">Second</text></name><visibility><role id="developer" visibility="true"/></visibility></webbaselet>`;
	await writeFile(main, source);
	await writeFile(join(directory, "outer.wbol"), outer);
	await writeFile(join(directory, "second.wbol"), second);
	const previousWebbase = process.env.WEBBASE, previousUrl = process.env.PORTAL_URL, previousFetch = globalThis.fetch;
	process.env.WEBBASE = main;
	delete process.env.PORTAL_URL;
	globalThis.fetch = async url => ({
		ok: true, url: String(url), headers: new Headers(), text: async () => String(url).endsWith("second.wbol") ? second : outer
	});
	let portal = new STWPortal(WBOL(source));
	const developer = new STWSession("approval-developer", {}, portal);
	developer.user = "developer";
	developer.roles = ["developer"];
	const lead = new STWSession("approval-lead", {}, portal);
	lead.user = "lead";
	lead.roles = ["developer", "leaddeveloper"];
	const call = (session, path, method = "GET", body) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {})
	}), session);
	const ids = ["w-approval", "a-approval", "p-approval", "p-hidden", "a-second"];
	try {
		await loadLinkedWebbaselets(portal, WBOL(source), main);
		const tree = await (await call(developer, "")).json();
		assert.equal(tree.children[0].readonly, true);
		assert.deepEqual(tree.children[0].children.map(child => child.uuid), ["p-approval"]);
		assert.equal((await call(developer, "a-approval/approve-development", "POST")).status, 403);
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/a-approval/approve-development", {
			method: "POST", headers: { "Content-Type": "application/json", Origin: "http://other.example" }
		}), lead)).status, 403);
		assert.equal((await call(developer, "p-approval", "PATCH", { name: "Changed" })).status, 403);
		assert.equal((await call(developer, "", "POST", { parentId: "a-approval", element: { type: "Page" } })).status, 403);
		assert.equal((await call(lead, "p-approval/visibility", "PUT", { developer: true })).status, 403);
		const block = await (await call(developer, "p-approval/block", "POST")).json();
		assert.equal(block.readonly, true);
		assert.equal((await call(developer, `p-approval/block?token=${block.token}`, "DELETE")).status, 204);
		assert.equal((await call(lead, "a-approval/approve-development", "POST")).status, 204);
		assert.equal((await call(developer, "p-approval", "PATCH", { name: "Changed" })).status, 200);
		assert.equal((await call(developer, "a-second", "PATCH", { name: "Denied" })).status, 403);
		assert.equal((await readFile(join(directory, "outer.wbol"), "utf8")), outer);
		for (const id of ids) STWIndex.delete(id);
		portal = new STWPortal(WBOL(source));
		await loadLinkedWebbaselets(portal, WBOL(source), main);
		assert.equal(isProtectedWebbaselet(STWIndex.get("p-approval")), false);
		assert.equal(isProtectedWebbaselet(STWIndex.get("a-second")), true);
		lead.portal = portal;
		assert.equal((await call(lead, "a-second/approve-development", "POST")).status, 204);
		assert.equal(isProtectedWebbaselet(STWIndex.get("a-second")), false);
		const approvalsPath = `${main}.forks.json`;
		const savedApprovals = await readFile(approvalsPath, "utf8");
		await writeFile(approvalsPath, "{}");
		assert.equal((await call(lead, "a-approval/approve-development", "POST")).status, 409);
		assert.equal(await readFile(approvalsPath, "utf8"), "{}");
		await writeFile(approvalsPath, savedApprovals);
		await rm(join(directory, "outer.wbol"));
		for (const id of ids) STWIndex.delete(id);
		const changedSource = source.replace("outer.wbol", "other.wbol");
		portal = new STWPortal(WBOL(changedSource));
		await loadLinkedWebbaselets(portal, WBOL(changedSource), main);
		assert.equal(isProtectedWebbaselet(STWIndex.get("a-approval")), true);
	} finally {
		globalThis.fetch = previousFetch;
		releaseSessionBlocks(developer);
		releaseSessionBlocks(lead);
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		for (const id of ids) STWIndex.delete(id);
		await rm(directory, { recursive: true, force: true });
	}
});

test("linked webbaselets are rejected when nested inside areas or project webbaselets", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-linked-project-"));
	const main = join(directory, "webbase.wbol"), projectPath = join(directory, "project.wbol");
	const source = `<webbase uuid="w-link-project" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<area uuid="a-nested-host"><name><text xml:lang="en" slug="host">Host</text></name><children><webbaselet uuid="a-nested-area" src="https://example.invalid/nested-area.wbol"/></children></area>
</children></webbase>`;
	const projectSource = `<webbaselet uuid="a-project" langs="en" version="1.0"><name><text xml:lang="en" slug="project">Project</text></name>
<children><webbaselet uuid="a-project-child" src="https://example.invalid/child.wbol"/></children></webbaselet>`;
	await writeFile(main, source);
	await writeFile(projectPath, projectSource);
	const previousWebbase = process.env.WEBBASE, previousUrl = process.env.PORTAL_URL, previousDeployed = process.env.DEPLOYED, previousError = console.error;
	const errors = [];
	process.env.WEBBASE = main;
	process.env.DEPLOYED = "true";
	delete process.env.PORTAL_URL;
	console.error = (...args) => errors.push(args.join(" "));
	const definition = WBOL(source), portal = new STWPortal(definition);
	const projectDefinition = WBOL(projectSource), project = new STWArea(projectDefinition);
	project.parent = portal;
	portal.children.push(project);
	STWIndex.set(project.uuid, project);
	registerWebbaselet(project, "common");
	registerWBOLExportSource(portal, project, projectDefinition, undefined, true, projectPath);
	try {
		initializeWebbaseSave(portal, main, source);
		await loadLinkedWebbaselets(portal, definition, main, getWBOLExportSources(portal).external);
		assert.equal(portal.children[0].children.length, 0);
		assert.equal(project.children.length, 0);
		assert.equal(errors.length, 1);
		assert.match(errors[0], /portal root/i);
	} finally {
		console.error = previousError;
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		if (previousDeployed === undefined) delete process.env.DEPLOYED;
		else process.env.DEPLOYED = previousDeployed;
		for (const id of ["w-link-project", "a-nested-host", "a-project"]) STWIndex.delete(id);
		await rm(directory, { recursive: true, force: true });
	}
});

test("linked webbaselets enforce root-only placement and support root reordering and unlinking", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-linked-moves-"));
	const main = join(directory, "webbase.wbol");
	const source = `<webbase uuid="w-link-moves" langs="en"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<area uuid="a-destination"><name><text xml:lang="en" slug="destination">Destination</text></name><visibility><role id="developer" visibility="true"/></visibility></area>
<webbaselet uuid="a-link-moves" src="https://example.invalid/module.wbol"/></children></webbase>`;
	const module = `<webbaselet uuid="a-link-moves" langs="en" version="1.0"><name><text xml:lang="en" slug="module">Module</text></name>
<visibility><role id="developer" visibility="true"/></visibility><children><content uuid="c-link-moves" type="text"><name><text xml:lang="en" slug="content">Content</text></name></content></children></webbaselet>`;
	await writeFile(main, source);
	const previousWebbase = process.env.WEBBASE, previousUrl = process.env.PORTAL_URL, previousFetch = globalThis.fetch;
	process.env.WEBBASE = main;
	delete process.env.PORTAL_URL;
	globalThis.fetch = async url => ({ ok: true, url: String(url), headers: new Headers(), text: async () => module });
	const definition = WBOL(source), portal = new STWPortal(definition);
	const session = new STWSession("linked-moves", {}, portal);
	session.roles = ["developer", "leaddeveloper"];
	const call = (path, method, body) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {})
	}), session);
	try {
		initializeWebbaseSave(portal, main, source);
		await loadLinkedWebbaselets(portal, definition, main);
		approveLinkedWebbaselet(portal, linkedRoot(STWIndex.get("a-link-moves")));
		assert.equal((await call("c-link-moves/move", "POST", { parentId: "a-destination" })).status, 409);
		assert.equal((await call("c-link-moves", "PATCH", { parentId: "a-destination" })).status, 409);
		assert.equal((await call("a-link-moves/move", "POST", { parentId: "a-destination" })).status, 409);
		assert.equal((await call("a-link-moves", "PATCH", { parentId: "a-destination" })).status, 409);
		assert.equal((await call("a-link-moves/move", "POST", { parentId: "w-link-moves", position: 0 })).status, 200);
		assert.equal(portal.children[0].uuid, "a-link-moves");
		saveWebbase(portal);
		assert.match(await readFile(main, "utf8"), /<webbaselet uuid="a-link-moves" src="https:\/\/example\.invalid\/module\.wbol"/);
		assert.equal((await call("a-link-moves", "DELETE")).status, 204);
		assert.equal(linkedEntries(portal).length, 0);
		saveWebbase(portal);
		assert.doesNotMatch(await readFile(main, "utf8"), /a-link-moves/);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		for (const id of ["w-link-moves", "a-destination", "a-link-moves", "c-link-moves"]) STWIndex.delete(id);
		await rm(directory, { recursive: true, force: true });
	}
});

test("leaddevelopers can link HTTPS webbaselets at portal root via POST /wbol/:portalUuid/link", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-live-link-"));
	const main = join(directory, "webbase.wbol");
	const source = `<webbase uuid="wLiveLinkPortal00001" langs="en it" mainpage="pLiveLinkHome0000001"><name><text xml:lang="en" slug="portal">Portal</text></name><children>
<area uuid="aLiveLinkArea0000001"><name><text xml:lang="en" slug="local">Local</text></name><visibility><role id="developer" visibility="true"/></visibility></area>
<page uuid="pLiveLinkHome0000001"><name><text xml:lang="en" slug="home">Home</text></name></page>
</children></webbase>`;
	const calSrc = "https://modules.example.org/Calibration.wbol";
	const remoteModule = `<webbaselet xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="aLiveLinkCal00000001" langs="en" mainpage="pLiveLinkCalPage0001" version="1.0">
<name><text xml:lang="en" slug="calibration">Calibration</text></name>
<metadata><text xml:lang="en"><![CDATA[{"purpose":"Calibration module","database":{"connector":"calibration"}}]]></text></metadata>
<visibility><role id="developer" visibility="true"/><role id="user" visibility="true"/></visibility>
<children><page uuid="pLiveLinkCalPage0001" origin="aLiveLinkCal00000001"><name><text xml:lang="en" slug="instruments">Instruments</text></name></page></children>
</webbaselet>`;
	const nestedModule = `<webbaselet uuid="aLiveLinkNestedBad01" langs="en" version="1.0"><name><text xml:lang="en" slug="bad">Bad</text></name>
<children><webbaselet uuid="aLiveLinkNestedSub01" src="https://modules.example.org/sub.wbol"/></children></webbaselet>`;
	await writeFile(main, source);
	const previousWebbase = process.env.WEBBASE, previousUrl = process.env.PORTAL_URL, previousFetch = globalThis.fetch;
	process.env.WEBBASE = main;
	delete process.env.PORTAL_URL;
	globalThis.fetch = async url => {
		url = String(url);
		if (url.endsWith("nested.wbol")) return { ok: true, url, headers: new Headers(), text: async () => nestedModule };
		if (url.endsWith("oversized.wbol")) return { ok: true, url, headers: new Headers({ "content-length": String(3 * 1024 * 1024) }), text: async () => "" };
		return { ok: true, url, headers: new Headers(), text: async () => remoteModule };
	};
	const definition = WBOL(source), portal = new STWPortal(definition);
	const lead = new STWSession("live-link-lead", {}, portal);
	lead.roles = ["developer", "leaddeveloper"];
	const dev = new STWSession("live-link-dev", {}, portal);
	dev.roles = ["developer"];
	const call = (session, path, body, extraHeaders = {}) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...extraHeaders },
		body: JSON.stringify(body)
	}), session);
	const ids = ["wLiveLinkPortal00001", "aLiveLinkArea0000001", "pLiveLinkHome0000001", "aLiveLinkCal00000001", "pLiveLinkCalPage0001"];
	try {
		initializeWebbaseSave(portal, main, source);
		await loadLinkedWebbaselets(portal, definition, main);
		assert.equal((await call(dev, "wLiveLinkPortal00001/link", { src: calSrc })).status, 403);
		assert.equal((await call(lead, "wLiveLinkPortal00001/link", { src: calSrc }, { Origin: "http://evil.example" })).status, 403);
		assert.equal((await call(lead, "aLiveLinkArea0000001/link", { src: calSrc })).status, 400);

		for (const badSrc of [
			"http://modules.example.org/Calibration.wbol",
			"./Calibration.wbol",
			"https://localhost/Calibration.wbol",
			"https://127.0.0.1/Calibration.wbol",
			"https://169.254.169.254/latest/meta-data",
			"https://10.0.0.5/Calibration.wbol",
			"https://[::1]/Calibration.wbol",
			"https://modules.example.org/nested.wbol",
			"https://modules.example.org/oversized.wbol"
		]) {
			const rejected = await call(lead, "wLiveLinkPortal00001/link", { src: badSrc });
			assert.equal(rejected.status, 400, `Expected 400 for ${badSrc}`);
		}

		const created = await call(lead, "wLiveLinkPortal00001/link", { src: calSrc });
		assert.equal(created.status, 201);
		const payload = await created.json();
		assert.equal(payload.uuid, "aLiveLinkCal00000001");
		assert.equal(payload.connector, "calibration");
		assert.equal(payload.src, calSrc);
		assert.equal(isProtectedWebbaselet(STWIndex.get("aLiveLinkCal00000001")), true);
		assert.equal(portal.resolve(lead, "/calibration/instruments").element.uuid, "pLiveLinkCalPage0001");

		assert.equal((await call(lead, "wLiveLinkPortal00001/link", { src: calSrc })).status, 409);

		saveWebbase(portal);
		const savedMain = await readFile(main, "utf8");
		assert.match(savedMain, /<webbaselet\b[^>]*\buuid="aLiveLinkCal00000001"[^>]*\bsrc="https:\/\/modules\.example\.org\/Calibration\.wbol"\/>/);
		assert.equal(existsSync(join(directory, "aLiveLinkCal00000001.wbol")), false);

		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/aLiveLinkCal00000001", { method: "DELETE" }), lead)).status, 204);
		assert.equal(STWIndex.get("aLiveLinkCal00000001"), undefined);
		assert.equal((await call(lead, "wLiveLinkPortal00001/link", { src: calSrc })).status, 201);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		for (const id of ids) STWIndex.delete(id);
		await rm(directory, { recursive: true, force: true });
	}
});

test("Studio tree shows shortcut overlay icons and offers link webbaselet WBOL modal form", async () => {
	const studioText = await readFile(new URL("../webbaselets/stwStudio.wbol", import.meta.url), "utf8");
	const studio = WBOL(studioText);
	assert.doesNotMatch(studioText, /stwStudioLinkDialog/);
	assert.match(studioText, /<option ref="#stw-tree-link">/);
	assert.match(studioText, /_stwStudioSend\("\/stws\/edit\/webbaselet-link"\)/);
	assert.match(studioText, /stwStudioShortcutIcon[\s\S]*fa-arrow-up-right stwStudioShortcutArrow/);

	const findContent = (node, uuid) => node?.uuid === uuid ? node : (node?.children || []).map(c => findContent(c, uuid)).find(Boolean);
	const modalContent = findContent(studio, "c6iNTo65Z8mDZrQOED3O4tf");
	assert.ok(modalContent);
	assert.equal(modalContent.subtype, "Form");
	assert.equal(modalContent.section, "modal");
	assert.equal(modalContent.slug.en, "webbaselet-link");
	const formLayout = new STWLayout(modalContent.layout.en);
	const rendered = await formLayout.render(["uuid", "footer"], new Map([
		["@@uuid", "wLiveModalLink000001"],
		["@@footer", "<button type='button'>Link</button>"],
		["@@stwlanguage", "en"]
	]), { sessionId: "studio-modal-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "localhost", tz: "UTC" }, "", modalContent.uuid);
	assert.match(rendered.HTML, /name="src"/);
	assert.match(rendered.HTML, /value="stwsubmit"/);

	const previousFetch = globalThis.fetch;
	globalThis.fetch = async url => ({
		ok: true,
		url: String(url),
		headers: new Headers(),
		text: async () => `<webbaselet xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="aLiveModalLink000001" langs="en" version="1.0"><name><text xml:lang="en" slug="remote-mod">Remote Mod</text></name><visibility><role id="developer" visibility="true"/></visibility></webbaselet>`
	});
	const portal = new STWPortal(WBOL(`<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="wLiveModalLink000001" langs="en" mainpage="pLiveModalHome000001"><name><text xml:lang="en" slug="portal">Portal</text></name><children><page uuid="pLiveModalHome000001"><name><text xml:lang="en" slug="home">Home</text></name></page></children></webbase>`));
	try {
		const session = new STWSession("studio-modal-session", {}, portal);
		session.roles = ["developer", "leaddeveloper"];
		const formData = new FormData();
		formData.set("uuid", portal.uuid);
		formData.set("src", "https://modules.example.org/RemoteMod.wbol");
		const result = await new STWActionRouter().execute({
			action: "stwsubmit",
			args: ["wbol", "/@@uuid/link"],
			formData,
			session,
			url: "http://localhost/stws"
		});
		assert.equal(result.ok, true);
		assert.equal(portal.children[1].uuid, "aLiveModalLink000001");
	} finally {
		globalThis.fetch = previousFetch;
		STWIndex.delete("wLiveModalLink000001");
		STWIndex.delete("pLiveModalHome000001");
		STWIndex.delete("aLiveModalLink000001");
	}
});

test("WBOL exporter preserves source metadata and round-trips edited element trees", async () => {
	const source = `<?xml version="1.0"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="w-export" mainpage="p-export" langs="en it" protocol="https://">
<name><text xml:lang="en" slug="portal">Portal</text></name>
<visibility><role id="root"/><role id="developer"/></visibility>
<children><area uuid="a-export" origin="w-export" mainpage="p-export" src="source.wbol">
<name><text xml:lang="en" slug="area">Area</text></name><visibility><role id="developer" visibility="true"/></visibility>
<children><page uuid="p-export" origin="a-export"><name><text xml:lang="en" slug="page">Page</text></name>
<children><content uuid="c-export" origin="a-export" type="menus" section="main">
<name><text xml:lang="en" slug="menu">Menu</text><text xml:lang="it" slug="menu-it">Menu IT</text></name>
<query connector="json" parameters="a=1">&lt;value&gt;</query>
<layout><text xml:lang="en">f</text></layout><options><option ref="p-export"><text xml:lang="en">Original</text>
<options><option ref="p-export"><text xml:lang="it">Nested</text></option></options></option></options>
</content></children></page></children></area></children></webbase>`;
	const definition = WBOL(source);
	const portal = new STWPortal(definition);
	const area = portal.children[0], page = area.children[0], content = page.children[0];
	try {
		content.name.set("it", "Nuovo & migliore – città");
		const exportedXml = exportWBOL(portal, area, true);
		const exportedDocument = new DOMParser().parseFromString(exportedXml, "application/xml");
		const findElement = (node, uuid) => {
			if (node.nodeType === 1 && node.getAttribute("uuid") === uuid) return node;
			for (const child of Array.from(node.childNodes || [])) {
				const found = findElement(child, uuid);
				if (found) return found;
			}
			return null;
		};
		const contentNode = findElement(exportedDocument, content.uuid);
		assert.ok(contentNode);
		assert.equal(getWBOLFragmentSizes(portal).get(content.uuid),
			Buffer.byteLength(new XMLSerializer().serializeToString(contentNode)
				.replace(' xmlns="https://spintheweb.org/schemas/wbol.xsd"', ""), "utf8"));
		const session = {
			roles: ["developer"],
			portal,
			placeholders: new Map([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]])
		};
		const treeResponse = await handleWbolApi(new Request("http://localhost/wbol"), session);
		assert.equal(treeResponse.status, 200);
		const tree = await treeResponse.json();
		assert.equal(tree.children[0].size, getWBOLFragmentSizes(portal).get(area.uuid));
		const elementResponse = await handleWbolApi(new Request(`http://localhost/wbol/${area.uuid}`), session);
		assert.equal(elementResponse.status, 200);
		assert.equal((await elementResponse.json()).size, getWBOLFragmentSizes(portal).get(area.uuid));
		let exported = WBOL(portal.export());
		assert.equal(exported.children[0].src, "source.wbol");
		assert.equal(exported.children[0].children[0].children[0].origin, "a-export");
		assert.equal(exported.children[0].children[0].children[0].options[0].options[0].name.it, "Nested");
		content.name.set("it", "Nuovo & migliore");
		content.query = "<changed & query>";
		content.options[0].name.set("en", "Updated");
		content.options[0].visibility.guest = false;
		content.options[0].options[0].visibility.user = true;
		const added = new STWContent({ uuid: "c-export-new", subtype: "Text", name: { en: "New" }, slug: { en: "new" }, layout: { en: "Hello" } });
		added.parent = area;
		area.children.push(added);
		exported = WBOL(portal.export());
		const result = exported.children[0];
		assert.equal(result.src, "source.wbol");
		assert.equal(result.children[0].children[0].name.it, "Nuovo & migliore");
		assert.equal(result.children[0].children[0].query, "<changed & query>");
		assert.equal(result.children[0].children[0].options[0].name.en, "Updated");
		assert.equal(result.children[0].children[0].options[0].options[0].name.it, "Nested");
		assert.deepEqual(result.children[0].children[0].options[0].visibility, { guest: false });
		assert.deepEqual(result.children[0].children[0].options[0].options[0].visibility, { user: true });
		assert.equal(result.children[1].origin, portal.uuid);
		assert.equal(result.children[1].layout.en, "Hello");
		page.children.splice(0, 1);
		content.parent = area;
		area.children.unshift(content);
		area.children.splice(area.children.indexOf(page), 1);
		const external = new STWArea({ uuid: "a-export-external", name: { en: "External" } });
		external.parent = portal;
		registerWebbaselet(external, "common");
		portal.children.push(external);
		exported = WBOL(portal.export());
		assert.deepEqual(exported.children.map(item => item.uuid), [area.uuid]);
		assert.deepEqual(exported.children[0].children.map(item => item.uuid), [content.uuid, added.uuid]);
		assert.equal(exported.children[0].children[0].origin, "a-export");
	} finally {
		for (const id of ["w-export", "a-export", "p-export", "c-export", "c-export-new"]) STWIndex.delete(id);
	}
});

test("WBOL exporter refuses to discard source elements that were not loaded", () => {
	const definition = WBOL(`<webbase uuid="w-export-unknown" mainpage="p-unknown" langs="en">
<name><text xml:lang="en" slug="portal">Portal</text></name>
<children><content uuid="c-export-unknown" type="unregistered" origin="w-export-unknown"><name><text xml:lang="en" slug="unknown">Unknown</text></name></content></children>
</webbase>`);
	const portal = new STWPortal(definition);
	try {
		assert.throws(() => portal.export(), /elements not loaded/);
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("WBOL save authorizes, rebases, and refuses conflicting or unsafe saves", async () => {
	const directory = await mkdtemp(join(tmpdir(), "stw-save-"));
	const path = join(directory, "webbase.wbol");
	const source = `<?xml version="1.0"?>\n<!-- keep this comment -->\n<webbase uuid="w-save-fixture" langs="en"><name><text xml:lang="en">Portal</text></name><children><area uuid="a-save-fixture"><name><text xml:lang="en" slug="area">Area</text></name><visibility><role id="developer" visibility="true"/></visibility></area></children></webbase>`;
	const previousWebbase = process.env.WEBBASE;
	const previousUrl = process.env.PORTAL_URL;
	const previousWebbaselets = process.env.WEBBASELETS;
	const previousDeployed = process.env.DEPLOYED;
	const commonPath = join(directory, "stwCommon.wbol");
	await writeFile(path, source);
	process.env.WEBBASE = path;
	delete process.env.PORTAL_URL;
	process.env.WEBBASELETS = directory;
	process.env.DEPLOYED = "false";
	const portal = new STWPortal(WBOL(source));
	initializeWebbaseSave(portal, path, source);
	const area = portal.children[0];
	const session = { roles: ["developer", "leaddeveloper"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const messages = [];
	const disconnect = registerStudioConnection({
		readyState: 1,
		send: (message, callback) => { messages.push(JSON.parse(message)); callback(); }
	}, session);
	const request = (options = {}) => new Request("http://localhost/wbol/save", {
		method: "POST", headers: { "Content-Type": "application/json", ...options.headers }, ...options
	});
	const treeElement = async id => (await (await handleWbolApi(new Request("http://localhost/wbol"), session)).json())
		.children.find(child => child.uuid === id);
	try {
		session.roles = ["developer"];
		assert.equal((await handleWbolApi(request(), session)).status, 403);
		assert.equal(await readFile(path, "utf8"), source);
		session.roles = ["developer", "leaddeveloper"];
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/save"), session)).status, 405);
		assert.equal((await handleWbolApi(request({ headers: { "Content-Type": "application/json", Origin: "http://other.example" } }), session)).status, 403);
		assert.equal((await treeElement(area.uuid)).unsaved, false);
		assert.equal((await handleWbolApi(new Request(`http://localhost/wbol/${area.uuid}`, {
			method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "First" })
		}), session)).status, 200);
		assert.equal((await treeElement(area.uuid)).unsaved, true);
		assert.equal(messages.at(-1).method, "STW_TREE_CHANGED");
		assert.equal((await handleWbolApi(request(), session)).status, 204);
		assert.equal((await treeElement(area.uuid)).unsaved, false);
		assert.equal(messages.at(-1).method, "STW_TREE_CHANGED");
		assert.match(await readFile(path, "utf8"), /<!-- keep this comment -->/);
		area.name.set("en", "Second");
		session.roles = ["developer", "root"];
		assert.equal((await treeElement(area.uuid)).unsaved, true);
		assert.equal((await handleWbolApi(request(), session)).status, 204);
		assert.equal((await treeElement(area.uuid)).unsaved, false);
		assert.equal(WBOL(await readFile(path, "utf8")).children[0].name.en, "Second");

		await writeFile(commonPath, `<webbaselet uuid="a-save-external"><name><text xml:lang="en" slug="external">External</text></name></webbaselet>`);
		const external = new STWArea(WBOL(await readFile(commonPath, "utf8")));
		external.parent = portal;
		registerWebbaselet(external, "common");
		portal.children.unshift(external);
		assert.equal((await treeElement(external.uuid)).unsaved, false);
		external.name.set("en", "Changed");
		assert.equal((await treeElement(external.uuid)).unsaved, true);
		assert.equal((await handleWbolApi(request(), session)).status, 409);
		external.name.set("en", "External");
		const externalPage = new STWPage({ uuid: "p-save-external", type: "Page" });
		externalPage.parent = external;
		external.children.push(externalPage);
		assert.equal((await handleWbolApi(request(), session)).status, 409);
		external.children.pop();
		portal.children.splice(portal.children.indexOf(external), 1);
		assert.equal((await handleWbolApi(request(), session)).status, 409);
		portal.children.unshift(external);
		external.metadata.set("en", "{\"description\":\"Pending\"}");
		const revision = captureRevision(external);
		applyPersistentChanges(external, "en", { name: "Persisted" }, revision);
		assert.equal((await handleWbolApi(request(), session)).status, 409);
		external.metadata.delete("en");
		assert.equal((await treeElement(external.uuid)).unsaved, false);
		assert.equal((await handleWbolApi(request(), session)).status, 204);

		const saved = await readFile(path, "utf8");
		process.env.PORTAL_URL = "https://example.test/webbase.wbol";
		assert.equal((await handleWbolApi(request(), session)).status, 409);
		delete process.env.PORTAL_URL;
		area.extra = { unsupported: true };
		assert.equal((await treeElement(area.uuid)).unsaved, true);
		assert.equal((await handleWbolApi(request(), session)).status, 500);
		assert.equal((await treeElement(area.uuid)).unsaved, true);
		assert.equal(await readFile(path, "utf8"), saved);
		area.extra = undefined;
		assert.equal((await treeElement(area.uuid)).unsaved, false);
		assert.equal((await handleWbolApi(request(), session)).status, 204);
		await writeFile(path, "external change");
		assert.equal((await handleWbolApi(request(), session)).status, 409);
		assert.equal(await readFile(path, "utf8"), "external change");
	} finally {
		disconnect();
		if (previousWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = previousWebbase;
		if (previousUrl === undefined) delete process.env.PORTAL_URL;
		else process.env.PORTAL_URL = previousUrl;
		if (previousWebbaselets === undefined) delete process.env.WEBBASELETS;
		else process.env.WEBBASELETS = previousWebbaselets;
		if (previousDeployed === undefined) delete process.env.DEPLOYED;
		else process.env.DEPLOYED = previousDeployed;
		for (const id of ["w-save-fixture", "a-save-fixture", "a-save-external", "p-save-external"]) STWIndex.delete(id);
		await rm(directory, { recursive: true, force: true });
	}
});

test("WBOL tree provides localized preview paths for portal, areas, and pages", async () => {
	const portal = new STWPortal({ uuid: "preview-path-portal", langs: ["en", "it"] });
	const area = new STWArea({ uuid: "preview-path-area", slug: { en: "area", it: "zona" }, visibility: { developer: true, seo: true } });
	const page = new STWPage({ uuid: "preview-path-page", slug: { en: "page" } });
	const content = new STWContent({ uuid: "preview-path-content", subtype: "Text" });
	portal.children.push(area);
	area.parent = portal;
	area.children.push(page);
	page.parent = area;
	page.children.push(content);
	content.parent = page;
	try {
		for (const role of ["developer", "seo"]) {
			const session = { roles: [role], portal, placeholders: new Map([["@@stwlanguage", "it"], ["@@stwdefaultlanguage", "en"]]) };
			const response = await handleWbolApi(new Request("http://localhost/wbol"), session);
			assert.equal(response.status, 200);
			const tree = await response.json();
			assert.equal(tree.pathname, "/");
			assert.equal(tree.children[0].pathname, "/zona");
			assert.equal(tree.children[0].children[0].pathname, "/zona/page");
			assert.equal("pathname" in tree.children[0].children[0].children[0], false);
		}
	} finally {
		STWIndex.delete(portal.uuid);
	}
});

test("Studio moves resolve visible sibling anchors, enforce descendant locks, and broadcast", async () => {
	const portal = new STWPortal({ uuid: "move-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "move-area", visibility: { developer: true, seo: true } });
	const page = new STWPage({ uuid: "move-page" });
	const first = new STWContent({ uuid: "move-first", subtype: "Text" });
	const hidden = new STWContent({ uuid: "move-hidden", subtype: "Text", visibility: { developer: false, seo: false } });
	const last = new STWContent({ uuid: "move-last", subtype: "Text" });
	const tabs = new STWTabs({ uuid: "move-tabs", subtype: "Tabs" });
	const other = new STWArea({ uuid: "move-other", visibility: { developer: true } });
	portal.children.push(area, other);
	area.parent = other.parent = portal;
	area.children.push(page);
	page.parent = area;
	page.children.push(first, hidden, last, tabs);
	for (const item of page.children) item.parent = page;
	const elements = [area, other, page, first, hidden, last, tabs];
	elements.forEach(element => STWIndex.set(element.uuid, element));
	const alice = { sessionId: "move-alice", user: "alice", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const bob = { sessionId: "move-bob", user: "bob", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const seo = { sessionId: "move-seo", user: "seo", roles: ["seo"], portal };
	const guest = { sessionId: "move-guest", user: "guest", roles: ["guest"], portal };
	const messages = [[], [], [], []];
	const disconnect = [alice, bob, seo, guest].map((session, index) => registerStudioConnection({
		readyState: 1,
		send: (message, callback) => { messages[index].push(JSON.parse(message)); callback(); }
	}, session));
	const call = (session, path, method, body) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
	}), session);
	try {
		assert.ok((await (await call(bob, `${first.uuid}/block`, "POST")).json()).token);
		messages.forEach(items => { items.length = 0; });
		assert.equal((await call(alice, `${page.uuid}/move`, "POST", { parentId: other.uuid })).status, 409);
		assert.equal((await call(alice, page.uuid, "PATCH", { parentId: other.uuid })).status, 409);
		assert.ok(messages.every(items => items.length === 0));
		releaseSessionBlocks(bob);
		messages.forEach(items => { items.length = 0; });
		assert.equal((await call(alice, `${first.uuid}/move`, "POST", { parentId: page.uuid, afterId: last.uuid })).status, 200);
		assert.deepEqual(page.children.map(item => item.uuid), [hidden.uuid, last.uuid, first.uuid, tabs.uuid]);
		assert.deepEqual(messages.map(items => items.length), [1, 1, 1, 0]);
		assert.deepEqual(messages[0][0], { method: "STW_TREE_CHANGED" });
		messages.forEach(items => { items.length = 0; });
		assert.equal((await call(alice, `${first.uuid}/move`, "POST", { parentId: page.uuid, beforeId: hidden.uuid })).status, 409);
		assert.equal((await call(alice, `${first.uuid}/move`, "POST", { parentId: other.uuid, beforeId: last.uuid })).status, 409);
		assert.equal((await call(alice, `${page.uuid}/move`, "POST", { parentId: page.uuid })).status, 400);
		assert.equal((await call(alice, `${first.uuid}/move`, "POST", { parentId: page.uuid, beforeId: last.uuid, position: 0 })).status, 400);
		assert.ok(messages.every(items => items.length === 0));
		assert.equal((await call(alice, `${first.uuid}/move`, "POST", { parentId: page.uuid, beforeId: last.uuid })).status, 200);
		assert.deepEqual(page.children.map(item => item.uuid), [hidden.uuid, first.uuid, last.uuid, tabs.uuid]);
		messages.forEach(items => { items.length = 0; });
		assert.equal((await call(alice, page.uuid, "PATCH", { parentId: other.uuid })).status, 200);
		assert.equal(page.parent, other);
		assert.deepEqual(messages.map(items => items.length), [1, 1, 1, 0]);
		messages.forEach(items => { items.length = 0; });
		assert.equal((await call(alice, `${first.uuid}/move`, "POST", { parentId: tabs.uuid })).status, 200);
		assert.equal(first.parent, page);
		assert.equal(tabs.options[0].ref, first.uuid);
		assert.deepEqual(messages.map(items => items.length), [1, 1, 1, 0]);
	} finally {
		releaseSessionBlocks(bob);
		disconnect.forEach(remove => remove());
		elements.forEach(element => STWIndex.delete(element.uuid));
	}
});

test("WBOL editor reservations prevent duplicates and protect edits across sessions", async () => {
	const portal = new STWPortal({ uuid: "block-test-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "block-test-area", visibility: { developer: true, seo: true } });
	const page = new STWPage({ uuid: "block-test-page" });
	area.parent = portal;
	page.parent = area;
	portal.children.push(area);
	area.children.push(page);
	STWIndex.set(area.uuid, area);
	STWIndex.set(page.uuid, page);
	const alice = { sessionId: "block-alice", user: "alice", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const bob = { sessionId: "block-bob", user: "bob", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const seo = { sessionId: "block-seo", user: "seo", roles: ["seo"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const call = (session, path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}), session
	);
	try {
		const first = await (await call(alice, `${page.uuid}/block`, "POST")).json();
		const duplicate = await call({ ...alice }, `${page.uuid}/block`, "POST");
		assert.equal(duplicate.status, 409);
		assert.ok(first.focusId);
		assert.equal((await duplicate.json()).focusId, first.focusId);
		assert.equal(first.blocked, "alice");
		assert.equal(first.readonly, false);
		assert.ok(first.token);
		const otherElement = await (await call(alice, `${area.uuid}/block`, "POST")).json();
		assert.equal(otherElement.readonly, false);
		assert.equal((await call(alice, `${area.uuid}/block?token=${otherElement.token}`, "DELETE")).status, 204);
		const readonly = await (await call(bob, `${page.uuid}/block`, "POST")).json();
		assert.equal(readonly.blocked, "alice");
		assert.equal(readonly.readonly, true);
		assert.ok(readonly.token);
		assert.notEqual(readonly.focusId, first.focusId);
		assert.equal((await call(bob, `${page.uuid}/block`, "POST")).status, 409);
		assert.equal((await (await call(seo, page.uuid)).json()).blocked, "alice");
		assert.equal((await call(bob, page.uuid, "PATCH", { name: "Blocked" })).status, 409);
		assert.equal((await call(bob, area.uuid, "DELETE")).status, 409);
		assert.equal((await call(bob, `${page.uuid}/block?token=${first.token}`, "DELETE")).status, 404);
		assert.equal((await call(alice, page.uuid, "PATCH", { name: "Allowed" })).status, 200);
		assert.equal((await call(alice, `${page.uuid}/block?token=${first.token}`, "DELETE")).status, 204);
		assert.equal(page.blocked, "");
		assert.equal((await call(bob, `${page.uuid}/block`, "POST")).status, 409);
		assert.equal((await call(bob, page.uuid, "PATCH", { name: "Still read-only" })).status, 409);
		assert.equal((await call(bob, `${page.uuid}/block?token=${readonly.token}`, "DELETE")).status, 204);
		const reopened = await (await call(bob, `${page.uuid}/block`, "POST")).json();
		assert.equal(reopened.readonly, false);
		assert.notEqual(reopened.focusId, readonly.focusId);
		assert.equal((await call(bob, `${page.uuid}/block?token=${reopened.token}`, "DELETE")).status, 204);
		assert.equal((await call(bob, page.uuid, "PATCH", { name: "Released" })).status, 200);
		const seoBlock = await (await call(seo, `${page.uuid}/block`, "POST")).json();
		assert.equal(seoBlock.blocked, "seo");
		assert.ok(seoBlock.token);
		assert.equal((await (await call(bob, `${page.uuid}/block`, "POST")).json()).readonly, true);
		releaseSessionBlocks(bob);
		const afterCleanup = await (await call(bob, `${page.uuid}/block`, "POST")).json();
		assert.equal(afterCleanup.readonly, true);
		assert.equal((await call(bob, `${page.uuid}/block?token=${afterCleanup.token}`, "DELETE")).status, 204);
		assert.equal((await call(seo, `${page.uuid}/block?token=${seoBlock.token}`, "DELETE")).status, 204);
	} finally {
		releaseSessionBlocks(alice);
		releaseSessionBlocks(bob);
		releaseSessionBlocks(seo);
		STWIndex.delete(page.uuid);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("SEO users read metadata and edit only localized names and slugs on SEO-visible elements", async () => {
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
		metadata: { en: "{\"purpose\":\"Search landing\"}" },
		visibility: { seo: true }
	});
	const hidden = new STWContent({
		uuid: hiddenId,
		subtype: "Text",
		name: { en: "Hidden" }
	});
	portal.children.push(content, hidden);
	content.parent = portal;
	hidden.parent = portal;
	STWIndex.set(seoId, content);
	STWIndex.set(hiddenId, hidden);
	const session = { sessionId: "seo-editor-session", user: "editor", roles: ["seo"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const call = (path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		session
	);
	try {
		assert.ok((await (await call(`${seoId}/block`, "POST")).json()).token);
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
		assert.equal(localized.metadata, "{\"purpose\":\"Search landing\"}");
		assert.equal(localized.metadataReadonly, true);
		const exact = await (await call(`${seoId}?locale=de&fallback=false`)).json();
		assert.equal(exact.name, "");
		assert.equal(exact.slug, "");
		assert.equal(exact.metadata, "");
		response = await call(seoId, "PATCH", { metadata: "{}" });
		assert.equal(response.status, 403);
		response = await call(seoId, "PATCH", {
			name: { en: "Search optimized", fr: "Optimisee pour la recherche", de: "Suchoptimiert" },
			slug: { en: "search-optimized", fr: "optimisee-recherche", de: "suchoptimiert" }
		});
		assert.equal(response.status, 200);
		const updated = await response.json();
		assert.equal(updated.name, "Search optimized");
		assert.equal(updated.slug, "search-optimized");
		const updatedMetadata = JSON.parse(updated.metadata);
		assert.equal(updatedMetadata.purpose, "Search landing");
		assert.ok(updatedMetadata.modified);
		assert.equal("visibility" in updated, false);
		response = await call(`${seoId}?locale=fr`);
		const frenchElement = await response.json();
		assert.equal(frenchElement.name, "Optimisee pour la recherche");
		assert.equal(frenchElement.slug, "optimisee-recherche");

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
		releaseSessionBlocks(session);
		STWIndex.delete(seoId);
		STWIndex.delete(hiddenId);
		STWIndex.delete(portalId);
	}
});

test("AI agents read only names, slugs and metadata of AI-agent-visible elements", async () => {
	const portalId = `agent-portal-${Date.now()}`;
	const visibleId = `agent-content-${Date.now()}`;
	const hiddenId = `agent-hidden-${Date.now()}`;
	const portal = new STWPortal({ uuid: portalId, langs: ["en"] });
	const content = new STWText({
		uuid: visibleId,
		subtype: "Text",
		section: "main",
		name: { en: "Products" },
		slug: { en: "products" },
		metadata: { en: "{\"purpose\":\"Catalog\"}" },
		visibility: { ai_agent: true }
	});
	const hidden = new STWContent({ uuid: hiddenId, subtype: "Text", name: { en: "Private" } });
	portal.children.push(content, hidden);
	content.parent = portal;
	hidden.parent = portal;
	STWIndex.set(visibleId, content);
	STWIndex.set(hiddenId, hidden);
	content.blocked = "editor";
	const session = { sessionId: "agent-session", user: "agent", roles: ["ai_agent"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const call = (path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		session
	);
	try {
		const tree = await (await call("")).json();
		assert.deepEqual(tree.children.map((child) => child.uuid), [visibleId]);
		assert.equal(tree.children[0].metadata, "{\"purpose\":\"Catalog\"}");
		for (const field of ["blocked", "blockOwned", "unsaved", "visibility", "layout"])
			assert.equal(field in tree.children[0], false, `tree omits ${field}`);
		const element = await (await call(visibleId)).json();
		assert.deepEqual(Object.keys(element).sort(),
			["icon", "metadata", "metadataReadonly", "name", "slug", "subtype", "type", "uuid"]);
		assert.equal(element.metadataReadonly, true);
		assert.equal((await call(hiddenId)).status, 403);
		assert.equal((await call(visibleId, "PATCH", { name: { en: "Changed" } })).status, 403);
		assert.equal((await call(visibleId, "DELETE")).status, 403);
		assert.equal((await call(`${visibleId}/block`, "POST")).status, 403);
		assert.equal((await call("", "POST", { parentId: portalId, element: { type: "Area" } })).status, 403);
	} finally {
		content.blocked = "";
		STWIndex.delete(visibleId);
		STWIndex.delete(hiddenId);
		STWIndex.delete(portalId);
	}
});

test("developers edit metadata as validated JSON stamped with created, modified and author", async () => {
	const portalId = `metadata-portal-${Date.now()}`;
	const pageId = `metadata-page-${Date.now()}`;
	const portal = new STWPortal({ uuid: portalId, langs: ["it", "en"] });
	const page = new STWPage({ uuid: pageId, metadata: { en: "{\"purpose\":\"Old\"}" }, visibility: { developer: true } });
	page.parent = portal;
	portal.children.push(page);
	STWIndex.set(portalId, portal);
	STWIndex.set(pageId, page);
	const session = { sessionId: "metadata-session", user: "alice", roles: ["user", "developer"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
	const call = (path, method = "GET", body) => handleWbolApi(new Request(`http://localhost/wbol/${path}`, {
		method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
	}), session);
	let createdId;
	try {
		assert.equal((await call(pageId, "PATCH", { metadata: "[1]" })).status, 400);
		assert.equal((await call(pageId, "PATCH", { metadata: "{bad" })).status, 400);
		assert.equal(JSON.parse(page.metadata.get("en")).purpose, "Old");
		const response = await call(`${pageId}?locale=en`, "PATCH", { metadata: "{\"purpose\":\"Landing\"}" });
		assert.equal(response.status, 200);
		const english = JSON.parse((await response.json()).metadata);
		assert.equal(english.purpose, "Landing");
		assert.match(english.modified, /^\d{4}-\d\d-\d\dT/);
		assert.equal(JSON.parse(page.metadata.get("it")).modified, english.modified);
		assert.equal((await call(`${pageId}?locale=en`, "PATCH", { metadata: "" })).status, 200);
		assert.deepEqual(Object.keys(JSON.parse(page.metadata.get("it"))), ["modified"]);
		assert.equal(page.metadata.has("en"), false);

		const created = await call("", "POST", { parentId: pageId, element: { type: "Content", subtype: "Text", children: [] } });
		assert.equal(created.status, 201, await created.clone().text());
		const content = STWIndex.get(createdId = (await created.json()).uuid);
		const metadata = JSON.parse(content.metadata.get("it"));
		assert.equal(metadata.author, "alice");
		assert.equal(metadata.created, metadata.modified);
	} finally {
		STWIndex.delete(portalId);
		STWIndex.delete(pageId);
		if (createdId) STWIndex.delete(createdId);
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
	const session = { sessionId: "deployed-editor", user: "developer", roles: ["developer", "leaddeveloper"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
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
		const protectedEditor = await (await call(`${commonTabs.uuid}/block`, "POST")).json();
		assert.equal(protectedEditor.readonly, true);
		assert.ok(protectedEditor.token);
		assert.equal((await call(`${commonTabs.uuid}/block`, "POST")).status, 409);
		assert.equal((await call(`${commonTabs.uuid}/block?token=${protectedEditor.token}`, "DELETE")).status, 204);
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
		commonTabs.visibility.delete("test-managed-role");
		commonTabs.options.push({ name: new Map(), ref: "", parameters: "", visibility: { "test-managed-role": true } });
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
		releaseSessionBlocks(session);
		if (oldDeployed === undefined) delete process.env.DEPLOYED;
		else process.env.DEPLOYED = oldDeployed;
		for (const element of [portal, common, studio, commonTabs, studioPage]) STWIndex.delete(element.uuid);
	}
});

test("role assignments respect administrator, LeadDeveloper, and root boundaries", async () => {
	const previousRolesPath = process.env.ROLES;
	const previousUsersPath = process.env.USERS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-role-assignment-"));
	const portal = new STWPortal(WBOL(`<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="role-portal-${Date.now()}">
		<name><text xml:lang="en" slug="roles">Roles</text></name>
		<visibility><role id="root"/><role id="guest"/><role id="registered"/></visibility>
		<children/>
	</webbase>`));
	const element = new STWContent({ uuid: `role-test-${Date.now()}`, subtype: "Text" });
	element.visibility.set("descendant-only", true);
	element.options = [{ visibility: { editors: false }, options: [{ visibility: { editors: true } }] }];
	STWIndex.set(element.uuid, element);
	try {
		process.env.ROLES = join(directory, "roles.json");
		process.env.USERS = join(directory, "users.json");
		await writeFile(process.env.USERS, JSON.stringify([{ user: "outsider", roles: "assigned-only" }]));
		await writeFile(process.env.ROLES, JSON.stringify(["file-only"]));

		const listedRoles = await handleWbolApi(
			new Request("http://localhost/wbol/roles/visibility"),
			{ roles: ["developer"] }
		);
		const roles = await listedRoles.json();
		for (const role of ["root", "administrator", "guest", "user", "developer", "leaddeveloper", "seo", "ai_agent"]) {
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
			{ roles, portal }
		);
		const managementRoles = await request("roles", "GET", undefined, ["leaddeveloper"]);
		const customRoles = await managementRoles.json();
		for (const role of ["assigned-only", "descendant-only", "editors", "registered"]) {
			assert.ok(customRoles.includes(role), `custom role ${role} is listed in management`);
		}
		assert.equal(customRoles.includes("file-only"), false, "unreferenced file-only roles are excluded");
		assert.equal((await request("roles/nonexistent-role", "PATCH", { role: "renamed" }, ["leaddeveloper"])).status, 404);
		assert.equal((await request("roles/nonexistent-role", "DELETE", undefined, ["leaddeveloper"])).status, 404);
		assert.equal((await request("roles/descendant-only", "PATCH", { role: "descendant-renamed" }, ["leaddeveloper"])).status, 200);
		assert.equal(element.visibility.get("descendant-renamed"), true);
		assert.equal(portal.visibility.get("descendant-renamed"), false);
		assert.equal((await request("roles/assigned-only", "DELETE", undefined, ["leaddeveloper"])).status, 204);
		assert.equal((await STWSecurity.listUsers()).find((user) => user.user === "outsider").roles, "");
		for (const role of ["root", "administrator", "guest", "user", "developer", "leaddeveloper", "seo", "ai_agent"]) {
			assert.equal(customRoles.includes(role), false, `mandatory role ${role} is hidden in management`);
		}
		for (const role of ["administrator", "developer"]) {
			assert.equal((await request("roles", "GET", undefined, [role])).status, 403);
			assert.equal((await request("roles", "POST", { role: "blocked" }, [role])).status, 403);
		}
		assert.equal((await request("roles/visibility", "GET", undefined, ["guest"])).status, 403);
		assert.equal((await request("roles", "POST", { role: "reviewers" }, ["leaddeveloper"])).status, 201);
		assert.equal(portal.visibility.get("reviewers"), false, "declaring a role does not grant portal access");
		assert.ok(Object.hasOwn(WBOL(portal.export()).visibility, "reviewers"), "registered roles survive WBOL export");
		assert.equal((await request("roles", "POST", { role: "reviewers" }, ["leaddeveloper"])).status, 409);
		assert.equal((await request("roles", "POST", { role: "editors" }, ["leaddeveloper"])).status, 409);
		assert.ok((await (await request("roles", "GET", undefined, ["leaddeveloper"])).json()).includes("editors"));
		assert.ok((await (await request("roles/visibility", "GET", undefined, ["developer"])).json()).includes("editors"));
		assert.equal((await request("users", "POST", { user: "editor", password: "pass", roles: ["editors"] }, ["administrator"])).status, 201);
		assert.equal((await request(`${element.uuid}/visibility`, "PATCH", { editors: true }, ["leaddeveloper"])).status, 200);
		assert.equal((await request("roles/developer", "PATCH", { role: "renamed" }, ["leaddeveloper"])).status, 409);
		assert.equal((await request("roles/developer", "DELETE", undefined, ["leaddeveloper"])).status, 409);
		assert.equal((await request("roles/editors", "PATCH", { role: "writers" }, ["leaddeveloper"])).status, 200);
		assert.equal(portal.visibility.has("editors"), false);
		assert.equal(portal.visibility.get("writers"), false);
		assert.equal(element.visibility.get("writers"), true);
		assert.deepEqual(element.options[0].visibility, { writers: false });
		assert.deepEqual(element.options[0].options[0].visibility, { writers: true });
		assert.equal((await STWSecurity.listUsers()).find((user) => user.user === "editor").roles, "writers");
		assert.equal((await request("roles/writers", "DELETE", undefined, ["leaddeveloper"])).status, 204);
		assert.equal(portal.visibility.has("writers"), false);
		assert.equal(element.visibility.has("writers"), false);
		assert.deepEqual(element.options[0].visibility, {});
		assert.deepEqual(element.options[0].options[0].visibility, {});
		assert.equal((await STWSecurity.listUsers()).find((user) => user.user === "editor").roles, "");
		assert.equal((await request("roles", "POST", { role: "root-managed" }, ["root"])).status, 201);
		assert.equal((await request("roles/root-managed", "DELETE", undefined, ["root"])).status, 204);

		for (const role of ["root", "developer", "leaddeveloper", "seo", "ai_agent"]) {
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
		// ai_agent is exclusive (like guest) and cannot be combined with developer or other roles.
		assert.equal((await request("users/developer/ai_agent", "PATCH", { enabled: true }, ["leaddeveloper"])).status, 400);
		assert.equal((await request("users", "POST", { user: "hybrid-agent", password: "pass", roles: ["ai_agent", "user"] }, ["leaddeveloper"])).status, 400);
		assert.equal((await request("users", "POST", { user: "lead-human", password: "pass", roles: ["user"] }, ["leaddeveloper"])).status, 403);
		const dedicatedAgent = await request("users", "POST", { user: "peer-agent", password: "pass", roles: ["ai_agent"] }, ["leaddeveloper"]);
		assert.equal(dedicatedAgent.status, 201);
		assert.equal((await dedicatedAgent.json()).roles, "ai_agent");
		assert.equal((await request("users/peer-agent/developer", "PATCH", { enabled: true }, ["leaddeveloper"])).status, 400);
		assert.equal((await request("users/peer-agent/ai_agent", "PATCH", { enabled: false }, ["administrator"])).status, 403);
		const leadAgentRevoke = await request("users/peer-agent/ai_agent", "PATCH", { enabled: false }, ["leaddeveloper"]);
		assert.deepEqual(await leadAgentRevoke.json(), { user: "peer-agent", role: "ai_agent", enabled: false });
		const leadAgentRegrant = await request("users/peer-agent/ai_agent", "PATCH", { enabled: true }, ["leaddeveloper"]);
		assert.deepEqual(await leadAgentRegrant.json(), { user: "peer-agent", role: "ai_agent", enabled: true });
	} finally {
		STWIndex.delete(element.uuid);
		STWIndex.delete(portal.uuid);
		if (previousRolesPath === undefined) delete process.env.ROLES;
		else process.env.ROLES = previousRolesPath;
		if (previousUsersPath === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsersPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("Node connector runs WBPL-expanded queries and actions and reports failures", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const previousLauncher = process.env.NODE_LAUNCHER;
	const previousSecret = process.env.STW_TEST_CONNECTOR_SECRET;
	const previousDeployed = process.env.DEPLOYED;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-node-connector-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	process.env.NODE_LAUNCHER = process.execPath;
	process.env.STW_TEST_CONNECTOR_SECRET = "not for the launcher";
	process.env.DEPLOYED = "true";
	try {
		await STWConnectors.resetRuntime();
		assert.equal(await STWConnectors.getType("node"), "node");
		assert.deepEqual(await STWConnectors.getConfigurations(), []);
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
		const response = await api.serveResource(null, { ...session, roles: ["guest"], portal: STWPortal.instance });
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
		delete process.env.NODE_LAUNCHER;
		await assert.rejects(STWConnectors.execute(session, {
			connector: "node", query: "console.log(1)"
		}), /requires an absolute launcher path in NODE_LAUNCHER/);
		process.env.NODE_LAUNCHER = "node";
		await assert.rejects(STWConnectors.executeAction(session, "node", "console.log(1)", "POST"),
			/requires an absolute launcher path in NODE_LAUNCHER/);
		STWConnectors.connectors.set("unconfigured", { id: "unconfigured", name: "unconfigured", type: "node" });
		await assert.rejects(STWConnectors.execute(session, {
			connector: "unconfigured", query: "console.log(1)"
		}), /requires an absolute launcher path/);
		process.env.DEPLOYED = "false";
		const predefined = await STWConnectors.executeAction(session, "node",
			'console.log(JSON.stringify({ value: process.env.STW_TEST_CONNECTOR_SECRET }))', "POST");
		assert.deepEqual(predefined.rows, [{ value: "not for the launcher" }]);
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
		if (previousLauncher === undefined) delete process.env.NODE_LAUNCHER;
		else process.env.NODE_LAUNCHER = previousLauncher;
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
		const connector = { id: "node-scripts", name: "node-scripts", connection: `node://${process.execPath}` };
		assert.equal((await create(["leaddeveloper"], connector)).status, 403);
		assert.equal((await create(["root"], { ...connector, connection: "node://node" })).status, 400);
		assert.equal((await create(["root"], { id: "node-local", connection: "node://" })).status, 400);
		assert.equal((await create(["root"], connector)).status, 201);
		const response = await handleWbolApi(new Request("http://localhost/wbol/connectors/node-scripts", {
			method: "PATCH", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ connection: "https://example.test" })
		}), { roles: ["leaddeveloper"] });
		assert.equal(response.status, 403);
		const changeLauncher = await handleWbolApi(new Request("http://localhost/wbol/connectors/node-scripts", {
			method: "PATCH", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ connection: `node://${process.execPath}` })
		}), { roles: ["leaddeveloper"] });
		assert.equal(changeLauncher.status, 403);
		const remove = await handleWbolApi(new Request("http://localhost/wbol/connectors/node-scripts", {
			method: "DELETE"
		}), { roles: ["leaddeveloper"] });
		assert.equal(remove.status, 403);
		process.env.DEPLOYED = "false";
		assert.equal((await create(["root"], { id: "node-local", connection: "node://" })).status, 201);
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
		{ id: "sample", name: "Sample API", connection: "https://api.example.test", password: "secret" }
	]));
	process.env.CONNECTORS = connectorsPath;
	try {
		const response = await handleWbolApi(new Request("http://localhost/wbol/connectors"), { roles: ["root"] });
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), [{
			id: "sample",
			name: "Sample API",
			language: "text",
			connection: "https://api.example.test",
			hasPassword: true
		}]);
		const names = await handleWbolApi(new Request("http://localhost/wbol/connectors/names"), { roles: ["developer"] });
		assert.equal(names.status, 200);
		assert.deepEqual((await names.json()).filter((item) => item.id !== "assistant"), [
			{ id: "json", name: "json", language: "json" },
			{ id: "node", name: "node", language: "javascript" },
			{ id: "wbol", name: "wbol", language: "jsonata" },
			{ id: "sample", name: "Sample API", language: "text" }
		]);
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/connectors/names"), { roles: ["guest"] })).status, 403);
		const lead = { roles: ["leaddeveloper"] };
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/connectors"), lead)).status, 200);
		const update = (method, path, body) => handleWbolApi(new Request(`http://localhost/wbol/connectors${path}`, {
			method, headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		}), lead);
		const created = await update("POST", "", { id: "extra", connection: "https://example.test", language: "jsonata" });
		assert.equal(created.status, 201);
		const createdConnector = await created.json();
		assert.equal(createdConnector.name, "extra");
		assert.equal(createdConnector.language, "jsonata");
		for (const [inputLang, expectedLang] of [["xpath", "xpath"], ["dax", "dax"], ["ldap", "ldap"], ["SQL", "sql"], ["", "text"]]) {
			const patched = await update("PATCH", "/extra", { language: inputLang });
			assert.equal(patched.status, 200);
			assert.equal((await patched.json()).language, expectedLang);
		}
		assert.equal((await update("PATCH", "/extra", { language: "xpath" })).status, 200);
		assert.equal((await update("PATCH", "/extra", { language: "not a language" })).status, 400);
		assert.equal((await update("PATCH", "/extra", { language: "../sql" })).status, 400);
		assert.equal((await update("PATCH", "/extra", { language: 123 })).status, 400);
		assert.equal((await update("POST", "", { id: "extra", name: "Other", connection: "https://example.test" })).status, 409);
		for (const id of ["json", "node", "wbol", "assistant", "names", "reconnect"]) {
			assert.equal((await update("POST", "", { id, connection: "https://example.test" })).status, 400);
		}
		assert.equal((await update("PATCH", "/extra", { id: "changed" })).status, 400);
		assert.equal((await update("PATCH", "/extra", { name: "Renamed connector" })).status, 200);
		assert.equal(STWConnectors.connectors.get("extra").name, "Renamed connector");
		assert.equal(STWConnectors.connectors.has("Renamed connector"), false);
		const renamedChoices = await handleWbolApi(new Request("http://localhost/wbol/connectors/names"), { roles: ["developer"] });
		assert.ok((await renamedChoices.json()).some(({ id, name, language }) =>
			id === "extra" && name === "Renamed connector" && language === "xpath"));
		const defaulted = await update("POST", "", { id: "another", name: "Renamed connector", connection: "https://example.test" });
		assert.equal(defaulted.status, 201);
		assert.equal((await defaulted.json()).language, "text");
		assert.equal((await update("DELETE", "/another")).status, 204);
		const referencingContent = new STWText({ uuid: "connector-id-reference-test", connector: "extra" });
		STWIndex.set(referencingContent.uuid, referencingContent);
		try {
			assert.equal((await update("DELETE", "/extra")).status, 409);
		} finally {
			STWIndex.delete(referencingContent.uuid);
		}
		assert.equal((await update("PATCH", "/extra", { connection: "https://other.example.test;contentType=application/json" })).status, 200);
		assert.equal((await update("PATCH", "/extra", { connection: `node://${process.execPath}` })).status, 403);
		assert.equal((await update("DELETE", "/extra")).status, 204);
		const saveConfigurations = STWConnectors.saveConfigurations;
		STWConnectors.saveConfigurations = async (configurations) => {
			await writeFile(connectorsPath, JSON.stringify(configurations));
		};
		try {
			const windowsSql = await update("POST", "", {
				id: "windows-sql",
				connection: "mssql://localhost\\SQLEXPRESS/AdventureWorks2025;windowsAuth=true;odbcDriver=ODBC Driver 18 for SQL Server"
			});
			assert.equal(windowsSql.status, 201);
			const windowsConfig = await windowsSql.json();
			assert.equal(windowsConfig.connection, "mssql://localhost\\SQLEXPRESS/AdventureWorks2025;windowsAuth=true;odbcDriver=ODBC Driver 18 for SQL Server");
			assert.equal("type" in windowsConfig, false);
			const resolvedWindows = resolveConnectorConfiguration(windowsConfig);
			assert.equal(resolvedWindows.type, "mssql");
			assert.equal(resolvedWindows.host, "localhost\\SQLEXPRESS");
			assert.equal(resolvedWindows.database, "AdventureWorks2025");
			assert.equal(resolvedWindows.windowsAuth, true);
			assert.equal(resolvedWindows.odbcDriver, "ODBC Driver 18 for SQL Server");
			assert.equal((await update("POST", "", {
				id: "invalid-type-field", type: "api", connection: "https://example.test"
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
			{ id: "duplicate", name: "First", connection: "https://example.test" },
			{ id: "duplicate", name: "Second", connection: "https://example.test" }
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
			connection: "imap://mailbox@example.test@imap.example.test",
			passwordEnv: "WEBSPINNER_TEST_IMAP_PASSWORD"
		});
		assert.equal(imap.status, 201);
		const imapConfiguration = await imap.json();
		assert.equal(imapConfiguration.connection, "imap://mailbox%40example.test@imap.example.test");
		const resolvedImap = resolveConnectorConfiguration(imapConfiguration);
		assert.equal(resolvedImap.type, "imap");
		assert.equal(resolvedImap.host, "imap.example.test");
		assert.equal(resolvedImap.user, "mailbox@example.test");
		assert.equal(resolvedImap.port, 993);
		assert.equal(resolvedImap.secure, true);
		assert.equal(imapConfiguration.hasPassword, true);
		assert.equal("password" in imapConfiguration, false);

		const smtp = await create({
			id: "smtpApi", name: "smtpApi",
			connection: "smtp://mailer@smtp.example.test:587;from=noreply@example.test",
			passwordEnv: "WEBSPINNER_TEST_SMTP_PASSWORD"
		});
		assert.equal(smtp.status, 201);
		const smtpConfiguration = await smtp.json();
		const resolvedSmtp = resolveConnectorConfiguration(smtpConfiguration);
		assert.equal(resolvedSmtp.type, "smtp");
		assert.equal(resolvedSmtp.port, 587);
		assert.equal(resolvedSmtp.secure, false);
		assert.equal(resolvedSmtp.from, "noreply@example.test");
		assert.equal(smtpConfiguration.hasPassword, true);

		const insecureImap = await create({
			id: "insecureImap", name: "insecureImap",
			connection: "imap://mailbox@example.test@imap.example.test;secure=false",
			password: "secret"
		});
		assert.equal(insecureImap.status, 400);
		const missingFrom = await create({
			id: "missingFrom", name: "missingFrom",
			connection: "smtps://mailer@smtp.example.test",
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

test("connector connection strings infer type from scheme, strip embedded passwords, preserve secrets on PATCH, and merge API params", async () => {
	const mysql = parseConnectorConnection("mysql://alice:s3cr%40t@db.example.test:3307/shop");
	assert.equal(mysql.type, "mysql");
	assert.equal(mysql.host, "db.example.test");
	assert.equal(mysql.port, 3307);
	assert.equal(mysql.user, "alice");
	assert.equal(mysql.database, "shop");
	assert.equal(mysql.embeddedPassword, "s3cr@t");
	assert.equal(mysql.connection, "mysql://alice@db.example.test:3307/shop");

	const pg = parseConnectorConnection("postgresql://pguser@pg.example.test/portal");
	assert.equal(pg.type, "postgres");
	assert.equal(pg.host, "pg.example.test");
	assert.equal(pg.user, "pguser");
	assert.equal(pg.database, "portal");

	const mssql = parseConnectorConnection("mssql://localhost\\SQLEXPRESS/AdventureWorks2025;windowsAuth=true;odbcDriver=ODBC Driver 18 for SQL Server");
	assert.equal(mssql.type, "mssql");
	assert.equal(mssql.host, "localhost\\SQLEXPRESS");
	assert.equal(mssql.database, "AdventureWorks2025");
	assert.equal(mssql.windowsAuth, true);
	assert.equal(mssql.odbcDriver, "ODBC Driver 18 for SQL Server");

	const mongo = parseConnectorConnection("mongodb+srv://muser:mpass@cluster.example.test/docs?retryWrites=true");
	assert.equal(mongo.type, "mongodb");
	assert.equal(mongo.database, "docs");
	assert.equal(mongo.user, "muser");
	assert.equal(mongo.embeddedPassword, "mpass");
	assert.equal(mongo.connection.includes("mpass"), false);

	const api = parseConnectorConnection("https://api.example.test/v1/items?lang=en;contentType=application/json");
	assert.equal(api.type, "api");
	assert.equal(api.host, "https://api.example.test/v1/items?lang=en");
	assert.equal(api.contentType, "application/json");

	const nodeConn = parseConnectorConnection(`node://${process.execPath}`);
	assert.equal(nodeConn.type, "node");
	assert.equal(nodeConn.host, process.execPath);

	assert.equal(resolveApiUrl("https://api.example.test/v1/items", ""), "https://api.example.test/v1/items");
	assert.equal(resolveApiUrl("https://api.example.test/v1/items", "limit=10"), "https://api.example.test/v1/items?limit=10");
	assert.equal(resolveApiUrl("https://api.example.test/v1/items?lang=en", "limit=10"), "https://api.example.test/v1/items?lang=en&limit=10");
	assert.equal(resolveApiUrl("https://api.example.test/v1/items?lang=en", "?limit=10"), "https://api.example.test/v1/items?lang=en&limit=10");
	assert.equal(resolveApiUrl("https://api.example.test/v1/items", "/v2/orders?status=open"), "https://api.example.test/v2/orders?status=open");
	assert.throws(() => resolveApiUrl("https://api.example.test/v1/items", "//evil.test/steal"), /configured connector origin/);

	const previousConnectorsPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connstr-api-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	const saveConfigurations = STWConnectors.saveConfigurations;
	STWConnectors.saveConfigurations = async (configurations) => {
		await writeFile(connectorsPath, JSON.stringify(configurations));
	};
	try {
		const session = { roles: ["leaddeveloper"] };
		const call = (method, path, body) => handleWbolApi(new Request(`http://localhost/wbol/connectors${path}`, {
			method, headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		}), session);

		const created = await call("POST", "", {
			id: "shopdb", name: "Shop DB", language: "sql",
			connection: "mysql://alice:pasted-secret@db.example.test:3306/shop"
		});
		assert.equal(created.status, 201);
		const redacted = await created.json();
		assert.equal(redacted.connection, "mysql://alice@db.example.test:3306/shop");
		assert.equal(redacted.hasPassword, true);
		assert.equal("password" in redacted, false);
		assert.equal("type" in redacted, false);

		const storedAfterCreate = JSON.parse(await readFile(connectorsPath, "utf8"));
		assert.equal(storedAfterCreate[0].connection, "mysql://alice@db.example.test:3306/shop");
		assert.equal(storedAfterCreate[0].password, "pasted-secret");
		assert.equal("type" in storedAfterCreate[0], false);

		// Studio Edit form submits blank password="" when unchanged; secret must be preserved.
		const renamed = await call("PATCH", "/shopdb", {
			name: "Shop DB Renamed", language: "sql",
			connection: "mysql://alice@db.example.test:3306/shop", passwordEnv: "", password: ""
		});
		assert.equal(renamed.status, 200);
		assert.equal((await renamed.json()).hasPassword, true);
		const storedAfterPatch = JSON.parse(await readFile(connectorsPath, "utf8"));
		assert.equal(storedAfterPatch[0].password, "pasted-secret");

		// Switching to passwordEnv clears the inline password.
		const switched = await call("PATCH", "/shopdb", {
			name: "Shop DB Renamed", language: "sql",
			connection: "mysql://alice@db.example.test:3306/shop", passwordEnv: "SHOP_DB_PASSWORD", password: ""
		});
		assert.equal(switched.status, 200);
		const storedAfterEnv = JSON.parse(await readFile(connectorsPath, "utf8"));
		assert.equal(storedAfterEnv[0].passwordEnv, "SHOP_DB_PASSWORD");
		assert.equal("password" in storedAfterEnv[0], false);

		// Supplying both password and passwordEnv is rejected.
		assert.equal((await call("PATCH", "/shopdb", {
			password: "inline", passwordEnv: "SHOP_DB_PASSWORD"
		})).status, 400);

		const oauthCreated = await call("POST", "", {
			id: "erp-api", name: "ERP API", connection: "https://erp.example.test/odata",
			oauthTokenUrl: "https://identity.example.test/token",
			oauthClientId: "erp-client",
			oauthClientSecretEnv: "ERP_CLIENT_SECRET",
			oauthScope: "api://erp/.default",
			oauthCsrfTokenUrl: "https://erp.example.test/odata/",
			etagField: "_etag"
		});
		assert.equal(oauthCreated.status, 201);
		const oauthRedacted = await oauthCreated.json();
		assert.equal(oauthRedacted.oauth.clientSecretEnv, "ERP_CLIENT_SECRET");
		assert.equal(oauthRedacted.hasOAuthClientSecret, true);
		assert.equal("clientSecret" in oauthRedacted.oauth, false);
		const storedOAuth = JSON.parse(await readFile(connectorsPath, "utf8")).find((item) => item.id === "erp-api");
		assert.deepEqual(storedOAuth.oauth, {
			type: "client_credentials",
			tokenUrl: "https://identity.example.test/token",
			clientId: "erp-client",
			clientSecretEnv: "ERP_CLIENT_SECRET",
			clientAuthMethod: "client_secret_post",
			scope: "api://erp/.default",
			csrfTokenUrl: "https://erp.example.test/odata/"
		});
		assert.equal(storedOAuth.etagField, "_etag");
		storedOAuth.oauth.clientSecret = "must-not-be-returned";
		const connectorsWithMalformedSecret = JSON.parse(await readFile(connectorsPath, "utf8"));
		connectorsWithMalformedSecret[connectorsWithMalformedSecret.findIndex((item) => item.id === "erp-api")] = storedOAuth;
		await writeFile(connectorsPath, JSON.stringify(connectorsWithMalformedSecret));
		const listedOAuth = await call("GET", "");
		assert.doesNotMatch(await listedOAuth.text(), /must-not-be-returned/);
		delete storedOAuth.oauth.clientSecret;
		await writeFile(connectorsPath, JSON.stringify(connectorsWithMalformedSecret));
		const oauthCleared = await call("PATCH", "/erp-api", {
			oauthTokenUrl: "", oauthClientId: "", oauthClientSecretEnv: "", oauthScope: "",
			oauthResource: "", oauthCsrfTokenUrl: ""
		});
		assert.equal(oauthCleared.status, 200);
		assert.equal("oauth" in JSON.parse(await readFile(connectorsPath, "utf8")).find((item) => item.id === "erp-api"), false);
		assert.equal((await call("POST", "", {
			id: "unsafe-api", connection: "https://erp.example.test",
			oauth: {
				type: "client_credentials",
				tokenUrl: "https://identity.example.test/token",
				clientId: "erp-client",
				clientSecret: "must-not-be-persisted"
			}
		})).status, 400);
		assert.equal((await call("POST", "", {
			id: "off-origin-csrf-api", connection: "https://erp.example.test",
			oauth: {
				type: "client_credentials",
				tokenUrl: "https://identity.example.test/token",
				clientId: "erp-client",
				clientSecretEnv: "ERP_CLIENT_SECRET",
				csrfTokenUrl: "https://attacker.example.test/token"
			}
		})).status, 400);
	} finally {
		STWConnectors.saveConfigurations = saveConfigurations;
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("OAuth API connector authenticates requests and follows same-origin OData pages", async () => {
	const id = "oauth-odata-test";
	const unsafeId = `${id}-off-origin`;
	const basicId = `${id}-basic`;
	const envName = "WEBSPINNER_TEST_OAUTH_SECRET";
	const previousSecret = process.env[envName];
	const previousFetch = globalThis.fetch;
	const previousConnector = STWConnectors.connectors.get(id);
	const calls = [];
	process.env[envName] = "test-client-secret";
	STWConnectors.connectors.set(id, {
		id,
		type: "api",
		host: "https://erp.example.test/odata/items",
		etagField: "_etag",
		oauth: {
			type: "client_credentials",
			tokenUrl: "https://identity.example.test/token",
			clientId: "erp-client",
			clientSecretEnv: envName,
			resource: "https://erp.example.test/",
			csrfTokenUrl: "https://erp.example.test/odata/"
		}
	});
	globalThis.fetch = async (url, options = {}) => {
		const target = new URL(String(url));
		calls.push({ url: target.href, options });
		if (target.hostname === "identity.example.test") {
			const body = new URLSearchParams(options.body);
			assert.equal(options.method, "POST");
			assert.equal(options.redirect, "error");
			assert.equal(body.get("grant_type"), "client_credentials");
			assert.equal(body.get("client_id"), "erp-client");
			assert.equal(body.get("client_secret"), "test-client-secret");
			assert.equal(body.get("resource"), "https://erp.example.test/");
			return new Response(JSON.stringify({
				access_token: "test-access-token", token_type: "Bearer", expires_in: 3600
			}), { status: 200, headers: { "Content-Type": "application/json" } });
		}
		assert.equal(options.headers.get("Authorization"), "Bearer test-access-token");
		if (options.headers.get("X-CSRF-Token") === "Fetch") {
			return new Response("{}", {
				status: 200,
				headers: {
					"Content-Type": "application/json",
					"X-CSRF-Token": "test-csrf-token",
					"Set-Cookie": "SAP_SESSION=abc; Path=/; HttpOnly"
				}
			});
		}
		if (target.searchParams.has("$skiptoken")) {
			return new Response(JSON.stringify({ value: [{ id: "2" }] }), {
				status: 200, headers: { "Content-Type": "application/json" }
			});
		}
		if (options.method === "PATCH") {
			assert.equal(options.headers.get("X-CSRF-Token"), "test-csrf-token");
			assert.equal(options.headers.get("Cookie"), "SAP_SESSION=abc");
			assert.equal(options.headers.get("If-Match"), 'W/"3"');
			assert.deepEqual(JSON.parse(options.body), { id: "3", name: "Changed" });
			return new Response(JSON.stringify({ id: "3" }), {
				status: 200, headers: { "Content-Type": "application/json" }
			});
		}
		return new Response(JSON.stringify({
			value: [{ id: "1" }],
			"@odata.nextLink": "/odata/items?$skiptoken=page2"
		}), { status: 200, headers: { "Content-Type": "application/json" } });
	};
	try {
		const session = { placeholders: new Map() };
		const result = await STWConnectors.execute(session, {
			connector: id, query: "value", params: ""
		}, { throwOnError: true });
		assert.deepEqual(result.rows, [{ id: "1" }, { id: "2" }]);
		const action = await STWConnectors.executeAction(session, id, "/odata/items/3", "PATCH", {
			id: "3", name: "Changed", _etag: 'W/"3"'
		});
		assert.deepEqual(action.rows, [{ id: "3" }]);
		assert.equal(calls.filter((call) => new URL(call.url).hostname === "identity.example.test").length, 1);
		assert.equal(calls.filter((call) => new URL(call.url).hostname === "erp.example.test").length, 4);

		globalThis.fetch = async (url, options = {}) => {
			const target = new URL(String(url));
			assert.equal(options.headers.get("Authorization"), "Bearer test-access-token");
			if (target.searchParams.has("$v2page")) {
				return new Response(JSON.stringify({ d: { results: [{ id: "v2-2" }] } }), {
					status: 200, headers: { "Content-Type": "application/json" }
				});
			}
			return new Response(JSON.stringify({
				d: { results: [{ id: "v2-1" }], __next: "/odata/items?$v2page=2" }
			}), { status: 200, headers: { "Content-Type": "application/json" } });
		};
		const v2Result = await STWConnectors.execute(session, {
			connector: id, query: "d.results", params: "format=v2"
		}, { throwOnError: true });
		assert.deepEqual(v2Result.rows, [{ id: "v2-1" }, { id: "v2-2" }]);

		STWConnectors.connectors.set(basicId, {
			id: basicId,
			type: "api",
			host: "https://erp.example.test/odata/items",
			oauth: {
				type: "client_credentials",
				tokenUrl: "https://identity.example.test/token",
				clientId: "erp-client",
				clientSecretEnv: envName,
				clientAuthMethod: "client_secret_basic"
			}
		});
		globalThis.fetch = async (url, options = {}) => {
			const target = new URL(String(url));
			if (target.hostname === "identity.example.test") {
				assert.equal(options.headers.Authorization, `Basic ${Buffer.from("erp-client:test-client-secret").toString("base64")}`);
				const body = new URLSearchParams(options.body);
				assert.equal(body.get("grant_type"), "client_credentials");
				assert.equal(body.has("client_id"), false);
				assert.equal(body.has("client_secret"), false);
				return new Response(JSON.stringify({ access_token: "basic-access-token", expires_in: 3600 }), {
					status: 200, headers: { "Content-Type": "application/json" }
				});
			}
			assert.equal(options.headers.get("Authorization"), "Bearer basic-access-token");
			return new Response(JSON.stringify({ id: "basic" }), {
				status: 200, headers: { "Content-Type": "application/json" }
			});
		};
		const basicResult = await STWConnectors.execute(session, {
			connector: basicId, query: "$", params: ""
		}, { throwOnError: true });
		assert.deepEqual(basicResult.rows, [{ id: "basic" }]);

		STWConnectors.connectors.set(unsafeId, {
			id: unsafeId,
			type: "api",
			host: "https://erp.example.test/odata/items",
			oauth: {
				type: "client_credentials",
				tokenUrl: "https://identity.example.test/token",
				clientId: "erp-client",
				clientSecretEnv: envName,
				resource: "https://erp.example.test/"
			}
		});
		const beforeUnsafeFetches = calls.length;
		globalThis.fetch = async (url, options = {}) => {
			const target = new URL(String(url));
			calls.push({ url: target.href, options });
			if (target.hostname === "identity.example.test") {
				return new Response(JSON.stringify({ access_token: "unsafe-test-token", expires_in: 3600 }), {
					status: 200, headers: { "Content-Type": "application/json" }
				});
			}
			return new Response(JSON.stringify({
				value: [], "@odata.nextLink": "https://attacker.example.test/collect"
			}), { status: 200, headers: { "Content-Type": "application/json" } });
		};
		await assert.rejects(STWConnectors.execute(session, {
			connector: unsafeId, query: "value", params: ""
		}, { throwOnError: true }), /configured connector origin/);
		assert.equal(calls.slice(beforeUnsafeFetches).some((call) =>
			new URL(call.url).hostname === "attacker.example.test"), false);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousSecret === undefined) delete process.env[envName];
		else process.env[envName] = previousSecret;
		if (previousConnector) STWConnectors.connectors.set(id, previousConnector);
		else STWConnectors.connectors.delete(id);
		STWConnectors.connectors.delete(basicId);
		STWConnectors.connectors.delete(unsafeId);
	}
});

test("LeadDeveloper connector reconnect resets and attempts every configured connector", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const originalConnectDatabase = STWConnectors.connectDatabase;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connector-retry-"));
	const connectorsPath = join(directory, "connectors.json");
	const originalConfigurations = [
		{ id: "mysqlsample", name: "mysqlsample", connection: "mysql://portal@old-db.example.test/portal" },
		{ id: "pgsample", name: "pgsample", connection: "postgres://portal@pg.example.test/portal" }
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
				? { ...configuration, connection: "mysql://portal@new-db.example.test/portal" }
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

test("connector creation returns the underlying initialization error and restores connectors.json", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const originalConnectDatabase = STWConnectors.connectDatabase;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connector-init-error-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	STWConnectors.connectDatabase = async () => {
		throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string");
	};
	try {
		await STWConnectors.resetRuntime();
		await STWConnectors.initialize();
		const response = await handleWbolApi(new Request("http://localhost/wbol/connectors", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				id: "adventureworkslt",
				name: "AdventureWorksLT",
				language: "sql",
				connection: "postgres://localhost/postgres;user=postgres"
			})
		}), { roles: ["root"] });
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), {
			error: 'Connector "adventureworkslt" failed to initialize: SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string (previous configuration restored)'
		});
		assert.deepEqual(JSON.parse(await readFile(connectorsPath, "utf8")), []);
	} finally {
		await STWConnectors.resetRuntime();
		STWConnectors.connectDatabase = originalConnectDatabase;
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("database connector initialization reports a clear error when passwordEnv is unset", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const envVar = "WEBSPINNER_TEST_UNSET_DB_PASSWORD";
	const previousEnvVar = process.env[envVar];
	delete process.env[envVar];
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connector-missing-env-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	try {
		const resolved = resolveConnectorConfiguration({
			id: "adventureworkslt",
			connection: "postgres://localhost/adventureworkslt;user=webspinner",
			password: "stale-password",
			passwordEnv: envVar
		});
		assert.equal("password" in resolved, false);
		await STWConnectors.resetRuntime();
		await STWConnectors.initialize();
		const response = await handleWbolApi(new Request("http://localhost/wbol/connectors", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				id: "adventureworkslt",
				name: "AdventureWorksLT",
				language: "sql",
				connection: "postgres://localhost/adventureworkslt;user=webspinner",
				passwordEnv: envVar
			})
		}), { roles: ["root"] });
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), {
			error: `Connector "adventureworkslt" failed to initialize: Environment variable ${envVar} is not set (previous configuration restored)`
		});
		assert.deepEqual(JSON.parse(await readFile(connectorsPath, "utf8")), []);
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		if (previousEnvVar === undefined) delete process.env[envVar];
		else process.env[envVar] = previousEnvVar;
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

			const defaults = await STWConnectors.executeCrud(
				{ placeholders: new Map() }, { connector: type, query: "SELECT * FROM customers" },
				"insert", { id: "" }, "id"
			);
			assert.equal(defaults.keyValue, 42);
			if (type === "mysql") assert.match(statement, /INSERT INTO `customers` \(\) VALUES \(\)/);
			else if (type === "postgres") assert.match(statement, /DEFAULT VALUES RETURNING "id"/);
			else assert.match(statement, /OUTPUT INSERTED\.\[id\] DEFAULT VALUES/);
		}
	} finally {
		await STWConnectors.resetRuntime();
		if (previousPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("keyed forms show insert for a missing record and update/delete for an existing record", async () => {
	const form = new STWForm({
		uuid: "cud-form",
		layout: { en: "\\s('key=\"id\"')h e(';name') b(';stwinsert;db;SELECT id, name FROM people') b(';stwupdate;db;SELECT id, name FROM people') b(';stwdelete;db;SELECT * FROM people')" }
	});
	const session = { sessionId: "cud-form-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const empty = await form.render(null, session, { fields: ["id", "name"], rows: [] });
	assert.match(empty, /value="stwinsert"/);
	assert.doesNotMatch(empty, /value="stwupdate"|value="stwdelete"/);
	const existing = await form.render(null, session, { fields: ["id", "name"], rows: [{ id: 0, name: "Ada" }] });
	assert.doesNotMatch(existing, /value="stwinsert"/);
	assert.match(existing, /value="stwupdate"/);
	assert.match(existing, /value="stwdelete"/);
});

test("SQL tables do not generate an implicit update action without a connector and command", async () => {
	const getType = STWConnectors.getType;
	STWConnectors.getType = async () => "mysql";
	try {
		const table = new STWTable({
			uuid: "cud-sql-table", connector: "db",
			layout: { en: "\\s('key=\"id\"') l('Name')e(';name')" }
		});
		const session = { sessionId: "cud-table-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
		const html = await table.render(null, session, { fields: ["id", "name"], rows: [{ id: "1", name: "Ada" }] });
		assert.doesNotMatch(html, /data-stw-bulk-actions|value="stwupdate"/);
	} finally {
		STWConnectors.getType = getType;
	}
});

test("SQL CUD discovers fields from the supplied SELECT and uses the separately configured key", async () => {
	const initialize = STWConnectors.initialize;
	const calls = [];
	STWConnectors.initialize = async () => {};
	STWConnectors.connectors.set("cud-select", {
		type: "mysql",
		client: {
			execute: async (query, values) => {
				calls.push({ query, values });
				return query.includes("WHERE 1 = 0")
					? [[], [{ name: "name" }, { name: "age" }]]
					: [{ affectedRows: 1, insertId: 37 }, []];
			}
		}
	});
	const session = { placeholders: new Map() };
	const content = { connector: "cud-select", query: "SELECT name, age FROM people WHERE active = 1" };
	try {
		const inserted = await STWConnectors.executeCrud(session, content, "insert",
			{ ID: "", name: "O'Brien", age: "", weight: "ignored" }, "id");
		assert.equal(inserted.keyValue, 37);
		assert.match(calls[0].query, /FROM \(SELECT name, age FROM people WHERE active = 1\) AS stw_cud_fields WHERE 1 = 0/);
		assert.match(calls[1].query, /INSERT INTO `people` \(`name`, `age`\)/);
		assert.deepEqual(calls[1].values, ["O'Brien", ""]);
		await STWConnectors.executeCrud(session, content, "update",
			{ ID: "12", name: "Fred", weight: "ignored" }, "id");
		assert.match(calls.at(-1).query, /UPDATE `people` SET `name` = \? WHERE `id` = \?/);
		assert.deepEqual(calls.at(-1).values, ["Fred", "12"]);
		await STWConnectors.executeCrud(session, content, "delete", { ID: "12", name: "Fred" }, "id");
		assert.match(calls.at(-1).query, /DELETE FROM `people` WHERE `id` = \?/);
		assert.deepEqual(calls.at(-1).values, ["12"]);
		await assert.rejects(STWConnectors.executeCrud(session, content, "update", { id: "", name: "Fred" }, "id"), /Missing key/);
		await assert.rejects(STWConnectors.executeCrud(session, content, "delete", { name: "Fred" }, "id"), /Missing key/);
	} finally {
		STWConnectors.initialize = initialize;
		STWConnectors.connectors.delete("cud-select");
	}
});

test("SQL CUD stored procedures use form WBPL values and return the first insert result column", async () => {
	const initialize = STWConnectors.initialize;
	const calls = [];
	STWConnectors.initialize = async () => {};
	STWConnectors.connectors.set("cud-procedure", {
		type: "mysql",
		client: {
			execute: async (query) => {
				calls.push(query);
				return query.startsWith("CALL create_customer")
					? [[[{ generated: 73 }], { affectedRows: 1 }], [[{ name: "generated" }], undefined]]
					: [[{ affectedRows: 1 }], [undefined]];
			}
		}
	});
	const session = { placeholders: new Map([["@@stwlanguage", "en"]]) };
	const content = { layout: new Map([["en", new STWLayout("\\s('caption='<i>Customer</i>' key=\"customerNumber\"')")]]) };
	const formData = new FormData();
	formData.set("customerNumber", "12");
	formData.set("Name", "O'Brien");
	const router = new STWActionRouter();
	const context = {
		content, formData, session, url: "http://localhost/", req: { url: "http://localhost/" },
		args: ["cud-procedure", "CALL update_customer('@@customerNumber', '@@Name')"]
	};
	try {
		assert.equal((await router.execute({ ...context, action: "stwupdate" })).ok, true);
		assert.equal(calls[0], "CALL update_customer('12', 'O''Brien')");
		const inserted = await router.execute({
			...context, action: "stwinsert",
			args: ["cud-procedure", "CALL create_customer('@@Name')"]
		});
		assert.equal(inserted.ok, true);
		assert.equal(session.placeholders.get("@@stwkeyvalue"), 73);
		formData.set("customerNumber", "");
		const failed = await router.execute({ ...context, action: "stwdelete" });
		assert.equal(failed.ok, false);
		assert.match(failed.error.message, /Missing key field/);
		assert.equal(calls.length, 2);
		const missingResult = await router.execute({
			...context, action: "stwinsert",
			args: ["cud-procedure", "CALL no_key()"]
		});
		assert.equal(missingResult.ok, false);
		assert.match(missingResult.error.message, /executed but did not return the new key/);
		const missingArguments = await router.execute({
			...context, action: "stwinsert", args: [],
			content: { ...content, connector: "cud-procedure", query: "CALL create_customer('@@Name')" }
		});
		assert.equal(missingArguments.ok, false);
		assert.match(missingArguments.error.message, /explicit connector and command/);
	} finally {
		STWConnectors.initialize = initialize;
		STWConnectors.connectors.delete("cud-procedure");
	}
});

test("SQL Server and PostgreSQL procedure inserts expose their first result column", async () => {
	const initialize = STWConnectors.initialize;
	STWConnectors.initialize = async () => {};
	STWConnectors.connectors.set("cud-pg", {
		type: "postgres",
		client: { query: async () => ({ rowCount: 1, rows: [{ created: 9 }], fields: [{ name: "created" }] }) }
	});
	STWConnectors.connectors.set("cud-ms", {
		type: "mssql",
		client: { request: () => ({ query: async () => ({ recordset: [{ created: 10 }], rowsAffected: [1] }) }) }
	});
	try {
		for (const [connector, query, expected] of [
			["cud-pg", "CALL create_customer()", 9],
			["cud-ms", "EXEC create_customer", 10]
		]) {
			const result = await STWConnectors.executeCrud(
				{ placeholders: new Map() }, { connector, query }, "insert", {}, "id"
			);
			assert.equal(result.keyValue, expected);
		}
	} finally {
		STWConnectors.initialize = initialize;
		STWConnectors.connectors.delete("cud-pg");
		STWConnectors.connectors.delete("cud-ms");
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

test("WBLL block comments, table footers, wrapping L, and bare hidden inputs work accurately", async () => {
	const placeholders = new Map([["@@item", "Widget"], ["@@price", "12.50"], ["@@total", "25.00"], ["@@stwlanguage", "en"]]);
	const session = { sessionId: "wbll-bugs", placeholders, baseurl: "", tz: "UTC" };

	// Multiple block comments do not swallow tokens between them.
	const commentsHtml = (await new STWLayout("/* first */ t('Keep') /* second */").render([], placeholders, session)).HTML;
	assert.equal(commentsHtml, "Keep");

	// Table footer renders summary cells from l()'s third argument and stays empty when absent.
	const footerTable = new STWTable({
		uuid: "tbl-footer",
		subtype: "Table",
		layout: { en: "l('Item;;Total')f l('Price;price;@@total')f" }
	});
	const footerHtml = await footerTable.render(null, session, {
		fields: ["item", "price"],
		rows: [{ item: "Widget", price: "12.50" }]
	});
	assert.match(footerHtml, /<tfoot><tr><td>Total<\/td><td>25\.00<\/td><\/tr><\/tfoot>/);

	// Keyed row-edit table aligns tfoot with a leading empty cell.
	const keyedFooter = new STWLayout("\\s('key=\"id\"') l('Item')f l('Price;;@@total')e b(';stwupdate')");
	const keyedFootHtml = (await keyedFooter.render(["item", "price"], placeholders, session, "tfoot", "tbl-kf")).HTML;
	assert.equal(keyedFootHtml, "<tr><td></td><td></td><td>25.00</td></tr>");

	// Without any third argument on l(), tfoot stays empty.
	const noFooter = new STWLayout("l('Item')f l('Price')f");
	assert.equal((await noFooter.render(["item", "price"], placeholders, session, "tfoot", "tbl-nf")).HTML, "");

	// l() wraps with `for`, and removed uppercase L() throws a syntax error.
	const lowerLabel = (await new STWLayout("l('Item')e").render(["item"], placeholders, session)).HTML;
	assert.match(lowerLabel, /^<label for="stwE0">Item<input id="stwE0"/);
	assert.throws(() => new STWLayout("L('Item')e"), SyntaxError);

	// Bare h consumes the active field name and value instead of name="null".
	const bareHidden = (await new STWLayout("h").render(["item"], placeholders, session)).HTML;
	assert.match(bareHidden, /<input[^>]*name="item"[^>]*value="Widget"[^>]*type="hidden">/);
});

test("WBLL e supports numeric and date masks as well as inline and connector datalists", async () => {
	const placeholders = new Map([
		["@@rent", "1234.5"],
		["@@created", "2025-11-30T14:30:00Z"],
		["@@city", "Milan"],
		["@@stwlanguage", "en"]
	]);
	const session = { placeholders, baseurl: "", tz: "UTC" };

	const decimalInput = (await new STWLayout("e('#,##0.00;rent;450.00')").render([], placeholders, session)).HTML;
	assert.match(decimalInput, /type="number"/);
	assert.match(decimalInput, /step="0\.01"/);
	assert.match(decimalInput, /inputmode="decimal"/);
	assert.match(decimalInput, /name="rent"/);
	assert.match(decimalInput, /value="450\.00"/);

	const intInput = (await new STWLayout("e('#,##0;count;5')").render([], placeholders, session)).HTML;
	assert.match(intInput, /type="number"[^>]*step="1"[^>]*inputmode="numeric"/);

	const dateInput = (await new STWLayout("e('yyyy-MM-dd;created')").render([], placeholders, session)).HTML;
	assert.match(dateInput, /type="date"/);
	const dtInput = (await new STWLayout("e('yyyy-MM-dd HH:mm;created')").render([], placeholders, session)).HTML;
	assert.match(dtInput, /type="datetime-local"/);
	const timeInput = (await new STWLayout("e('HH:mm;created')").render([], placeholders, session)).HTML;
	assert.match(timeInput, /type="time"/);
	const monthInput = (await new STWLayout("e('yyyy-MM;created')").render([], placeholders, session)).HTML;
	assert.match(monthInput, /type="month"/);

	// Inline arity-1 datalist skips the arity slot and escapes options.
	const inlineList = (await new STWLayout("e(';city;Milan;1;Milan;Paris;A & B')").render([], placeholders, session)).HTML;
	assert.match(inlineList, /<datalist id="stwE0_options"><option value="Milan"><\/option><option value="Paris"><\/option><option value="A &amp; B"><\/option><\/datalist>/);
	assert.match(inlineList, /<input[^>]*list="stwE0_options"/);
	assert.doesNotMatch(inlineList, /<option value="1">/);

	// Connector-backed 1-column datalist works and rejects multi-column results.
	const connList = (await new STWLayout('e(\';city;Milan;json;[{"name":"Milan"},{"name":"Berlin"}]\')').render([], placeholders, session)).HTML;
	assert.match(connList, /<datalist id="stwE0_options"><option value="Milan"><\/option><option value="Berlin"><\/option><\/datalist>/);
	await assert.rejects(
		new STWLayout('e(\';city;;json;[{"a":"1","b":"2"}]\')').render([], placeholders, session),
		/one column/
	);
});

test("WBLL c, r, i, and n handle inline choices, escaping, checked state, and connector queries", async () => {
	const placeholders = new Map([
		["@@bits", "5"],
		["@@tags", "a,c"],
		["@@status", "1"],
		["@@code", "2"],
		["@@stwlanguage", "en"]
	]);
	const session = { placeholders, baseurl: "", tz: "UTC" };

	// Inline arity-1 checkbox checks bitmask bits (5 = 1 + 4 -> first and third).
	const bitmask = (await new STWLayout("c('bits;@@bits;1;Read;Write;Exec')").render([], placeholders, session)).HTML;
	assert.match(bitmask, /type="checkbox" value="1" checked> Read/);
	assert.match(bitmask, /type="checkbox" value="2"> Write/);
	assert.match(bitmask, /type="checkbox" value="4" checked> Exec/);

	// Inline arity-2 checkbox checks comma-separated selections.
	const multiInline = (await new STWLayout("c('tags;@@tags;2;a;Alpha;b;Beta;c;Gamma')").render([], placeholders, session)).HTML;
	assert.match(multiInline, /type="checkbox" value="a" checked> Alpha/);
	assert.match(multiInline, /type="checkbox" value="b"> Beta/);
	assert.match(multiInline, /type="checkbox" value="c" checked> Gamma/);

	// Grouped inline arity-3 checkboxes escape onchange attribute and check multiple selections.
	const groupedInline = (await new STWLayout("c('tags;@@tags;3;a;A & 1;Grp & 1;b;B;Grp & 1;c;C;Grp 2')").render([], placeholders, session)).HTML;
	assert.match(groupedInline, /onchange="[^"]*&quot;hidden&quot;[^"]*"/);
	assert.match(groupedInline, /<legend>Grp &amp; 1<\/legend>/);
	assert.match(groupedInline, /type="checkbox" value="a" checked> A &amp; 1/);
	assert.match(groupedInline, /type="checkbox" value="b"> B/);
	assert.match(groupedInline, /type="checkbox" value="c" checked> C/);

	// c() renders normal two-state checkboxes while C() marks tristate checkboxes with data-stw-tristate.
	const normalStandalone = (await new STWLayout("c('flag;true')").render([], placeholders, session)).HTML;
	assert.match(normalStandalone, /type="checkbox"/);
	assert.doesNotMatch(normalStandalone, /data-stw-tristate/);
	const tristateStandalone = (await new STWLayout("C('visibility;;')").render([], placeholders, session)).HTML;
	assert.match(tristateStandalone, /type="checkbox"/);
	assert.match(tristateStandalone, /data-stw-tristate/);
	const tristateMulti = (await new STWLayout("C('tags;@@tags;2;a;Alpha;b;Beta')").render([], placeholders, session)).HTML;
	assert.doesNotMatch(tristateMulti, /<input type="hidden"[^>]*data-stw-tristate/);
	assert.match(tristateMulti, /type="checkbox" value="a" data-stw-tristate checked> Alpha/);
	assert.match(tristateMulti, /type="checkbox" value="b" data-stw-tristate> Beta/);

	// i and n support inline arities 1 and 2 as well as 1- and 2-column connector queries, including inside anchors.
	const iArity1 = (await new STWLayout("i('1;img0.png;img1.png')\\a('alt=\"State\"')").render(["status"], placeholders, session)).HTML;
	assert.equal(iArity1, '<img alt="State" src="img1.png">');
	const iArity2 = (await new STWLayout("i('2;1;one.png;2;two.png')").render(["code"], placeholders, session)).HTML;
	assert.equal(iArity2, '<img src="two.png">');
	const iConn = (await new STWLayout('i(\'json;[{"id":"1","url":"a.png"},{"id":"2","url":"b.png"}]\')').render(["code"], placeholders, session)).HTML;
	assert.equal(iConn, '<img src="b.png">');

	const nConn = (await new STWLayout('n(\'json;[{"id":"1","label":"Active"},{"id":"2","label":"Inactive"}]\')').render(["code"], placeholders, session)).HTML;
	assert.equal(nConn, "Inactive");
	const nConn1 = (await new STWLayout('n(\'json;[{"label":"Low"},{"label":"Medium"}]\')').render(["status"], placeholders, session)).HTML;
	assert.equal(nConn1, "Medium");

	const anchorN = (await new STWLayout('a(\'/item\')n(\'json;[{"id":"2","label":"Inactive"}]\')').render(["code"], placeholders, session)).HTML;
	assert.equal(anchorN, '<a href="/item">Inactive</a>');
	const anchorI = (await new STWLayout('a(\'/item\')i(\'json;[{"id":"2","url":"b.png"}]\')').render(["code"], placeholders, session)).HTML;
	assert.equal(anchorI, '<a href="/item"><img src="b.png"></a>');

	await assert.rejects(
		new STWLayout('n(\'json;[{"a":"1","b":"2","c":"3"}]\')').render(["code"], placeholders, session),
		/one to two columns/
	);
	await assert.rejects(
		new STWLayout('i(\'json;[{"a":"1","b":"2","c":"3"}]\')').render(["code"], placeholders, session),
		/one to two columns/
	);
});

test("disabled and enabled layout settings disable inputs in forms and map symbols to read-only equivalents in tables", async () => {
	const row = {
		id: "7",
		amount: "1234.5",
		secret: "top-secret",
		notes: "Line 1\r\nLine 2\nLine <3>",
		role: "2",
		tags: "a,b",
		flags: "5",
		choice: "b",
		active: "1",
		doc: "report.pdf"
	};
	const fields = ["id", "amount", "secret", "notes", "role", "tags", "flags", "choice", "active", "doc"];
	const session = { sessionId: "disabled-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	const bodyLayout = [
		"l('ID')h",
		"l('Amount')e('#,##0.00')",
		"l('Secret')w",
		"l('Notes')m",
		"l('Role')d(';;2;1;Admin;2;Editor')",
		"l('Tags')s(';;2;a;Alpha;b;Beta;c;Gamma')",
		"l('Flags')c(';;1;Read;Write;Exec')",
		"l('Choice')r(';;2;a;One;b;Two')",
		"l('Active')c",
		"l('Doc')u",
		"b(';stwupdate')b(';stwdelete')b(';stwinsert')b('.;stwsearch')"
	].join(" ");

	for (const flag of ['disabled', 'disabled="true"', 'enabled="false"', 'enabled="0"']) {
		const form = new STWForm({
			uuid: "frm-disabled",
			subtype: "Form",
			layout: { en: `\\s('${flag}') ${bodyLayout}` }
		});
		const formHtml = await form.render(null, session, { fields, rows: [row] });
		// In non-table contents, downgraded fields render inside <output aria-live="off"> elements while h, u, and action buttons are omitted.
		assert.doesNotMatch(formHtml, /<input[^>]*name="id"/);
		assert.match(formHtml, /<label for="stwE1">Amount<output id="stwE1" name="amount" aria-live="off">1,234\.50<\/output><\/label>/);
		assert.match(formHtml, /<label for="stwE2">Secret<output id="stwE2" name="secret" aria-live="off">top-secret<\/output><\/label>/);
		assert.match(formHtml, /<label for="stwE3">Notes<output id="stwE3" name="notes" class="stwMultiline" aria-live="off">Line 1<br>Line 2<br>Line &lt;3&gt;<\/output><\/label>/);
		assert.match(formHtml, /<label for="stwE4">Role<output id="stwE4" name="role" aria-live="off">Editor<\/output><\/label>/);
		assert.match(formHtml, /<label for="stwE5">Tags<output id="stwE5" name="tags" aria-live="off">Alpha, Beta<\/output><\/label>/);
		assert.doesNotMatch(formHtml, /<input[^>]*type="file"/);
		assert.doesNotMatch(formHtml, /<textarea\b|<select\b|<input[^>]*name="amount"|<input[^>]*type="password"/);
		// c & r remain rendered as disabled inputs (including standalone c)
		assert.match(formHtml, /type="checkbox" value="1" checked disabled> Read/);
		assert.match(formHtml, /type="checkbox" value="2" disabled> Write/);
		assert.match(formHtml, /type="checkbox" value="4" checked disabled> Exec/);
		assert.match(formHtml, /type="radio" value="b" checked disabled> Two/);
		assert.match(formHtml, /<input[^>]*name="active"[^>]*\bdisabled\b[^>]*type="checkbox">/);
		// Action buttons are omitted in disabled forms.
		assert.doesNotMatch(formHtml, /<button\b/);

		const table = new STWTable({
			uuid: "tbl-disabled",
			subtype: "Table",
			layout: { en: `\\s('key="id" ${flag}') ${bodyLayout}` }
		});
		const tableHtml = await table.render(null, session, { fields, rows: [row] });
		const tableMarkup = /<table>([\s\S]*?)<\/table>/.exec(tableHtml)?.[1] || "";
		const tbody = /<tbody>([\s\S]*?)<\/tbody>/.exec(tableMarkup)?.[1] || "";
		assert.match(tbody, /<td><\/td><td>1,234\.50<\/td><td>top-secret<\/td><td>Line 1<br>Line 2<br>Line &lt;3&gt;<\/td><td>Editor<\/td><td>Alpha, Beta<\/td>/);
		assert.match(tbody, /type="checkbox" value="1" checked disabled> Read/);
		assert.match(tbody, /type="radio" value="b" checked disabled> Two/);
		assert.match(tbody, /<input[^>]*name="active"[^>]*\bdisabled\b[^>]*type="checkbox">/);
		assert.match(tbody, /<td><\/td><\/tr>$/);
		// Disabled table suppresses edit/insert/bulk/search UI and action buttons.
		assert.doesNotMatch(tableMarkup, /stwTableEditRow|stwTableEditTemplate|data-stw-insert-row|data-stw-bulk-row|data-stw-bulk-actions|value="stwsearch"|value="stwupdate"/);
		assert.doesNotMatch(tbody, /<input[^>]*name="amount"|<input[^>]*type="password"|<textarea\b|<select\b|<input[^>]*type="file"|<input[^>]*name="id"/);
	}

	// Explicitly enabled settings (disabled="false", enabled="true", enabled="1") keep forms and tables editable.
	for (const flag of ['disabled="false"', 'enabled="true"', 'enabled="1"']) {
		const form = new STWForm({
			uuid: "frm-enabled",
			subtype: "Form",
			layout: { en: `\\s('${flag}') l('Amount')e('#,##0.00') l('Doc')u b(';stwupdate')` }
		});
		const formHtml = await form.render(null, session, { fields: ["amount", "doc"], rows: [row] });
		assert.match(formHtml, /<input[^>]*type="number"[^>]*name="amount"/);
		assert.doesNotMatch(formHtml, /<input[^>]*name="amount"[^>]*\bdisabled\b/);
		assert.match(formHtml, /<input[^>]*type="file"/);
		assert.match(formHtml, /<button[^>]*value="stwupdate"/);

		const table = new STWTable({
			uuid: "tbl-enabled",
			subtype: "Table",
			layout: { en: `\\s('key="id" ${flag}') l('Amount')e b(';stwupdate')` }
		});
		const tableHtml = await table.render(null, session, { fields: ["amount"], rows: [row] });
		assert.match(tableHtml, /stwTableEditRow/);
		assert.match(tableHtml, /value="stwupdate"/);
	}
});

test("exclusive ai_agent role serves structured JSON blueprints without live data and feeds peer Studio AI Assistants", async () => {
	const previousUsers = process.env.USERS;
	const previousPeers = process.env.AGENT_PEERS;
	const previousAllowAi = process.env.ALLOW_AI;
	const previousToken = process.env.STW_ASSISTANT_TOKEN;
	const previousCommand = STWConnectors.command;
	const previousQuery = STWConnectors.query;
	const directory = await mkdtemp(join(tmpdir(), "stw-agent-community-"));
	const portal = new STWPortal({
		uuid: "xCommunityPortal000001",
		langs: ["en", "it"],
		name: { en: "Catalog Portal", it: "Portale Catalogo" },
		metadata: { en: "# Catalog Portal\nShared e-commerce scaffolding." }
	});
	const sharedArea = new STWArea({
		uuid: "aCommunityArea00000001",
		name: { en: "Catalog", it: "Catalogo" },
		slug: { en: "catalog", it: "catalogo" },
		metadata: { en: "<section><purpose>Product browsing</purpose></section>" },
		visibility: { ai_agent: true }
	});
	const sharedPage = new STWPage({
		uuid: "pCommunityPage00000001",
		name: { en: "Products" },
		slug: { en: "products" },
		metadata: { en: "## Products\nSearchable catalog table." },
		visibility: { ai_agent: true }
	});
	const sharedTable = new STWTable({
		uuid: "cCommunityTable0000001",
		subtype: "Table",
		section: "main",
		sequence: 1,
		connector: "erp",
		query: "SELECT secret_col, price FROM private_secret_table WHERE secret = 'topsecret'",
		params: "category=@cat",
		name: { en: "Product List" },
		slug: { en: "list" },
		metadata: { en: "Lists products with formatted prices." },
		layout: { en: "\\s('key=\"id\" caption=\"Products\"') l('Code')f l('Price')e('#,##0.00;price') l('Status')d('status;;2;1;Active;2;Archived') b('.;stwsearch') b('/;stwupdate')" },
		visibility: { ai_agent: true }
	});
	const privateArea = new STWArea({
		uuid: "aCommunityPrivate00001",
		name: { en: "HR" },
		slug: { en: "hr" },
		visibility: { user: true }
	});
	const privatePage = new STWPage({
		uuid: "pCommunityPrivate00001",
		name: { en: "Internal HR" },
		slug: { en: "salaries" }
	});
	sharedPage.children.push(sharedTable);
	sharedTable.parent = sharedPage;
	sharedArea.children.push(sharedPage);
	sharedPage.parent = sharedArea;
	privateArea.children.push(privatePage);
	privatePage.parent = privateArea;
	portal.children.push(sharedArea, privateArea);
	sharedArea.parent = portal;
	privateArea.parent = portal;
	for (const el of [portal, sharedArea, sharedPage, sharedTable, privateArea, privatePage]) STWIndex.set(el.uuid, el);

	try {
		process.env.USERS = join(directory, "users.json");
		process.env.AGENT_PEERS = join(directory, "agent-peers.json");
		process.env.ALLOW_AI = "true";
		process.env.STW_ASSISTANT_TOKEN = "x".repeat(40);

		// Exclusive role resolution: ai_agent never implies user and cannot combine with other roles.
		assert.deepEqual(resolveRoles(["ai_agent"]), ["ai_agent"]);
		assert.deepEqual(resolveRoles(["ai_agent", "user", "developer"]), ["ai_agent"]);
		await assert.rejects(STWSecurity.createUser("bad-agent", "Bad", "secret", ["ai_agent", "user"], ""), /cannot be combined/);
		await STWSecurity.createUser("peer-bot", "Peer Bot", "agent-pass-123", ["ai_agent"], "");
		await STWSecurity.createUser("human-dev", "Human Dev", "human-pass-123", ["developer"], "");

		// Connectors must NEVER be executed while serving ai_agent requests.
		STWConnectors.command = async () => { throw new Error("Live connector command must not run for ai_agent"); };
		STWConnectors.query = async () => { throw new Error("Live connector query must not run for ai_agent"); };

		const guestSession = new STWSession("guest-for-basic", {}, portal);
		const basicHeader = (u, p) => ({ Authorization: `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}` });

		// Human/developer credentials are rejected on Basic Auth (401).
		const rejectedHuman = await handleHttp(
			new Request("http://peer.test/", { headers: basicHeader("human-dev", "human-pass-123") }),
			guestSession,
			"guest-for-basic"
		);
		assert.equal(rejectedHuman.status, 401);

		// Authenticated ai_agent receives stw.agent.v1 JSON blueprint at portal root and page paths.
		const rootRes = await handleHttp(
			new Request("http://peer.test/", { headers: basicHeader("peer-bot", "agent-pass-123") }),
			guestSession,
			"guest-for-basic"
		);
		assert.equal(rootRes.status, 200);
		assert.equal(rootRes.headers.get("x-stw-agent-contract"), "stw.agent.v1");
		const rootJson = await rootRes.json();
		assert.equal(rootJson.contract, "stw.agent.v1");
		assert.equal(rootJson.portal.name, "Catalog Portal");
		assert.deepEqual(rootJson.element.children.map((c) => c.slug), ["catalog"]);

		const pageRes = await handleHttp(
			new Request("http://peer.test/catalog/products", { headers: basicHeader("peer-bot", "agent-pass-123") }),
			guestSession,
			"guest-for-basic"
		);
		assert.equal(pageRes.status, 200);
		const pageJson = await pageRes.json();
		assert.equal(pageJson.element.metadata, "## Products\nSearchable catalog table.");
		assert.equal(pageJson.contents.length, 1);
		const tableBp = pageJson.contents[0];
		assert.equal(tableBp.subtype, "Table");
		assert.match(tableBp.scaffolding.layout, /caption="Products"/);
		assert.deepEqual(tableBp.scaffolding.parameters.request, ["cat"]);
		assert.deepEqual(tableBp.scaffolding.actions.map((a) => a.action), ["stwsearch", "stwupdate"]);
		assert.equal(tableBp.schema.fields.find((f) => f.name === "price").kind, "number");
		assert.equal(tableBp.schema.syntheticExample.price, 123.45);
		assert.equal(tableBp.schema.syntheticExample.status, "1");
		// Zero live data, SQL queries, passwords, or users leak in the contract.
		const serialized = JSON.stringify(pageJson);
		assert.doesNotMatch(serialized, /private_secret_table|topsecret|agent-pass-123|human-dev/);

		// User-only area/page is invisible to ai_agent (404), and writes are forbidden (403).
		const hiddenRes = await handleHttp(
			new Request("http://peer.test/hr/salaries", { headers: basicHeader("peer-bot", "agent-pass-123") }),
			guestSession,
			"guest-for-basic"
		);
		assert.equal(hiddenRes.status, 404);
		const writeRes = await handleHttp(
			new Request("http://peer.test/catalog/products", { method: "POST", headers: basicHeader("peer-bot", "agent-pass-123") }),
			guestSession,
			"guest-for-basic"
		);
		assert.equal(writeRes.status, 403);

		// LeadDeveloper registers the peer portal via /wbol/agent-peers; password is redacted on GET.
		const leadReq = (path, method, body, roles = ["leaddeveloper"]) => handleWbolApi(
			new Request(`http://localhost/wbol/${path}`, {
				method,
				headers: body === undefined ? {} : { "Content-Type": "application/json" },
				body: body === undefined ? undefined : JSON.stringify(body)
			}),
			{ roles, portal }
		);
		assert.equal((await leadReq("agent-peers", "POST", { id: "partner", name: "Partner", url: "http://peer.test", user: "peer-bot", password: "agent-pass-123" }, ["administrator"])).status, 403);
		const addedPeer = await leadReq("agent-peers", "POST", {
			id: "partner",
			name: "Partner Catalog",
			url: "http://peer.test",
			user: "peer-bot",
			password: "agent-pass-123"
		});
		assert.equal(addedPeer.status, 201);
		const addedJson = await addedPeer.json();
		assert.equal(addedJson.hasPassword, true);
		assert.equal("password" in addedJson, false);

		// Developer can list redacted peers, and Studio AI Assistant fetches peer blueprints into chat payload.
		const devList = await (await leadReq("agent-peers", "GET", undefined, ["developer"])).json();
		assert.equal(devList.length, 1);
		assert.equal("password" in devList[0], false);

		const localDevSession = new STWSession("local-dev", {}, portal);
		localDevSession.roles = ["developer", "user"];
		let capturedChatBody = null;
		const peerFetch = async (url, init = {}) => {
			if (String(url).startsWith("http://peer.test")) {
				return handleHttp(new Request(url, { method: init.method || "GET", headers: init.headers }), new STWSession("ephemeral", {}, portal), "ephemeral");
			}
			capturedChatBody = JSON.parse(init.body);
			return new Response(JSON.stringify({ answer: "Learned from Partner Catalog.", changes: {} }), {
				status: 200,
				headers: { "Content-Type": "application/json" }
			});
		};
		const peersRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/peers?peer=partner&path=/catalog/products"),
			localDevSession,
			{ fetchImpl: peerFetch, collectSchemas: async () => [] }
		);
		assert.equal(peersRes.status, 200);
		const peersPayload = await peersRes.json();
		assert.equal(peersPayload.blueprint.contents[0].subtype, "Table");

		const chatRes = await handleAssistantApi(
			new Request("http://localhost/wbol/assistant/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ consent: true, message: "Borrow the catalog table pattern", peerPath: "/catalog/products" })
			}),
			localDevSession,
			{ fetchImpl: peerFetch, collectSchemas: async () => [] }
		);
		assert.equal(chatRes.status, 200);
		assert.ok(Array.isArray(capturedChatBody.peers));
		assert.equal(capturedChatBody.peers[0].id, "partner");
		assert.equal(capturedChatBody.peers[0].contents[0].subtype, "Table");
		assert.doesNotMatch(JSON.stringify(capturedChatBody), /agent-pass-123|private_secret_table/);
	} finally {
		STWConnectors.command = previousCommand;
		STWConnectors.query = previousQuery;
		if (previousUsers === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsers;
		if (previousPeers === undefined) delete process.env.AGENT_PEERS;
		else process.env.AGENT_PEERS = previousPeers;
		if (previousAllowAi === undefined) delete process.env.ALLOW_AI;
		else process.env.ALLOW_AI = previousAllowAi;
		if (previousToken === undefined) delete process.env.STW_ASSISTANT_TOKEN;
		else process.env.STW_ASSISTANT_TOKEN = previousToken;
		for (const el of [portal, sharedArea, sharedPage, sharedTable, privateArea, privatePage]) STWIndex.delete(el.uuid);
		await rm(directory, { recursive: true, force: true });
	}
});

test("metadata validates CIA governance indices and policies, rolls them up in stw.agent.v1, and powers Studio's manifest form", async () => {
	const previousUsers = process.env.USERS;
	const previousPeers = process.env.AGENT_PEERS;
	const previousAllowAi = process.env.ALLOW_AI;
	const previousToken = process.env.STW_ASSISTANT_TOKEN;
	const directory = await mkdtemp(join(tmpdir(), "stw-governance-manifest-"));
	const portal = new STWPortal({
		uuid: "xGovPortal000000000001",
		langs: ["en"],
		name: { en: "Enterprise Portal" },
		metadata: { en: JSON.stringify({ purpose: "Corporate operations", availability: 2, policies: ["GDPR"] }) }
	});
	const area = new STWArea({
		uuid: "aGovArea00000000000001",
		name: { en: "Finance" },
		slug: { en: "finance" },
		metadata: { en: JSON.stringify({ purpose: "Finance area", privacy: 2, security: 2, policies: ["GDPR", "trade-policy"] }) },
		visibility: { developer: true, ai_agent: true }
	});
	const page = new STWPage({
		uuid: "pGovPage00000000000001",
		name: { en: "Expenses" },
		slug: { en: "expenses" },
		metadata: { en: JSON.stringify({ purpose: "Travel expense claims", privacy: 3 }) },
		visibility: { developer: true, ai_agent: true }
	});
	const content = new STWTable({
		uuid: "cGovTable0000000000001",
		subtype: "Table",
		section: "main",
		sequence: 1,
		name: { en: "Expense Claims" },
		slug: { en: "claims" },
		metadata: {
			en: JSON.stringify({
				purpose: "Expense ledger feeding finance dashboards",
				privacy: 4,
				security: 3,
				availability: 4,
				domain: "finance",
				policies: [
					{ id: "GDPR", category: "regulatory", summary: "Retain receipts per tax law" },
					{ id: "travel-policy", category: "travel", summary: "Receipts required over 50 EUR" }
				],
				tags: ["expenses", "kpi"]
			})
		},
		layout: { en: "l('Amount')e('#,##0.00;amount') b(';stwupdate')" },
		visibility: { developer: true, ai_agent: true }
	});
	page.children.push(content);
	content.parent = page;
	area.children.push(page);
	page.parent = area;
	portal.children.push(area);
	area.parent = portal;
	for (const el of [portal, area, page, content]) STWIndex.set(el.uuid, el);

	try {
		process.env.USERS = join(directory, "users.json");
		process.env.AGENT_PEERS = join(directory, "agent-peers.json");
		process.env.ALLOW_AI = "true";
		process.env.STW_ASSISTANT_TOKEN = "y".repeat(40);
		await STWSecurity.createUser("gov-agent", "Gov Agent", "gov-secret-1", ["ai_agent"], "");

		// Validation via PATCH /wbol/:uuid rejects invalid privacy/security/availability/policies.
		const devSession = { sessionId: "gov-dev", user: "dev", roles: ["developer", "user"], placeholders: new Map([["@@stwlanguage", "en"]]), portal };
		const patchMeta = (meta) => handleWbolApi(new Request(`http://localhost/wbol/${page.uuid}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ metadata: typeof meta === "string" ? meta : JSON.stringify(meta) })
		}), devSession);
		assert.equal((await patchMeta({ privacy: 6 })).status, 400);
		assert.equal((await patchMeta({ security: -1 })).status, 400);
		assert.equal((await patchMeta({ availability: 2.5 })).status, 400);
		assert.equal((await patchMeta({ privacy: "3" })).status, 400);
		assert.equal((await patchMeta({ policies: "GDPR" })).status, 400);
		assert.equal((await patchMeta({ policies: [{ category: "travel" }] })).status, 400);
		assert.equal((await patchMeta({ tags: ["ok", ""] })).status, 400);
		assert.equal((await patchMeta({
			purpose: "Travel expense claims",
			privacy: 3,
			security: 2,
			availability: 2,
			policies: [{ id: "service-sla", category: "service" }],
			tags: ["travel"]
		})).status, 200);

		// Roll-up in stw.agent.v1: page inherits max(privacy=4, security=3, availability=4) and union of policies (preferring structured GDPR).
		const authHeader = { Authorization: `Basic ${Buffer.from("gov-agent:gov-secret-1").toString("base64")}` };
		const pageRes = await handleHttp(
			new Request("http://gov.test/finance/expenses", { headers: authHeader }),
			new STWSession("gov-guest", {}, portal),
			"gov-guest"
		);
		assert.equal(pageRes.status, 200);
		const bp = await pageRes.json();
		assert.equal(bp.element.governance.privacy, 4);
		assert.equal(bp.element.governance.security, 3);
		assert.equal(bp.element.governance.availability, 4);
		const policyIds = bp.element.governance.policies.map((p) => typeof p === "string" ? p : p.id).sort();
		assert.deepEqual(policyIds, ["GDPR", "service-sla", "travel-policy"]);
		const gdpr = bp.element.governance.policies.find((p) => typeof p === "object" && p.id === "GDPR");
		assert.equal(gdpr.category, "regulatory");
		// Portal root rolls up across the area/page/content subtree too.
		assert.equal(bp.portal.governance.privacy, 4);
		assert.equal(bp.portal.governance.security, 3);
		assert.equal(bp.portal.governance.availability, 4);
		assert.ok(bp.portal.governance.policies.some((p) => p === "trade-policy" || p.id === "trade-policy"));

		// Verify Studio's Element metadata content in stwStudio.wbol parses cleanly and manages key=value and key=array pairs.
		const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
		const studioWbol = WBOL(studioXml);
		const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);
		const metaContentDef = findNode(studioWbol, "c3K5qDV2B2M7YXc4kUzTwll");
		assert.ok(metaContentDef, "Element metadata content exists in stwStudio.wbol");
		const metaLayout = new STWLayout(metaContentDef.layout.en);
		const encodedInitial = encodeURIComponent(JSON.stringify({
			author: "alice",
			created: "2026-01-01T00:00:00Z",
			purpose: "Old purpose",
			privacy: 2,
			policies: ["GDPR"],
			tags: ["core"],
			region: "EU",
			regions: ["IT", "DE"]
		}));
		const formPlaceholders = new Map([
			["@@stwlanguage", "en"],
			["@@uuid", page.uuid],
			["@@metadata", ""],
			["@@metadataencoded", encodedInitial],
			["@@metadatalocked", "false"],
			["@stwblocktoken", "tok"]
		]);
		const renderedEditable = (await metaLayout.render([], formPlaceholders, devSession)).HTML;
		assert.match(renderedEditable, /name="metadata"/);
		assert.match(renderedEditable, /data-stw-manifest-field="purpose"/);
		assert.match(renderedEditable, /data-stw-manifest-field="privacy"/);
		assert.match(renderedEditable, /data-stw-manifest-field="domain"/);
		assert.match(renderedEditable, /data-stw-metadata-manifest/);
		assert.doesNotMatch(renderedEditable, /<script\b/i);
		// Locked/readonly mode disables metadata inputs, omits submit button, and flags data-stw-readonly="true".
		const lockedPlaceholders = new Map(formPlaceholders);
		lockedPlaceholders.set("@@metadatalocked", "true");
		const renderedReadonly = (await metaLayout.render([], lockedPlaceholders, devSession)).HTML;
		assert.match(renderedReadonly, /<output\b[^>]*data-stw-manifest-field="purpose"[^>]*aria-live="off"/);
		assert.doesNotMatch(renderedReadonly, /<input\b/);
		assert.doesNotMatch(renderedReadonly, /<button\b/);
		assert.match(renderedReadonly, /data-stw-readonly="true"/);

		// Execute _stwStudioMetadataInit in a lightweight DOM harness to verify manifest serialization.
		const scriptStart = studioXml.indexOf("const _STW_MANIFEST_SCALES");
		const scriptEnd = studioXml.indexOf("function _stwStudioVisibilityRolesInit()");
		assert.ok(scriptStart > 0 && scriptEnd > scriptStart);
		const manifestScript = studioXml.slice(scriptStart, scriptEnd);
		const makeEl = (tag, attrs = {}) => {
			const el = {
				tagName: tag.toUpperCase(),
				className: attrs.className || "",
				textContent: attrs.textContent || "",
				value: "",
				type: "",
				placeholder: "",
				disabled: false,
				selected: false,
				parentNode: null,
				dataset: { ...(attrs.dataset || {}) },
				attributes: new Map(Object.entries(attrs.attributes || {})),
				children: [],
				listeners: new Map(),
				append(...nodes) {
					for (const n of nodes) {
						n.parentNode = this;
						this.children.push(n);
					}
				},
				replaceChildren(...nodes) {
					this.children = [];
					this.append(...nodes);
				},
				before(...nodes) {
					if (!this.parentNode) return;
					const idx = this.parentNode.children.indexOf(this);
					if (idx < 0) return;
					for (const n of nodes) n.parentNode = this.parentNode;
					this.parentNode.children.splice(idx, 0, ...nodes);
				},
				remove() {
					if (!this.parentNode) return;
					const idx = this.parentNode.children.indexOf(this);
					if (idx >= 0) this.parentNode.children.splice(idx, 1);
					this.parentNode = null;
				},
				cloneNode(deep) {
					const copy = makeEl(this.tagName, {
						className: this.className,
						textContent: this.textContent,
						dataset: this.dataset,
						attributes: Object.fromEntries(this.attributes)
					});
					if (deep) {
						for (const ch of this.children) copy.append(ch.cloneNode(true));
					}
					return copy;
				},
				matches(sel) {
					if (sel === 'input[name="metadata"]') return this === hiddenInput;
					let m = /^\[data-stw-manifest-field="([^"]+)"\]$/.exec(sel);
					if (m) return this.dataset.stwManifestField === m[1];
					m = /^\[data-stw-policy-field="([^"]+)"\]$/.exec(sel);
					if (m) return this.dataset.stwPolicyField === m[1];
					if (sel === "[data-stw-manifest-policies]") return this.attributes.has("data-stw-manifest-policies");
					if (sel === "[data-stw-manifest-tags]") return this.attributes.has("data-stw-manifest-tags");
					if (sel === "[data-stw-manifest-add-policy]") return this.attributes.has("data-stw-manifest-add-policy");
					if (sel === "[data-stw-manifest-add-tag]") return this.attributes.has("data-stw-manifest-add-tag");
					if (sel === "[data-stw-tag-input]") return this.attributes.has("data-stw-tag-input");
					if (sel === "[data-stw-manifest-remove]") return this.attributes.has("data-stw-manifest-remove");
					return false;
				},
				addEventListener(ev, fn) { this.listeners.set(ev, fn); },
				removeAttribute(k) { this.attributes.delete(k); },
				querySelector(sel) {
					if (sel === 'input[name="metadata"]') return hiddenInput;
					const m = /^\[data-stw-manifest-field="([^"]+)"\]$/.exec(sel);
					if (m && this === formEl) return scalarEls[m[1]] ?? null;
					for (const ch of this.children) {
						if (ch.matches(sel)) return ch;
						const hit = ch.querySelector(sel);
						if (hit) return hit;
					}
					return null;
				},
				closest(sel) { return sel === "form" ? formEl : null; }
			};
			return el;
		};
		const makeTpl = (root) => ({ content: { firstElementChild: root } });
		const buildManifestGridTpl = () => {
			const grid = makeEl("div", { className: "stwManifestGrid" });
			const polRow = makeEl("div", { className: "stwManifestRow" });
			const polBox = makeEl("div", { className: "stwManifestArray", attributes: { "data-stw-manifest-policies": "" } });
			polBox.append(makeEl("button", { className: "stwManifestBtn", textContent: "+ Add policy", attributes: { "data-stw-manifest-add-policy": "" } }));
			polRow.append(makeEl("span", { className: "stwManifestKey", textContent: "policies" }), polBox);
			const tagRow = makeEl("div", { className: "stwManifestRow" });
			const tagBox = makeEl("div", { className: "stwManifestArray", attributes: { "data-stw-manifest-tags": "" } });
			tagBox.append(makeEl("button", { className: "stwManifestBtn", textContent: "+ Add tag", attributes: { "data-stw-manifest-add-tag": "" } }));
			tagRow.append(makeEl("span", { className: "stwManifestKey", textContent: "tags" }), tagBox);
			grid.append(polRow, tagRow);
			return makeTpl(grid);
		};
		const buildPolicyItemTpl = () => {
			const item = makeEl("div", { className: "stwManifestPolicyItem" });
			item.append(
				makeEl("input", { dataset: { stwPolicyField: "id" } }),
				makeEl("select", { dataset: { stwPolicyField: "category" } }),
				makeEl("input", { dataset: { stwPolicyField: "summary" } }),
				makeEl("input", { dataset: { stwPolicyField: "uri" } }),
				makeEl("button", { className: "stwManifestBtn", textContent: "Remove", attributes: { "data-stw-manifest-remove": "" } })
			);
			return makeTpl(item);
		};
		const buildTagItemTpl = () => {
			const item = makeEl("div", { className: "stwManifestArrayItem" });
			item.append(
				makeEl("input", { attributes: { "data-stw-tag-input": "" } }),
				makeEl("button", { className: "stwManifestBtn", textContent: "Remove", attributes: { "data-stw-manifest-remove": "" } })
			);
			return makeTpl(item);
		};
		const templates = {
			stwTplManifestGrid: buildManifestGridTpl(),
			stwTplManifestPolicyItem: buildPolicyItemTpl(),
			stwTplManifestTagItem: buildTagItemTpl(),
			stwTplManifestProvenance: makeTpl(makeEl("div", { className: "stwManifestProvenance" }))
		};
		const hiddenInput = makeEl("input");
		const formEl = makeEl("form");
		const scalarEls = {
			purpose: makeEl("input"),
			privacy: makeEl("select"),
			security: makeEl("select"),
			availability: makeEl("select"),
			domain: makeEl("input"),
			owner: makeEl("input")
		};
		const hostEl = makeEl("span");
		hostEl.dataset = { stwReadonly: "false", stwMetadata: encodedInitial };
		const ctx = {
			document: {
				querySelectorAll: (sel) => sel === "[data-stw-metadata-manifest]" ? [hostEl] : [],
				getElementById: (id) => templates[id] || null
			}
		};
		runInNewContext(manifestScript + "\n_stwStudioMetadataInit();", ctx);
		assert.equal(scalarEls.purpose.value, "Old purpose");
		assert.equal(scalarEls.privacy.value, "2");
		const synced = JSON.parse(hiddenInput.value);
		assert.equal(synced.author, "alice");
		assert.equal(synced.purpose, "Old purpose");
		assert.equal(synced.privacy, 2);
		assert.deepEqual(synced.policies, ["GDPR"]);
		assert.deepEqual(synced.tags, ["core"]);
		assert.equal(synced.region, "EU");
		assert.deepEqual(synced.regions, ["IT", "DE"]);

		// Mutate project-defined key=value (privacy) and key=array (policies, tags) entries; no custom key adder exists.
		const grid = hostEl.children[0];
		assert.equal(hostEl.children.some((c) => c.className === "stwManifestAdder"), false);
		scalarEls.privacy.value = "4";
		scalarEls.privacy.listeners.get("change")();
		const policiesRow = grid.children.find((r) => r.children[0].textContent === "policies");
		const addPolicyBtn = policiesRow.children[1].children.at(-1);
		addPolicyBtn.listeners.get("click")({ preventDefault() {} });
		const updatedPoliciesRow = hostEl.children[0].children.find((r) => r.children[0].textContent === "policies");
		const newPolicyItem = updatedPoliciesRow.children[1].children[1];
		newPolicyItem.children[0].value = "travel-policy";
		newPolicyItem.children[0].listeners.get("input")();
		newPolicyItem.children[1].value = "travel";
		newPolicyItem.children[1].listeners.get("change")();
		const updated = JSON.parse(hiddenInput.value);
		assert.equal(updated.privacy, 4);
		assert.deepEqual(updated.policies, ["GDPR", { id: "travel-policy", category: "travel" }]);
		// Pre-existing project/external keys are preserved untouched without exposing key-management UI.
		assert.equal(updated.region, "EU");
		assert.deepEqual(updated.regions, ["IT", "DE"]);
	} finally {
		if (previousUsers === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsers;
		if (previousPeers === undefined) delete process.env.AGENT_PEERS;
		else process.env.AGENT_PEERS = previousPeers;
		if (previousAllowAi === undefined) delete process.env.ALLOW_AI;
		else process.env.ALLOW_AI = previousAllowAi;
		if (previousToken === undefined) delete process.env.STW_ASSISTANT_TOKEN;
		else process.env.STW_ASSISTANT_TOKEN = previousToken;
		for (const el of [portal, area, page, content]) STWIndex.delete(el.uuid);
		await rm(directory, { recursive: true, force: true });
	}
});

test("Graph renders Markov process SVG with nodes, curved opposing edges, self-loops, modals, and CUD editability", async () => {
	const session = { sessionId: "graph-session", placeholders: new Map([["@@stwlanguage", "en"]]), langs: ["en"], baseurl: "localhost", tz: "UTC" };
	const records = {
		fields: ["id", "spec", "target", "note"],
		rows: [
			{ id: "1", spec: "node; 100,100; Sunny", target: "/contents/text", note: "Clear sky state" },
			{ id: "2", spec: "node; Rainy; 300,100; Rainy", target: "/contents/chart", note: "Rainy state" },
			{ id: "3", spec: "edge; Sunny->Rainy; 0.3", target: "/contents/bpmn", note: "Sunny to Rainy" },
			{ id: "4", spec: "edge; Rainy->Sunny; 0.4", target: "", note: "Rainy to Sunny" },
			{ id: "5", spec: "edge; Sunny->Sunny; 0.7", target: "/contents/list", note: "Stays Sunny" }
		]
	};

	// Read-only graph using per-element o('@@target')p('id;@@id'): clicking any element invokes the target content as a modal shortcut via WebSocket PATCH.
	const readonlyGraph = new STWGraph({
		uuid: "graph-ro",
		subtype: "Graph",
		layout: { en: "\\s('field=\"spec\"') o('@@target')p('id;@@id')" }
	});
	const roHtml = await readonlyGraph.render(null, session, records);
	const roEncoded = roHtml.match(/data-stw-graph="([^"]+)"/)[1];
	const roData = JSON.parse(Buffer.from(roEncoded, "base64").toString("utf8"));
	assert.equal(roData.nodes.length, 2);
	assert.equal(roData.edges.length, 3);
	assert.equal(roData.edges[1].HTML, "");
	assert.equal(roData.editable.update, false);
	assert.equal(roData.editable.insert, false);

	// Execute fnSTWGraph in a lightweight DOM harness to verify SVG paths, circles, arrowheads, pan/zoom, and o() modal shortcut PATCH.
	const windowListeners = new Map();
	const wsSent = [];
	const makeNode = (tag) => {
		const attrs = new Map();
		const listeners = new Map();
		const el = {
			tagName: tag.toUpperCase(),
			textContent: "",
			title: "",
			value: "",
			hidden: false,
			open: false,
			style: {},
			dataset: {},
			children: [],
			setAttribute(k, v) { attrs.set(k, String(v)); },
			getAttribute(k) { return attrs.get(k); },
			append(...items) { this.children.push(...items); },
			addEventListener(ev, fn) { listeners.set(ev, fn); },
			getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 300 }; },
			listeners,
			attrs,
			showModal() { this.open = true; },
			close() { this.open = false; },
			querySelector(sel) {
				if (sel === "svg.stwGraphCanvas") return svgEl;
				if (sel === ".stwGraphToolbar") return toolbarEl;
				if (sel === "dialog.stwGraphDialog") return dialogEl;
				if (sel === ".stwGraphDialogTitle") return dialogTitleEl;
				if (sel === ".stwGraphDialogBody") return dialogBodyEl;
				if (sel === ".stwGraphDialogClose") return dialogCloseEl;
				return null;
			},
			set innerHTML(val) { this._html = val; if (val === "") this.children = []; },
			get innerHTML() { return this._html || ""; }
		};
		return el;
	};
	const svgEl = makeNode("svg");
	const toolbarEl = makeNode("div");
	const dialogEl = makeNode("dialog");
	const dialogTitleEl = makeNode("strong");
	const dialogBodyEl = makeNode("div");
	const dialogCloseEl = makeNode("button");
	const rootEl = makeNode("div");
	rootEl.dataset.stwGraph = roEncoded;
	const scriptEl = { parentElement: rootEl };
	const setupRoots = [];
	const scriptMatch = roHtml.match(/<script name="STWGraph" onload="([^"]+)">([\s\S]*?)<\/script>/);
	const ctx = {
		atob, TextDecoder, Uint8Array, CSS: { escape: (s) => s },
		stwWS: { readyState: 1, send(msg) { wsSent.push(JSON.parse(msg)); } },
		window: {
			location: { search: "?lang=en" },
			addEventListener(ev, fn) { windowListeners.set(ev, fn); },
			removeEventListener(ev) { windowListeners.delete(ev); }
		},
		document: {
			createElement: makeNode,
			createElementNS: (_ns, tag) => makeNode(tag)
		},
		_stwSetupContent: async (el) => { setupRoots.push(el); }
	};
	runInNewContext(scriptMatch[2], ctx);
	ctx.fnSTWGraph(scriptEl);

	// Toolbar has zoom in, zoom out, and reset controls (no CUD insert buttons when read-only).
	assert.deepEqual(toolbarEl.children.map((b) => b.textContent), ["+", "−", "⟲"]);
	const initialVb = svgEl.getAttribute("viewBox");
	// Wheel zoom and canvas drag pan update viewBox; reset restores it.
	svgEl.listeners.get("wheel")({ deltaY: -100, clientX: 200, clientY: 150, preventDefault() {} });
	assert.notEqual(svgEl.getAttribute("viewBox"), initialVb);
	svgEl.listeners.get("pointerdown")({ button: 0, clientX: 100, clientY: 100, target: {} });
	windowListeners.get("pointermove")({ clientX: 150, clientY: 120 });
	windowListeners.get("pointerup")();
	toolbarEl.children[2].listeners.get("click")();
	assert.equal(svgEl.getAttribute("viewBox"), initialVb);

	const edgeLayer = svgEl.children[1];
	const nodeLayer = svgEl.children[2];
	assert.equal(nodeLayer.children.length, 2);
	assert.equal(edgeLayer.children.length, 3);
	// Opposing edges Sunny->Rainy and Rainy->Sunny use curved Q paths with arrowheads; Sunny->Sunny uses cubic C loop.
	const edgePaths = edgeLayer.children.map((g) => g.children[0].getAttribute("d"));
	assert.match(edgePaths[0], /^M .* Q /);
	assert.match(edgePaths[1], /^M .* Q /);
	assert.match(edgePaths[2], /^M .* C /);
	assert.match(edgeLayer.children[0].children[0].getAttribute("marker-end"), /^url\(#stwGraphArrow-graph-ro\)$/);

	// Clicking nodes/edges with o('@@target')p('id;@@id') sends a native modal shortcut PATCH over stwWS (no duplicate stwGraphDialog).
	nodeLayer.children[0].listeners.get("click")();
	nodeLayer.children[1].listeners.get("click")();
	edgeLayer.children[0].listeners.get("click")();
	assert.equal(dialogEl.open, false);
	assert.deepEqual(wsSent, [
		{ method: "PATCH", resource: "/contents/text?id=1", options: { placeholder: "", section: "modal" }, search: "?lang=en" },
		{ method: "PATCH", resource: "/contents/chart?id=2", options: { placeholder: "", section: "modal" }, search: "?lang=en" },
		{ method: "PATCH", resource: "/contents/bpmn?id=3", options: { placeholder: "", section: "modal" }, search: "?lang=en" }
	]);
	// Edge with empty target has no click handler.
	assert.equal(edgeLayer.children[1].listeners.has("click"), false);

	// Promoting a caption-less embedded content to section="modal" via ref adds a closable fallback <h1>.
	const promotedTarget = new STWContent({
		uuid: "c-modal-target",
		subtype: "List",
		name: { en: "Details" },
		section: "",
		visibility: { guest: true, user: true },
		layout: { en: "t('Hello modal')" }
	});
	promotedTarget.isVisible = () => 1;
	promotedTarget.render = async () => "Hello modal";
	const modalRes = await promotedTarget.serve(
		null,
		{ ...session, roles: ["guest"], isMemberOf: () => true },
		{ uuid: "c-modal-target", section: "modal", sequence: 0, cssClass: "", isVisible: () => 1 }
	);
	const modalPayload = await modalRes.json();
	assert.equal(modalPayload.section, "modal");
	assert.doesNotMatch(modalPayload.body, /stwDialogExpand/);
	assert.match(modalPayload.body, /<h1>Details <i class="fa-light fa-xmark"[^>]*onclick="this\.closest\('dialog'\)\.close\(\)"/);

	// Editable graph: presence of b(';stwupdate') and b(';stwinsert') enables editing; disabled turns it off.
	const editableGraph = new STWGraph({
		uuid: "graph-ed",
		subtype: "Graph",
		layout: { en: "\\s('field=\"spec\" key=\"id\" mode=\"edit\"') h('id;@@id') l('Spec')e(';spec;@@spec') l('Note')e(';note;@@note') b(';stwupdate') b(';stwinsert') b(';stwdelete')" }
	});
	const edHtml = await editableGraph.render(null, session, records);
	const edData = JSON.parse(Buffer.from(edHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(edData.editable.update, true);
	assert.equal(edData.editable.insert, true);
	assert.equal(edData.editable.delete, true);
	assert.match(edData.insertHTML, /value="stwinsert"/);

	const disabledGraph = new STWGraph({
		uuid: "graph-dis",
		subtype: "Graph",
		layout: { en: "\\s('field=\"spec\" key=\"id\" mode=\"edit\" disabled') l('Note')e(';note;@@note') b(';stwupdate') b(';stwinsert')" }
	});
	const disHtml = await disabledGraph.render(null, session, records);
	const disData = JSON.parse(Buffer.from(disHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(disData.editable.update, false);
	assert.equal(disData.editable.insert, false);
	assert.doesNotMatch(disData.nodes[0].HTML, /<button\b/);
	assert.match(disData.nodes[0].HTML, /<output\b[^>]*name="note"[^>]*>Clear sky state<\/output>/);
	assert.doesNotMatch(disData.nodes[0].HTML, /<input\b/);

	// Auto-layout when coordinates are omitted and validation errors for invalid configs/descriptors.
	const autoGraph = new STWGraph({ uuid: "graph-auto", subtype: "Graph", layout: { en: "\\s('field=\"spec\"')" } });
	const autoHtml = await autoGraph.render(null, session, {
		fields: ["spec"],
		rows: [{ spec: { type: "node", id: "A", label: "Alpha" } }, { spec: { type: "node", id: "B" } }, { spec: { type: "edge", from: "A", to: "B", label: "go" } }]
	});
	const autoData = JSON.parse(Buffer.from(autoHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.ok(Number.isFinite(autoData.nodes[0].x) && Number.isFinite(autoData.nodes[1].x));
	await assert.rejects(new STWGraph({ uuid: "g1", subtype: "Graph", layout: { en: "" } }).render(null, session, records), /field setting/);
	await assert.rejects(autoGraph.render(null, session, { fields: ["spec"], rows: [{ spec: "edge; A->Missing; 1" }] }), /unknown source node/);

	// Calendar honors the unified field setting for event dates.
	const cal = new STWCalendar({ uuid: "cal-field", subtype: "Calendar", layout: { en: "\\s('mode=\"month\" field=\"starts_at\" date=\"2026-11-18\"')v(';;@@title')" } });
	const calHtml = await cal.render(null, session, { fields: ["starts_at", "title"], rows: [{ starts_at: "2026-11-18T10:00:00Z", title: "Launch" }] });
	assert.match(calHtml, /Launch/);
});

test("Studio Explorer and Query Builder use authenticated /wbol endpoints without NODE_LAUNCHER", async () => {
	const devSession = {
		user: "dev",
		roles: ["developer"],
		placeholders: new PlaceholderMap([
			["@@stwlanguage", "en"],
			["@@stwdefaultlanguage", "en"],
			["@@stwlogin", "dev"],
			["@@stwloginid", "1"]
		])
	};
	const nonDevSession = { user: "viewer", roles: ["seo"], placeholders: new PlaceholderMap() };

	// 1. Studio file tree endpoint: auth, method check, tree structure, and connector="wbol" execution.
	assert.equal((await handleWbolApi(new Request("http://localhost/wbol/studio-files/tree"), nonDevSession)).status, 403);
	assert.equal((await handleWbolApi(new Request("http://localhost/wbol/studio-files/tree", { method: "POST" }), devSession)).status, 405);
	const treeRes = await handleWbolApi(new Request("http://localhost/wbol/studio-files/tree"), devSession);
	assert.equal(treeRes.status, 200);
	const fileTree = await treeRes.json();
	assert.deepEqual(Object.keys(fileTree).slice(0, 2), ["icon", "name"]);
	assert.equal(fileTree.name, "public");
	assert.ok(Array.isArray(fileTree.children));
	assert.ok(!fileTree.children.some(child => child.name.startsWith(".")));
	const wbolTreeRecords = await STWConnectors.execute(devSession, {
		connector: "wbol",
		params: "/studio-files/tree",
		query: "$"
	}, { throwOnError: true });
	assert.deepEqual(wbolTreeRecords.fields.slice(0, 2), ["icon", "name"]);
	assert.equal(wbolTreeRecords.rows[0].name, "public");

	// 2. Query Builder schema & run endpoints: auth, CSRF protection, and in-process DB execution.
	assert.equal((await handleWbolApi(new Request("http://localhost/wbol/query-builder/schema?connector=wbol"), nonDevSession)).status, 403);
	assert.equal((await handleWbolApi(new Request("http://localhost/wbol/query-builder/run"), nonDevSession)).status, 403);
	assert.equal((await handleWbolApi(new Request("http://localhost/wbol/query-builder/run?stwqb=e30"), devSession)).status, 405);

	const emptySchema = await (await handleWbolApi(new Request("http://localhost/wbol/query-builder/schema?connector="), devSession)).json();
	assert.equal(emptySchema.id, "none");
	assert.deepEqual(Object.keys(emptySchema).slice(0, 2), ["icon", "name"]);

	const previousDeployed = process.env.DEPLOYED;
	const previousLauncher = process.env.NODE_LAUNCHER;
	const previousGetConfigs = STWConnectors.getConfigurations;
	const previousInit = STWConnectors.initialize;
	const previousGetMysql = STWConnectors.getMySqlConnection;
	const hadMysql = STWConnectors.connectors.has("qb_mysql");
	const previousMysql = STWConnectors.connectors.get("qb_mysql");
	const fakeMysqlConn = {
		type: "mysql",
		client: {
			query: async (sql) => {
				if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
					return [[{ name: "customers", kind: "BASE TABLE" }], []];
				}
				if (sql.includes("INFORMATION_SCHEMA.COLUMNS")) {
					return [[
						{ tbl: "customers", col: "id", dtype: "int", nullable: "NO", ckey: "PRI" },
						{ tbl: "customers", col: "name", dtype: "varchar", nullable: "YES", ckey: "" }
					], []];
				}
				return [[{ id: 1, name: "Acme", note: null }], [{ name: "id" }, { name: "name" }, { name: "note" }]];
			},
			end: async () => {}
		}
	};
	process.env.DEPLOYED = "true";
	process.env.NODE_LAUNCHER = "";
	STWConnectors.getConfigurations = async () => [{
		id: "qb_mysql",
		name: "mysqlsample",
		connection: "mysql://user@localhost/sample"
	}];
	STWConnectors.initialize = async () => {};
	STWConnectors.getMySqlConnection = async (id) => id === "qb_mysql" ? fakeMysqlConn : null;
	STWConnectors.connectors.set("qb_mysql", fakeMysqlConn);
	try {
		const schemaSession = {
			...devSession,
			placeholders: new PlaceholderMap([...devSession.placeholders, ["@connector", "qb_mysql"]])
		};
		const schemaRecords = await STWConnectors.execute(schemaSession, {
			connector: "wbol",
			params: "/query-builder/schema?connector=@connector",
			query: "$"
		}, { throwOnError: true });
		assert.deepEqual(schemaRecords.fields.slice(0, 2), ["icon", "name"]);
		assert.equal(schemaRecords.rows[0].name, "mysqlsample");
		assert.equal(schemaRecords.rows[0].children[0].children[0].name, "customers");
		assert.equal(schemaRecords.rows[0].children[0].children[0].children.length, 2);

		// Initial empty Query Builder results (no @stwqb) returns 0 rows.
		const initialRun = await STWConnectors.execute(devSession, {
			connector: "wbol",
			params: "/query-builder/run?stwqb=@stwqb",
			query: "$"
		}, { throwOnError: true });
		assert.deepEqual(initialRun.rows, []);

		// Internal connector="wbol" execution runs the SQL query in-process without NODE_LAUNCHER.
		const encoded = Buffer.from(JSON.stringify({
			connector: "qb_mysql",
			command: "SELECT * FROM customers WHERE [name LIKE '%@txt%']",
			params: "",
			placeholders: { "@txt": "Ac" }
		}), "utf8").toString("base64url");
		const runSession = {
			...devSession,
			placeholders: new PlaceholderMap([...devSession.placeholders, ["@stwqb", encoded]])
		};
		const runRecords = await STWConnectors.execute(runSession, {
			connector: "wbol",
			params: "/query-builder/run?stwqb=@stwqb",
			query: "$"
		}, { throwOnError: true });
		assert.deepEqual(runRecords.fields, ["id", "name", "note"]);
		assert.equal(runRecords.rows[0].name, "Acme");
		assert.match(runRecords.rows[0].note, /NULL/);

		// External HTTP POST works with JSON body.
		const postRes = await handleWbolApi(new Request("http://localhost/wbol/query-builder/run", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ connector: "json", command: '[{"ok":true}]', params: "", placeholders: {} })
		}), devSession);
		assert.equal(postRes.status, 200);
		assert.deepEqual(await postRes.json(), [{ ok: true }]);
	} finally {
		if (previousDeployed === undefined) delete process.env.DEPLOYED; else process.env.DEPLOYED = previousDeployed;
		if (previousLauncher === undefined) delete process.env.NODE_LAUNCHER; else process.env.NODE_LAUNCHER = previousLauncher;
		STWConnectors.getConfigurations = previousGetConfigs;
		STWConnectors.initialize = previousInit;
		STWConnectors.getMySqlConnection = previousGetMysql;
		if (hadMysql) STWConnectors.connectors.set("qb_mysql", previousMysql);
		else STWConnectors.connectors.delete("qb_mysql");
	}

	// 3. stwStudio.wbol uses connector="wbol" (no connector="node") and parses cleanly as XML.
	const studioXml = await readFile("webbaselets/stwStudio.wbol", "utf8");
	assert.doesNotMatch(studioXml, /connector="node"/);
	assert.match(studioXml, /parameters="\/studio-files\/tree"/);
	assert.match(studioXml, /parameters="\/query-builder\/schema\?connector=@connector"/);
	assert.match(studioXml, /parameters="\/query-builder\/run\?stwqb=@stwqb"/);
	const parsedStudio = new DOMParser().parseFromString(studioXml, "application/xml");
	assert.equal(parsedStudio.getElementsByTagName("parsererror").length, 0);
});

test("Area and Page shortcuts resolve mounted routes, inheritance, breadcrumbs, menus, and WBLL UUID links with canonical fallback", async () => {
	const ids = {
		portal: "wAreaPageShortcutTest01",
		home: "pAreaPageShortcutHome01",
		portalHeader: "cAreaPageShortcutHead01",
		support: "aAreaPageShortcutSupp01",
		supportSide: "cAreaPageShortcutSide01",
		ticketsMount: "aAreaPageShortcutMnt001",
		ticketsMount2: "aAreaPageShortcutMnt002",
		profileMount: "pAreaPageShortcutProf01",
		stwc: "aAreaPageShortcutStwc01",
		stwcBanner: "cAreaPageShortcutStwB01",
		tickets: "aAreaPageShortcutTick01",
		ticketsMenu: "cAreaPageShortcutMenu01",
		ticketsNew: "cAreaPageShortcutNew001",
		ticketsList: "pAreaPageShortcutList01",
		ticketsListBody: "cAreaPageShortcutBody01",
		ticketsDetail: "pAreaPageShortcutDet001",
		account: "aAreaPageShortcutAcct01",
		profile: "pAreaPageShortcutPrfT01",
		profileForm: "cAreaPageShortcutPrfF01"
	};
	const portal = new STWPortal({
		uuid: ids.portal,
		type: "Portal",
		mainpage: ids.home,
		langs: ["en", "it"],
		name: { en: "Portal", it: "Portale" },
		slug: { en: "", it: "" },
		visibility: { guest: true, user: true, root: true },
		children: [
			{
				uuid: ids.portalHeader, type: "Content", subtype: "Text", section: "header", sequence: "1",
				name: { en: "Header" }, slug: { en: "header" }, visibility: { user: true }
			},
			{
				uuid: ids.home, type: "Page", name: { en: "Home", it: "Home" }, slug: { en: "home", it: "home" },
				visibility: { guest: true, user: true }
			},
			{
				uuid: ids.support, type: "Area",
				name: { en: "Support", it: "Assistenza" }, slug: { en: "support", it: "assistenza" },
				visibility: { user: true },
				children: [
					{
						uuid: ids.supportSide, type: "Content", subtype: "Text", section: "rightPanel", sequence: "1",
						name: { en: "Support Side" }, slug: { en: "support-side" }, visibility: { user: true }
					},
					{
						uuid: ids.ticketsMount, type: "Area", ref: ids.tickets,
						name: { en: "Tickets", it: "Segnalazioni" }, slug: { en: "tickets", it: "segnalazioni" },
						visibility: { user: true }
					}
				]
			},
			{
				uuid: ids.ticketsMount2, type: "Area", ref: ids.tickets,
				name: { en: "Ops Tickets", it: "Ticket Ops" }, slug: { en: "ops-tickets", it: "ticket-ops" },
				visibility: { user: true }
			},
			{
				uuid: ids.profileMount, type: "Page", ref: ids.profile,
				name: { en: "Profile", it: "Profilo" }, slug: { en: "profile", it: "profilo" },
				visibility: { user: true }
			},
			{
				uuid: ids.stwc, type: "Area",
				name: { en: "STW Commons" }, slug: { en: "stwc" },
				visibility: { user: true },
				children: [
					{
						uuid: ids.stwcBanner, type: "Content", subtype: "Text", section: "leftPanel", sequence: "9",
						name: { en: "STWC Banner" }, slug: { en: "stwc-banner" }, visibility: { user: true }
					},
					{
						uuid: ids.tickets, type: "Area", mainpage: ids.ticketsList,
						name: { en: "Tickets", it: "Tickets" }, slug: { en: "tickets", it: "tickets" },
						visibility: { guest: false, user: true },
						children: [
							{
								uuid: ids.ticketsMenu, type: "Content", subtype: "Menus", section: "leftPanel", sequence: "1",
								name: { en: "Tickets Menu" }, slug: { en: "tickets-menu" },
								options: [
									{ name: { en: "List" }, ref: ids.ticketsList },
									{ name: { en: "Detail" }, ref: ids.ticketsDetail }
								]
							},
							{
								uuid: ids.ticketsNew, type: "Content", subtype: "Form", section: "modal",
								name: { en: "New Ticket", it: "Nuovo Ticket" }, slug: { en: "new", it: "nuovo" }
							},
							{
								uuid: ids.ticketsList, type: "Page",
								name: { en: "List", it: "Elenco" }, slug: { en: "list", it: "elenco" },
								children: [
									{
										uuid: ids.ticketsListBody, type: "Content", subtype: "Text", section: "main", sequence: "1",
										name: { en: "Ticket List" }, slug: { en: "ticket-list" }
									}
								]
							},
							{
								uuid: ids.ticketsDetail, type: "Page",
								name: { en: "Detail", it: "Dettaglio" }, slug: { en: "detail", it: "dettaglio" }
							}
						]
					},
					{
						uuid: ids.account, type: "Area",
						name: { en: "Account" }, slug: { en: "account" },
						visibility: { user: true },
						children: [
							{
								uuid: ids.profile, type: "Page",
								name: { en: "Profile" }, slug: { en: "profile" },
								children: [
									{
										uuid: ids.profileForm, type: "Content", subtype: "Form", section: "main", sequence: "1",
										name: { en: "Profile Form" }, slug: { en: "profile-form" }
									}
								]
							}
						]
					}
				]
			}
		]
	});

	const makeSession = (lang = "en", roles = ["user"], mountTrail = null) => ({
		sessionId: "area-page-shortcut-session",
		portal,
		roles,
		mountTrail,
		placeholders: new Map([["@@stwlanguage", lang], ["@@stwdefaultlanguage", "en"]])
	});

	try {
		const enSession = makeSession("en");
		const itSession = makeSession("it");

		// 1. Area shortcut resolves descendants & mainpage, while canonical /stwc fallback keeps working
		const mountedList = portal.resolve(enSession, "/support/tickets/list");
		assert.equal(mountedList.element.uuid, ids.ticketsList);
		assert.equal(mountedList.pathname(enSession), "/support/tickets/list");
		assert.equal(mountedList.pathname(itSession), "/assistenza/segnalazioni/elenco");
		assert.equal(mountedList.isVisible(enSession), true);

		const mountedArea = portal.resolve(enSession, "/support/tickets");
		assert.equal(mountedArea.node.uuid, ids.ticketsMount);
		assert.equal(mountedArea.element.uuid, ids.tickets);
		const areaMain = mountedArea.resolveMainpage(enSession);
		assert.equal(areaMain.element.uuid, ids.ticketsList);
		assert.equal(areaMain.pathname(enSession), "/support/tickets/list");

		const mountedModal = portal.resolve(enSession, "/support/tickets/new");
		assert.equal(mountedModal.element.uuid, ids.ticketsNew);
		assert.equal(mountedModal.pathname(enSession), "/support/tickets/new");

		const canonicalList = portal.resolve(enSession, "/stwc/tickets/list");
		assert.equal(canonicalList.element.uuid, ids.ticketsList);
		assert.equal(canonicalList.pathname(enSession), "/stwc/tickets/list");

		// 2. Page shortcut resolves at /profile and /profilo, keeping /stwc/account/profile fallback
		const mountedProfile = portal.resolve(enSession, "/profile");
		assert.equal(mountedProfile.node.uuid, ids.profileMount);
		assert.equal(mountedProfile.element.uuid, ids.profile);
		assert.equal(mountedProfile.pathname(enSession), "/profile");
		assert.equal(mountedProfile.pathname(itSession), "/profilo");
		assert.equal(portal.resolve(enSession, "/stwc/account/profile").element.uuid, ids.profile);

		// 3. Content inheritance skips stwc and uses the host mount chain + target subtree contents
		const mountedListContents = mountedList.element.contents(enSession, true, mountedList.trail);
		assert.ok(mountedListContents.includes(ids.ticketsListBody));
		assert.ok(mountedListContents.includes(ids.ticketsMenu));
		assert.ok(mountedListContents.includes(ids.supportSide));
		assert.ok(mountedListContents.includes(ids.portalHeader));
		assert.ok(!mountedListContents.includes(ids.stwcBanner));

		const mountedProfileContents = mountedProfile.element.contents(enSession, true, mountedProfile.trail);
		assert.ok(mountedProfileContents.includes(ids.profileForm));
		assert.ok(mountedProfileContents.includes(ids.portalHeader));
		assert.ok(!mountedProfileContents.includes(ids.stwcBanner));

		// 4. Visibility requires both shortcut and target
		const guestSession = makeSession("en", ["guest"]);
		assert.equal(mountedList.isVisible(guestSession), false);
		assert.deepEqual(mountedList.element.contents(guestSession, true, mountedList.trail), []);

		// 5. Breadcrumbs follow the mounted trail without leaking /stwc
		const breadcrumbs = new STWBreadcrumbs({ uuid: "cAreaPageShortcutBrd001", subtype: "Breadcrumbs" });
		const crumbsEn = await breadcrumbs.render(new Request("http://localhost/support/tickets/list"), enSession, { fields: [], rows: [] });
		assert.match(crumbsEn, /<span>\/<a href="\/support\/tickets">Tickets<\/a>\/<span aria-current="page">List<\/span><\/span>/);
		assert.doesNotMatch(crumbsEn, />Support</);
		assert.doesNotMatch(crumbsEn, /stwc|STW Commons/);
		const crumbsIt = await breadcrumbs.render(new Request("http://localhost/assistenza/segnalazioni/elenco"), itSession, { fields: [], rows: [] });
		assert.match(crumbsIt, /<span>\/<a href="\/assistenza\/segnalazioni">Segnalazioni<\/a>\/<span aria-current="page">Elenco<\/span><\/span>/);
		assert.doesNotMatch(crumbsIt, />Assistenza</);

		// 6. WBLL a() and b() resolve UUIDs using active mount first, then host shortcut, then canonical fallback
		const opsList = portal.resolve(enSession, "/ops-tickets/list");
		const opsSession = makeSession("en", ["user"], opsList.trail);
		const wbllLayout = new STWLayout(`a('${ids.ticketsDetail}')t('Detail')a('${ids.ticketsNew}')t('New')b('${ids.ticketsList};stwinsert')t('Save')`);
		const opsRendered = await wbllLayout.render([], opsSession.placeholders, opsSession, "", ids.ticketsListBody);
		assert.match(opsRendered.HTML, /href="\/ops-tickets\/detail"/);
		assert.match(opsRendered.HTML, /href="\/ops-tickets\/new"/);
		assert.match(opsRendered.HTML, /formaction="\/ops-tickets\/list"/);

		// Outside any mount (e.g. header widget on home page): picks host shortcut (/support/tickets/...)
		const homeRendered = await wbllLayout.render([], enSession.placeholders, enSession, "", ids.portalHeader);
		assert.match(homeRendered.HTML, /href="\/support\/tickets\/detail"/);
		assert.match(homeRendered.HTML, /href="\/support\/tickets\/new"/);
		assert.match(homeRendered.HTML, /formaction="\/support\/tickets\/list"/);

		// Profile link resolves to direct Page shortcut /profile (localized /profilo)
		const profileLink = new STWLayout(`a('${ids.profile}')t('Me')`);
		assert.match((await profileLink.render([], enSession.placeholders, enSession, "", ids.portalHeader)).HTML, /href="\/profile"/);
		assert.match((await profileLink.render([], itSession.placeholders, itSession, "", ids.portalHeader)).HTML, /href="\/profilo"/);

		// Canonical slug links in WBLL resolve identically via active mount, host shortcut, or explicit shortcut
		const slugLayout = new STWLayout(`a('/stwc/tickets/detail?tab=1')t('Detail')a('/stwc/tickets/new')t('New')b('/stwc/tickets/list;stwinsert')t('Save')`);
		const opsSlugRendered = await slugLayout.render([], opsSession.placeholders, opsSession, "", ids.ticketsListBody);
		assert.match(opsSlugRendered.HTML, /href="\/ops-tickets\/detail\?tab=1"/);
		assert.match(opsSlugRendered.HTML, /href="\/ops-tickets\/new"/);
		assert.match(opsSlugRendered.HTML, /formaction="\/ops-tickets\/list"/);

		const homeSlugRendered = await slugLayout.render([], enSession.placeholders, enSession, "", ids.portalHeader);
		assert.match(homeSlugRendered.HTML, /href="\/support\/tickets\/detail\?tab=1"/);
		assert.match(homeSlugRendered.HTML, /href="\/support\/tickets\/new"/);
		assert.match(homeSlugRendered.HTML, /formaction="\/support\/tickets\/list"/);

		const profileSlugLink = new STWLayout(`a('/stwc/account/profile')t('Me')`);
		assert.match((await profileSlugLink.render([], enSession.placeholders, enSession, "", ids.portalHeader)).HTML, /href="\/profile"/);

		const explicitShortcutLayout = new STWLayout(`a('/ops-tickets/detail')t('Ops')a('/media/logo.png')t('Logo')a('/')t('Root')`);
		const explicitShortcutHtml = (await explicitShortcutLayout.render([], enSession.placeholders, enSession, "", ids.portalHeader)).HTML;
		assert.match(explicitShortcutHtml, /href="\/ops-tickets\/detail"/);
		assert.match(explicitShortcutHtml, /href="\/media\/logo\.png"/);
		assert.match(explicitShortcutHtml, /href="\/"/);

		// 7. STWMenus resolves mounted paths for Area/Page shortcuts and target UUIDs
		const ticketsMenu = STWIndex.get(ids.ticketsMenu);
		const menuHtml = await ticketsMenu.render(new Request("http://localhost/ops-tickets/list"), opsSession);
		assert.match(menuHtml, /href="\/ops-tickets\/list"/);
		assert.match(menuHtml, /href="\/ops-tickets\/detail"/);

		const topMenu = new STWMenus({
			uuid: "cAreaPageShortcutTopM01", subtype: "Menus",
			options: [
				{ name: { en: "Support Tickets" }, ref: ids.ticketsMount },
				{ name: { en: "My Profile" }, ref: ids.profileMount }
			]
		});
		const topMenuHtml = await topMenu.render(new Request("http://localhost/"), enSession);
		assert.match(topMenuHtml, /href="\/support\/tickets\/list"/);
		assert.match(topMenuHtml, /href="\/profile"/);

		// 8. Childless invariant enforced on Area & Page shortcuts
		assert.throws(() => new STWArea({
			uuid: "aAreaPageShortcutBad001", ref: ids.tickets, name: { en: "Bad" },
			children: [{ uuid: "pAreaPageShortcutBadP01", type: "Page", name: { en: "Child" } }]
		}), /cannot contain children/i);
		assert.throws(() => new STWPage({
			uuid: "pAreaPageShortcutBad002", ref: ids.profile, name: { en: "Bad" },
			children: [{ uuid: "cAreaPageShortcutBadC01", type: "Content", subtype: "Text", name: { en: "Child" } }]
		}), /cannot contain children/i);
		assert.throws(() => STWIndex.get(ids.support).update(enSession, { ref: ids.tickets }), /cannot become a shortcut/i);

		// 9. WBOL API enforces childless shortcuts, rejects shortcut chaining and ancestor cycles
		const devSession = makeSession("en", ["root", "leaddeveloper", "developer", "user"]);
		const addChildRes = await handleWbolApi(new Request("http://localhost/wbol", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ parentId: ids.ticketsMount, element: { type: "Page", name: { en: "Nope" } } })
		}), devSession);
		assert.equal(addChildRes.status, 400);
		assert.match((await addChildRes.json()).error, /cannot contain children/i);

		const chainRes = await handleWbolApi(new Request("http://localhost/wbol", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ parentId: ids.portal, element: { type: "Area", ref: ids.ticketsMount, name: { en: "Chain" } } })
		}), devSession);
		assert.equal(chainRes.status, 400);
		assert.match((await chainRes.json()).error, /cannot be another shortcut/i);

		const cycleRes = await handleWbolApi(new Request("http://localhost/wbol", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ parentId: ids.support, element: { type: "Area", ref: ids.support, name: { en: "Cycle" } } })
		}), devSession);
		assert.equal(cycleRes.status, 400);
		assert.match((await cycleRes.json()).error, /ancestor/i);

		// 10. WBOL parse & export round-trip preserves ref on Area and Page shortcuts
		const roundTripXml = `<?xml version="1.0" encoding="UTF-8"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="wShortcutRoundTrip00001" mainpage="pShortcutRoundTripH001" langs="en">
	<name><text xml:lang="en" slug="">Portal</text></name>
	<children>
		<page uuid="pShortcutRoundTripH001" origin="wShortcutRoundTrip00001"><name><text xml:lang="en" slug="home">Home</text></name></page>
		<area uuid="aShortcutRoundTripA001" origin="wShortcutRoundTrip00001" ref="${ids.tickets}"><name><text xml:lang="en" slug="tickets">Tickets</text></name></area>
		<page uuid="pShortcutRoundTripP001" origin="wShortcutRoundTrip00001" ref="${ids.profile}"><name><text xml:lang="en" slug="profile">Profile</text></name></page>
	</children>
</webbase>`;
		const parsedDef = WBOL(roundTripXml);
		const rtPortal = new STWPortal(parsedDef);
		registerWBOLExportSource(rtPortal, rtPortal, parsedDef);
		try {
			const exportedXml = exportWBOL(rtPortal);
			assert.match(exportedXml, new RegExp(`uuid="aShortcutRoundTripA001"[^>]*ref="${ids.tickets}"`));
			assert.match(exportedXml, new RegExp(`uuid="pShortcutRoundTripP001"[^>]*ref="${ids.profile}"`));
		} finally {
			for (const id of ["wShortcutRoundTrip00001", "pShortcutRoundTripH001", "aShortcutRoundTripA001", "pShortcutRoundTripP001"])
				STWIndex.delete(id);
		}

		// 11. stwCommon.wbol and stwStudio.wbol parse cleanly and stwCommon.wbol has no hardcoded /stwc/ paths
		const commonXml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
		assert.doesNotMatch(commonXml, /\/stwc\//);
		assert.equal(WBOL(commonXml).type, "Area");
		const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
		assert.equal(WBOL(studioXml).type, "Area");
	} finally {
		for (const id of Object.values(ids)) STWIndex.delete(id);
	}
});

test("STWImagemap parses descriptors, renders view/edit modes, scales coordinates, and draws shapes", async () => {
	// 1. Descriptor parsing & formatting
	assert.deepEqual(parseAreaDescriptor("rect:200,100,10,20"), {
		shape: "rect",
		coords: [10, 20, 200, 100],
		descriptor: "rect:10,20,200,100"
	});
	assert.deepEqual(parseAreaDescriptor("circle: 128, 128, 40"), {
		shape: "circle",
		coords: [128, 128, 40],
		descriptor: "circle:128,128,40"
	});
	assert.deepEqual(parseAreaDescriptor("poly:0,0,100,0,50,100"), {
		shape: "poly",
		coords: [0, 0, 100, 0, 50, 100],
		descriptor: "poly:0,0,100,0,50,100"
	});
	assert.deepEqual(parseAreaDescriptor("default"), {
		shape: "default",
		coords: [],
		descriptor: "default"
	});
	assert.equal(parseAreaDescriptor({ shape: "rect", coords: [10, 20, 30, 40] }).descriptor, "rect:10,20,30,40");
	assert.equal(parseAreaDescriptor('{"shape":"circle","coords":[20,30,15]}').descriptor, "circle:20,30,15");
	assert.equal(parseAreaDescriptor('<area shape="circle" coords="50,60,25">').descriptor, "circle:50,60,25");
	assert.equal(formatAreaDescriptor("rect", [90, 80, 10, 20]), "rect:10,20,90,80");
	assert.equal(formatAreaDescriptor("default"), "default");

	assert.throws(() => parseAreaDescriptor("star:1,2,3"), /unsupported shape/i);
	assert.throws(() => parseAreaDescriptor("rect:10,20,30"), /4 coordinates/i);
	assert.throws(() => parseAreaDescriptor("rect:10,20,10,50"), /non-zero width/i);
	assert.throws(() => parseAreaDescriptor("circle:10,20,0"), /greater than 0/i);
	assert.throws(() => parseAreaDescriptor("poly:0,0,10,10,20"), /at least 6 coordinates/i);
	assert.throws(() => parseAreaDescriptor("rect:10,abc,30,40"), /non-numeric/i);

	const session = {
		sessionId: "imagemap-session",
		placeholders: new Map([["@@stwlanguage", "en"]]),
		langs: ["en"],
		baseurl: "localhost",
		tz: "UTC"
	};
	const records = {
		fields: ["id", "area", "label", "target"],
		rows: [
			{ id: "1", area: "rect:20,40,120,80", label: "North", target: "/contents/text" },
			{ id: "2", area: "circle:150,100,30", label: "Hub", target: "/contents/graph" },
			{ id: "3", area: "poly:10,120,90,120,50,190", label: "South", target: "/contents/chart" }
		]
	};

	// 2. Settings validation
	await assert.rejects(
		new STWImagemap({ uuid: "im-nosrc", subtype: "Imagemap", layout: { en: '\\s(\'field="area"\')' } }).render(null, session, records),
		/src setting/i
	);
	await assert.rejects(
		new STWImagemap({ uuid: "im-badsrc", subtype: "Imagemap", layout: { en: '\\s(\'src="javascript:alert(1)" field="area"\')' } }).render(null, session, records),
		/Unsafe Imagemap image URL/i
	);
	await assert.rejects(
		new STWImagemap({ uuid: "im-nofield", subtype: "Imagemap", layout: { en: '\\s(\'src="/media/Logo_256x256.png"\')' } }).render(null, session, records),
		/field setting/i
	);
	await assert.rejects(
		new STWImagemap({ uuid: "im-missing", subtype: "Imagemap", layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="missing"\')' } }).render(null, session, records),
		/not found/i
	);
	await assert.rejects(
		new STWImagemap({ uuid: "im-stw", subtype: "Imagemap", layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="stwArea"\')' } }).render(null, session, records),
		/reserved stw prefix/i
	);

	// 3. View mode rendering with WBLL a('')p('')t('')
	const viewMap = new STWImagemap({
		uuid: "im-view",
		subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area"\') a(\'/details\')p(\'id;@@id\')t(\'@@label\')' }
	});
	const viewHtml = await viewMap.render(null, session, records);
	assert.match(viewHtml, /<img[^>]+src="\/media\/Logo_256x256\.png"[^>]+usemap="#stwMapim-view"/);
	assert.match(viewHtml, /<map name="stwMapim-view">/);
	assert.match(viewHtml, /<area[^>]+shape="rect"[^>]+coords="20,40,120,80"[^>]+href="\/details\?id=1"/);
	assert.match(viewHtml, /<area[^>]+shape="circle"[^>]+coords="150,100,30"[^>]+href="\/details\?id=2"/);
	assert.match(viewHtml, /<area[^>]+shape="poly"[^>]+coords="10,120,90,120,50,190"[^>]+href="\/details\?id=3"/);
	assert.doesNotMatch(viewHtml, /class="stwImagemapToolbar"/);
	const viewData = JSON.parse(Buffer.from(viewHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(viewData.editMode, false);

	// View mode stays active if key is set without CUD buttons, or CUD buttons without key, or disabled
	const keyOnlyHtml = await new STWImagemap({
		uuid: "im-keyonly",
		subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id"\') a(\'@@target\')t(\'@@label\')' }
	}).render(null, session, records);
	assert.equal(JSON.parse(Buffer.from(keyOnlyHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8")).editMode, false);

	const cudNoKeyHtml = await new STWImagemap({
		uuid: "im-cudnokey",
		subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area"\') l(\'Label\')e(\';label;@@label\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, records);
	assert.equal(JSON.parse(Buffer.from(cudNoKeyHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8")).editMode, false);

	const disabledEditHtml = await new STWImagemap({
		uuid: "im-disabled",
		subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id" mode="edit" disabled\') l(\'Label\')e(\';label;@@label\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, records);
	assert.equal(JSON.parse(Buffer.from(disabledEditHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8")).editMode, false);
	assert.doesNotMatch(disabledEditHtml, /class="stwImagemapToolbar"/);

	// 4. Edit mode activation: key + CUD buttons
	const editMap = new STWImagemap({
		uuid: "im-edit",
		subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id" mode="edit"\') h(\'id;@@id\') l(\'Area\')e(\';area;@@area\') l(\'Label\')e(\';label;@@label\') b(\';stwinsert\') b(\';stwupdate\') b(\';stwdelete\')' }
	});
	const editHtml = await editMap.render(null, session, records);
	assert.match(editHtml, /class="stwImagemapToolbar"/);
	const editData = JSON.parse(Buffer.from(editHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(editData.editMode, true);
	assert.deepEqual(editData.editable, { insert: true, update: true, delete: true });
	assert.match(editData.insertHTML, /<form id="stwFAim-edit">/);
	assert.match(editData.insertHTML, /value="stwinsert"/);
	assert.match(editData.areas[0].HTML, /value="stwupdate"/);

	// 5. Client runtime harness: view-mode scaling & modal embed + edit-mode drawing (rect, circle, poly)
	const runImagemapHarness = (html, { wsSent = [] } = {}) => {
		const encoded = html.match(/data-stw-imagemap="([^"]+)"/)[1];
		const decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
		const windowListeners = new Map();
		const makeNode = (tag) => {
			const attrs = new Map();
			const listeners = new Map();
			return {
				tagName: tag.toUpperCase(),
				textContent: "",
				title: "",
				value: "",
				name: "",
				hidden: false,
				open: false,
				complete: true,
				naturalWidth: 200,
				naturalHeight: 100,
				clientWidth: 100,
				clientHeight: 50,
				style: {},
				dataset: {},
				children: [],
				attrs,
				listeners,
				setAttribute(k, v) { attrs.set(k, String(v)); },
				getAttribute(k) { return attrs.get(k); },
				removeAttribute(k) { attrs.delete(k); },
				append(...items) { this.children.push(...items); },
				addEventListener(ev, fn) { listeners.set(ev, fn); },
				getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 50 }; },
				showModal() { this.open = true; },
				close() { this.open = false; this.listeners.get("close")?.(); },
				querySelectorAll(sel) {
					if (sel === "area") return this.children;
					if (sel === "[data-stw-area-index]") return this.children.filter((c) => c.attrs.has("data-stw-area-index"));
					if (sel === "[name]") return areaInput ? [areaInput] : [];
					return [];
				},
				set innerHTML(val) { this._html = val; if (val === "") this.children = []; },
				get innerHTML() { return this._html || ""; }
			};
		};
		const areaInput = makeNode("input");
		areaInput.name = "area";
		areaInput.setAttribute("name", "area");
		const imgEl = makeNode("img");
		const svgEl = makeNode("svg");
		const mapEl = makeNode("map");
		for (const area of decoded.areas) {
			const aEl = makeNode("area");
			aEl.setAttribute("shape", area.shape);
			if (area.coords.length) aEl.setAttribute("coords", area.coords.join(","));
			aEl.setAttribute("data-stw-area-index", String(area.index));
			mapEl.append(aEl);
		}
		const toolbarEl = makeNode("div");
		const dialogEl = makeNode("dialog");
		const dialogTitleEl = makeNode("strong");
		const dialogBodyEl = makeNode("div");
		dialogBodyEl.querySelector = (sel) => (sel === '[name="area"]' ? areaInput : null);
		const dialogCloseEl = makeNode("button");
		dialogEl.querySelector = (sel) => {
			if (sel === ".stwImagemapDialogTitle") return dialogTitleEl;
			if (sel === ".stwImagemapDialogBody") return dialogBodyEl;
			if (sel === ".stwImagemapDialogClose") return dialogCloseEl;
			return null;
		};
		const rootEl = makeNode("div");
		rootEl.dataset.stwImagemap = encoded;
		rootEl.querySelector = (sel) => {
			if (sel === "img.stwImagemapImg") return imgEl;
			if (sel === "svg.stwImagemapOverlay") return svgEl;
			if (sel === "map") return mapEl;
			if (sel === ".stwImagemapToolbar") return decoded.editMode ? toolbarEl : null;
			if (sel === "dialog.stwImagemapDialog") return dialogEl;
			return null;
		};
		const scriptMatch = html.match(/<script name="STWImagemap" onload="([^"]+)">([\s\S]*?)<\/script>/);
		const ctx = {
			atob,
			TextDecoder,
			Uint8Array,
			CSS: { escape: (s) => s },
			stwWS: { readyState: 1, send(msg) { wsSent.push(JSON.parse(msg)); } },
			window: {
				location: { search: "?lang=en" },
				addEventListener(ev, fn) { windowListeners.set(ev, fn); },
				removeEventListener(ev) { windowListeners.delete(ev); }
			},
			document: {
				createElement: makeNode,
				createElementNS: (_ns, tag) => makeNode(tag)
			}
		};
		runInNewContext(scriptMatch[2], ctx);
		ctx.fnSTWImagemap({ parentElement: rootEl });
		return { imgEl, svgEl, mapEl, toolbarEl, dialogEl, areaInput, windowListeners };
	};

	// Coordinate scaling (200x100 natural rendered at 100x50 -> 0.5x) & modal o() click
	const embedMap = new STWImagemap({
		uuid: "im-embed",
		subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area"\') o(\'@@target\')p(\'id;@@id\')' }
	});
	const embedHtml = await embedMap.render(null, session, records);
	const wsSent = [];
	const viewHarness = runImagemapHarness(embedHtml, { wsSent });
	assert.equal(viewHarness.svgEl.getAttribute("viewBox"), "0 0 200 100");
	assert.equal(viewHarness.mapEl.children[0].getAttribute("coords"), "10,20,60,40");
	assert.equal(viewHarness.mapEl.children[1].getAttribute("coords"), "75,50,15");
	assert.equal(viewHarness.mapEl.children[2].getAttribute("coords"), "5,60,45,60,25,95");
	viewHarness.mapEl.children[0].listeners.get("click")({ preventDefault() {} });
	assert.deepEqual(wsSent, [{
		method: "PATCH",
		resource: "/contents/text?id=1",
		options: { placeholder: "", section: "modal" },
		search: "?lang=en"
	}]);

	// Edit mode: draw rect, circle, and poly and verify compact descriptor prefill in insert dialog
	const editHarness = runImagemapHarness(editHtml);
	assert.deepEqual(editHarness.toolbarEl.children.slice(0, 4).map((b) => b.textContent), ["Select", "Rect", "Circle", "Poly"]);

	// Draw rect: (10,10) -> (60,30) in rendered 100x50 => (20,20) -> (120,60) in natural 200x100
	editHarness.toolbarEl.children[1].listeners.get("click")();
	editHarness.svgEl.listeners.get("pointerdown")({ button: 0, clientX: 10, clientY: 10 });
	editHarness.windowListeners.get("pointermove")({ clientX: 60, clientY: 30 });
	editHarness.windowListeners.get("pointerup")({ clientX: 60, clientY: 30 });
	assert.equal(editHarness.dialogEl.open, true);
	assert.equal(editHarness.areaInput.value, "rect:20,20,120,60");
	editHarness.dialogEl.close();

	// Draw circle: center (50,25) in 100x50 -> (100,50) natural, edge (65,25) -> r=30
	editHarness.toolbarEl.children[2].listeners.get("click")();
	editHarness.svgEl.listeners.get("pointerdown")({ button: 0, clientX: 50, clientY: 25 });
	editHarness.windowListeners.get("pointerup")({ clientX: 65, clientY: 25 });
	assert.equal(editHarness.dialogEl.open, true);
	assert.equal(editHarness.areaInput.value, "circle:100,50,30");
	editHarness.dialogEl.close();

	// Draw 3-point polygon: (10,10), (50,10), (30,40) -> (20,20,100,20,60,80), finish with Enter
	editHarness.toolbarEl.children[3].listeners.get("click")();
	editHarness.svgEl.listeners.get("pointerdown")({ button: 0, clientX: 10, clientY: 10 });
	editHarness.svgEl.listeners.get("pointerdown")({ button: 0, clientX: 50, clientY: 10 });
	editHarness.svgEl.listeners.get("pointerdown")({ button: 0, clientX: 30, clientY: 40 });
	assert.ok(editHarness.toolbarEl.children.some((b) => b.textContent === "Finish"));
	editHarness.windowListeners.get("keydown")({ key: "Enter", preventDefault() {} });
	assert.equal(editHarness.dialogEl.open, true);
	assert.equal(editHarness.areaInput.value, "poly:20,20,100,20,60,80");

	// Edit: select first shape and drag bottom-right handle, then cancel to verify rollback
	editHarness.dialogEl.close();
	editHarness.toolbarEl.children[0].listeners.get("click")();
	editHarness.svgEl.children[0].listeners.get("click")({ stopPropagation() {} });
	const handles = editHarness.svgEl.children.filter((c) => c.getAttribute("class") === "stwImagemapHandle");
	assert.equal(handles.length, 4);
	handles[2].listeners.get("pointerdown")({ button: 0, stopPropagation() {}, preventDefault() {} });
	editHarness.windowListeners.get("pointermove")({ clientX: 75, clientY: 45 });
	editHarness.windowListeners.get("pointerup")({ clientX: 75, clientY: 45 });
	assert.equal(editHarness.dialogEl.open, true);
	assert.equal(editHarness.areaInput.value, "rect:20,40,150,90");
	editHarness.dialogEl.close();

	// Verify updated showcase content in .data/webbase.wbol parses cleanly
	const webbaseXml = await readFile("./.data/webbase.wbol", "utf8");
	assert.equal(WBOL(webbaseXml).type, "Portal");
});

test("BPMN, Graph, and Imagemap align mode, disabled/enabled, and stw field validation", async () => {
	const session = { sessionId: "align-session", placeholders: new Map([["@@stwlanguage", "en"]]), langs: ["en"], baseurl: "localhost", tz: "UTC" };

	// STWBPMN: omitted mode defaults to view, case-insensitive mode, disabled/enabled downgrade to view
	const bpmnRecords = { fields: ["id", "xml"], rows: [{ id: "1", xml: "<definitions/>" }] };
	const bpmnDefault = await new STWBPMN({
		uuid: "bpmn-default", subtype: "Bpmn",
		layout: { en: '\\s(\'field="xml"\')b(\'.;stwupdate\')' }
	}).render(null, session, bpmnRecords);
	assert.equal(JSON.parse(Buffer.from(bpmnDefault.match(/data-stw-bpmn="([^"]+)"/)[1], "base64").toString("utf8")).mode, "view");
	assert.doesNotMatch(bpmnDefault, /<form|data-stw-action-token=/);

	const bpmnEditUpper = await new STWBPMN({
		uuid: "bpmn-upper", subtype: "Bpmn",
		layout: { en: '\\s(\'field="xml" mode="EDIT"\')b(\'.;stwupdate\')' }
	}).render(null, session, bpmnRecords);
	assert.equal(JSON.parse(Buffer.from(bpmnEditUpper.match(/data-stw-bpmn="([^"]+)"/)[1], "base64").toString("utf8")).mode, "edit");
	assert.match(bpmnEditUpper, /bpmn-modeler\.production\.min\.js/);

	for (const flag of ['disabled', 'enabled="false"']) {
		const downgraded = await new STWBPMN({
			uuid: "bpmn-dis", subtype: "Bpmn",
			layout: { en: `\\s('field="xml" mode="edit" ${flag}')b('.;stwupdate')` }
		}).render(null, session, bpmnRecords);
		assert.equal(JSON.parse(Buffer.from(downgraded.match(/data-stw-bpmn="([^"]+)"/)[1], "base64").toString("utf8")).mode, "view");
		assert.match(downgraded, /bpmn-navigated-viewer\.production\.min\.js/);
		assert.doesNotMatch(downgraded, /<form|data-stw-action-token=/);
	}

	// STWGraph: omitted mode defaults to view even with key+CUD, mode="view" suppresses CUD, mode="edit" enables, enabled="false" downgrades, stw* rejected
	const graphRecords = {
		fields: ["id", "spec", "note"],
		rows: [{ id: "1", spec: "node; 100,100; A", note: "Alpha" }]
	};
	const graphDefaultHtml = await new STWGraph({
		uuid: "graph-default", subtype: "Graph",
		layout: { en: '\\s(\'field="spec" key="id"\') h(\'id;@@id\') l(\'Note\')e(\';note;@@note\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, graphRecords);
	const graphDefaultData = JSON.parse(Buffer.from(graphDefaultHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(graphDefaultData.mode, "view");
	assert.deepEqual(graphDefaultData.editable, { update: false, insert: false, delete: false });

	const graphViewHtml = await new STWGraph({
		uuid: "graph-view", subtype: "Graph",
		layout: { en: '\\s(\'field="spec" key="id" mode="view"\') h(\'id;@@id\') l(\'Note\')e(\';note;@@note\') b(\';stwinsert\') b(\';stwupdate\') b(\';stwdelete\')' }
	}).render(null, session, graphRecords);
	const graphViewData = JSON.parse(Buffer.from(graphViewHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(graphViewData.mode, "view");
	assert.deepEqual(graphViewData.editable, { update: false, insert: false, delete: false });
	assert.equal(graphViewData.insertHTML, "");

	const graphEditHtml = await new STWGraph({
		uuid: "graph-edit", subtype: "Graph",
		layout: { en: '\\s(\'field="spec" key="id" mode="edit"\') h(\'id;@@id\') l(\'Note\')e(\';note;@@note\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, graphRecords);
	const graphEditData = JSON.parse(Buffer.from(graphEditHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(graphEditData.mode, "edit");
	assert.equal(graphEditData.editable.insert, true);
	assert.equal(graphEditData.editable.update, true);

	const graphDisabledHtml = await new STWGraph({
		uuid: "graph-enfalse", subtype: "Graph",
		layout: { en: '\\s(\'field="spec" key="id" mode="edit" enabled="false"\') l(\'Note\')e(\';note;@@note\') b(\';stwupdate\')' }
	}).render(null, session, graphRecords);
	assert.equal(JSON.parse(Buffer.from(graphDisabledHtml.match(/data-stw-graph="([^"]+)"/)[1], "base64").toString("utf8")).mode, "view");

	await assert.rejects(
		new STWGraph({ uuid: "g-badmode", subtype: "Graph", layout: { en: '\\s(\'field="spec" mode="other"\')' } }).render(null, session, graphRecords),
		/Unsupported Graph mode/
	);
	await assert.rejects(
		new STWGraph({ uuid: "g-stw", subtype: "Graph", layout: { en: '\\s(\'field="stwSpec"\')' } }).render(null, session, { fields: ["stwSpec"], rows: [] }),
		/reserved stw prefix/
	);

	// STWImagemap: omitted mode defaults to view even with key+CUD, mode="view" suppresses editMode/toolbar, mode="edit" enables, enabled="false" downgrades, invalid mode rejected
	const imRecords = {
		fields: ["id", "area", "label"],
		rows: [{ id: "1", area: "rect:10,20,30,40", label: "Box" }]
	};
	const imDefaultHtml = await new STWImagemap({
		uuid: "im-default", subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id"\') h(\'id;@@id\') l(\'Area\')e(\';area;@@area\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, imRecords);
	const imDefaultData = JSON.parse(Buffer.from(imDefaultHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(imDefaultData.mode, "view");
	assert.equal(imDefaultData.editMode, false);
	assert.doesNotMatch(imDefaultHtml, /class="stwImagemapToolbar"/);

	const imViewHtml = await new STWImagemap({
		uuid: "im-mode-view", subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id" mode="view"\') h(\'id;@@id\') l(\'Area\')e(\';area;@@area\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, imRecords);
	const imViewData = JSON.parse(Buffer.from(imViewHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(imViewData.mode, "view");
	assert.equal(imViewData.editMode, false);
	assert.doesNotMatch(imViewHtml, /class="stwImagemapToolbar"/);

	const imEditHtml = await new STWImagemap({
		uuid: "im-mode-edit", subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id" mode="edit"\') h(\'id;@@id\') l(\'Area\')e(\';area;@@area\') b(\';stwinsert\') b(\';stwupdate\')' }
	}).render(null, session, imRecords);
	const imEditData = JSON.parse(Buffer.from(imEditHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8"));
	assert.equal(imEditData.mode, "edit");
	assert.equal(imEditData.editMode, true);
	assert.match(imEditHtml, /class="stwImagemapToolbar"/);

	const imDisabledHtml = await new STWImagemap({
		uuid: "im-enfalse", subtype: "Imagemap",
		layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" key="id" mode="edit" enabled="false"\') h(\'id;@@id\') b(\';stwupdate\')' }
	}).render(null, session, imRecords);
	assert.equal(JSON.parse(Buffer.from(imDisabledHtml.match(/data-stw-imagemap="([^"]+)"/)[1], "base64").toString("utf8")).mode, "view");

	await assert.rejects(
		new STWImagemap({ uuid: "im-badmode", subtype: "Imagemap", layout: { en: '\\s(\'src="/media/Logo_256x256.png" field="area" mode="other"\')' } }).render(null, session, imRecords),
		/Unsupported Imagemap mode/
	);
});

test("WBLL compiler safely escapes backslashes in string arguments", async () => {
	const layout = new STWLayout("t('hello \\\" world')");
	const { HTML } = await layout.render([], new Map());
	assert.equal(HTML, 'hello \\" world');
});

test("disabled user accounts cannot authenticate via interactive or AI agent login", async () => {
	const previousUsers = process.env.USERS;
	const dir = await mkdtemp(join(tmpdir(), "stw-disabled-auth-"));
	try {
		process.env.USERS = join(dir, "users.json");
		await STWSecurity.createUser("alice", "Alice", "secret-pass", ["user"], "");
		await STWSecurity.createUser("agent1", "Agent", "secret-pass", ["ai_agent"], "");
		const users = JSON.parse(await readFile(process.env.USERS, "utf8"));
		for (const entry of users) entry.disabled = true;
		await writeFile(process.env.USERS, JSON.stringify(users, null, 2));

		const session = { placeholders: new Map() };
		assert.equal(await STWSecurity.authenticate(session, "alice", "secret-pass"), false);
		assert.equal(session.user, "guest");
		assert.deepEqual(session.roles, ["guest"]);
		assert.equal(await STWSecurity.authenticateAiAgent("agent1", "secret-pass"), null);
	} finally {
		if (previousUsers === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsers;
		await rm(dir, { recursive: true, force: true });
	}
});

test("administrator cannot modify or delete a leaddeveloper account via /wbol/users", async () => {
	const previousUsers = process.env.USERS;
	const dir = await mkdtemp(join(tmpdir(), "stw-admin-priv-"));
	try {
		process.env.USERS = join(dir, "users.json");
		await STWSecurity.createUser("admin1", "Admin", "secret-pass", ["administrator"], "");
		await STWSecurity.createUser("lead1", "Lead", "secret-pass", ["leaddeveloper"], "");
		const adminSession = { user: "admin1", roles: ["administrator", "user"], portal: STWPortal.instance };

		const patchRes = await handleWbolApi(
			new Request("http://localhost/wbol/users/lead1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ password: "new-password" })
			}),
			adminSession
		);
		assert.equal(patchRes.status, 403);

		const delRes = await handleWbolApi(
			new Request("http://localhost/wbol/users/lead1", { method: "DELETE" }),
			adminSession
		);
		assert.equal(delRes.status, 403);
	} finally {
		if (previousUsers === undefined) delete process.env.USERS;
		else process.env.USERS = previousUsers;
		await rm(dir, { recursive: true, force: true });
	}
});

test("non-root developer cannot execute node connector via Query Builder", async () => {
	const devSession = { user: "dev1", roles: ["developer", "user"], placeholders: new Map() };
	const rows = await executeQueryBuilderCommand(devSession, { connector: "node", command: "console.log(1)" });
	assert.deepEqual(rows, [{ Error: "Only root can execute Node connector commands." }]);
});

test("area connector setup binds only PostgreSQL after checking required objects", async () => {
	const portal = new STWPortal({ uuid: "area-setup-portal", langs: ["en"] });
	const area = new STWArea({
		uuid: "area-setup-test",
		metadata: { en: JSON.stringify({ requires: { connector: {
			name: "logical", kind: "sql", tables: ["items"], views: ["summary"], ddl: "CREATE TABLE items (id INT)"
		} } }) }
	});
	area.parent = portal;
	portal.children.push(area);
	STWIndex.set(area.uuid, area);
	const session = new STWSession("area-setup-session", {}, portal);
	session.roles = ["root", "leaddeveloper", "developer"];
	const original = {
		initialize: STWConnectors.initialize,
		listSqlConnectors: STWConnectors.listSqlConnectors,
		getType: STWConnectors.getType,
		listTables: STWConnectors.listTables,
		executeDdl: STWConnectors.executeDdl
	};
	const pg = "area-setup-postgres";
	const previous = STWConnectors.connectors.get(pg);
	STWConnectors.connectors.set(pg, { type: "postgres" });
	STWConnectors.initialize = async () => {};
	STWConnectors.listSqlConnectors = async () => [{ id: pg, name: pg, type: "postgres" }, { id: "other", type: "mssql" }];
	STWConnectors.getType = async id => id === pg ? "postgres" : "mssql";
	let objects = ["items"];
	STWConnectors.listTables = async () => objects;
	let executions = 0;
	STWConnectors.executeDdl = async () => { executions++; return { executedStatements: 1 }; };
	const request = (connector, executeDdl = false) => new Request(`http://localhost/wbol/${area.uuid}/bind-connector`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ slot: "logical", connector, executeDdl, save: false })
	});
	try {
		const requirements = await (await handleWbolApi(new Request(`http://localhost/wbol/${area.uuid}/requirements`), session)).json();
		assert.deepEqual(requirements.availableConnectors.map(c => c.id), [pg]);
		assert.equal((await handleWbolApi(request("other", true), session)).status, 400);
		assert.equal(executions, 0);
		assert.equal((await handleWbolApi(request(pg), session)).status, 400);
		assert.equal(portal.connectors.has(area.uuid), false);
		objects = ["items", "summary"];
		const response = await handleWbolApi(request(pg, true), session);
		assert.equal(response.status, 200);
		assert.equal(executions, 1);
		assert.equal(portal.connectors.get(area.uuid), pg);
		assert.equal((await response.json()).ready, true);
	} finally {
		Object.assign(STWConnectors, original);
		if (previous) STWConnectors.connectors.set(pg, previous);
		else STWConnectors.connectors.delete(pg);
		STWIndex.delete(area.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("area connector resolution isolates bindings and rejects missing or non-PostgreSQL targets", async () => {
	const ids = ["area-test-one", "area-test-two", "area-test-sqlserver", "area-test-logical"];
	const previous = new Map(ids.map(id => [id, STWConnectors.connectors.get(id)]));
	const previousInit = STWConnectors.initialize;
	STWConnectors.initialize = async () => {};
	let statement = "";
	STWConnectors.connectors.set(ids[0], { type: "postgres", client: createFakeSqlClient("postgres", query => { statement = query; }) });
	STWConnectors.connectors.set(ids[1], { type: "postgres" });
	STWConnectors.connectors.set(ids[2], { type: "mssql" });
	STWConnectors.connectors.set(ids[3], { type: "postgres" });
	const metadata = new Map([["en", JSON.stringify({ requires: { connector: {
		name: ids[3], kind: "sql", tables: ["customers"], ddl: "CREATE TABLE customers (id INT)"
	} } })]]);
	const area1 = { type: "Area", uuid: "area-one", metadata };
	const area2 = { type: "Area", uuid: "area-two", metadata };
	const session = {
		placeholders: new Map([["@@stwlanguage", "en"]]),
		portal: { connectors: new Map([["area-one", ids[0]], ["area-two", ids[1]]]) }
	};
	try {
		const resolved = await Promise.all([area1, area2].map((area, index) =>
			STWConnectors.withContent({ type: "Content", parent: area }, async () => {
				await new Promise(resolve => setTimeout(resolve, index ? 1 : 5));
				return STWConnectors.resolveConnectorId(ids[3], session);
			})));
		assert.deepEqual(resolved, [ids[0], ids[1]]);
		const inserted = await STWConnectors.withContent(area1, () => STWConnectors.executeCrud(
			session, { connector: ids[3], query: "SELECT * FROM customers" }, "insert", { name: "Ada" }, "id"
		));
		assert.equal(inserted.affectedRows, 1);
		assert.match(statement, /INSERT INTO "customers"/);
		session.portal.connectors.delete("area-one");
		assert.throws(() => STWConnectors.withContent(area1, () => STWConnectors.resolveConnectorId(ids[3], session)), /not bound/);
		session.portal.connectors.set("area-one", ids[2]);
		assert.throws(() => STWConnectors.withContent(area1, () => STWConnectors.resolveConnectorId(ids[3], session)), /must be PostgreSQL/);
		assert.throws(() => STWConnectors.withContent(area1, () => STWConnectors.resolveConnectorId(ids[1], session)), /uses connector/);
		const nested = { type: "Area", uuid: "area-nested", metadata: new Map(), parent: area2 };
		assert.throws(() => STWConnectors.withContent(nested, () => STWConnectors.resolveConnectorId(ids[3], session)), /must declare its own/);
		assert.equal(STWConnectors.withContent(area1, () => STWConnectors.resolveConnectorId("wbol", session)), "wbol");
	} finally {
		STWConnectors.initialize = previousInit;
		for (const [id, value] of previous) {
			if (value) STWConnectors.connectors.set(id, value);
			else STWConnectors.connectors.delete(id);
		}
	}
});

test("STWConnectors.executeDdl rejects multi-statement smuggling and destructive IF clauses", async () => {
	const previousInit = STWConnectors.initialize;
	const hadConn = STWConnectors.connectors.has("ddl_test");
	const previousConn = STWConnectors.connectors.get("ddl_test");
	STWConnectors.initialize = async () => {};
	STWConnectors.connectors.set("ddl_test", {
		type: "mysql",
		client: { query: async () => [[], []] }
	});
	try {
		await assert.rejects(
			STWConnectors.executeDdl("ddl_test", "CREATE TABLE t(id INT); DROP TABLE users"),
			/embedded semicolons/
		);
		await assert.rejects(
			STWConnectors.executeDdl("ddl_test", "IF EXISTS (SELECT 1) DROP TABLE users"),
			/Unsupported conditional DDL statement/
		);
	} finally {
		STWConnectors.initialize = previousInit;
		if (hadConn) STWConnectors.connectors.set("ddl_test", previousConn);
		else STWConnectors.connectors.delete("ddl_test");
	}
});

test("session timeout validates hours and expires HTTP-only sessions and their locks", async (t) => {
	const previous = process.env.SESSION_TIMEOUT;
	try {
		delete process.env.SESSION_TIMEOUT;
		assert.equal(readSessionTimeout(), 60 * 60 * 1000);
		process.env.SESSION_TIMEOUT = "0.5";
		assert.equal(readSessionTimeout(), 30 * 60 * 1000);
		for (const value of ["", "0", "-1", "invalid"]) {
			process.env.SESSION_TIMEOUT = value;
			assert.throws(readSessionTimeout, /SESSION_TIMEOUT/);
		}
	} finally {
		if (previous === undefined) delete process.env.SESSION_TIMEOUT;
		else process.env.SESSION_TIMEOUT = previous;
	}

	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
	const portal = new STWPortal({ uuid: "timeout-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "timeout-area", visibility: { developer: true } });
	const page = new STWPage({ uuid: "timeout-page" });
	area.parent = portal;
	page.parent = area;
	portal.children.push(area);
	area.children.push(page);
	STWIndex.set(area.uuid, area);
	STWIndex.set(page.uuid, page);
	const session = new STWSession("timeout-http", { hostname: "127.0.0.1", port: 0 }, portal);
	session.user = "alice";
	session.roles = ["developer"];
	const sessions = new Map([[session.sessionId, session]]);
	const timer = startSessionCleanup(sessions, 100);
	try {
		const response = await handleWbolApi(new Request(`http://localhost/wbol/${page.uuid}/block`, { method: "POST" }), session);
		assert.equal(response.status, 200);
		assert.equal(page.blocked, "alice");
		t.mock.timers.tick(80);
		assert.equal(touchSession(session, sessions, 100), true);
		t.mock.timers.tick(20);
		assert.equal(sessions.has(session.sessionId), true);
		t.mock.timers.tick(100);
		assert.equal(sessions.has(session.sessionId), false);
		assert.equal(page.blocked, "");
	} finally {
		clearInterval(timer);
		releaseSessionBlocks(session);
		STWIndex.delete(area.uuid);
		STWIndex.delete(page.uuid);
	}
});

test("session heartbeat keeps a responsive socket alive and rejects late activity", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000 });
	const session = new STWSession("timeout-heartbeat", { hostname: "127.0.0.1", port: 0 }, STWPortal.instance);
	const sessions = new Map([[session.sessionId, session]]);
	const socket = new EventEmitter();
	socket.readyState = 1;
	socket.send = () => {};
	socket.ping = () => socket.emit("pong");
	socket.terminate = () => socket.emit("close");
	const timer = startSessionCleanup(sessions, 90);
	handleWebSocket(new Request("http://localhost/?tab=heartbeat"), socket, session, sessions, 30, 90);
	for (let i = 0; i < 6; i++) t.mock.timers.tick(30);
	assert.equal(sessions.has(session.sessionId), true);
	clearInterval(timer);
	socket.ping = () => {};
	t.mock.timers.tick(90);
	assert.equal(touchSession(session, sessions, 90), false);
	assert.equal(sessions.has(session.sessionId), false);
	assert.equal(session.sockets.size, 0);
});

test("session reconnect restarts the final socket grace period", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
	const session = new STWSession("timeout-reconnect", { hostname: "127.0.0.1", port: 0 }, STWPortal.instance);
	const sessions = new Map([[session.sessionId, session]]);
	const connect = tab => {
		const socket = new EventEmitter();
		socket.readyState = 1;
		socket.send = () => {};
		handleWebSocket(new Request(`http://localhost/?tab=${tab}`), socket, session, sessions);
		return socket;
	};
	const first = connect("first");
	const other = connect("other");
	first.emit("close");
	t.mock.timers.tick(30_000);
	assert.equal(sessions.has(session.sessionId), true);
	other.emit("close");
	t.mock.timers.tick(20_000);
	connect("replacement").emit("close");
	t.mock.timers.tick(10_000);
	assert.equal(sessions.has(session.sessionId), true);
	t.mock.timers.tick(20_000);
	assert.equal(sessions.has(session.sessionId), false);
});

test("server expires HTTP sessions and reconnects WebSockets with the replacement cookie", { timeout: 20_000 }, async () => {
	const probe = createTcpServer();
	await new Promise((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
	const port = probe.address().port;
	await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
	const server = spawn(process.execPath, ["stwSpinner.js"], {
		cwd: new URL("..", import.meta.url),
		env: {
			...process.env,
			HOST: "127.0.0.1",
			PORT: String(port),
			SESSION_TIMEOUT: "0.0002777778",
			WEBBASE: join(".data", "webbase.wbol"),
			WEBBASELETS: "./webbaselets",
			PORTAL_URL: "",
			CERTFILE: "",
			KEYFILE: "",
			TRUST_PROXY: "false",
			ALLOW_DEV: "false",
			ALLOW_AI: "false",
			ALLOW_ROOT: "false",
			SPINNER_ENV: ""
		},
		stdio: ["ignore", "pipe", "pipe"]
	});
	const sockets = [];
	let errors = "";
	server.stderr.on("data", data => { errors += data; });
	try {
		await new Promise((resolve, reject) => {
			let output = "";
			const finish = error => {
				clearTimeout(timer);
				server.off("error", onError);
				server.off("exit", onExit);
				server.stdout.off("data", onData);
				if (error) reject(error);
				else resolve();
			};
			const onError = error => finish(error);
			const onExit = code => finish(new Error(`Server exited (${code}): ${errors}`));
			const onData = data => {
				output += data;
				if (output.includes("listening on")) finish();
			};
			const timer = setTimeout(() => finish(new Error("Server startup timed out")), 15_000);
			server.once("error", onError);
			server.once("exit", onExit);
			server.stdout.on("data", onData);
		});
		const url = `http://127.0.0.1:${port}/`;
		const connect = cookie => new Promise((resolve, reject) => {
			const socket = new WebSocket(`ws://127.0.0.1:${port}/?tab=test`, cookie ? { headers: { Cookie: cookie } } : {});
			sockets.push(socket);
			let setCookieHeader;
			socket.on("upgrade", response => { setCookieHeader = response.headers["set-cookie"]?.[0]; });
			socket.once("open", () => resolve(setCookieHeader));
			socket.once("error", reject);
		});
		const activeCookie = (await connect())?.split(";")[0];
		assert.ok(activeCookie);
		const oldCookie = (await fetch(url)).headers.get("set-cookie")?.split(";")[0];
		assert.ok(oldCookie);
		await new Promise(resolve => setTimeout(resolve, 1_500));
		const activeResponse = await fetch(url, { headers: { cookie: activeCookie } });
		assert.equal(activeResponse.headers.get("set-cookie"), null);
		const expiredResponse = await fetch(url, { headers: { cookie: oldCookie } });
		assert.notEqual(expiredResponse.headers.get("set-cookie")?.split(";")[0], oldCookie);
		assert.ok(expiredResponse.headers.get("set-cookie"));
		const replacementCookie = (await connect(oldCookie))?.split(";")[0];
		assert.ok(replacementCookie);
		assert.notEqual(replacementCookie, oldCookie);
		const replacementResponse = await fetch(url, { headers: { cookie: replacementCookie } });
		assert.equal(replacementResponse.headers.get("set-cookie"), null);
	} finally {
		for (const socket of sockets) socket.terminate();
		if (server.pid && server.exitCode === null && server.signalCode === null) {
			await new Promise(resolve => {
				server.once("exit", resolve);
				server.kill();
			});
		}
	}
});

test("WebSocket ignores malformed JSON frames without throwing unhandled errors", async () => {
	const socket = new EventEmitter();
	socket.readyState = 1;
	socket.sent = [];
	socket.send = (msg) => { socket.sent.push(msg); };
	socket.close = () => {};
	const session = new STWSession("ws-malformed", { hostname: "127.0.0.1", port: 0 }, STWPortal.instance);
	const stwSessions = new Map([[session.sessionId, session]]);
	handleWebSocket(new Request("http://localhost/?tab=t1"), socket, session, stwSessions);
	socket.emit("message", Buffer.from("{bad json"));
	socket.emit("message", Buffer.from("{}"));
	await new Promise((resolve) => setTimeout(resolve, 10));
	session.sockets.delete("t1");
	socket.emit("close");
	assert.equal(socket.sent.length, 0);
});

test("POST /wbol/:uuid/block?reclaim=<focusId> reclaims orphaned same-session reservation", async () => {
	const portal = new STWPortal({ uuid: "reclaim-portal", langs: ["en"] });
	const area = new STWArea({ uuid: "reclaim-area", visibility: { developer: true } });
	const page = new STWPage({ uuid: "reclaim-page" });
	area.parent = portal;
	page.parent = area;
	portal.children.push(area);
	area.children.push(page);
	STWIndex.set(area.uuid, area);
	STWIndex.set(page.uuid, page);
	const alice = { sessionId: "reclaim-alice", user: "alice", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	const bob = { sessionId: "reclaim-bob", user: "bob", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	try {
		const first = await (await handleWbolApi(new Request(`http://localhost/wbol/${page.uuid}/block`, { method: "POST" }), alice)).json();
		assert.equal(first.readonly, false);

		// Wrong focusId or another session cannot reclaim.
		const wrongFocus = await handleWbolApi(
			new Request(`http://localhost/wbol/${page.uuid}/block?reclaim=wrong-id`, { method: "POST" }),
			alice
		);
		assert.equal(wrongFocus.status, 409);

		const bobBlock = await (await handleWbolApi(new Request(`http://localhost/wbol/${page.uuid}/block`, { method: "POST" }), bob)).json();
		assert.equal(bobBlock.readonly, true);
		const bobWrongReclaim = await handleWbolApi(
			new Request(`http://localhost/wbol/${page.uuid}/block?reclaim=${first.focusId}`, { method: "POST" }),
			bob
		);
		assert.equal(bobWrongReclaim.status, 409);

		// Matching same-session focusId reclaims with a fresh token and invalidates the old token.
		const reclaimedRes = await handleWbolApi(
			new Request(`http://localhost/wbol/${page.uuid}/block?reclaim=${encodeURIComponent(first.focusId)}`, { method: "POST" }),
			alice
		);
		assert.equal(reclaimedRes.status, 200);
		const reclaimed = await reclaimedRes.json();
		assert.equal(reclaimed.readonly, false);
		assert.equal(reclaimed.blocked, "alice");
		assert.notEqual(reclaimed.token, first.token);

		assert.equal((await handleWbolApi(
			new Request(`http://localhost/wbol/${page.uuid}/block?token=${first.token}`, { method: "DELETE" }),
			alice
		)).status, 404);
		assert.equal((await handleWbolApi(
			new Request(`http://localhost/wbol/${page.uuid}/block?token=${reclaimed.token}`, { method: "DELETE" }),
			alice
		)).status, 204);
		assert.equal(page.blocked, "");

		const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
		assert.equal(WBOL(studioXml).type, "Area");
	} finally {
		releaseSessionBlocks(alice);
		releaseSessionBlocks(bob);
		STWIndex.delete(area.uuid);
		STWIndex.delete(page.uuid);
	}
});

test("WebSocket ping/pong heartbeat terminates unresponsive sockets", async () => {
	const socket = new EventEmitter();
	socket.readyState = 1;
	let pings = 0;
	let terminated = false;
	socket.ping = () => { pings++; };
	socket.terminate = () => {
		terminated = true;
		session.sockets.delete("hb");
		socket.emit("close");
	};
	socket.close = () => {};
	const session = new STWSession("ws-hb", { hostname: "127.0.0.1", port: 0 }, STWPortal.instance);
	handleWebSocket(new Request("http://localhost/?tab=hb"), socket, session, new Map([[session.sessionId, session]]), 15);
	await new Promise((resolve) => setTimeout(resolve, 55));
	assert.ok(pings >= 1);
	assert.equal(terminated, true);
});

test("Studio AI Assistant activity toggle renders for developers without Explorer and persists collapsed state", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const start = studioXml.indexOf("const stwStudioAssistantHiddenKey");
	const end = studioXml.indexOf("function _stwSetupSplitters()");
	assert.ok(start > 0 && end > start);
	const snippet = studioXml.slice(start, end);

	const storage = new Map();
	const createHarness = () => {
		const makeClassList = () => {
			const set = new Set();
			return {
				add: (name) => set.add(name),
				remove: (name) => set.delete(name),
				contains: (name) => set.has(name),
				toggle(name, force) {
					if (force === true) { set.add(name); return true; }
					if (force === false) { set.delete(name); return false; }
					if (set.has(name)) { set.delete(name); return false; }
					set.add(name);
					return true;
				}
			};
		};
		const makeEl = (tag) => ({
			tagName: tag.toUpperCase(),
			className: "",
			classList: makeClassList(),
			attributes: new Map(),
			listeners: new Map(),
			children: [],
			setAttribute(k, v) { this.attributes.set(k, String(v)); },
			getAttribute(k) { return this.attributes.get(k) ?? null; },
			append(...nodes) { this.children.push(...nodes); },
			addEventListener(type, fn) { this.listeners.set(type, fn); },
			after(node) { this._after = node; }
		});
		const searchTab = makeEl("dt");
		const rail = makeEl("div");
		rail.append(searchTab);
		const activities = makeEl("article");
		activities.querySelector = (sel) => {
			if (sel === 'dt[data-ref="c4JnzAZnRwCNpZoigzyw4Z4"]') return searchTab;
			if (sel === "dl.stwVTabs > div") return rail;
			if (sel === ".stwStudioAssistantToggle") return searchTab._after || null;
			return null;
		};
		const rightPanel = makeEl("aside");
		const toggleTemplate = {
			content: {
				firstElementChild: {
					cloneNode() {
						const item = makeEl("dt");
						item.className = "stwStudioAssistantToggle";
						const btn = makeEl("button");
						item.append(btn);
						item.querySelector = (sel) => sel === "button" ? btn : null;
						return item;
					}
				}
			}
		};
		const ctx = {
			localStorage: {
				getItem: (k) => storage.has(k) ? storage.get(k) : null,
				setItem: (k, v) => storage.set(k, String(v))
			},
			document: {
				getElementById: (id) => id === "c0noSBwtDMLHBsBzHQTRC5W" ? activities : id === "rightPanel" ? rightPanel : id === "stwTplAssistantToggle" ? toggleTemplate : null
			}
		};
		runInNewContext(snippet, ctx);
		return { ctx, searchTab, rightPanel };
	};

	const first = createHarness();
	first.ctx._stwStudioPrepareActivities("true");
	const toggleItem = first.searchTab._after;
	assert.ok(toggleItem, "AI Assistant toggle should be inserted after Search when Explorer is absent");
	const toggleBtn = toggleItem.children[0];
	assert.equal(toggleBtn.getAttribute("aria-pressed"), "true");
	assert.equal(first.rightPanel.classList.contains("stwStudioAssistantHidden"), false);

	toggleBtn.listeners.get("click")();
	assert.equal(toggleBtn.getAttribute("aria-pressed"), "false");
	assert.equal(first.rightPanel.classList.contains("stwStudioAssistantHidden"), true);
	assert.equal(storage.get("stwStudioAssistantHidden"), "true");

	// Reloading Studio restores the collapsed state from localStorage.
	const second = createHarness();
	second.ctx._stwStudioPrepareActivities("true");
	const secondBtn = second.searchTab._after.children[0];
	assert.equal(secondBtn.getAttribute("aria-pressed"), "false");
	assert.equal(second.rightPanel.classList.contains("stwStudioAssistantHidden"), true);

	// Expanding again updates localStorage back to "false".
	secondBtn.listeners.get("click")();
	assert.equal(storage.get("stwStudioAssistantHidden"), "false");
	assert.equal(second.rightPanel.classList.contains("stwStudioAssistantHidden"), false);

	// Header close helper hides the panel, updates aria-pressed, and persists state.
	second.ctx._stwStudioSetAssistantHidden(true);
	assert.equal(secondBtn.getAttribute("aria-pressed"), "false");
	assert.equal(second.rightPanel.classList.contains("stwStudioAssistantHidden"), true);
	assert.equal(storage.get("stwStudioAssistantHidden"), "true");
});

test("Enterprise OIDC SSO authenticates via PKCE and links/maps to local Spin the Web users and RBV roles", async () => {
	const previousEnv = {
		USERS: process.env.USERS,
		OIDC_ISSUER: process.env.OIDC_ISSUER,
		OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID,
		OIDC_CLIENT_SECRET: process.env.OIDC_CLIENT_SECRET,
		OIDC_LABEL: process.env.OIDC_LABEL,
		OIDC_SUBJECT_CLAIM: process.env.OIDC_SUBJECT_CLAIM,
		OIDC_LINK_BY_EMAIL: process.env.OIDC_LINK_BY_EMAIL,
		AUTH_LOCAL: process.env.AUTH_LOCAL,
		ALLOW_DEV: process.env.ALLOW_DEV
	};
	const dir = await mkdtemp(join(tmpdir(), "stw-oidc-"));
	try {
		process.env.USERS = join(dir, "users.json");
		process.env.OIDC_ISSUER = "https://idp.example.com/v2.0";
		process.env.OIDC_CLIENT_ID = "spintheweb-client";
		process.env.OIDC_CLIENT_SECRET = "client-secret";
		process.env.OIDC_LABEL = "Sign in with Enterprise";
		process.env.OIDC_LINK_BY_EMAIL = "true";
		process.env.ALLOW_DEV = "true";
		resetOidcCache();

		// Create local users:
		// 1) SSO-only user with no local password and unlinked corporate email (will link on first verified login)
		// 2) SSO-only developer user pre-linked via /wbol/users with externalId
		// 3) Disabled user, root, and ai_agent (must all be rejected by SSO)
		await STWSecurity.createUser("maria", "Maria Rossi", "", ["user"], "maria@acme.example", "temp-ext");
		await STWSecurity.updateUser("maria", { externalId: "" });

		const adminSession = { user: "root", roles: ["root", "administrator", "user"], portal: STWPortal.instance };
		const createRes = await handleWbolApi(new Request("http://localhost/wbol/users", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				user: "dev.sso",
				name: "Dev SSO",
				roles: ["developer"],
				email: "dev@acme.example",
				externalId: "https://idp.example.com/v2.0|sub-dev-1"
			})
		}), adminSession);
		assert.equal(createRes.status, 201);
		assert.equal((await createRes.json()).externalId, "https://idp.example.com/v2.0|sub-dev-1");

		await STWSecurity.createUser("disabled.sso", "Disabled", "", ["user"], "disabled@acme.example", "sub-disabled");
		await STWSecurity.createUser("agent.sso", "Agent", "secret", ["ai_agent"], "agent@acme.example", "sub-agent");
		const users = JSON.parse(await readFile(process.env.USERS, "utf8"));
		users.find((u) => u.user === "disabled.sso").disabled = true;
		users.push({ user: "root", name: "root", roles: "root", externalId: "sub-root" });
		await writeFile(process.env.USERS, JSON.stringify(users, null, 2));

		const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "kid-1", use: "sig", alg: "RS256" };
		const signJwt = (payload, { key = privateKey, header = { alg: "RS256", typ: "JWT", kid: "kid-1" } } = {}) => {
			const b64 = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
			const input = `${b64(header)}.${b64(payload)}`;
			const sig = cryptoSign("sha256", Buffer.from(input, "utf8"), key).toString("base64url");
			return `${input}.${sig}`;
		};

		let nextClaims = null;
		let expectedChallenge = null;
		const mockFetch = async (url, options = {}) => {
			if (url === "https://idp.example.com/v2.0/.well-known/openid-configuration") {
				return new Response(JSON.stringify({
					issuer: "https://idp.example.com/v2.0",
					authorization_endpoint: "https://idp.example.com/v2.0/authorize",
					token_endpoint: "https://idp.example.com/v2.0/token",
					jwks_uri: "https://idp.example.com/v2.0/jwks"
				}), { status: 200 });
			}
			if (url === "https://idp.example.com/v2.0/jwks") {
				return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
			}
			if (url === "https://idp.example.com/v2.0/token") {
				const form = new URLSearchParams(options.body);
				assert.equal(form.get("grant_type"), "authorization_code");
				assert.equal(form.get("client_id"), "spintheweb-client");
				assert.equal(form.get("client_secret"), "client-secret");
				const computedChallenge = createHash("sha256").update(form.get("code_verifier")).digest("base64url");
				assert.equal(computedChallenge, expectedChallenge);
				return new Response(JSON.stringify({ id_token: signJwt(nextClaims()) }), { status: 200 });
			}
			return new Response("Not found", { status: 404 });
		};

		const rotateSession = (session, preserveIdentity) => {
			const next = new STWSession("rotated-" + Math.random().toString(36).slice(2), {}, STWPortal.instance);
			if (preserveIdentity) {
				next.user = session.user;
				next.name = session.name;
				next.loginId = session.loginId;
				next.roles = [...session.roles];
				next.dev = session.dev;
				next.setLoginPlaceholders();
			}
			return next;
		};

		// Session placeholders expose @@stwoidc_enabled and @@stwoidc_label when configured.
		const guestSession = new STWSession("oidc-s1", {}, STWPortal.instance);
		assert.equal(guestSession.placeholders.get("@@stwoidc_enabled"), "true");
		assert.equal(guestSession.placeholders.get("@@stwoidc_label"), "Sign in with Enterprise");

		// Step 1: First login for Maria (matches by verified email and binds externalId).
		const loginRes = await handleOidcRequest(
			new Request("https://portal.example/stw/auth/oidc/login?returnTo=/quality"),
			guestSession, guestSession.sessionId, rotateSession, { fetchImpl: mockFetch }
		);
		assert.equal(loginRes.status, 302);
		const authUrl = new URL(loginRes.headers.get("location"));
		expectedChallenge = authUrl.searchParams.get("code_challenge");
		assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
		const state1 = authUrl.searchParams.get("state");
		const nonce1 = guestSession.oidcPending.nonce;
		const now = Math.floor(Date.now() / 1000);
		nextClaims = () => ({
			iss: "https://idp.example.com/v2.0",
			aud: "spintheweb-client",
			sub: "sub-maria-99",
			email: "maria@acme.example",
			email_verified: true,
			nonce: nonce1,
			exp: now + 300
		});
		const cb1 = await handleOidcRequest(
			new Request(`https://portal.example/stw/auth/oidc/callback?code=c1&state=${encodeURIComponent(state1)}`),
			guestSession, guestSession.sessionId, rotateSession, { fetchImpl: mockFetch }
		);
		assert.equal(cb1.status, 303);
		assert.equal(cb1.headers.get("location"), "https://portal.example/quality");
		assert.match(cb1.headers.get("set-cookie"), /sessionId=rotated-/);
		assert.equal(guestSession.user, "maria");
		assert.deepEqual(guestSession.roles, ["user"]);
		assert.equal((await STWSecurity.listUsers()).find((u) => u.user === "maria").externalId, "https://idp.example.com/v2.0|sub-maria-99");

		// Step 2: Developer SSO login redirects to /stws with developer role preserved.
		const devGuest = new STWSession("oidc-s2", {}, STWPortal.instance);
		const loginDev = await handleOidcRequest(
			new Request("https://portal.example/stw/auth/oidc/login"),
			devGuest, devGuest.sessionId, rotateSession, { fetchImpl: mockFetch }
		);
		const authDev = new URL(loginDev.headers.get("location"));
		expectedChallenge = authDev.searchParams.get("code_challenge");
		const devNonce = devGuest.oidcPending.nonce;
		nextClaims = () => ({
			iss: "https://idp.example.com/v2.0",
			aud: "spintheweb-client",
			sub: "sub-dev-1",
			nonce: devNonce,
			exp: now + 300
		});
		const cbDev = await handleOidcRequest(
			new Request(`https://portal.example/stw/auth/oidc/callback?code=c2&state=${encodeURIComponent(authDev.searchParams.get("state"))}`),
			devGuest, devGuest.sessionId, rotateSession, { fetchImpl: mockFetch }
		);
		assert.equal(cbDev.status, 303);
		assert.equal(cbDev.headers.get("location"), "https://portal.example/stws");
		assert.equal(devGuest.user, "dev.sso");
		assert.equal(devGuest.dev, true);
		assert.deepEqual(devGuest.roles, ["developer", "user"]);

		// Step 3: Negative security cases (bad state, wrong nonce, bad signature, unprovisioned, disabled, root, ai_agent).
		const badState = await handleOidcRequest(
			new Request("https://portal.example/stw/auth/oidc/callback?code=c3&state=wrong"),
			new STWSession("oidc-bad-state", {}, STWPortal.instance), "oidc-bad-state", rotateSession, { fetchImpl: mockFetch }
		);
		assert.equal(badState.status, 400);

		const runDeniedCallback = async (claimsFn, { badSig = false } = {}) => {
			const s = new STWSession("oidc-neg", {}, STWPortal.instance);
			const res = await handleOidcRequest(
				new Request("https://portal.example/stw/auth/oidc/login"),
				s, s.sessionId, rotateSession, { fetchImpl: mockFetch }
			);
			const u = new URL(res.headers.get("location"));
			expectedChallenge = u.searchParams.get("code_challenge");
			const nonce = s.oidcPending.nonce;
			const { privateKey: wrongKey } = badSig ? generateKeyPairSync("rsa", { modulusLength: 2048 }) : { privateKey };
			const negFetch = async (url, opts) => {
				if (badSig && url === "https://idp.example.com/v2.0/token") {
					return new Response(JSON.stringify({ id_token: signJwt(claimsFn(nonce), { key: wrongKey }) }), { status: 200 });
				}
				return mockFetch(url, opts);
			};
			nextClaims = () => claimsFn(nonce);
			return await handleOidcRequest(
				new Request(`https://portal.example/stw/auth/oidc/callback?code=cx&state=${encodeURIComponent(u.searchParams.get("state"))}`),
				s, s.sessionId, rotateSession, { fetchImpl: negFetch }
			);
		};

		assert.equal((await runDeniedCallback((nonce) => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "sub-maria-99", nonce, exp: now + 300 }), { badSig: true })).status, 401);
		assert.equal((await runDeniedCallback(() => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "sub-maria-99", nonce: "wrong-nonce", exp: now + 300 }))).status, 401);
		assert.equal((await runDeniedCallback((nonce) => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "sub-maria-99", nonce, exp: now - 300 }))).status, 401);
		assert.equal((await runDeniedCallback((nonce) => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "unknown-sub", email: "stranger@acme.example", email_verified: true, nonce, exp: now + 300 }))).status, 403);
		assert.equal((await runDeniedCallback((nonce) => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "sub-disabled", nonce, exp: now + 300 }))).status, 403);
		assert.equal((await runDeniedCallback((nonce) => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "sub-root", nonce, exp: now + 300 }))).status, 403);
		assert.equal((await runDeniedCallback((nonce) => ({ iss: "https://idp.example.com/v2.0", aud: "spintheweb-client", sub: "sub-agent", nonce, exp: now + 300 }))).status, 403);

		// Step 4: AUTH_LOCAL=false blocks password login while external SSO remains available.
		process.env.AUTH_LOCAL = "false";
		await STWSecurity.createUser("local.user", "Local", "secret-pw", ["user"], "local@acme.example");
		const localSession = { placeholders: new Map() };
		assert.equal(await STWSecurity.authenticate(localSession, "local.user", "secret-pw"), false);

		// Step 5: CIE/SPID broker flow via OIDC_SUBJECT_CLAIM + userinfo_endpoint fallback (Codice Fiscale).
		resetOidcCache();
		process.env.OIDC_SUBJECT_CLAIM = "https://attributes.eid.gov.it/fiscal_number";
		await STWSecurity.createUser("mario.cf", "Mario Bianchi", "", ["user"], "", "RSSMRA80A01H501U");
		const cieSession = new STWSession("oidc-cie", {}, STWPortal.instance);
		const cieFetch = async (url, options = {}) => {
			if (url === "https://idp.example.com/v2.0/.well-known/openid-configuration") {
				return new Response(JSON.stringify({
					issuer: "https://idp.example.com/v2.0",
					authorization_endpoint: "https://idp.example.com/v2.0/authorize",
					token_endpoint: "https://idp.example.com/v2.0/token",
					userinfo_endpoint: "https://idp.example.com/v2.0/userinfo",
					jwks_uri: "https://idp.example.com/v2.0/jwks"
				}), { status: 200 });
			}
			if (url === "https://idp.example.com/v2.0/jwks") {
				return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
			}
			if (url === "https://idp.example.com/v2.0/token") {
				return new Response(JSON.stringify({
					id_token: signJwt(nextClaims()),
					access_token: "cie-access-token"
				}), { status: 200 });
			}
			if (url === "https://idp.example.com/v2.0/userinfo") {
				assert.equal(options.headers?.Authorization, "Bearer cie-access-token");
				return new Response(JSON.stringify({
					sub: "cie-opaque-sub",
					"https://attributes.eid.gov.it/fiscal_number": "RSSMRA80A01H501U"
				}), { status: 200 });
			}
			return new Response("Not found", { status: 404 });
		};
		const cieLogin = await handleOidcRequest(
			new Request("https://portal.example/stw/auth/oidc/login"),
			cieSession, cieSession.sessionId, rotateSession, { fetchImpl: cieFetch }
		);
		const cieAuthUrl = new URL(cieLogin.headers.get("location"));
		const cieNonce = cieSession.oidcPending.nonce;
		nextClaims = () => ({
			iss: "https://idp.example.com/v2.0",
			aud: "spintheweb-client",
			sub: "cie-opaque-sub",
			nonce: cieNonce,
			exp: now + 300
		});
		const cieCallback = await handleOidcRequest(
			new Request(`https://portal.example/stw/auth/oidc/callback?code=cie1&state=${encodeURIComponent(cieAuthUrl.searchParams.get("state"))}`),
			cieSession, cieSession.sessionId, rotateSession, { fetchImpl: cieFetch }
		);
		assert.equal(cieCallback.status, 303);
		assert.equal(cieSession.user, "mario.cf");
		assert.deepEqual(cieSession.roles, ["user"]);

		// Verify stwCommon.wbol parses cleanly as XML.
		const commonXml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
		assert.equal(WBOL(commonXml).type, "Area");
	} finally {
		resetOidcCache();
		for (const [k, v] of Object.entries(previousEnv)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await rm(dir, { recursive: true, force: true });
	}
});

test("root /wbol/authentication admin endpoint manages SSO settings without leaking secrets and stwCommon form compiles", async () => {
	const envKeys = [
		"AUTH_LOCAL", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET",
		"OIDC_REDIRECT_URI", "OIDC_SCOPES", "OIDC_LABEL", "OIDC_SUBJECT_CLAIM", "OIDC_LINK_BY_EMAIL"
	];
	const oldEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
	const origReadCfg = STWSecurity.readConfiguration;
	const origUpdateCfg = STWSecurity.updateConfiguration;
	const stored = { AUTH_LOCAL: "true" };
	STWSecurity.readConfiguration = async () => ({ ...stored });
	STWSecurity.updateConfiguration = async (patch) => {
		for (const [k, v] of Object.entries(patch)) {
			if (v === "") delete stored[k];
			else stored[k] = v;
		}
	};
	try {
		for (const k of envKeys) delete process.env[k];
		resetOidcCache();

		// Non-root users are forbidden via /wbol/authentication.
		const adminSession = { roles: ["administrator", "user"], placeholders: new Map() };
		const devSession = { roles: ["developer", "user"], placeholders: new Map() };
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/authentication"), adminSession)).status, 403);
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/authentication"), devSession)).status, 403);

		const rootSession = new STWSession("root-auth-cfg", {}, STWPortal.instance);
		rootSession.roles = ["root", "administrator", "user"];

		// Lockout guard: cannot disable AUTH_LOCAL before configuring OIDC_ISSUER & OIDC_CLIENT_ID.
		const lockoutRes = await handleWbolApi(new Request("http://localhost/wbol/authentication", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ AUTH_LOCAL: "false" })
		}), rootSession);
		assert.equal(lockoutRes.status, 400);

		// Save valid OIDC + CIE settings and secret.
		const saveRes = await handleWbolApi(new Request("http://localhost/wbol/authentication", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				AUTH_LOCAL: "false",
				OIDC_ISSUER: "https://idp.pa.example/realms/cie",
				OIDC_CLIENT_ID: "pa-portal",
				OIDC_CLIENT_SECRET: "super-secret-oidc",
				OIDC_LABEL: "Entra con CIE / SPID",
				OIDC_SUBJECT_CLAIM: "https://attributes.eid.gov.it/fiscal_number",
				OIDC_LINK_BY_EMAIL: "false"
			})
		}), rootSession);
		assert.equal(saveRes.status, 200);
		const saveText = await saveRes.text();
		assert.doesNotMatch(saveText, /super-secret-oidc/);
		const saved = JSON.parse(saveText);
		assert.equal(saved.configured, true);
		assert.equal(saved.config.hasClientSecret, true);
		assert.equal(saved.config.AUTH_LOCAL, "false");
		assert.equal(saved.config.OIDC_LABEL, "Entra con CIE / SPID");
		assert.equal(process.env.OIDC_CLIENT_SECRET, "super-secret-oidc");
		assert.equal(rootSession.placeholders.get("@@stwoidc_enabled"), "true");
		assert.equal(rootSession.placeholders.get("@@stwoidc_label"), "Entra con CIE / SPID");

		// Test discovery action via mock fetchImpl.
		const testRes = await handleAuthenticationAdminApi(new Request("http://localhost/wbol/authentication", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action: "test" })
		}), rootSession, {
			fetchImpl: async (url) => {
				if (url === "https://idp.pa.example/realms/cie/.well-known/openid-configuration") {
					return new Response(JSON.stringify({
						issuer: "https://idp.pa.example/realms/cie",
						authorization_endpoint: "https://idp.pa.example/realms/cie/auth",
						token_endpoint: "https://idp.pa.example/realms/cie/token",
						jwks_uri: "https://idp.pa.example/realms/cie/jwks"
					}), { status: 200 });
				}
				if (url === "https://idp.pa.example/realms/cie/jwks") {
					return new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: "k1" }] }), { status: 200 });
				}
				return new Response("Not found", { status: 404 });
			}
		});
		assert.equal(testRes.status, 200);
		const testBody = await testRes.json();
		assert.equal(testBody.ok, true);
		assert.equal(testBody.jwksKeys, 1);

		// Clear client secret.
		const clearRes = await handleWbolApi(new Request("http://localhost/wbol/authentication", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ clearClientSecret: true })
		}), rootSession);
		assert.equal(clearRes.status, 200);
		assert.equal((await clearRes.json()).config.hasClientSecret, false);
		assert.equal(process.env.OIDC_CLIENT_SECRET, undefined);

		// Verify stwCommon.wbol wraps the three Configuration forms in a Tabs content under Configuration.
		const commonWbol = WBOL(await readFile("./webbaselets/stwCommon.wbol", "utf8"));
		const findById = (node, uuid) => node.uuid === uuid ? node : (node.children || []).reduce((acc, ch) => acc || findById(ch, uuid), null);
		const configPage = findById(commonWbol, "p2QRzp9e4jh4XK8EEMPXEMH");
		const cfgTabs = findById(configPage, "c6CfgTab3N8mQ5wS2kV9pR4");
		assert.ok(cfgTabs, "Configuration tabs content exists");
		assert.equal(cfgTabs.subtype, "Tabs");
		assert.equal(cfgTabs.section, "main");
		assert.deepEqual(cfgTabs.options.map((opt) => opt.ref), [
			"c2mKzHtKJ9CAWaGfqxW60PS",
			"c1FZgoPu6iNiYDD3wvf8OOX",
			"c8AuthCfg2M9kP4vR7nX1qT"
		]);
		for (const formId of cfgTabs.options.map((opt) => opt.ref)) {
			const formNode = findById(configPage, formId);
			assert.ok(formNode, `Configuration form ${formId} exists`);
			assert.equal(formNode.section, undefined, `Configuration form ${formId} should render inside Tabs only`);
		}
		const authForm = findById(configPage, "c8AuthCfg2M9kP4vR7nX1qT");
		assert.equal(authForm.slug.en, "authentication");
		const rendered = await new STWLayout(authForm.layout.en).render(
			[],
			new Map([["@@stwlanguage", "en"]]),
			{ sessionId: "auth-form-test", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "localhost", tz: "UTC" },
			"",
			authForm.uuid
		);
		assert.match(rendered.HTML, /name="AUTH_LOCAL"/);
		assert.match(rendered.HTML, /name="OIDC_ISSUER"/);
		assert.match(rendered.HTML, /name="OIDC_SUBJECT_CLAIM"/);
	} finally {
		resetOidcCache();
		STWSecurity.readConfiguration = origReadCfg;
		STWSecurity.updateConfiguration = origUpdateCfg;
		for (const k of envKeys) {
			if (oldEnv[k] === undefined) delete process.env[k];
			else process.env[k] = oldEnv[k];
		}
	}
});

function createFakeSqlClient(type, capture) {
	if (type === "mysql") {
		return {
			execute: async (query, values) => {
				capture(query, values);
				if (query.includes("WHERE 1 = 0")) return [[], [{ name: "id" }, { name: "name" }]];
				return [{ affectedRows: 1, insertId: 42 }, []];
			},
			end: async () => {}
		};
	}
	if (type === "postgres") {
		return {
			query: async (query, values) => {
				capture(query, values);
				if (query.endsWith("WHERE 1 = 0")) {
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
					recordset.columns = query.includes("WHERE 1 = 0") ? { id: {}, name: {} } : { id: {} };
					if (!query.includes("WHERE 1 = 0")) recordset.push({ id: 42 });
					return { recordset, rowsAffected: [query.includes("WHERE 1 = 0") ? 0 : 1] };
				}
			};
		},
		close: async () => {}
	};
}

test("WBLL v renders empty and whitespace strings as blank rather than zero", async () => {
	const placeholders = new PlaceholderMap();
	placeholders.set("@@empty", "");
	placeholders.set("@@spaces", "   ");
	placeholders.set("@@zero", "0");
	assert.equal((await new STWLayout("v(';;@@empty')").render([], placeholders)).HTML, "");
	assert.equal((await new STWLayout("v(';;@@spaces')").render([], placeholders)).HTML, "");
	assert.equal((await new STWLayout("v(';;@@zero')").render([], placeholders)).HTML, "0");
});

test("stwCommon Log off and stwStudio Connector bindings and Element picker serve cleanly", async () => {
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);
	const commonWbol = WBOL(await readFile("./webbaselets/stwCommon.wbol", "utf8"));
	const studioWbol = WBOL(await readFile("./webbaselets/stwStudio.wbol", "utf8"));
	const portal = STWPortal.instance;

	const logOff = new STWForm(findNode(commonWbol, "c3E8j7GKWTKU1z92E74cWfk"));
	const authForm = new STWForm(findNode(commonWbol, "c8AuthCfg2M9kP4vR7nX1qT"));
	const pickerDef = findNode(studioWbol, "c6ElemPick3N8mQ5wS2kV9p");
	const pickerTreeDef = findNode(studioWbol, "c6ElemPickTree8K2mP4qR6");
	const connBindDef = findNode(studioWbol, "c7ConnBind8K2mP4qR6vT9x");
	const picker = new STWForm(pickerDef);
	const pickerTree = new STWTree(pickerTreeDef);
	const connBind = new STWForm(connBindDef);
	authForm.visibility.set("root", true);
	picker.visibility.set("developer", true);
	pickerTree.visibility.set("developer", true);
	connBind.visibility.set("developer", true);
	const emptyPage = new STWPage({ uuid: "pEmptySlotTest000000001", slug: { en: "empty-slot-test" } });
	emptyPage.visibility.set("developer", true);

	const previousInit = STWConnectors.initialize;
	const previousListSql = STWConnectors.listSqlConnectors;
	STWConnectors.initialize = async () => {};
	STWConnectors.listSqlConnectors = async () => [];
	const previousIndexEntries = [
		[pickerTree.uuid, STWIndex.get(pickerTree.uuid)],
		[emptyPage.uuid, STWIndex.get(emptyPage.uuid)],
		[logOff.uuid, STWIndex.get(logOff.uuid)],
		[authForm.uuid, STWIndex.get(authForm.uuid)]
	];
	STWIndex.set(pickerTree.uuid, pickerTree);
	STWIndex.set(emptyPage.uuid, emptyPage);
	STWIndex.set(logOff.uuid, logOff);
	STWIndex.set(authForm.uuid, authForm);
	try {
		for (const roles of [["developer", "user"], ["user"]]) {
			const session = new STWSession(`logoff-test-${roles[0]}`, {}, portal);
			session.setLanguage("en");
			session.roles = roles;
			session.placeholders.set("@@stwloginname", roles.includes("developer") ? "root" : "john");
			const payload = await (await logOff.serve(new Request("http://localhost/"), session)).json();
			assert.equal(payload.error, false);
			assert.match(payload.body, /<i class='fa-light fa-(helmet-safety|user)'[^>]*><\/i> <a /);
			assert.match(payload.body, /value="stwlogoff"/);
		}

		const devSession = new STWSession("studio-regression-test", {}, portal);
		devSession.setLanguage("en");
		devSession.roles = ["developer", "leaddeveloper", "root", "user"];
		devSession.placeholders.set("@@stwlanguage", "en");
		devSession.placeholders.set("@title", 'Select: "Main" Page');
		devSession.placeholders.set("@pickerlanguage", "en");
		devSession.placeholders.set("@uuid", emptyPage.uuid);

		const authPayload = await (await authForm.serve(new Request("http://localhost/"), devSession)).json();
		assert.equal(authPayload.error, false);
		assert.match(authPayload.body, /· Configure OIDC_ISSUER/);

		const pickerTreePayload = await (await pickerTree.serve(new Request("http://localhost/"), devSession)).json();
		assert.equal(pickerTreePayload.error, false);
		assert.match(pickerTreePayload.body, /stwStudioPickerNode/);

		const pickerPayload = await (await picker.serve(new Request("http://localhost/"), devSession)).json();
		assert.equal(pickerPayload.error, false);
		assert.match(pickerPayload.body, /<i class='fa-light fa-fw fa-sitemap' aria-hidden='true'><\/i> Select: &quot;Main&quot; Page/);

		const connBindPayload = await (await connBind.serve(new Request("http://localhost/"), devSession)).json();
		assert.equal(connBindPayload.error, false);
		assert.equal(connBindPayload.body, "");

		const editorDef = findNode(studioWbol, "c2wTDvvpusYceXR3MtZdGZQ");
		const genSelDef = findNode(studioWbol, "c2UgXF7MnH6ySMO2VMNMv27");
		const optionRefs = (editorDef.options || []).map((opt) => opt.ref);
		const metaIdx = optionRefs.indexOf("c3K5qDV2B2M7YXc4kUzTwll");
		assert.ok(metaIdx >= 0);
		assert.equal(optionRefs[metaIdx + 1], "c7ConnBind8K2mP4qR6vT9x");
		assert.doesNotMatch(genSelDef.layout.en || "", /c7ConnBind8K2mP4qR6vT9x/);
		assert.doesNotMatch(connBindDef.layout.en || "", /\\s\([^)]*\bheader=/i);

		const slotPage = new STWArea({
			uuid: "pSlotReqTest00000000001",
			slug: { en: "slot-req-test" },
			metadata: { en: JSON.stringify({ requires: { connector: { name: "test_slot", kind: "sql", tables: ["items"], ddl: "CREATE TABLE items (id INT)" } } }) }
		});
		slotPage.visibility.set("developer", true);
		const prevSlotPage = STWIndex.get(slotPage.uuid);
		STWIndex.set(slotPage.uuid, slotPage);
		try {
			const req1 = new Request(`http://wbol.internal/wbol/${emptyPage.uuid}`);
			const res1 = await handleWbolApi(req1, devSession);
			assert.equal(res1.status, 200);
			const data1 = await res1.json();
			assert.equal(data1.hasConnectorRequirements, false);

			const req2 = new Request(`http://wbol.internal/wbol/${slotPage.uuid}`);
			const res2 = await handleWbolApi(req2, devSession);
			assert.equal(res2.status, 200);
			const data2 = await res2.json();
			assert.equal(data2.hasConnectorRequirements, true);
		} finally {
			if (prevSlotPage === undefined) STWIndex.delete(slotPage.uuid);
			else STWIndex.set(slotPage.uuid, prevSlotPage);
		}
	} finally {
		STWConnectors.initialize = previousInit;
		STWConnectors.listSqlConnectors = previousListSql;
		for (const [id, prev] of previousIndexEntries) {
			if (prev === undefined) STWIndex.delete(id);
			else STWIndex.set(id, prev);
		}
	}
});

test("STWPortal resolves leading-slash UUIDs and handleHttp pushes GET /<uuid> over WebSocket", async () => {
	const portal = STWPortal.instance;
	const contentUuid = "cLeadingSlashTest000001";
	const content = new STWText({ uuid: contentUuid, subtype: "Text", section: "modal", layout: { en: "t('Hello')" } });
	content.isVisible = () => 1;
	content.pathname = () => "/leading-slash-test";
	const previousIndex = STWIndex.get(contentUuid);
	STWIndex.set(contentUuid, content);
	try {
		assert.equal(portal.find({ placeholders: new Map() }, `/${contentUuid}`), content);
		const resolved = portal.resolve({ placeholders: new Map() }, `/${contentUuid}?foo=bar`);
		assert.equal(resolved?.element, content);

		const messages = [];
		const session = {
			dev: false,
			placeholders: new Map([["@@stwlanguage", "en"]]),
			sockets: new Map([["tab", { send: data => messages.push(JSON.parse(data)) }]])
		};
		const response = await handleHttp(
			new Request(`http://localhost/${contentUuid}?foo=bar`, { headers: { cookie: "sessionId=test" } }),
			session,
			"test"
		);
		assert.equal(response.status, 204);
		assert.equal(messages.length, 1);
		assert.equal(messages[0].id, contentUuid);
		assert.equal(messages[0].section, "modal");
		assert.match(messages[0].body, /Hello/);
	} finally {
		if (previousIndex === undefined) STWIndex.delete(contentUuid);
		else STWIndex.set(contentUuid, previousIndex);
	}
});

test("stwSC, stwGC, and stwCC set, read, and clear cookies in stwClient.js", async () => {
	const clientSource = await readFile("stwScripts/stwClient.js", "utf8");
	let cookieJar = new Map();
	const documentStub = {
		get cookie() {
			return [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
		},
		set cookie(assignment) {
			const [pair, ...attrs] = String(assignment).split(";");
			const eq = pair.indexOf("=");
			const name = pair.slice(0, eq).trim();
			const value = pair.slice(eq + 1).trim();
			const expired = attrs.some((a) => /^Expires=Thu, 01 Jan 1970/i.test(a.trim()));
			if (expired) cookieJar.delete(name);
			else cookieJar.set(name, value);
		},
		addEventListener() {}
	};
	const context = {
		window: { self: null, top: null, addEventListener() {} },
		document: documentStub,
		sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
		crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000001" },
		WeakMap,
		Set,
		Map,
		Date,
		Event,
		console,
		setTimeout
	};
	context.window.self = context.window;
	context.window.top = context.window;
	runInNewContext(clientSource, context);

	context.stwSC("pref_key", "a=1&b=2");
	assert.equal(context.stwGC("pref_key"), "a=1&b=2");
	assert.equal(context.stwGC("missing_key"), "");
	context.stwCC("pref_key");
	assert.equal(context.stwGC("pref_key"), "");
});

test("WBLL \\A and \\n semantics across List, Table, Form, and cell contexts", async () => {
	const { STWLayout } = await import("../stwComponents/stwWBLL.js");
	const session = { sessionId: "test-session", placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };

	// 1. List: \A sets attributes on <li>
	const listLayout = new STWLayout(`\\A('class="highlight" data-id="1"')f`);
	const listOut = await listLayout.render(["name"], new Map([["@@name", "Alice"]]), session, "li");
	assert.equal(listOut.HTML, `<li class="highlight" data-id="1">Alice</li>`);

	// 2. Table: \A sets attributes on tbody <tr> without downgrading thead
	const tableAttrsLayout = new STWLayout(`\\A('style="opacity:0.3" onclick="openRow()"')l('Name')f l('Role')f`);
	const theadOut = await tableAttrsLayout.render(["name", "role"], new Map(), session, "thead");
	assert.equal(theadOut.cols, 2);
	assert.equal(theadOut.HTML, `<tr><th>Name</th><th>Role</th></tr>`);
	const tbodyOut = await tableAttrsLayout.render(
		["name", "role"],
		new Map([["@@name", "Alice"], ["@@role", "Admin"]]),
		session,
		"tbody"
	);
	assert.equal(tbodyOut.HTML, `<tr style="opacity:0.3" onclick="openRow()"><td>Alice</td><td>Admin</td></tr>`);

	// 3. Table: \n and \n\A open a sibling spanning <tr> without nested <tr>
	const tableSpanLayout = new STWLayout(`l('Name')f l('Role')f\\n\\A('class="detail"')f`);
	const spanHead = await tableSpanLayout.render(["name", "role", "note"], new Map(), session, "thead");
	assert.equal(spanHead.cols, 2);
	assert.equal(spanHead.HTML, `<tr><th>Name</th><th>Role</th></tr>`);
	const spanBody = await tableSpanLayout.render(
		["name", "role", "note"],
		new Map([["@@name", "Alice"], ["@@role", "Admin"], ["@@note", "Extra"]]),
		session,
		"tbody"
	);
	assert.equal(spanBody.HTML, `<tr><td>Alice</td><td>Admin</td></tr><tr class="detail"><td colspan="2">Extra</td></tr>`);

	// 4. Form: \A / \n('...') / \n\A('...') replace default stwLine class when class is provided, keep stwLine when omitted, and keep fields inside
	const formLayout = new STWLayout(`\\A('class="band"')l('A')e\\n\\A('class="stickyBottom"')b(';stwsubmit')t('Save')\\nl('B')e`);
	const formOut = await formLayout.render(["a", "b"], new Map([["@@a", "1"], ["@@b", "2"]]), session, "");
	assert.match(formOut.HTML, /^<div class="band" style="display:flex;flex-basis:100%;"><label for="stwE0">A<input[^>]*><\/label><\/div><div class="stickyBottom" style="display:flex;flex-basis:100%;"><button[^>]*>Save<\/button><\/div><div class="stwLine" style="display:flex;flex-basis:100%;"><label for="stwE2">B<input[^>]*><\/label><\/div>$/);

	// 5. Cell context (Calendar, Tree, Chart, Pivot): \A and \n are ignored
	const cellLayout = new STWLayout(`\\A('class="ignored"')f\\n('class="ignored2"')f`);
	const cellOut = await cellLayout.render(["a", "b"], new Map([["@@a", "1"], ["@@b", "2"]]), session, "cell");
	assert.equal(cellOut.HTML, `12`);
});

test("WBLL stwismember and stwisnotmember settings evaluate session roles and bypass for root", async () => {
	const { STWLayout } = await import("../stwComponents/stwWBLL.js");
	const makeSession = (roles) => ({
		sessionId: "test-session",
		roles,
		placeholders: new Map([["@@stwlanguage", "en"]]),
		baseurl: "",
		tz: "UTC"
	});

	const enabledLayout = new STWLayout(`\\s('enabled="stwismember;Livello_3,CSA"')e(';code')`);
	assert.match((await enabledLayout.render([], new Map(), makeSession(["user", "Livello_3"]), "")).HTML, /<input\b/);
	assert.doesNotMatch((await enabledLayout.render([], new Map(), makeSession(["user", "Livello_3"]), "")).HTML, /<output\b/);
	assert.match((await enabledLayout.render([], new Map(), makeSession(["root"]), "")).HTML, /<input\b/);
	assert.match((await enabledLayout.render([], new Map(), makeSession(["user", "Livello_1"]), "")).HTML, /<output\b/);
	assert.doesNotMatch((await enabledLayout.render([], new Map(), makeSession(["user", "Livello_1"]), "")).HTML, /<input\b/);

	const notMemberLayout = new STWLayout(`\\s('enabled="stwisnotmember;guest"')e(';code')`);
	assert.match((await notMemberLayout.render([], new Map(), makeSession(["user"]), "")).HTML, /<input\b/);
	assert.match((await notMemberLayout.render([], new Map(), makeSession(["root"]), "")).HTML, /<input\b/);
	assert.match((await notMemberLayout.render([], new Map(), makeSession(["guest"]), "")).HTML, /<output\b/);
	assert.doesNotMatch((await notMemberLayout.render([], new Map(), makeSession(["guest"]), "")).HTML, /<input\b/);

	const visibleLayout = new STWLayout(`\\s('visible="stwismember;CSA"')t('Secret')`);
	assert.equal((await visibleLayout.render([], new Map(), makeSession(["CSA"]), "")).settings.get("visible"), "true");
	assert.equal((await visibleLayout.render([], new Map(), makeSession(["root"]), "")).settings.get("visible"), "true");
	assert.equal((await visibleLayout.render([], new Map(), makeSession(["guest"]), "")).settings.get("visible"), "false");
});

test("searchConnectorSchemasLive queries metadata catalog with bound parameters for truncated connectors", async () => {
	const { STWConnectors } = await import("../stwComponents/stwConnectors.js");
	const { searchLiveConnectorSchema, searchConnectorSchemasLive } = await import("../stwComponents/stwConnectorSchema.js");
	const hadConn = STWConnectors.connectors.has("sap_mock");
	const prevConn = STWConnectors.connectors.get("sap_mock");
	const queries = [];

	STWConnectors.connectors.set("sap_mock", {
		type: "mysql",
		client: {
			async query(sql, params) {
				queries.push({ sql, params });
				if (sql.includes("UNION")) {
					return [[{ name: "KNA1" }]];
				}
				if (sql.includes("FROM INFORMATION_SCHEMA.TABLES")) {
					return [[{ name: "KNA1", kind: "BASE TABLE", comment: "Customer Master" }]];
				}
				if (sql.includes("FROM INFORMATION_SCHEMA.COLUMNS")) {
					return [[
						{ tbl: "KNA1", col: "KUNNR", dtype: "varchar", nullable: "NO", ckey: "PRI", comment: "Customer Number" },
						{ tbl: "KNA1", col: "NAME1", dtype: "varchar", nullable: "NO", ckey: "", comment: "Name 1" }
					]];
				}
				return [[]];
			}
		}
	});

	try {
		const live = await searchLiveConnectorSchema("sap_mock", { query: "KNA1 KUNNR", limit: 10 });
		assert.equal(live.length, 1);
		assert.equal(live[0].name, "KNA1");
		assert.equal(live[0].columns.length, 2);
		assert.ok(queries.every((q) => /INFORMATION_SCHEMA\./i.test(q.sql)));
		assert.ok(queries[0].params.includes("%kna1%"));

		const schemas = [{
			id: "sap_mock",
			name: "SAP ECC",
			description: "SAP ECC 6.0",
			type: "mysql",
			totalTables: 1200,
			truncated: true,
			tables: [{ name: "AAA_FIRST", kind: "table", columns: [{ name: "ID", type: "int" }] }]
		}];
		const res = await searchConnectorSchemasLive(schemas, { connector: "sap_mock", query: "KNA1 NAME1", limit: 10 });
		assert.equal(res.totalMatches, 1);
		assert.equal(res.matches[0].name, "KNA1");
		assert.equal(res.matches[0].columns[1].name, "NAME1");
	} finally {
		if (hadConn) STWConnectors.connectors.set("sap_mock", prevConn);
		else STWConnectors.connectors.delete("sap_mock");
	}
});

test("STW Studio Layout and Query modal dialogs disable drag-resize and expose expand/restore and xmark controls", async () => {
	const studioWbol = await readFile(join(process.cwd(), "webbaselets", "stwStudio.wbol"), "utf8");
	const fullscreenCss = studioWbol.match(/dialog\.stwStudioAceFullscreen\[open\]\s*\{[^}]*\}/)?.[0] || "";
	const qbCss = studioWbol.match(/&\s*dialog:has\(>\s*\.stwStudioQueryBuilder\)\s*\{[^}]*\}/)?.[0] || "";
	assert.ok(fullscreenCss, "Expected dialog.stwStudioAceFullscreen[open] CSS rule");
	assert.ok(qbCss, "Expected dialog:has(> .stwStudioQueryBuilder) CSS rule");
	assert.doesNotMatch(fullscreenCss, /resize\s*:\s*both/i);
	assert.doesNotMatch(qbCss, /resize\s*:\s*both/i);

	const aceTpl = studioWbol.match(/<template id="stwTplAceFullscreen">[\s\S]*?<\/template>/)?.[0] || "";
	assert.ok(aceTpl, "Expected declarative stwTplAceFullscreen template");
	assert.match(aceTpl, /class="fa-light fa-expand stwDialogExpand"/);
	assert.match(aceTpl, /onclick="stwToggleDialogExpand\(event\)"/);
	assert.match(aceTpl, /class="fa-light fa-xmark"/);
	assert.match(aceTpl, /onclick="this\.closest\('dialog'\)\.close\(\)"/);
	assert.match(aceTpl, /data-stw-ace-heading/);

	assert.match(studioWbol, /uuid="c1HtWsQlMPhwi4Z9GjxVJLl"[^>]*section="modal"/);
	assert.match(studioWbol, /\\s\('caption="Query" expandable'\)/);
	assert.match(studioWbol, /const closeIcon = heading\.querySelector\("i\.fa-xmark"\)/);
	assert.match(studioWbol, /const expandIcon = heading\.querySelector\(":scope > \.stwDialogExpand"\)/);
});

test("Edit connector modal uses General and OAuth tabs and preserves fields across partial PATCH updates", async () => {
	const studioWbol = await readFile(join(process.cwd(), "webbaselets", "stwStudio.wbol"), "utf8");
	const tabsBlock = studioWbol.match(/<content uuid="c2u2Flw6W2U9xibuP0SGltA"[\s\S]*?<\/content>/)?.[0] || "";
	const generalBlock = studioWbol.match(/<content uuid="c5ConnGen3M7kP2wR8vN4xQ"[\s\S]*?<\/content>/)?.[0] || "";
	const oauthBlock = studioWbol.match(/<content uuid="c6ConnOau9H4tL7zB3mY5pK"[\s\S]*?<\/content>/)?.[0] || "";

	assert.doesNotMatch(studioWbol, /c71NWK9R5GFesJODcw6kjls/, "connector-new must be removed after unifying into keyed modal");
	assert.doesNotMatch(studioWbol, /c0c7hbU3tfFe3kpmVyFeRD7/, "role-new must be removed after unifying into keyed modal");
	assert.match(tabsBlock, /type="tabs"\s+section="modal"/);
	assert.match(tabsBlock, /<option ref="c5ConnGen3M7kP2wR8vN4xQ">[\s\S]*?General[\s\S]*?<\/option>/);
	assert.match(tabsBlock, /<option ref="c6ConnOau9H4tL7zB3mY5pK">[\s\S]*?OAuth[\s\S]*?<\/option>/);

	assert.doesNotMatch(generalBlock, /\\s\([^)]*(?:caption|header)=/i);
	assert.doesNotMatch(oauthBlock, /\\s\([^)]*(?:caption|header)=/i);
	assert.match(generalBlock, /key="id"/);
	assert.match(generalBlock, /;id;@@id/);
	assert.match(generalBlock, /stwinsert;wbol;\/connectors/);
	assert.match(generalBlock, /stwupdate;wbol;\/connectors\/@@id/);
	assert.doesNotMatch(generalBlock, /stwdelete;wbol;\/connectors\/@@id/);
	assert.match(generalBlock, /;name;@@name/);
	assert.match(generalBlock, /;description;@@description/);
	assert.match(generalBlock, /;connection;@@conn/);
	assert.match(generalBlock, /;etagField;@@etagfield/);
	assert.doesNotMatch(generalBlock, /;oauth[A-Za-z]+;/);
	assert.match(oauthBlock, /key="id"/);
	assert.match(oauthBlock, /2;client_secret_post;Form body;client_secret_basic;HTTP Basic/);
	assert.match(oauthBlock, /;oauthTokenUrl;@@oauthtokenurl/);
	assert.match(oauthBlock, /;oauthClientId;@@oauthclientid/);
	assert.match(oauthBlock, /;oauthClientSecretEnv;@@oauthclientsecretenv/);
	assert.match(oauthBlock, /;oauthCsrfTokenUrl;@@oauthcsrftokenurl/);
	assert.doesNotMatch(oauthBlock, /;connection;|;passwordEnv;|;etagField;/);

	const previousConnectorsPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-connector-tabs-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, JSON.stringify([
		{
			id: "erp_api",
			name: "ERP API",
			description: "Initial ERP",
			language: "json",
			connection: "https://erp.example.test/api",
			etagField: "etag",
			oauth: {
				type: "client_credentials",
				tokenUrl: "https://auth.example.test/token",
				clientId: "client-1",
				clientSecretEnv: "ERP_SECRET",
				clientAuthMethod: "client_secret_post",
				scope: "read"
			}
		}
	]));
	process.env.CONNECTORS = connectorsPath;
	try {
		const lead = { roles: ["leaddeveloper"] };
		const patch = (body) => handleWbolApi(new Request("http://localhost/wbol/connectors/erp_api", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body)
		}), lead);

		const genRes = await patch({ name: "ERP API v2", description: "SAP S/4HANA", etagField: "@odata.etag" });
		assert.equal(genRes.status, 200);
		const afterGen = await genRes.json();
		assert.equal(afterGen.name, "ERP API v2");
		assert.equal(afterGen.description, "SAP S/4HANA");
		assert.equal(afterGen.oauth.tokenUrl, "https://auth.example.test/token");
		assert.equal(afterGen.oauth.scope, "read");

		const oauthRes = await patch({
			oauthTokenUrl: "https://auth.example.test/oauth2/token",
			oauthClientId: "client-2",
			oauthClientSecretEnv: "ERP_SECRET_V2",
			oauthClientAuthMethod: "client_secret_basic",
			oauthScope: "read write",
			oauthResource: "",
			oauthCsrfTokenUrl: ""
		});
		assert.equal(oauthRes.status, 200);
		const afterOauth = await oauthRes.json();
		assert.equal(afterOauth.name, "ERP API v2");
		assert.equal(afterOauth.description, "SAP S/4HANA");
		assert.equal(afterOauth.etagField, "@odata.etag");
		assert.equal(afterOauth.oauth.tokenUrl, "https://auth.example.test/oauth2/token");
		assert.equal(afterOauth.oauth.clientId, "client-2");
		assert.equal(afterOauth.oauth.clientAuthMethod, "client_secret_basic");
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("WBLL \\a(...) chains onto \\t/\\n/\\A and works standalone after \\s or at layout start", async () => {
	const { STWLayout } = await import("../stwComponents/stwWBLL.js");
	const session = {
		sessionId: "test-wbll-a",
		roles: ["user"],
		placeholders: new Map([["@@stwlanguage", "en"]]),
		baseurl: "",
		tz: "UTC"
	};

	const chainedTabAndLine = new STWLayout(`\\n\\a('class="row"')t('A')\\t\\a('style="text-align:right"')t('B')`);
	const r1 = await chainedTabAndLine.render([], new Map(), session, "");
	assert.match(r1.HTML, /class="stwLine row"/);
	assert.match(r1.HTML, /<span class="stwTab" style="text-align:right">B<\/span>/);

	const formWithBand = new STWLayout(`\\A('class="band"')\\a('style="text-align:left"')t('X')`);
	const r2 = await formWithBand.render([], new Map(), session, "");
	assert.match(r2.HTML, /class="band" style="display:flex;flex-basis:100%; text-align:left"/);

	const tbodyWithRowAttr = new STWLayout(`\\A('data-row="1"')\\a('class="hilite"')l('Col')f`);
	const r3 = await tbodyWithRowAttr.render(["Col"], new Map([["@@col", "Val"]]), session, "tbody");
	assert.match(r3.HTML, /^<tr data-row="1" class="hilite"><td>Val<\/td><\/tr>$/);

	const afterSettings = new STWLayout(`\\s('caption="Filtri"')\\a('style="width:1em"')l('Tipo')`);
	const r4 = await afterSettings.render([], new Map(), session, "");
	assert.match(r4.HTML, /<span style="width:1em"><\/span><label for="stwE\d+">Tipo<\/label>/);

	const leadingAttr = new STWLayout(`\\a('style="padding-top:5em"')\\nt('Sede')`);
	const r5 = await leadingAttr.render([], new Map(), session, "");
	assert.match(r5.HTML, /<span style="padding-top:5em"><\/span><div class="stwLine"/);
});

test("STW Common and STW Studio declare English as their only source language", async () => {
	const commonXml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	assert.equal(commonXml.includes("/stwc/"), false);

	for (const [label, xml] of [["stwCommon", commonXml], ["stwStudio", studioXml]]) {
		const parseErrors = [];
		const doc = new DOMParser({
			errorHandler: {
				error: (msg) => parseErrors.push(msg),
				fatalError: (msg) => parseErrors.push(msg)
			}
		}).parseFromString(xml, "application/xml");
		assert.equal(parseErrors.length, 0, label + " XML should parse without errors");
		assert.equal(doc.getElementsByTagName("parsererror").length, 0, label + " XML should have no parsererror");
		assert.deepEqual(WBOL(xml).langs, ["en"], label + " should declare English as its only language");
		assert.doesNotMatch(xml, /xml:lang="it"/, label + " should not contain Italian text variants");
	}
});

test("STW Studio Query Builder renders placeholders container, spans, and uses standard inner CSS classes", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const studioDef = WBOL(studioXml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);

	const portal = STWPortal.instance;
	await portal.readyWebbaselets();
	const session = new STWSession("qb-regression", {}, portal);
	session.setLanguage("en");
	session.roles = ["user", "developer", "leaddeveloper", "root"];
	session.placeholders.set("@@stwlanguage", "en");
	session.placeholders.set("@@stwdefaultlanguage", "en");
	session.placeholders.set("@stwquerytoken", "tok-qb-test");

	const placeholdersDef = findNode(studioDef, "c7kS9zdwgr5zoU6CKmmHOOw");
	const placeholdersForm = new STWForm(placeholdersDef);
	placeholdersForm.visibility.set("developer", true);
	const phRes = await placeholdersForm.serve(new Request("http://localhost/c7kS9zdwgr5zoU6CKmmHOOw?stwQueryToken=tok-qb-test"), session);
	assert.equal(phRes.status, 200);
	const phData = await phRes.json();
	assert.match(phData.body, /<span class="stwStudioQBPhList" data-qb-placeholders="tok-qb-test"> <\/span>/);
	assert.doesNotMatch(phData.body, /<script\b/i);

	const qbDef = findNode(studioDef, "c1HtWsQlMPhwi4Z9GjxVJLl");
	const qbForm = new STWForm(qbDef);
	qbForm.visibility.set("developer", true);
	const qbRes = await qbForm.serve(new Request("http://localhost/c1HtWsQlMPhwi4Z9GjxVJLl?stwQueryToken=tok-qb-test"), session);
	assert.equal(qbRes.status, 200);
	const qbData = await qbRes.json();
	assert.match(qbData.body, /<span class="stwStudioQBStatus" data-qb-status role="status"> <\/span>/);
	assert.match(qbData.body, /<span class="stwStudioQBSplitterH" role="separator"/);

	const { STWLayout } = await import("../stwComponents/stwWBLL.js");
	const schemaDef = findNode(studioDef, "c7ItKXDErNNXNIMchSzFaxi");
	const schemaLayout = new STWLayout(schemaDef.layout.en);
	const schemaPlaceholders = new Map([
		["@@insert", "SELECT * FROM users"],
		["@@kind", "table"],
		["@@meta", "table"],
		["@@role", "treeitem"]
	]);
	const schemaRendered = await schemaLayout.render(["label"], schemaPlaceholders, session, "li", "c7ItKXDErNNXNIMchSzFaxi", true);
	assert.match(schemaRendered.HTML, /<span data-qb-insert="SELECT \* FROM users" data-qb-kind="table"/);

	assert.equal(findNode(studioDef, "c2c5mLHYDOA3a0KERQ22K5Y")?.class, "stwAccordion");
	assert.equal(findNode(studioDef, "c7ItKXDErNNXNIMchSzFaxi")?.class, "stwTree");
	assert.equal(findNode(studioDef, "c7kS9zdwgr5zoU6CKmmHOOw")?.class, "stwForm stwCompact");
	assert.equal(findNode(studioDef, "c0IxXghoLfc509b8Xf7F69G")?.class, "stwTable");
	for (const removedClass of ["stwStudioQBSidebar", "stwStudioQBSchema", "stwStudioQBPlaceholders", "stwStudioQBResults"]) {
		assert.doesNotMatch(studioXml, new RegExp(`\\b${removedClass}\\b`));
	}
});

test("localized route segments preserve Unicode and reserve sibling suffixes", async () => {
	const previousIndex = new Map(STWIndex);
	try {
		const portal = new STWPortal({
			type: "Portal", uuid: "wSlugRoutes", langs: ["en"],
			children: [
				{ type: "Page", uuid: "pSlugA", name: { en: "A" }, slug: { en: "CAFÉ", ja: "日本語" } },
				{ type: "Page", uuid: "pSlugB", name: { en: "B" }, slug: { en: "cafe\u0301", ja: "日本語" }, visibility: { ai_agent: true } },
				{ type: "Page", uuid: "pSlugC", name: { en: "C" }, slug: { en: "café_1", ja: "別" } },
				{ type: "Area", uuid: "aSlugTarget", name: { en: "Target" }, slug: { en: "target" }, children: [
					{ type: "Page", uuid: "pSlugMountA", name: { en: "A" }, slug: { en: "résumé" } },
					{ type: "Page", uuid: "pSlugMountB", name: { en: "B" }, slug: { en: "résumé" } }
				] },
				{ type: "Area", uuid: "aSlugMount", name: { en: "Mount" }, slug: { en: "mount" }, ref: "aSlugTarget" }
			]
		});
		const session = { portal, roles: ["root"], placeholders: new Map([["@@stwlanguage", "en"]]) };
		const [first, second, reserved] = portal.children;
		assert.equal(normalizeSlug(" CAFÉ /東京! "), "café東京");
		assert.throws(() => normalizeSlug(".."), /dot path segment/);
		assert.equal(first.pathname(session), "/café");
		assert.equal(second.pathname(session), "/café_2");
		assert.equal(reserved.pathname(session), "/café_1");
		assert.equal(portal.resolve(session, "/caf%C3%A9_2").element, second);
		assert.equal(portal.resolve(session, "/cafe%CC%81").element, first);
		assert.equal(portal.resolve(session, "/caf%C3%A9%2F_2"), null);
		assert.equal(portal.resolve(session, "/%E0%A4%A"), null);
		assert.equal(decodeSlugSegment("%2e%2e"), undefined);
		assert.equal(second.slug.get("en"), "cafe\u0301");
		const mounted = portal.resolve(session, "/mount/r%C3%A9sum%C3%A9_1");
		assert.equal(mounted.element.uuid, "pSlugMountB");
		assert.equal(mounted.pathname(session), "/mount/résumé_1");
		assert.equal(portal.pathnameFor(session, mounted.element, mounted.trail), "/mount/résumé_1");
		session.placeholders.set("@@stwlanguage", "ja");
		assert.equal(first.pathname(session), "/日本語");
		assert.equal(second.pathname(session), "/日本語_1");
		assert.equal(portal.resolve(session, "/%E6%97%A5%E6%9C%AC%E8%AA%9E_1").element, second);
		const agentSession = { ...session, roles: ["ai_agent"] };
		const agentResponse = await handleHttp(new Request("http://localhost/%E6%97%A5%E6%9C%AC%E8%AA%9E_1"), agentSession);
		assert.equal(agentResponse.status, 200);
		assert.equal((await agentResponse.json()).element.uuid, second.uuid);
		const hiddenResponse = await handleHttp(new Request("http://localhost/%E6%97%A5%E6%9C%AC%E8%AA%9E"), agentSession);
		assert.equal(hiddenResponse.status, 404);
	} finally {
		STWIndex.clear();
		for (const [key, value] of previousIndex) STWIndex.set(key, value);
	}
});

test("humanizeLayoutUuids and normalizeLayoutSlugPaths round-trip WBLL destinations and preserve shortcuts", async () => {
	const { humanizeLayoutUuids, normalizeLayoutSlugPaths } = await import("../stwComponents/stwWBLL.js");
	const portalDef = WBOL(`<?xml version="1.0" encoding="utf-8"?>
<webbase uuid="wTestLayoutRefs00000001" mainpage="pHomeLayoutRefs0000001" langs="en it" version="1.0">
	<name><text xml:lang="en">Test Portal</text><text xml:lang="it">Portale Test</text></name>
	<children>
		<area uuid="aRegLayoutRefs00000001" origin="wTestLayoutRefs00000001">
			<name><text xml:lang="en" slug="registry">Registry</text><text xml:lang="it" slug="anagrafica">Anagrafica</text></name>
			<children>
				<page uuid="pHomeLayoutRefs0000001" origin="wTestLayoutRefs00000001">
					<name><text xml:lang="en" slug="orders">Orders</text><text xml:lang="it" slug="ordini">Ordini</text></name>
					<children>
						<content uuid="cGridLayoutRefs0000001" origin="wTestLayoutRefs00000001" type="table" section="main">
							<name><text xml:lang="en" slug="order-grid">Order Grid</text><text xml:lang="it" slug="griglia-ordini">Griglia Ordini</text></name>
						</content>
						<content uuid="cShortcutLayoutRef0001" origin="wTestLayoutRefs00000001" type="shortcut" ref="cGridLayoutRefs0000001" section="rightPanel" sequence="5">
							<name><text xml:lang="en" slug="grid-shortcut">Grid Shortcut</text><text xml:lang="it" slug="collegamento-griglia">Collegamento Griglia</text></name>
						</content>
					</children>
				</page>
			</children>
		</area>
		<area uuid="aMountLayoutRefs000001" origin="wTestLayoutRefs00000001" ref="aRegLayoutRefs00000001">
			<name><text xml:lang="en" slug="mounted">Mounted</text><text xml:lang="it" slug="montato">Montato</text></name>
		</area>
		<area uuid="aDupLayoutRefs00000001" origin="wTestLayoutRefs00000001">
			<name><text xml:lang="en" slug="dup">Dup</text><text xml:lang="it" slug="dup">Dup</text></name>
			<children>
				<page uuid="pDup1LayoutRefs0000001" origin="wTestLayoutRefs00000001">
					<name><text xml:lang="en" slug="item">Item 1</text><text xml:lang="it" slug="elemento">Elemento 1</text></name>
				</page>
				<page uuid="pDup2LayoutRefs0000001" origin="wTestLayoutRefs00000001">
					<name><text xml:lang="en" slug="item">Item 2</text><text xml:lang="it" slug="elemento">Elemento 2</text></name>
				</page>
			</children>
		</area>
	</children>
</webbase>`);
	const portal = new STWPortal(portalDef);
	const prevIndex = new Map(STWIndex);
	const register = (node) => {
		STWIndex.set(node.uuid, node);
		for (const child of node.children || []) register(child);
	};
	register(portal);

	try {
		const sessionEn = {
			portal,
			roles: ["developer"],
			placeholders: new PlaceholderMap([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]])
		};
		const sessionIt = {
			portal,
			roles: ["developer"],
			placeholders: new PlaceholderMap([["@@stwlanguage", "it"], ["@@stwdefaultlanguage", "en"]])
		};

		const rawWbll = [
			`// comment with a('pHomeLayoutRefs0000001')`,
			`/* block o('cGridLayoutRefs0000001') */`,
			`t('pHomeLayoutRefs0000001')`,
			`j('console.log("cGridLayoutRefs0000001")')`,
			`a('pHomeLayoutRefs0000001?id=@@id#top')t('Orders')`,
			`A('aMountLayoutRefs000001')t('Mounted')`,
			`b('cGridLayoutRefs0000001;stwsubmit;wbol;/ping')t('Go')`,
			`o('cShortcutLayoutRef0001')`,
			`O('pHomeLayoutRefs0000001')`,
			`a('https://example.com/pHomeLayoutRefs0000001')t('Ext')`,
			`a('/stw/language/it')t('IT')`,
			`a('/@dynamic/page')t('Dyn')`,
			`b('.;stwupdate;wbol;/@@uuid')`,
			`b(';stwlogoff')`,
			`a('pDup1LayoutRefs0000001')t('Dup')`,
			`a('pDup2LayoutRefs0000001')t('Dup 2')`
		].join("\n");

		const humanizedEn = humanizeLayoutUuids(rawWbll, portal, sessionEn);
		assert.match(humanizedEn, /^\/\/ comment with a\('pHomeLayoutRefs0000001'\)/m);
		assert.match(humanizedEn, /^\/\* block o\('cGridLayoutRefs0000001'\) \*\//m);
		assert.match(humanizedEn, /^t\('pHomeLayoutRefs0000001'\)/m);
		assert.match(humanizedEn, /^j\('console\.log\("cGridLayoutRefs0000001"\)'\)/m);
		assert.match(humanizedEn, /^a\('\/registry\/orders\?id=@@id#top'\)t\('Orders'\)/m);
		assert.match(humanizedEn, /^A\('\/mounted'\)t\('Mounted'\)/m);
		assert.match(humanizedEn, /^b\('\/registry\/orders\/order-grid;stwsubmit;wbol;\/ping'\)t\('Go'\)/m);
		assert.match(humanizedEn, /^o\('\/registry\/orders\/grid-shortcut'\)/m);
		assert.match(humanizedEn, /^O\('\/registry\/orders'\)/m);
		assert.match(humanizedEn, /^a\('https:\/\/example\.com\/pHomeLayoutRefs0000001'\)t\('Ext'\)/m);
		assert.match(humanizedEn, /^a\('\/stw\/language\/it'\)t\('IT'\)/m);
		assert.match(humanizedEn, /^a\('\/@dynamic\/page'\)t\('Dyn'\)/m);
		assert.match(humanizedEn, /^b\('\.;stwupdate;wbol;\/@@uuid'\)/m);
		assert.match(humanizedEn, /^b\(';stwlogoff'\)/m);
		assert.match(humanizedEn, /^a\('\/dup\/item'\)t\('Dup'\)/m);
		assert.match(humanizedEn, /^a\('\/dup\/item_1'\)t\('Dup 2'\)/m);

		const roundTripped = normalizeLayoutSlugPaths(humanizedEn, portal, sessionEn);
		assert.deepEqual(roundTripped.warnings, []);
		assert.equal(roundTripped.layout, rawWbll);

		// Italian locale round-trips Italian slug paths
		const humanizedIt = humanizeLayoutUuids(`a('pHomeLayoutRefs0000001')o('cShortcutLayoutRef0001')`, portal, sessionIt);
		assert.equal(humanizedIt, `a('/anagrafica/ordini')o('/anagrafica/ordini/collegamento-griglia')`);
		const normalizedIt = normalizeLayoutSlugPaths(humanizedIt, portal, sessionIt);
		assert.deepEqual(normalizedIt.warnings, []);
		assert.equal(normalizedIt.layout, `a('pHomeLayoutRefs0000001')o('cShortcutLayoutRef0001')`);
		const duplicatesIt = humanizeLayoutUuids(`a('pDup1LayoutRefs0000001')a('pDup2LayoutRefs0000001')`, portal, sessionIt);
		assert.equal(duplicatesIt, `a('/dup/elemento')a('/dup/elemento_1')`);
		assert.equal(normalizeLayoutSlugPaths(duplicatesIt, portal, sessionIt).layout, `a('pDup1LayoutRefs0000001')a('pDup2LayoutRefs0000001')`);

		// Path traversing through an Area shortcut mount is preserved without warning or collapsing
		const mountedChild = normalizeLayoutSlugPaths(`a('/mounted/orders')`, portal, sessionEn);
		assert.deepEqual(mountedChild.warnings, []);
		assert.equal(mountedChild.layout, `a('/mounted/orders')`);

		// Unresolved paths warn and are preserved as-is
		const withWarnings = normalizeLayoutSlugPaths(`a('/does/not/exist')`, portal, sessionEn);
		assert.equal(withWarnings.layout, `a('/does/not/exist')`);
		assert.equal(withWarnings.warnings.length, 1);
	} finally {
		STWIndex.clear();
		for (const [k, v] of prevIndex) STWIndex.set(k, v);
	}
});

test("WBOL API GET/PATCH ?layoutRefs=slugs converts layout refs, warns and saves, and Studio editor wires layoutRefs=slugs", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	assert.match(studioXml, /uuid="c2jRaNVKsjvqdp0ojbtcsUv"[\s\S]*?<query connector="wbol" parameters="\/@uuid\?layoutRefs=slugs(?:&amp;size=false)?">/);
	assert.match(studioXml, /b\(';stwupdate;wbol;\/@@uuid\?layoutRefs=slugs'\)/);

	const portal = STWPortal.instance;
	await portal.readyWebbaselets();
	const devSession = {
		sessionId: "layout-refs-api-test",
		user: "dev",
		roles: ["developer", "leaddeveloper", "root"],
		portal,
		placeholders: new PlaceholderMap([
			["@@stwlanguage", "en"],
			["@@stwdefaultlanguage", "en"],
			["@@stwlogin", "dev"],
			["@@stwloginid", "1"]
		])
	};

	const testArea = new STWArea({
		type: "Area",
		uuid: "aApiLayoutRefs00000001",
		origin: portal.uuid,
		name: { en: "Layout Refs Area" },
		slug: { en: "layout-refs-area" },
		visibility: { developer: true },
		children: [
			{
				type: "Page",
				uuid: "pApiLayoutRefs00000001",
				origin: portal.uuid,
				name: { en: "Target Page" },
				slug: { en: "target-page" },
				visibility: { developer: true },
				children: []
			},
			{
				type: "Page",
				uuid: "pApiLayoutRefsHost0001",
				origin: portal.uuid,
				name: { en: "Host Page" },
				slug: { en: "host-page" },
				visibility: { developer: true },
				children: [
					{
						type: "Content",
						subtype: "Form",
						uuid: "cApiLayoutRefsForm0001",
						origin: portal.uuid,
						name: { en: "Host Form" },
						slug: { en: "host-form" },
						section: "main",
						visibility: { developer: true },
						layout: { en: `a('pApiLayoutRefs00000001')t('Target')` }
					},
					{
						type: "Content",
						subtype: "Text",
						uuid: "cApiLayoutRefsText0001",
						origin: portal.uuid,
						name: { en: "Raw Text" },
						slug: { en: "raw-text" },
						section: "main",
						visibility: { developer: true },
						layout: { en: `a('pApiLayoutRefs00000001')` }
					}
				]
			}
		]
	});
	testArea.parent = portal;
	portal.children.push(testArea);
	const register = (node) => {
		STWIndex.set(node.uuid, node);
		for (const child of node.children || []) register(child);
	};
	register(testArea);

	try {
		// Default GET keeps raw UUID
		const rawGet = await (await handleWbolApi(new Request("http://localhost/wbol/cApiLayoutRefsForm0001"), devSession)).json();
		assert.equal(rawGet.layout, `a('pApiLayoutRefs00000001')t('Target')`);

		// Studio GET with ?layoutRefs=slugs converts UUID to slug path
		const slugGet = await (await handleWbolApi(new Request("http://localhost/wbol/cApiLayoutRefsForm0001?layoutRefs=slugs"), devSession)).json();
		assert.equal(slugGet.layout, `a('/layout-refs-area/target-page')t('Target')`);

		// Raw content types (Text) are never transformed
		const textSlugGet = await (await handleWbolApi(new Request("http://localhost/wbol/cApiLayoutRefsText0001?layoutRefs=slugs"), devSession)).json();
		assert.equal(textSlugGet.layout, `a('pApiLayoutRefs00000001')`);

		// PATCH with human-typed slug path normalizes to UUID automatically
		const validPatchRes = await handleWbolApi(new Request("http://localhost/wbol/cApiLayoutRefsForm0001?layoutRefs=slugs", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ layout: `a('/layout-refs-area/target-page?tab=1')t('Target')` })
		}), devSession);
		assert.equal(validPatchRes.status, 200);
		const validPatch = await validPatchRes.json();
		assert.equal(validPatch.layoutWarnings, undefined);
		assert.equal(STWIndex.get("cApiLayoutRefsForm0001").layout.get("en").wbll, `a('pApiLayoutRefs00000001?tab=1')t('Target')`);

		// PATCH with unresolved path warns and still saves
		const warnPatchRes = await handleWbolApi(new Request("http://localhost/wbol/cApiLayoutRefsForm0001?layoutRefs=slugs", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ layout: `a('/layout-refs-area/missing')t('Missing')` })
		}), devSession);
		assert.equal(warnPatchRes.status, 200);
		const warnPatch = await warnPatchRes.json();
		assert.equal(warnPatch.layoutWarnings?.length, 1);
		assert.match(warnPatch.layoutWarnings[0], /\/layout-refs-area\/missing/);
		assert.equal(STWIndex.get("cApiLayoutRefsForm0001").layout.get("en").wbll, `a('/layout-refs-area/missing')t('Missing')`);
	} finally {
		const idx = portal.children.indexOf(testArea);
		if (idx >= 0) portal.children.splice(idx, 1);
		const unregister = (node) => {
			STWIndex.delete(node.uuid);
			for (const child of node.children || []) unregister(child);
		};
		unregister(testArea);
	}
});

test("STWText text resource MIME inference from slug, leading \\s(...) overrides, and dynamic MIME guard", async () => {
	const portal = STWPortal.instance;
	assert.ok(portal, "STWPortal.instance must be initialized");

	const csvContent = new STWText({
		uuid: "cTextResCsv000000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Report CSV" },
		slug: { en: "report.csv" },
		connector: "json",
		query: JSON.stringify([{ name: "Ada, L.", note: 'He said "Hi"' }, { name: "Grace", note: "OK" }]),
		visibility: { user: true }
	});
	const xmlContent = new STWText({
		uuid: "cTextResXml000000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Feed XML" },
		slug: { en: "feed.xml" },
		connector: "json",
		query: JSON.stringify([{ name: "Ada" }, { name: "Grace" }]),
		layout: { en: "\\s('header=\"<items>\" footer=\"</items>\"')\n<item>@@name</item>" },
		visibility: { user: true }
	});
	const jsonContent = new STWText({
		uuid: "cTextResJson00000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Data JSON" },
		slug: { en: "data.json" },
		connector: "json",
		query: JSON.stringify([{ ok: true }]),
		visibility: { user: true }
	});
	const autoXmlContent = new STWText({
		uuid: "cTextResAutoXml00000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Data XML" },
		slug: { en: "data.xml" },
		connector: "json",
		query: JSON.stringify([{ name: "Ada & Grace", "1st score": 10, empty: null }]),
		layout: { en: "\\s('disposition=\"attachment\"')" },
		visibility: { user: true }
	});
	const emptyXmlContent = new STWText({
		uuid: "cTextResEmptyXml0000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Empty XML" },
		slug: { en: "empty.xml" },
		connector: "json",
		query: JSON.stringify([]),
		visibility: { user: true }
	});
	const rawXmlContent = new STWText({
		uuid: "cTextResRawXml000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Raw XML" },
		slug: { en: "raw.xml" },
		connector: "json",
		query: JSON.stringify([{ value: "<custom><ok/></custom>" }]),
		visibility: { user: true }
	});
	const dynContent = new STWText({
		uuid: "cTextResDyn000000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Dynamic Export" },
		slug: { en: "export" },
		layout: { en: "\\s('mime=\"@mime\" filename=\"@filename\"')\nhello @@stwlogin" },
		visibility: { user: true }
	});
	const excelContent = new STWText({
		uuid: "cTextResExcel0000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Excel Export" },
		slug: { en: "excel-export" },
		layout: { en: "\\s('mime=\"application/vnd.ms-excel\" filename=\"export.csv\"')\na;b\n1;2" },
		visibility: { user: true }
	});
	const versionedContent = new STWText({
		uuid: "cTextResVer000000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Release 2.0" },
		slug: { en: "release-2.0" },
		layout: { en: "<p>Notes</p>" },
		visibility: { user: true }
	});
	const plainContent = new STWText({
		uuid: "cTextResPlain0000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Intro" },
		slug: { en: "intro" },
		layout: { en: "<p>Intro</p>" },
		visibility: { user: true }
	});
	const hiddenContent = new STWText({
		uuid: "cTextResHidden000000001",
		origin: portal.uuid,
		subtype: "Text",
		name: { en: "Secret CSV" },
		slug: { en: "secret.csv" },
		visibility: { guest: false, user: false }
	});

	const testPage = new STWPage({
		uuid: "pTextResPage00000000001",
		origin: portal.uuid,
		name: { en: "Exports" },
		slug: { en: "exports" },
		visibility: { user: true }
	});
	testPage.children = [
		csvContent, xmlContent, jsonContent, autoXmlContent, emptyXmlContent, rawXmlContent,
		dynContent, excelContent, versionedContent, plainContent, hiddenContent
	];
	const testArea = new STWArea({
		uuid: "aTextResArea00000000001",
		origin: portal.uuid,
		name: { en: "Text Resources" },
		slug: { en: "text-res-area" },
		mainpage: testPage.uuid,
		visibility: { user: true }
	});
	testArea.children = [testPage];
	testArea.parent = portal;
	testPage.parent = testArea;
	for (const child of testPage.children) child.parent = testPage;
	portal.children.push(testArea);

	const register = (node) => {
		STWIndex.set(node.uuid, node);
		for (const child of node.children || []) register(child);
	};
	register(testArea);

	const makeSession = (url, roles = ["user"]) => {
		const sess = new STWSession("text-res-session", "127.0.0.1", portal);
		sess.user = "alice";
		sess.name = "Alice";
		sess.loginId = "7";
		sess.roles = roles;
		sess.setPlaceholders(new Request(url));
		return sess;
	};

	try {
		// 1. Slug extension inference: .csv, .xml, .json
		const csvReq = new Request("http://localhost/text-res-area/exports/report.csv");
		const csvRes = await handleHttp(csvReq, makeSession(csvReq.url), "text-res-session", () => {});
		assert.equal(csvRes.status, 200);
		assert.equal(csvRes.headers.get("Content-Type"), "text/csv;charset=utf-8");
		assert.equal(csvRes.headers.get("X-Content-Type-Options"), "nosniff");
		assert.equal(await csvRes.text(), 'name,note\r\n"Ada, L.","He said ""Hi"""\r\nGrace,OK');

		const xmlReq = new Request("http://localhost/text-res-area/exports/feed.xml");
		const xmlRes = await handleHttp(xmlReq, makeSession(xmlReq.url), "text-res-session", () => {});
		assert.equal(xmlRes.status, 200);
		assert.equal(xmlRes.headers.get("Content-Type"), "application/xml;charset=utf-8");
		assert.equal(await xmlRes.text(), "<items><item>Ada</item><item>Grace</item></items>");

		const jsonReq = new Request("http://localhost/text-res-area/exports/data.json");
		const jsonRes = await handleHttp(jsonReq, makeSession(jsonReq.url), "text-res-session", () => {});
		assert.equal(jsonRes.status, 200);
		assert.equal(jsonRes.headers.get("Content-Type"), "application/json;charset=utf-8");
		assert.deepEqual(JSON.parse(await jsonRes.text()).rows, [{ ok: true }]);

		// 1b. Auto XML serialization + disposition="attachment" defaulting filename to slug (both slug & UUID URLs)
		for (const targetPath of ["/text-res-area/exports/data.xml", `/${autoXmlContent.uuid}`]) {
			const autoXmlReq = new Request(`http://localhost${targetPath}`);
			const autoXmlRes = await handleHttp(autoXmlReq, makeSession(autoXmlReq.url), "text-res-session", () => {});
			assert.equal(autoXmlRes.status, 200);
			assert.equal(autoXmlRes.headers.get("Content-Type"), "application/xml;charset=utf-8");
			assert.equal(autoXmlRes.headers.get("Content-Disposition"), 'attachment; filename="data.xml"');
			const autoXmlText = await autoXmlRes.text();
			assert.match(autoXmlText, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
			assert.match(autoXmlText, /<name>Ada &amp; Grace<\/name>/);
			assert.match(autoXmlText, /<_1st_score>10<\/_1st_score>/);
			assert.match(autoXmlText, /<empty\/>/);
			const parsedDoc = new DOMParser().parseFromString(autoXmlText, "application/xml");
			assert.equal(parsedDoc.documentElement.tagName, "rows");
		}

		const emptyXmlReq = new Request("http://localhost/text-res-area/exports/empty.xml");
		const emptyXmlRes = await handleHttp(emptyXmlReq, makeSession(emptyXmlReq.url), "text-res-session", () => {});
		assert.equal(emptyXmlRes.status, 200);
		assert.equal(await emptyXmlRes.text(), '<?xml version="1.0" encoding="UTF-8"?>\n<rows/>');

		const rawXmlReq = new Request("http://localhost/text-res-area/exports/raw.xml");
		const rawXmlRes = await handleHttp(rawXmlReq, makeSession(rawXmlReq.url), "text-res-session", () => {});
		assert.equal(rawXmlRes.status, 200);
		assert.equal(await rawXmlRes.text(), "<custom><ok/></custom>");

		// 2. Leading \s(...) dynamic override + sanitized Content-Disposition
		const dynReq = new Request("http://localhost/text-res-area/exports/export?mime=text/plain&filename=../my%20report.txt");
		const dynRes = await handleHttp(dynReq, makeSession(dynReq.url), "text-res-session", () => {});
		assert.equal(dynRes.status, 200);
		assert.equal(dynRes.headers.get("Content-Type"), "text/plain;charset=utf-8");
		assert.equal(dynRes.headers.get("Content-Disposition"), 'attachment; filename="my report.txt"');
		assert.equal(await dynRes.text(), "hello alice");

		// Static custom MIME (application/vnd.ms-excel)
		const excelReq = new Request("http://localhost/text-res-area/exports/excel-export");
		const excelRes = await handleHttp(excelReq, makeSession(excelReq.url), "text-res-session", () => {});
		assert.equal(excelRes.status, 200);
		assert.equal(excelRes.headers.get("Content-Type"), "application/vnd.ms-excel");
		assert.equal(excelRes.headers.get("Content-Disposition"), 'attachment; filename="export.csv"');
		assert.equal(await excelRes.text(), "a;b\n1;2");

		// 3. Security guard: dynamic mime=@mime must reject text/html and image/svg+xml
		for (const badMime of ["text/html", "image/svg+xml"]) {
			const badReq = new Request(`http://localhost/text-res-area/exports/export?mime=${encodeURIComponent(badMime)}`);
			const badSess = makeSession(badReq.url);
			await assert.rejects(() => dynContent.serveResource(badReq, badSess), TypeError);
			const badRes = await handleHttp(badReq, badSess, "text-res-session", () => {});
			assert.equal(badRes.status, 500);
		}

		// 4. Backwards compatibility & visibility
		const verSess = makeSession("http://localhost/text-res-area/exports/release-2.0");
		assert.equal(versionedContent.isResource(verSess), false);
		assert.match(await versionedContent.render(null, verSess, { fields: [], rows: [] }), /^<article\b[^>]*><p>Notes<\/p><\/article>$/);

		const plainSess = makeSession("http://localhost/text-res-area/exports/intro");
		assert.equal(plainContent.isResource(plainSess), false);
		assert.match(await plainContent.render(null, plainSess, { fields: [], rows: [] }), /^<article\b[^>]*><p>Intro<\/p><\/article>$/);

		const hiddenReq = new Request("http://localhost/text-res-area/exports/secret.csv");
		const hiddenRes = await hiddenContent.serveResource(hiddenReq, makeSession(hiddenReq.url));
		assert.equal(hiddenRes.status, 403);
	} finally {
		const idx = portal.children.indexOf(testArea);
		if (idx >= 0) portal.children.splice(idx, 1);
		const unregister = (node) => {
			STWIndex.delete(node.uuid);
			for (const child of node.children || []) unregister(child);
		};
		unregister(testArea);
	}
});

test("Filesystem (fs) connector parses file:// connections and enforces root-only admin access", async () => {
	const posix = parseConnectorConnection("file:///mnt/rd-drawings");
	assert.equal(posix.type, "fs");
	assert.equal(posix.root, "/mnt/rd-drawings");

	const winSlash = parseConnectorConnection("file:///C:/drawings");
	assert.equal(winSlash.type, "fs");
	assert.equal(winSlash.root, "C:/drawings");

	const winDirect = parseConnectorConnection("file://C:\\drawings\\sub");
	assert.equal(winDirect.type, "fs");
	assert.equal(winDirect.root, "C:\\drawings\\sub");

	const uncForward = parseConnectorConnection("file:////rd-server/drawings/cad;extensions=.PDF, dwg , .step");
	assert.equal(uncForward.type, "fs");
	assert.equal(uncForward.root, "\\\\rd-server\\drawings\\cad");
	assert.deepEqual(uncForward.extensions, [".pdf", ".dwg", ".step"]);
	assert.equal(uncForward.connection, "file:////rd-server/drawings/cad;extensions=.pdf,.dwg,.step");

	const uncBack = parseConnectorConnection("file://\\\\rd-server\\drawings");
	assert.equal(uncBack.type, "fs");
	assert.equal(uncBack.root, "\\\\rd-server\\drawings");

	assert.throws(() => parseConnectorConnection("file://"), /absolute directory path/);
	assert.throws(() => parseConnectorConnection("file://relative/path"), /absolute directory path/);
	assert.throws(() => parseConnectorConnection("file:///mnt/drawings;extensions=*.pdf"), /comma-separated list/);

	const previousConnectorsPath = process.env.CONNECTORS;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-fs-admin-"));
	const connectorsPath = join(directory, "connectors.json");
	await writeFile(connectorsPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	try {
		await STWConnectors.resetRuntime();
		const call = (roles, method, path = "", body = undefined) => handleWbolApi(new Request(`http://localhost/wbol/connectors${path}`, {
			method,
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		}), { roles });

		const fsConnector = { id: "rd_drawings", name: "R&D Drawings", connection: `file:///${directory.replaceAll("\\", "/")};extensions=.pdf,.dwg` };
		assert.equal((await call(["leaddeveloper"], "POST", "", fsConnector)).status, 403);
		assert.equal((await call(["root"], "POST", "", fsConnector)).status, 201);
		assert.equal((await call(["leaddeveloper"], "PATCH", "/rd_drawings", { name: "Renamed" })).status, 403);
		assert.equal((await call(["root"], "PATCH", "/rd_drawings", { name: "Renamed" })).status, 200);
		assert.equal((await call(["leaddeveloper"], "DELETE", "/rd_drawings")).status, 403);

		// LeadDeveloper cannot convert a regular connector to file:// either
		assert.equal((await call(["leaddeveloper"], "POST", "", { id: "api_tmp", connection: "https://example.test" })).status, 201);
		assert.equal((await call(["leaddeveloper"], "PATCH", "/api_tmp", { connection: `file:///${directory.replaceAll("\\", "/")}` })).status, 403);
		assert.equal((await call(["root"], "DELETE", "/rd_drawings")).status, 204);
		assert.equal((await call(["leaddeveloper"], "DELETE", "/api_tmp")).status, 204);
	} finally {
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});

test("Filesystem (fs) connector lists, stats, jails paths, and streams with ranges and Content-Disposition via STWAPI", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const rootDir = await mkdtemp(join(tmpdir(), "webspinner-fs-root-"));
	const outsideDir = await mkdtemp(join(tmpdir(), "webspinner-fs-outside-"));
	const connectorsDir = await mkdtemp(join(tmpdir(), "webspinner-fs-cfg-"));
	const connectorsPath = join(connectorsDir, "connectors.json");
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");

	try {
		await mkdir(join(rootDir, "sub"), { recursive: true });
		await writeFile(join(rootDir, "drawing.pdf"), Buffer.from("0123456789ABCDEF"));
		await writeFile(join(rootDir, "sub", "part.dwg"), Buffer.from("DWG-DATA"));
		await writeFile(join(rootDir, "sub", "disegno-caf\u00e9.pdf"), Buffer.from("CAFE-PDF"));
		await writeFile(join(rootDir, "secret.txt"), "not allowed by extension filter");
		await writeFile(join(rootDir, "page.html"), "<script>alert(1)</script>");
		await writeFile(join(outsideDir, "outside.pdf"), "OUTSIDE-SECRET");

		let symlinkCreated = false;
		try {
			await symlink(join(outsideDir, "outside.pdf"), join(rootDir, "escape.pdf"));
			symlinkCreated = true;
		} catch (error) {
			if (error?.code !== "EPERM" && error?.code !== "EACCES") throw error;
		}

		const rootConnUrl = `file:///${rootDir.replaceAll("\\", "/")}`;
		await writeFile(connectorsPath, JSON.stringify([
			{ id: "rd_filtered", name: "R&D Filtered", connection: `${rootConnUrl};extensions=.pdf,.dwg` },
			{ id: "rd_all", name: "R&D All", connection: rootConnUrl }
		]));
		process.env.CONNECTORS = connectorsPath;
		await STWConnectors.resetRuntime();
		await STWConnectors.initialize(true);

		const session = new STWSession("fs-test-session", { roles: ["user"] }, portal);
		const listRes = await STWConnectors.command(session, {
			connector: "rd_filtered",
			query: JSON.stringify({ action: "list", recursive: true })
		});
		assert.deepEqual(
			listRes.rows.map((r) => `${r.type}:${r.path}`),
			["directory:sub", "file:drawing.pdf", "file:sub/disegno-caf\u00e9.pdf", "file:sub/part.dwg"]
		);

		const statRes = await STWConnectors.command(session, {
			connector: "rd_filtered",
			query: JSON.stringify({ action: "stat", path: "sub/part.dwg" })
		});
		assert.equal(statRes.rows[0].mime, "image/vnd.dwg");
		assert.equal(statRes.rows[0].size, 8);

		// Read-only enforcement
		await assert.rejects(
			() => STWConnectors.executeAction(session, "rd_filtered", "{}", "POST", {}),
			/read-only/
		);

		// API content backed by fs connector
		const apiFiltered = new STWAPI({
			uuid: "fs-api-filtered",
			subtype: "Api",
			section: "main",
			connector: "rd_filtered",
			query: JSON.stringify({ action: "read", path: "@file", disposition: "@disp" })
		});
		apiFiltered.visibility.set("user", true);

		const apiAll = new STWAPI({
			uuid: "fs-api-all",
			subtype: "Api",
			connector: "rd_all",
			query: JSON.stringify({ action: "read", path: "@file", disposition: "@disp" })
		});
		apiAll.visibility.set("user", true);

		const apiSpoof = new STWAPI({
			uuid: "fs-api-spoof",
			subtype: "Api",
			connector: "json",
			query: JSON.stringify({ mime: "text/plain", encoding: "stream", content: "" })
		});
		apiSpoof.visibility.set("user", true);

		portal.find = (_sess, path) => {
			if (path === "/fs-filtered") return apiFiltered;
			if (path === "/fs-all") return apiAll;
			if (path === "/fs-spoof") return apiSpoof;
			return null;
		};

		const doHttp = async (path, headers = {}, roles = ["user"]) => {
			const sess = new STWSession("fs-http-session", {}, portal);
			sess.roles = roles;
			const req = new Request(`http://localhost${path}`, { method: "GET", headers });
			sess.setPlaceholders(req);
			return handleHttp(req, sess, sess.sessionId);
		};

		// Full download (200)
		let res = await doHttp("/fs-filtered?file=drawing.pdf&disp=attachment");
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-type"), "application/pdf");
		assert.equal(res.headers.get("content-length"), "16");
		assert.equal(res.headers.get("accept-ranges"), "bytes");
		assert.equal(res.headers.get("cache-control"), "private, no-store");
		assert.equal(res.headers.get("content-disposition"), 'attachment; filename="drawing.pdf"');
		assert.equal(await res.text(), "0123456789ABCDEF");

		// Inline PDF & RFC 5987 UTF-8 filename
		res = await doHttp("/fs-filtered?file=sub%2Fdisegno-caf%C3%A9.pdf&disp=inline");
		assert.equal(res.status, 200);
		assert.match(res.headers.get("content-disposition"), /^inline; filename="disegno-caf_\.pdf"; filename\*=UTF-8''disegno-caf%C3%A9\.pdf$/);

		// Active web types force attachment even when inline is requested
		res = await doHttp("/fs-all?file=page.html&disp=inline");
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-disposition"), 'attachment; filename="page.html"');

		// Byte ranges (206 & 416)
		res = await doHttp("/fs-filtered?file=drawing.pdf&disp=inline", { Range: "bytes=0-3" });
		assert.equal(res.status, 206);
		assert.equal(res.headers.get("content-range"), "bytes 0-3/16");
		assert.equal(res.headers.get("content-length"), "4");
		assert.equal(await res.text(), "0123");

		res = await doHttp("/fs-filtered?file=drawing.pdf&disp=inline", { Range: "bytes=-4" });
		assert.equal(res.status, 206);
		assert.equal(res.headers.get("content-range"), "bytes 12-15/16");
		assert.equal(await res.text(), "CDEF");

		res = await doHttp("/fs-filtered?file=drawing.pdf&disp=inline", { Range: "bytes=10-" });
		assert.equal(res.status, 206);
		assert.equal(res.headers.get("content-range"), "bytes 10-15/16");
		assert.equal(await res.text(), "ABCDEF");

		res = await doHttp("/fs-filtered?file=drawing.pdf&disp=inline", { Range: "bytes=9999-" });
		assert.equal(res.status, 416);
		assert.equal(res.headers.get("content-range"), "bytes */16");

		// Security: traversal, drive/UNC, disallowed extension, missing file, symlink escape, RBV, stream spoofing
		for (const badPath of ["../outside.pdf", "sub/../../outside.pdf", "C:/Windows/win.ini", "//server/share/a.pdf", "secret.txt"]) {
			res = await doHttp(`/fs-filtered?file=${encodeURIComponent(badPath)}&disp=attachment`);
			assert.equal(res.status, 403, `Expected 403 for ${badPath}`);
		}
		if (symlinkCreated) {
			res = await doHttp("/fs-filtered?file=escape.pdf&disp=attachment");
			assert.equal(res.status, 403);
		}
		res = await doHttp("/fs-filtered?file=missing.pdf&disp=attachment");
		assert.equal(res.status, 404);

		// RBV blocks unauthorized user before connector executes
		res = await doHttp("/fs-filtered?file=drawing.pdf&disp=attachment", {}, ["guest"]);
		assert.equal(res.status, 403);

		// Json connector cannot spoof encoding: "stream"
		res = await doHttp("/fs-spoof");
		assert.equal(res.status, 500);

		// Sectioned render() emits metadata <pre> without opening stream
		const streamRecords = await STWConnectors.command(session, {
			connector: "rd_filtered",
			query: JSON.stringify({ action: "read", path: "drawing.pdf" })
		});
		const renderedHtml = await apiFiltered.render(null, session, streamRecords);
		assert.match(renderedHtml, /^<pre>\{[\s\S]*"filename": "drawing\.pdf"[\s\S]*"size": 16[\s\S]*\}<\/pre>$/);
	} finally {
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(rootDir, { recursive: true, force: true });
		await rm(outsideDir, { recursive: true, force: true });
		await rm(connectorsDir, { recursive: true, force: true });
	}
});

test("WBLL f and n inside <label> render <output> while prose, tables, and anchors stay plain text", async () => {
	const { STWLayout } = await import("../stwComponents/stwWBLL.js");
	const session = {
		sessionId: "output-test-session",
		placeholders: new Map([["@@stwlanguage", "en"], ["@@name", "Alice"], ["@@status", "1"]]),
		baseurl: "",
		tz: "UTC"
	};

	const formOut = await new STWLayout("l('Name')f\\a('class=\"accent\"') l('Status')n('2;1;Open;2;Closed')").render(
		["name", "status"],
		session.placeholders,
		session,
		""
	);
	assert.match(formOut.HTML, /<label for="stwE0">Name<output class="accent" id="stwE0" aria-live="off">Alice<\/output><\/label>/);
	assert.match(formOut.HTML, /<label for="stwE1">Status<output id="stwE1" name="status" aria-live="off">Open<\/output><\/label>/);

	const outsideLabel = await new STWLayout("t('Hi ')f\\tf a('/next')n('2;1;Open;2;Closed')").render(
		["name", "name", "status"],
		session.placeholders,
		session,
		""
	);
	assert.doesNotMatch(outsideLabel.HTML, /<output\b/);
	assert.match(outsideLabel.HTML, /<a href="\/next">Open<\/a>/);

	const anchorInsideLabel = await new STWLayout("l('Item')a('/item')n('2;1;Open;2;Closed')").render(
		["status"],
		session.placeholders,
		session,
		""
	);
	assert.doesNotMatch(anchorInsideLabel.HTML, /<output\b/);
	assert.match(anchorInsideLabel.HTML, /<label for="stwE0">Item<a href="\/item">Open<\/a><\/label>/);

	const tbodyOut = await new STWLayout("l('Name')f l('Status')n('2;1;Open;2;Closed')").render(
		["name", "status"],
		session.placeholders,
		session,
		"tbody"
	);
	assert.doesNotMatch(tbodyOut.HTML, /<output\b/);
	assert.equal(tbodyOut.HTML, "<tr><td>Alice</td><td>Open</td></tr>");

	const baseCss = await readFile(new URL("../stwStyles/stwBase.css", import.meta.url), "utf8");
	const formCss = await readFile(new URL("../stwStyles/stwForm.css", import.meta.url), "utf8");
	assert.match(baseCss, /label:has\(>\s*output\)/);
	assert.match(baseCss, /output\.stwMultiline/);
	assert.match(formCss, /\.stwForm label:has\(>\s*output\)/);
	assert.match(formCss, /\.stwForm label > output/);
});

test("SQL connector pools retry transient disconnects, close replaced pools, and coalesce concurrent reconnects", async () => {
	const previousConnect = STWConnectors.connectDatabase;
	const previousConnectors = new Map(STWConnectors.connectors);
	const previousConfigs = new Map(STWConnectors.connectorConfigs);
	try {
		STWConnectors.connectors.clear();
		STWConnectors.connectorConfigs.clear();

		// PostgreSQL transient disconnect triggers reconnect, closes old pool, and retries query.
		let pgOldClosed = 0;
		let pgOldQueries = 0;
		let pgConnectCalls = 0;
		let pgNewQueries = 0;
		const pgOld = {
			type: "postgres",
			client: {
				async query(sql) {
					pgOldQueries++;
					if (sql === "SELECT 1") throw new Error("Connection terminated unexpectedly");
					throw new Error("Connection terminated unexpectedly");
				},
				async end() { pgOldClosed++; }
			}
		};
		const pgNew = {
			type: "postgres",
			client: {
				async query(sql) {
					pgNewQueries++;
					return { rowCount: 1, fields: [{ name: "ok" }], rows: [{ ok: sql === "SELECT 42" ? 42 : 1 }] };
				},
				async end() {}
			}
		};
		STWConnectors.connectors.set("pg_pool_test", pgOld);
		STWConnectors.connectorConfigs.set("pg_pool_test", { id: "pg_pool_test", type: "postgres" });
		STWConnectors.connectDatabase = async () => {
			pgConnectCalls++;
			await new Promise((r) => setTimeout(r, 15));
			return pgNew;
		};
		const [pgRes1, pgRes2] = await Promise.all([
			STWConnectors.executeSqlCommand("pg_pool_test", pgOld, "SELECT 42"),
			STWConnectors.executeSqlCommand("pg_pool_test", pgOld, "SELECT 42")
		]);
		assert.equal(pgRes1.rows[0].ok, 42);
		assert.equal(pgRes2.rows[0].ok, 42);
		assert.equal(pgConnectCalls, 1, "concurrent PostgreSQL reconnects should coalesce");
		assert.equal(pgOldClosed, 1, "replaced PostgreSQL pool should be closed");
		assert.equal(pgOldQueries >= 2, true);
		assert.equal(pgNewQueries, 2);

		// MySQL transient disconnect triggers reconnect via getMySqlConnection and retries query.
		let myOldClosed = 0;
		let myConnectCalls = 0;
		const myOld = {
			type: "mysql",
			client: {
				async execute() { throw new Error("MySQL server has gone away"); },
				async end() { myOldClosed++; }
			}
		};
		const myNew = {
			type: "mysql",
			client: {
				async execute() { return [[{ ok: 7 }], [{ name: "ok" }]]; },
				async end() {}
			}
		};
		STWConnectors.connectors.set("my_pool_test", myOld);
		STWConnectors.connectorConfigs.set("my_pool_test", { id: "my_pool_test", type: "mysql" });
		STWConnectors.connectDatabase = async () => {
			myConnectCalls++;
			await new Promise((r) => setTimeout(r, 15));
			return myNew;
		};
		const myRes = await STWConnectors.executeSqlCommand("my_pool_test", myOld, "SELECT 7");
		assert.equal(myRes.rows[0].ok, 7);
		assert.equal(myConnectCalls, 1);
		assert.equal(myOldClosed, 1);
	} finally {
		STWConnectors.connectDatabase = previousConnect;
		STWConnectors.connectors.clear();
		for (const [k, v] of previousConnectors) STWConnectors.connectors.set(k, v);
		STWConnectors.connectorConfigs.clear();
		for (const [k, v] of previousConfigs) STWConnectors.connectorConfigs.set(k, v);
	}
});

test("EmbedSymbol o() enforces SSRF, redirect, size, and timeout guards", async () => {
	const previousFetch = globalThis.fetch;
	const session = { sessionId: "embed-guard", roles: ["guest"], placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	try {
		for (const badUrl of [
			"http://127.0.0.1/secret",
			"http://169.254.169.254/latest/meta-data/",
			"http://[::1]/admin",
			"file:///etc/passwd",
			"https://user:pass@example.com/data"
		]) {
			const placeholders = new Map(session.placeholders);
			placeholders.set("@badurl", badUrl);
			globalThis.fetch = async () => { throw new Error("fetch must not be called for blocked URL"); };
			await assert.rejects(
				new STWLayout("o('@badurl')").render([], placeholders, session, ""),
				(err) => err instanceof EmbedFetchError
			);
		}

		// Redirect to loopback is blocked.
		let calls = 0;
		globalThis.fetch = async (url, init) => {
			calls++;
			assert.equal(init.redirect, "manual");
			assert.ok(init.signal instanceof AbortSignal);
			return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/internal" } });
		};
		await assert.rejects(
			new STWLayout("o('https://public.example/start')").render([], session.placeholders, session, ""),
			(err) => err instanceof EmbedFetchError && /loopback|private/i.test(err.message)
		);
		assert.equal(calls, 1);

		// Oversized response is rejected.
		globalThis.fetch = async () => new Response("x".repeat(1024 * 1024 + 10), { status: 200 });
		await assert.rejects(
			new STWLayout("o('https://public.example/big')").render([], session.placeholders, session, ""),
			(err) => err instanceof EmbedFetchError && /limit/i.test(err.message)
		);

		// Safe external URL succeeds and passes manual redirect + AbortSignal.
		let capturedInit;
		globalThis.fetch = async (_url, init) => {
			capturedInit = init;
			return new Response("<p>ok</p>", { status: 200 });
		};
		const ok = await new STWLayout("o('https://public.example/widget')").render([], session.placeholders, session, "");
		assert.equal(ok.HTML, "<p>ok</p>");
		assert.equal(capturedInit.redirect, "manual");
		assert.ok(capturedInit.signal instanceof AbortSignal);
	} finally {
		globalThis.fetch = previousFetch;
	}
});

test("API connector and OIDC fetch calls include AbortSignal timeouts", async () => {
	const previousFetch = globalThis.fetch;
	const previousInitialize = STWConnectors.initialize;
	const previousConnectors = new Map(STWConnectors.connectors);
	const previousIssuer = process.env.OIDC_ISSUER;
	const previousClientId = process.env.OIDC_CLIENT_ID;
	try {
		STWConnectors.initialize = async () => {};
		const seenSignals = [];
		globalThis.fetch = async (url, init = {}) => {
			seenSignals.push({ url: String(url), hasSignal: init.signal instanceof AbortSignal });
			if (String(url).includes(".well-known/openid-configuration")) {
				return new Response(JSON.stringify({
					issuer: "https://idp.timeout.example",
					authorization_endpoint: "https://idp.timeout.example/auth",
					token_endpoint: "https://idp.timeout.example/token",
					jwks_uri: "https://idp.timeout.example/jwks"
				}), { status: 200, headers: { "content-type": "application/json" } });
			}
			if (String(url).includes("/jwks")) {
				return new Response(JSON.stringify({ keys: [] }), { status: 200, headers: { "content-type": "application/json" } });
			}
			return new Response(JSON.stringify([{ id: 1 }]), { status: 200, headers: { "content-type": "application/json" } });
		};

		STWConnectors.connectors.set("api_timeout_test", {
			id: "api_timeout_test",
			type: "api",
			host: "https://api.timeout.example/items"
		});
		const session = { sessionId: "s-api-timeout", placeholders: new Map() };
		await STWConnectors.execute(session, { connector: "api_timeout_test", query: "$", params: "" });
		await STWConnectors.executeAction(session, "api_timeout_test", "/items/1", "PATCH", { name: "x" });

		process.env.OIDC_ISSUER = "https://idp.timeout.example";
		process.env.OIDC_CLIENT_ID = "client-1";
		resetOidcCache();
		const oidcRes = await handleOidcRequest(
			new Request("https://portal.example/stw/auth/oidc/login"),
			{},
			{ fetchImpl: globalThis.fetch }
		);
		assert.equal(oidcRes.status, 302);
		assert.ok(seenSignals.length >= 3);
		assert.ok(seenSignals.every((s) => s.hasSignal), `Expected AbortSignal on every fetch: ${JSON.stringify(seenSignals)}`);
	} finally {
		globalThis.fetch = previousFetch;
		STWConnectors.initialize = previousInitialize;
		STWConnectors.connectors.clear();
		for (const [k, v] of previousConnectors) STWConnectors.connectors.set(k, v);
		if (previousIssuer === undefined) delete process.env.OIDC_ISSUER; else process.env.OIDC_ISSUER = previousIssuer;
		if (previousClientId === undefined) delete process.env.OIDC_CLIENT_ID; else process.env.OIDC_CLIENT_ID = previousClientId;
		resetOidcCache();
	}
});

test("STWSecurity serializes concurrent user writes and enforces login rate limits", async () => {
	const previousUsers = process.env.USERS;
	const previousMax = process.env.AUTH_MAX_FAILURES;
	const tempDir = await mkdtemp(join(tmpdir(), "webspinner-sec-hardening-"));
	try {
		process.env.USERS = join(tempDir, "users.json");
		process.env.AUTH_MAX_FAILURES = "3";
		resetLoginRateLimits();

		// Concurrent createUser calls must all persist without lost updates.
		await Promise.all(Array.from({ length: 6 }, (_, i) =>
			STWSecurity.createUser(`u${i}`, `User ${i}`, `pass-${i}`, ["user"], `u${i}@example.test`)
		));
		const listed = await STWSecurity.listUsers();
		assert.equal(listed.length, 6);

		// Lockout after 3 failed attempts rejects even the valid password.
		const session = { placeholders: new Map() };
		assert.equal(await STWSecurity.authenticate(session, "u0", "wrong"), false);
		assert.equal(await STWSecurity.authenticate(session, "u0", "wrong"), false);
		assert.equal(await STWSecurity.authenticate(session, "u0", "wrong"), false);
		assert.equal(await STWSecurity.authenticate(session, "u0", "pass-0"), false);

		// Guest is never locked out.
		assert.equal(await STWSecurity.authenticate(session, "guest", ""), true);

		// Successful login clears prior failures.
		assert.equal(await STWSecurity.authenticate(session, "u1", "wrong"), false);
		assert.equal(await STWSecurity.authenticate(session, "u1", "wrong"), false);
		assert.equal(await STWSecurity.authenticate(session, "u1", "pass-1"), true);
		assert.equal(await STWSecurity.authenticate(session, "u1", "wrong"), false);
		assert.equal(await STWSecurity.authenticate(session, "u1", "pass-1"), true);

		resetLoginRateLimits();
		assert.equal(await STWSecurity.authenticate(session, "u0", "pass-0"), true);
	} finally {
		resetLoginRateLimits();
		if (previousUsers === undefined) delete process.env.USERS; else process.env.USERS = previousUsers;
		if (previousMax === undefined) delete process.env.AUTH_MAX_FAILURES; else process.env.AUTH_MAX_FAILURES = previousMax;
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("handleHttp adds security headers to 303 action redirects", async () => {
	const originUuid = "cRedir000000000000001";
	const content = new STWContent({
		uuid: originUuid,
		subtype: "Form",
		visibility: { guest: true },
		layout: { en: "" }
	});
	STWIndex.set(originUuid, content);
	try {
		const session = {
			sessionId: "redir-sec-hdr",
			roles: ["guest"],
			dev: false,
			portal: STWPortal.instance,
			placeholders: new Map([["@@stwlanguage", "en"]]),
			setPlaceholders() {},
			touch() {}
		};
		const token = signAction({
			action: "stwsearch",
			args: [],
			origin: originUuid,
			redirect: "http://localhost/after"
		}, session.sessionId);
		const req = new Request(
			`http://localhost/?stwAction=stwsearch&stwOrigin=${encodeURIComponent(originUuid)}&stwActionToken=${encodeURIComponent(token)}&stwRedirect=${encodeURIComponent("http://localhost/after")}`,
			{ method: "GET" }
		);
		const res = await handleHttp(req, session, session.sessionId);
		assert.equal(res.status, 303);
		assert.equal(res.headers.get("location"), "http://localhost/after");
		assert.equal(res.headers.get("x-content-type-options"), "nosniff");
	} finally {
		STWIndex.delete(originUuid);
	}
});

test("Studio tree uses single stacked section+visibility badge for Content, eye badges for Portal/Area/Page, and restricts section to select", async () => {
	const jsonata = (await import("jsonata")).default;
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const studioDef = WBOL(studioXml);
	const findDef = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findDef(ch, id), null);

	// 1. JSONata tree query emits one [data-stw-visibility] badge per node.
	const treeDef = findDef(studioDef, "c4dbQEFRScZngYaMWKoW8em");
	assert.ok(treeDef, "Studio webbase tree definition must exist");
	const expectedIcons = [
		["header", "fa-border-top"],
		["leftPanel", "fa-border-left"],
		["main", "fa-frame"],
		["rightPanel", "fa-border-right"],
		["footer", "fa-border-bottom"],
		["", "fa-rectangle"],
		["modal", "fa-window-restore"],
		["modeless", "fa-window-maximize"],
		["message", "fa-message"]
	];
	const sampleRoot = {
		uuid: "wRoot000000000000000001",
		type: "Portal",
		icon: "globe",
		langs: ["en", "it"],
		name: { en: "Root", it: "Root" },
		pathname: "/",
		visibility: 1,
		children: [
			{
				uuid: "aArea000000000000000001",
				type: "Area",
				icon: "folder",
				name: { en: "Area", it: "Area" },
				pathname: "/area",
				visibility: 0,
				children: [
					{
						uuid: "pShortcut0000000000001",
						type: "Page",
						ref: "pPage000000000000000001",
						icon: "file-lines",
						name: { en: "Shortcut Page", it: "Pagina collegamento" },
						pathname: "/area/shortcut",
						visibility: 1,
						children: []
					},
					{
						uuid: "pPage000000000000000001",
						type: "Page",
						icon: "file-lines",
						name: { en: "Page", it: "Pagina" },
						pathname: "/area/page",
						visibility: 2,
						children: expectedIcons.map(([section], idx) => ({
							uuid: `cSec${String(idx).padStart(18, "0")}`,
							type: "Content",
							icon: "table",
							section,
							sequence: String(idx),
							name: { en: `C-${section || "none"}`, it: `C-${section || "none"}` },
							visibility: idx % 4
						}))
					}
				]
			}
		]
	};
	const expr = jsonata(treeDef.query);
	expr.registerFunction("stwplaceholder", () => "en");
	const treeResult = await expr.evaluate(sampleRoot);
	// Query output is data-only (no HTML markup).
	assert.doesNotMatch(JSON.stringify(treeResult), /<[a-z]/i);
	const treeContent = new STWTree(treeDef);
	const makeTreeSession = (lang) => ({
		portal: STWPortal.instance,
		roles: ["developer"],
		placeholders: new Map([["@@stwlanguage", lang], ["@@stwdefaultlanguage", "en"]]),
		tz: "UTC",
		baseurl: ""
	});
	const treeHtmlEn = await treeContent.render(new Request("http://localhost/"), makeTreeSession("en"), { fields: Object.keys(treeResult), rows: [treeResult] });
	const treeHtmlIt = await treeContent.render(new Request("http://localhost/"), makeTreeSession("it"), { fields: Object.keys(treeResult), rows: [treeResult] });
	// Portal, Area, Page use stacked element-icon visibility badges (no eye icons) in both languages.
	assert.doesNotMatch(treeHtmlEn, /fa-eye(?:-slash)?\b/);
	assert.doesNotMatch(treeHtmlIt, /fa-eye(?:-slash)?\b/);
	assert.match(treeHtmlEn, /data-stw-visibility data-stw-vis-icon='fa-globe' class='fa-stack stwStudioSectionStack' title='Visible' aria-label='Visible'><i class='fa-light fa-globe fa-stack-1x' aria-hidden='true'><\/i><i class='fa-light fa-stack-1x' aria-hidden='true'><\/i><\/span>/);
	assert.match(treeHtmlEn, /data-stw-visibility data-stw-vis-icon='fa-folder' class='fa-stack stwStudioSectionStack' title='Hidden' aria-label='Hidden'><i class='fa-light fa-folder fa-stack-1x' aria-hidden='true'><\/i><i class='fa-light fa-slash fa-stack-1x' aria-hidden='true'><\/i><\/span>/);
	assert.match(treeHtmlEn, /data-stw-visibility data-stw-vis-icon='fa-file-lines' class='fa-stack stwStudioSectionStack' title='Hidden by inheritance' aria-label='Hidden by inheritance'><i class='fa-thin fa-file-lines fa-stack-1x' aria-hidden='true'><\/i><i class='fa-thin fa-slash fa-stack-1x' aria-hidden='true'><\/i><\/span>/);
	assert.match(treeHtmlIt, /data-stw-visibility data-stw-vis-icon='fa-globe' class='fa-stack stwStudioSectionStack' title='Visible' aria-label='Visible'><i class='fa-light fa-globe fa-stack-1x' aria-hidden='true'><\/i><i class='fa-light fa-stack-1x' aria-hidden='true'><\/i><\/span>/);
	assert.match(treeHtmlIt, /data-stw-visibility data-stw-vis-icon='fa-folder' class='fa-stack stwStudioSectionStack' title='Hidden' aria-label='Hidden'><i class='fa-light fa-folder fa-stack-1x' aria-hidden='true'><\/i><i class='fa-light fa-slash fa-stack-1x' aria-hidden='true'><\/i><\/span>/);
	assert.match(treeHtmlIt, /data-stw-visibility data-stw-vis-icon='fa-file-lines' class='fa-stack stwStudioSectionStack' title='Hidden by inheritance' aria-label='Hidden by inheritance'><i class='fa-thin fa-file-lines fa-stack-1x' aria-hidden='true'><\/i><i class='fa-thin fa-slash fa-stack-1x' aria-hidden='true'><\/i><\/span>/);
	// Every Content node renders exactly one [data-stw-visibility] stacked section badge (no separate section badge) and one normal icon (no shortcut overlay).
	assert.equal((treeHtmlEn.match(/stwStudioShortcutIcon/g) || []).length, 1, "Only the shortcut Page should render stwStudioShortcutIcon");
	assert.match(treeHtmlEn, /<li data-stw-key="[^"]*pShortcut0000000000001"><div>[\s\S]*?<span class='stwStudioShortcutIcon' title='Shortcut' aria-label='Shortcut'><span class='fa-light fa-fw fa-file-lines'><\/span><span class='fa-solid fa-arrow-up-right stwStudioShortcutArrow' aria-hidden='true'><\/span><\/span> <a/);
	const contentLiMatches = [...treeHtmlEn.matchAll(/<li data-stw-key="[^"]*(cSec\d+)">([\s\S]*?)<\/li>/g)];
	const byUuidHtml = new Map(contentLiMatches.map((m) => [m[1], m[2]]));
	expectedIcons.forEach(([section, iconClass], idx) => {
		const uuid = `cSec${String(idx).padStart(18, "0")}`;
		const liHtml = byUuidHtml.get(uuid);
		assert.ok(liHtml, `Rendered HTML for ${uuid} must exist`);
		assert.doesNotMatch(liHtml, /stwStudioShortcutIcon/, `Non-shortcut content ${uuid} must not render shortcut icon`);
		assert.equal((liHtml.match(/<span class='fa-light fa-fw fa-table'><\/span>/g) || []).length, 1, `Single normal icon for ${uuid}`);
		const vis = idx % 4;
		const weight = vis >= 2 ? "fa-thin" : "fa-light";
		const hidden = vis === 0 || vis === 2;
		assert.equal((liHtml.match(/data-stw-visibility/g) || []).length, 1, `Single badge for ${section}`);
		assert.match(liHtml, new RegExp(`data-stw-section='${section}' class='fa-stack stwStudioSectionStack'`));
		assert.match(liHtml, new RegExp(`<i class='${weight} ${iconClass} fa-stack-1x' aria-hidden='true'></i>`));
		assert.match(liHtml, new RegExp(`<i class='${weight}${hidden ? " fa-slash" : ""} fa-stack-1x' aria-hidden='true'></i>`));
		if (section === "") assert.match(liHtml, /\bdata-stw-sectionless\b/);
		else assert.doesNotMatch(liHtml, /\bdata-stw-sectionless\b/);
	});

	// 2. _stwStudioUpdateTreeVisibility updates stacked Content and Portal/Area/Page badges.
	const scriptStart = studioXml.indexOf("function _stwStudioSectionBadgeInfo(section)");
	const scriptEnd = studioXml.indexOf("function _stwRefreshStudioTree()");
	assert.ok(scriptStart > 0 && scriptEnd > scriptStart);
	const makeBadge = (section) => ({
		className: "",
		title: "",
		attrs: new Map(section !== null ? [["data-stw-section", section]] : []),
		dataset: section !== null ? { stwSection: section } : {},
		firstElementChild: { className: "" },
		lastElementChild: { className: "" },
		hasAttribute(name) { return this.attrs.has(name); },
		setAttribute(name, value) { this.attrs.set(name, value); }
	});
	const areaBadge = makeBadge(null);
	areaBadge.dataset.stwVisIcon = "fa-folder";
	const modalBadge = makeBadge("modal");
	const headerBadge = makeBadge("header");
	const mockAnchors = [
		{ dataset: { uuid: "a1", stwType: "Area" }, closest: () => ({ firstElementChild: { querySelector: () => areaBadge } }) },
		{ dataset: { uuid: "c1" }, closest: () => ({ firstElementChild: { querySelector: () => modalBadge } }) },
		{ dataset: { uuid: "c2" }, closest: () => ({ firstElementChild: { querySelector: () => headerBadge } }) }
	];
	const mockTree = { isConnected: true, querySelectorAll: () => mockAnchors };
	const messagesDef = findDef(studioDef, "c6StwMsg9K2pN4vR8xL3qW1");
	assert.ok(messagesDef, "studio-messages.json content must exist in stwStudio.wbol");
	const enMessages = JSON.parse(messagesDef.layout.en);
	const visCtx = {
		document: { getElementById: (id) => id === "c4dbQEFRScZngYaMWKoW8em" ? mockTree : null },
		stwStudioVisibilityRoles: new Set(["user"]),
		stwStudioVisibilityTree: undefined,
		stwStudioVisibilityGeneration: 0,
		_stwStudioMsg: (key) => enMessages[key] ?? key,
		_stwStudioFetch: async () => ({
			uuid: "w1", visibility: 1,
			children: [
				{ uuid: "a1", visibility: 2, children: [
					{ uuid: "c1", visibility: 2 },
					{ uuid: "c2", visibility: 3 }
				] }
			]
		}),
		_stwStudioReportError: (err) => { throw err; },
		URLSearchParams
	};
	runInNewContext(`${studioXml.slice(scriptStart, scriptEnd)}; _stwStudioUpdateTreeVisibility();`, visCtx);
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(areaBadge.firstElementChild.className, "fa-thin fa-folder fa-stack-1x");
	assert.equal(areaBadge.lastElementChild.className, "fa-thin fa-slash fa-stack-1x");
	assert.equal(areaBadge.title, "Hidden by inheritance");
	assert.equal(modalBadge.firstElementChild.className, "fa-thin fa-window-restore fa-stack-1x");
	assert.equal(modalBadge.lastElementChild.className, "fa-thin fa-slash fa-stack-1x");
	assert.equal(modalBadge.title, "Modal (Hidden by inheritance)");
	assert.equal(headerBadge.firstElementChild.className, "fa-thin fa-border-top fa-stack-1x");
	assert.equal(headerBadge.lastElementChild.className, "fa-thin fa-stack-1x");
	assert.equal(headerBadge.title, "Header (Visible by inheritance)");

	// 3. Content General Editor uses <select name="section"> with the 9 canonical values in en and it.
	const contentEditorDef = findDef(studioDef, "c6ContEd3N8mQ5wS2kV9pR4");
	const editorByLayout = contentEditorDef || (function findByQuery(node) {
		if (node.layout?.en?.includes("name=\"section\"") || node.layout?.en?.includes("D('section;")) return node;
		for (const ch of node.children || []) {
			const hit = findByQuery(ch);
			if (hit) return hit;
		}
		return null;
	})(studioDef);
	assert.ok(editorByLayout, "Content general editor must define section select");
	const sessionEn = { sessionId: "sec-sel-en", roles: ["developer"], placeholders: new Map([["@@stwlanguage", "en"], ["@@section", "message"], ["@@metadatalocked", "false"]]), baseurl: "", tz: "UTC" };
	const enHtml = (await new STWLayout(editorByLayout.layout.en).render([], sessionEn.placeholders, sessionEn, "")).HTML;
	const itHtml = (await new STWLayout(editorByLayout.layout.en).render([], new Map([["@@stwlanguage", "it"], ["@@section", "leftPanel"], ["@@metadatalocked", "false"]]), { ...sessionEn, placeholders: new Map([["@@stwlanguage", "it"]]) }, "")).HTML;
	for (const html of [enHtml, itHtml]) {
		const selectMatch = html.match(/<select\b[^>]*name="section"[^>]*>([\s\S]*?)<\/select>/);
		assert.ok(selectMatch, "section must render as <select>");
		const values = [...selectMatch[1].matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
		assert.deepEqual(values, ["", "header", "leftPanel", "main", "rightPanel", "footer", "modal", "modeless", "message"]);
	}
	assert.match(enHtml, /<option value="message" selected>/);
	assert.match(itHtml, /<option value="leftPanel" selected>/);

	// 4. PATCH /wbol/:uuid and POST /wbol accept canonical sections and reject invalid ones (e.g. alert, bogus).
	const portal = new STWPortal({ uuid: "wSecApi0000000000000001", visibility: { developer: true } });
	const page = new STWPage({ uuid: "pSecApi0000000000000001", visibility: { developer: true } });
	const content = new STWContent({ uuid: "cSecApi0000000000000001", subtype: "Text", section: "main" });
	page.parent = portal;
	content.parent = page;
	portal.children.push(page);
	page.children.push(content);
	STWIndex.set(portal.uuid, portal);
	STWIndex.set(page.uuid, page);
	STWIndex.set(content.uuid, content);
	const devSession = { user: "dev", roles: ["developer"], portal, placeholders: new Map([["@@stwlanguage", "en"]]) };
	try {
		for (const section of ["", "header", "leftPanel", "main", "rightPanel", "footer", "modal", "modeless", "message"]) {
			const res = await handleWbolApi(new Request(`http://localhost/wbol/${content.uuid}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ section })
			}), devSession);
			assert.equal(res.status, 200, `PATCH should accept section="${section}"`);
			assert.equal(content.section, section);
		}
		for (const bad of ["alert", "warning", "messages", "bogus"]) {
			const res = await handleWbolApi(new Request(`http://localhost/wbol/${content.uuid}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ section: bad })
			}), devSession);
			assert.equal(res.status, 400, `PATCH should reject section="${bad}"`);
		}
		const badPost = await handleWbolApi(new Request("http://localhost/wbol", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				parentId: page.uuid,
				element: { uuid: "cSecBad0000000000000001", type: "Content", subtype: "Text", section: "alert", name: { en: "Bad" } }
			})
		}), devSession);
		assert.equal(badPost.status, 400, "POST should reject section=\"alert\"");
		const goodPost = await handleWbolApi(new Request("http://localhost/wbol", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				parentId: page.uuid,
				element: { uuid: "cSecMsg0000000000000001", type: "Content", subtype: "Text", section: "message", name: { en: "Msg" } }
			})
		}), devSession);
		assert.equal(goodPost.status, 201, "POST should accept section=\"message\"");
	} finally {
		STWIndex.delete("cSecMsg0000000000000001");
		STWIndex.delete(content.uuid);
		STWIndex.delete(page.uuid);
		STWIndex.delete(portal.uuid);
	}
});

test("section=\"message\" is excluded from auto-render and renders as a modal dialog", async () => {
	// 1. STWPage.contents() excludes section="message" alongside modal and modeless.
	const portal = new STWPortal({ uuid: "wMsgDlg0000000000000001", visibility: { guest: true } });
	const page = new STWPage({ uuid: "pMsgDlg0000000000000001", visibility: { guest: true } });
	const mainContent = new STWContent({ uuid: "cMsgMain000000000000001", subtype: "Text", section: "main", visibility: { guest: true } });
	const messageContent = new STWForm({
		uuid: "cMsgBox0000000000000001",
		subtype: "Form",
		section: "message",
		connector: "json",
		query: "{\"message\":\"Saved\"}",
		layout: { en: "\\s('caption=\"Message\"')f" },
		visibility: { guest: true }
	});
	page.parent = portal;
	mainContent.parent = page;
	messageContent.parent = page;
	portal.children.push(page);
	page.children.push(mainContent, messageContent);
	const guestSession = { sessionId: "msg-dlg-session", roles: ["guest"], portal, placeholders: new Map([["@@stwlanguage", "en"]]), baseurl: "", tz: "UTC" };
	assert.deepEqual(page.contents(guestSession), [mainContent.uuid]);

	// 2. STWForm renders method="dialog" and STWContent.serve() adds close icon without expand icon.
	const response = await messageContent.serve(new Request("http://localhost/"), guestSession);
	assert.equal(response.status, 200);
	const payload = await response.json();
	assert.equal(payload.section, "message");
	assert.match(payload.body, /<form method="dialog">/);
	assert.match(payload.body, /fa-xmark/);
	assert.doesNotMatch(payload.body, /stwDialogExpand/);

	// 3. stwClient.js opens section="message" via dialog.showModal() (not show()).
	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");
	let modalOpened = 0;
	let modelessOpened = 0;
	let insertedHtml = "";
	let fakeSocket;
	const dialog = {
		showModal() { modalOpened++; },
		show() { modelessOpened++; },
		addEventListener() {},
		querySelector() { return null; },
		closest() { return this; }
	};
	const context = {
		window: {
			location: { href: "http://localhost/home", origin: "http://localhost", pathname: "/home", search: "" },
			addEventListener() {},
			alert() {},
			matchMedia: () => ({ matches: false, addEventListener() {} })
		},
		document: {
			addEventListener() {},
			getElementById: () => null,
			querySelector: (sel) => sel === "dialog" ? dialog : null,
			querySelectorAll: () => [],
			body: { insertAdjacentHTML(_pos, html) { insertedHtml = html; } }
		},
		sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		WebSocket: class {
			static OPEN = 1;
			constructor() { fakeSocket = this; this.readyState = 1; }
			send() {}
		},
		URL,
		URLSearchParams,
		crypto,
		setTimeout,
		console
	};
	context.window.self = context.window.top = context.window;
	runInNewContext(`${clientSource}; stwStartWebsocket();`, context);
	await fakeSocket.onmessage({ data: JSON.stringify({ method: "PUT", id: messageContent.uuid, section: "message", body: payload.body }) });
	assert.match(insertedHtml, /^<dialog onclose="this\.remove\(\)">/);
	assert.equal(modalOpened, 1);
	assert.equal(modelessOpened, 0);
});

test("integer sequence groups select only the first RBV-visible sibling per element and section", () => {
	const portal = new STWPortal({ uuid: "wSeqGrp0000000000000001", visibility: { guest: true, editor: true } });
	const area = new STWArea({ uuid: "aSeqGrp0000000000000001", name: { en: "Area" }, slug: { en: "area" }, visibility: { guest: true, editor: true } });
	const page = new STWPage({ uuid: "pSeqGrp0000000000000001", name: { en: "Page" }, slug: { en: "page" }, visibility: { guest: true, editor: true } });
	const hostArea = new STWArea({ uuid: "aSeqHost000000000000001", name: { en: "Host" }, slug: { en: "host" }, visibility: { guest: true, editor: true } });
	const mountPage = new STWPage({ uuid: "pSeqMnt0000000000000001", name: { en: "Mount" }, slug: { en: "mount" }, ref: page.uuid, visibility: { guest: true, editor: true } });

	const makeContent = (uuid, section, sequence, visibility, extra = {}) => new STWContent({
		uuid,
		subtype: "Text",
		section,
		...(sequence === undefined ? {} : { sequence }),
		visibility,
		...extra
	});

	// Intentionally place 1.1 before 1 (matching Customer page ordering in webbase.wbol).
	const c11 = makeContent("cSeq1100000000000000001", "main", "1.1", { guest: true, editor: true });
	const c101 = makeContent("cSeq1010000000000000001", "main", "1.01", { guest: true, editor: false });
	const c1 = makeContent("cSeq1000000000000000001", "main", "1", { guest: false, editor: true });
	const c12 = makeContent("cSeq1200000000000000001", "main", "1.2", { guest: true, editor: true });
	const c2 = makeContent("cSeq2000000000000000001", "main", "2", { guest: true, editor: true });
	const c10 = makeContent("cSeq1000000000000000010", "main", "10", { guest: true, editor: true });
	const cHeader1 = makeContent("cSeqHdr1000000000000001", "header", "1", { guest: true, editor: true });
	const cUnsetA = makeContent("cSeq0UnsetA000000000001", "leftPanel", undefined, { guest: false, editor: true });
	const cZeroB = makeContent("cSeq0ZeroB0000000000001", "leftPanel", "0", { guest: true, editor: true });
	const cZeroFive = makeContent("cSeq0Five00000000000001", "leftPanel", "0.5", { guest: true, editor: true });

	// Ancestor area has its own main group 1 and 1.1 (must NOT merge with page's group 1).
	const a1 = makeContent("cAreaSeq100000000000001", "main", "1", { guest: false, editor: true });
	const a11 = makeContent("cAreaSeq110000000000001", "main", "1.1", { guest: true, editor: true });

	// Shortcut RBV test on a separate page.
	const shortcutPage = new STWPage({ uuid: "pSeqSc00000000000000001", visibility: { guest: true, editor: true } });
	const target = makeContent("cSeqScTarget00000000001", "main", "", { guest: false, editor: true });
	const shortcut = new STWShortcut({
		uuid: "cSeqSc10000000000000001",
		subtype: "Shortcut",
		section: "main",
		sequence: "1",
		ref: target.uuid,
		visibility: { guest: true, editor: true }
	});
	const scFallback = makeContent("cSeqSc11000000000000001", "main", "1.1", { guest: true, editor: true });

	const all = [
		portal, area, page, hostArea, mountPage,
		c11, c101, c1, c12, c2, c10, cHeader1, cUnsetA, cZeroB, cZeroFive,
		a1, a11, shortcutPage, target, shortcut, scFallback
	];
	try {
		area.parent = portal;
		page.parent = area;
		hostArea.parent = portal;
		mountPage.parent = hostArea;
		shortcutPage.parent = portal;
		page.children = [c11, c101, c1, c12, c2, c10, cHeader1, cUnsetA, cZeroB, cZeroFive];
		area.children = [page, a11, a1];
		hostArea.children = [mountPage];
		portal.children = [area, hostArea, shortcutPage];
		shortcutPage.children = [scFallback, shortcut];
		for (const el of all) {
			if (el.parent === undefined && el !== portal) continue;
			el.parent ??= null;
		}
		for (const child of page.children) child.parent = page;
		for (const child of area.children) if (child instanceof STWContent) child.parent = area;
		for (const child of shortcutPage.children) child.parent = shortcutPage;
		target.parent = portal;
		all.forEach((el) => STWIndex.set(el.uuid, el));

		const makeSession = (roles) => ({ portal, roles, placeholders: new Map([["@@stwlanguage", "en"]]) });

		// 1. Both editor and guest: numeric ordering picks 1 (editor) or 1.01 (guest); 2 and 10 both kept; header:1 independent.
		assert.deepEqual(
			page.contents(makeSession(["editor"])),
			[c1.uuid, c2.uuid, c10.uuid, cHeader1.uuid, cUnsetA.uuid, a1.uuid]
		);
		assert.deepEqual(
			page.contents(makeSession(["guest"])),
			[c101.uuid, c2.uuid, c10.uuid, cHeader1.uuid, cZeroB.uuid, a11.uuid]
		);

		// 2. When 1 and 1.01 are hidden, 1.1 wins; when all are hidden, none is returned.
		c101.visibility.set("guest", false);
		assert.deepEqual(
			page.contents(makeSession(["guest"])),
			[c11.uuid, c2.uuid, c10.uuid, cHeader1.uuid, cZeroB.uuid, a11.uuid]
		);
		c11.visibility.set("guest", false);
		c12.visibility.set("guest", false);
		assert.deepEqual(
			page.contents(makeSession(["guest"])),
			[c2.uuid, c10.uuid, cHeader1.uuid, cZeroB.uuid, a11.uuid]
		);
		c101.visibility.set("guest", true);
		c11.visibility.set("guest", true);
		c12.visibility.set("guest", true);

		// 3. Cross-element independence also holds with a mount trail.
		const trail = [
			{ node: hostArea, target: hostArea },
			{ node: mountPage, target: page }
		];
		const hostA1 = makeContent("cHostSeq100000000000001", "main", "1", { guest: false, editor: true });
		const hostA11 = makeContent("cHostSeq110000000000001", "main", "1.1", { guest: true, editor: true });
		hostA1.parent = hostArea;
		hostA11.parent = hostArea;
		hostArea.children = [mountPage, hostA11, hostA1];
		STWIndex.set(hostA1.uuid, hostA1);
		STWIndex.set(hostA11.uuid, hostA11);
		try {
			assert.deepEqual(
				page.contents(makeSession(["editor"]), true, trail),
				[c1.uuid, c2.uuid, c10.uuid, cHeader1.uuid, cUnsetA.uuid, hostA1.uuid]
			);
			assert.deepEqual(
				page.contents(makeSession(["guest"]), true, trail),
				[c101.uuid, c2.uuid, c10.uuid, cHeader1.uuid, cZeroB.uuid, hostA11.uuid]
			);
		} finally {
			STWIndex.delete(hostA1.uuid);
			STWIndex.delete(hostA11.uuid);
		}

		// 4. Shortcut at sequence 1 requires target RBV visibility; falls through to 1.1 otherwise.
		assert.deepEqual(shortcutPage.contents(makeSession(["editor"])), [shortcut.uuid]);
		assert.deepEqual(shortcutPage.contents(makeSession(["guest"])), [scFallback.uuid]);
	} finally {
		all.forEach((el) => STWIndex.delete(el.uuid));
	}
});

test("WebSocket HEAD enforces integer sequence exclusivity and numeric ordering", async () => {
	const portal = STWPortal.instance;
	const previousFind = portal.find;
	const hadOwnFind = Object.hasOwn(portal, "find");
	const page = new STWPage({ uuid: "pWsSeqGrp00000000000001", name: { en: "Seq Page" }, visibility: { guest: true, editor: true } });
	const c11 = new STWContent({ uuid: "cWsSeq11000000000000001", subtype: "Text", section: "main", sequence: "1.1", visibility: { guest: true, editor: true } });
	const c1 = new STWContent({ uuid: "cWsSeq10000000000000001", subtype: "Text", section: "main", sequence: "1", visibility: { guest: false, editor: true } });
	const c2 = new STWContent({ uuid: "cWsSeq20000000000000001", subtype: "Text", section: "main", sequence: "2", visibility: { guest: true, editor: true } });
	const c10 = new STWContent({ uuid: "cWsSeq10000000000000010", subtype: "Text", section: "main", sequence: "10", visibility: { guest: true, editor: true } });
	page.parent = portal;
	page.children = [c11, c10, c1, c2];
	for (const c of page.children) {
		c.parent = page;
		c.serve = async () => new Response(JSON.stringify({
			method: "PUT", id: c.uuid, section: c.section, sequence: c.sequence, error: false, body: ""
		}));
	}
	const byId = new Map([[page.uuid, page], ...page.children.map((c) => [c.uuid, c])]);
	portal.find = (_session, resource) => resource === "/seq-page" ? page : byId.get(resource);
	try {
		for (const [roles, expectedIds] of [
			[["editor"], [c1.uuid, c2.uuid, c10.uuid]],
			[["guest"], [c11.uuid, c2.uuid, c10.uuid]]
		]) {
			const session = new STWSession(`ws-seq-${roles[0]}`, {}, portal);
			session.roles = roles;
			const handlers = new Map();
			const messages = [];
			const socket = {
				on: (event, handler) => handlers.set(event, handler),
				send: (message) => messages.push(JSON.parse(message))
			};
			handleWebSocket(new Request(`http://localhost/?tab=ws-seq-${roles[0]}`), socket, session, new Map());
			await handlers.get("message")(Buffer.from(JSON.stringify({
				method: "HEAD", resource: "/seq-page", options: { lang: "en", langs: ["en"], tz: "UTC" }
			})));
			const putIds = messages.filter((m) => m.method === "PUT").map((m) => m.id);
			assert.deepEqual(putIds, expectedIds);
		}
	} finally {
		for (const el of byId.values()) STWIndex.delete(el.uuid);
		if (hadOwnFind) portal.find = previousFind;
		else delete portal.find;
	}
});

test("stwCommon queries are data-only and layouts handle localization and markup", async () => {
	const xml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	const commonDef = WBOL(xml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);

	// 1. Static guard: no language branching, HTML markup, or inline handlers in any <query>.
	const htmlTagRe = /<(?:a|i|p|span|button|div|details|summary|pre|code|strong|em|br|table|tr|td|form|input|select|option|label|dialog)\b/i;
	const inlineHandlerRe = /\bon[a-z]+\s*=/i;
	const queryLangRe = /@@stwlanguage|\$it\b/i;
	for (const contentEl of Array.from(doc.getElementsByTagName("content"))) {
		const uuid = contentEl.getAttribute("uuid");
		const queryEl = Array.from(contentEl.childNodes).find((n) => n.nodeType === 1 && n.localName === "query");
		const queryText = queryEl?.textContent || "";
		assert.doesNotMatch(queryText, queryLangRe, `${uuid} query must not branch on language`);
		assert.doesNotMatch(queryText, htmlTagRe, `${uuid} query must not contain HTML markup`);
		assert.doesNotMatch(queryText, inlineHandlerRe, `${uuid} query must not contain inline event handlers`);
	}

	const portal = STWPortal.instance;
	const serveWith = async (uuid, lang, roles, placeholders = {}, mockCommand = null) => {
		const def = findNode(commonDef, uuid);
		assert.ok(def, `Missing stwCommon content ${uuid}`);
		const form = new STWForm(def);
		for (const role of roles) {
			if (!form.visibility.has(role)) form.visibility.set(role, true);
		}
		const prev = STWIndex.get(form.uuid);
		const origCommand = STWConnectors.command;
		STWIndex.set(form.uuid, form);
		if (mockCommand) STWConnectors.command = mockCommand;
		try {
			const session = new STWSession(`common-p1-${uuid}-${lang}-${roles.join("-")}`, {}, portal);
			session.setLanguage(lang);
			session.roles = roles;
			session.placeholders.set("@@stwlanguage", lang);
			session.placeholders.set("@@stwloginname", "Alice");
			for (const [k, v] of Object.entries(placeholders)) session.placeholders.set(k, v);
			const res = await form.serve(new Request("http://localhost/"), session);
			assert.equal(res.status, 200, `${uuid} (${lang}) should serve 200`);
			return await res.json();
		} finally {
			STWConnectors.command = origCommand;
			if (prev) STWIndex.set(form.uuid, prev);
			else STWIndex.delete(form.uuid);
		}
	};

	// 2. Log on: OIDC disabled, enabled default label, enabled custom escaped label.
	const logonOff = await serveWith("c5NFNrQaPOxr4yZ4Po3oMwV", "en", ["guest"]);
	assert.doesNotMatch(logonOff.body, /stwSsoLink/);
	const logonEnDef = await serveWith("c5NFNrQaPOxr4yZ4Po3oMwV", "en", ["guest"], { "@@stwoidc_enabled": "true", "@@stwoidc_label": "" });
	const logonItDef = await serveWith("c5NFNrQaPOxr4yZ4Po3oMwV", "it", ["guest"], { "@@stwoidc_enabled": "true", "@@stwoidc_label": "" });
	assert.match(logonEnDef.body, /class='stwSsoLink'[^>]*>Sign in with SSO<\/a>/);
	assert.match(logonItDef.body, /class='stwSsoLink'[^>]*>Sign in with SSO<\/a>/);
	const logonCustom = await serveWith("c5NFNrQaPOxr4yZ4Po3oMwV", "en", ["guest"], { "@@stwoidc_enabled": "true", "@@stwoidc_label": "SSO & <Portal>" });
	assert.match(logonCustom.body, /class='stwSsoLink'[^>]*>SSO &amp; &lt;Portal&gt;<\/a>/);
	assert.doesNotMatch(logonCustom.body, /Sign in with SSO/);

	// 3. Log off: developer toggle vs standard user icon.
	const logoffDevEn = await serveWith("c3E8j7GKWTKU1z92E74cWfk", "en", ["user", "developer"]);
	const logoffDevIt = await serveWith("c3E8j7GKWTKU1z92E74cWfk", "it", ["user", "developer"]);
	const logoffUser = await serveWith("c3E8j7GKWTKU1z92E74cWfk", "en", ["user"]);
	assert.match(logoffDevEn.body, /<i class='fa-light fa-helmet-safety'[^>]*title='Toggle Studio \(Alt\+F12\)'[^>]*><\/i> <a /);
	assert.doesNotMatch(logoffDevEn.body, /fa-user/);
	assert.match(logoffDevIt.body, /<i class='fa-light fa-helmet-safety'[^>]*title='Toggle Studio \(Alt\+F12\)'[^>]*><\/i> <a /);
	assert.match(logoffUser.body, /<i class='fa-light fa-user' aria-hidden='true'><\/i> <a /);
	assert.doesNotMatch(logoffUser.body, /fa-helmet-safety/);

	// 4. Message: severity icon tokens + escaped message with semicolons/quotes.
	for (const [sev, icon] of [
		["info", "fa-circle-info"],
		["success", "fa-circle-check"],
		["warning", "fa-triangle-exclamation"],
		["error", "fa-circle-xmark"]
	]) {
		const msg = await serveWith("c8HsLk3VqP0aWm2NyR6DfZ0", "en", ["guest"], { "@severity": sev, "@message": 'A & <b>; "ok"' });
		assert.match(msg.body, new RegExp(`<i class='fa-light fa-2x ${icon}' aria-hidden='true'><\\/i>`));
		assert.match(msg.body, /A &amp; &lt;b&gt;; "ok"/);
	}

	// 5. AI Assistant: stopped, unauthorized, and running managed states in en & it.
	const mockJson = (obj) => async () => ({ fields: Object.keys(obj), rows: [obj] });
	const aiStoppedEn = await serveWith("c1FZgoPu6iNiYDD3wvf8OOX", "en", ["root"], {}, mockJson({
		is_unauthorized: "", is_stopped: " ", scope_managed: "", scope_external: "", scope_remote: "",
		endpoint: "", live_provider_model: "", live_provider_default: "", script_missing: "", can_autostart: " ",
		knowledge_loaded: "", knowledge_none: "", has_api_key: "", no_api_key: " ", has_token: "", no_token: " ",
		allow_ai: "false", provider: "gemini", model: "", cloud_ok: "true", max_cloud_privacy: "",
		autostart: "true", port: "3100", url: "", ollama_host: "", disable_start: "", disable_restart: "", disable_stop: "disabled"
	}));
	assert.match(aiStoppedEn.body, /fa-circle-stop[^>]*><\/i> Stopped/);
	assert.match(aiStoppedEn.body, /auto-starts on first prompt/);
	assert.match(aiStoppedEn.body, /placeholder="Paste Gemini API key\s*"/);
	assert.match(aiStoppedEn.body, /Token: auto-generated on save\/start/);

	const aiStoppedIt = await serveWith("c1FZgoPu6iNiYDD3wvf8OOX", "it", ["root"], {}, mockJson({
		is_unauthorized: "", is_stopped: " ", scope_managed: "", scope_external: "", scope_remote: "",
		endpoint: "", live_provider_model: "", live_provider_default: "", script_missing: "", can_autostart: " ",
		knowledge_loaded: "", knowledge_none: "", has_api_key: "", no_api_key: " ", has_token: "", no_token: " ",
		allow_ai: "false", provider: "gemini", model: "", cloud_ok: "true", max_cloud_privacy: "",
		autostart: "true", port: "3100", url: "", ollama_host: "", disable_start: "", disable_restart: "", disable_stop: "disabled"
	}));
	assert.match(aiStoppedIt.body, /fa-circle-stop[^>]*><\/i> Stopped/);
	assert.match(aiStoppedIt.body, /auto-starts on first prompt/);

	const aiUnauth = await serveWith("c1FZgoPu6iNiYDD3wvf8OOX", "en", ["root"], {}, mockJson({
		is_unauthorized: " ", is_stopped: "", scope_managed: "", scope_external: "", scope_remote: "",
		endpoint: "http://127.0.0.1:3100", live_provider_model: "", live_provider_default: "", script_missing: "", can_autostart: "",
		knowledge_loaded: "", knowledge_none: "", has_api_key: " ", no_api_key: "", has_token: " ", no_token: "",
		allow_ai: "true", provider: "gemini", model: "", cloud_ok: "true", max_cloud_privacy: "",
		autostart: "true", port: "3100", url: "", ollama_host: "", disable_start: "disabled", disable_restart: "", disable_stop: "disabled"
	}));
	assert.match(aiUnauth.body, /fa-triangle-exclamation[^>]*><\/i> Token mismatch/);
	assert.match(aiUnauth.body, /placeholder="Configured \(leave blank to keep\)"/);

	const aiRunRow = {
		is_unauthorized: "", is_stopped: "", scope_managed: "4321", scope_external: "", scope_remote: "",
		endpoint: "http://127.0.0.1:3100", live_provider_model: "gemini: gemini-4-neon", live_provider_default: "",
		script_missing: "", can_autostart: "", knowledge_loaded: "v1 (5", knowledge_none: "",
		has_api_key: " ", no_api_key: "", has_token: " ", no_token: "",
		allow_ai: "true", provider: "gemini", model: "gemini-4-neon", cloud_ok: "true", max_cloud_privacy: "",
		autostart: "true", port: "3100", url: "", ollama_host: "", disable_start: "disabled", disable_restart: "", disable_stop: ""
	};
	const aiRunEn = await serveWith("c1FZgoPu6iNiYDD3wvf8OOX", "en", ["root"], {}, mockJson(aiRunRow));
	const aiRunIt = await serveWith("c1FZgoPu6iNiYDD3wvf8OOX", "it", ["root"], {}, mockJson(aiRunRow));
	assert.match(aiRunEn.body, /Running \(managed, PID 4321\)/);
	assert.match(aiRunEn.body, /Knowledge: v1 \(5 verified cards\)/);
	assert.match(aiRunIt.body, /Running \(managed, PID 4321\)/);
	assert.match(aiRunIt.body, /Knowledge: v1 \(5 verified cards\)/);

	// 6. Authentication: unconfigured and SSO-only states in en & it.
	const authLocalRow = {
		sso_only: "", sso_and_local: "", local_only: " ", has_issuer: "", issuer_claim: "", no_issuer: " ",
		has_client_secret: "", no_client_secret: " ", auth_local: "true", oidc_issuer: "", oidc_client_id: "",
		oidc_redirect_uri: "", oidc_label: "", oidc_scopes: "", oidc_subject_claim: "", oidc_link_by_email: "false"
	};
	const authLocalEn = await serveWith("c8AuthCfg2M9kP4vR7nX1qT", "en", ["root"], {}, mockJson(authLocalRow));
	const authLocalIt = await serveWith("c8AuthCfg2M9kP4vR7nX1qT", "it", ["root"], {}, mockJson(authLocalRow));
	assert.match(authLocalEn.body, /Local password authentication only/);
	assert.match(authLocalEn.body, /· Configure OIDC_ISSUER and OIDC_CLIENT_ID to enable SSO/);
	assert.match(authLocalIt.body, /Local password authentication only/);
	assert.match(authLocalIt.body, /· Configure OIDC_ISSUER and OIDC_CLIENT_ID to enable SSO/);

	const authSsoRow = {
		sso_only: " ", sso_and_local: "", local_only: "", has_issuer: "https://idp.example", issuer_claim: "fiscal_number", no_issuer: "",
		has_client_secret: " ", no_client_secret: "", auth_local: "false", oidc_issuer: "https://idp.example", oidc_client_id: "portal",
		oidc_redirect_uri: "", oidc_label: "", oidc_scopes: "", oidc_subject_claim: "fiscal_number", oidc_link_by_email: "false"
	};
	const authSsoEn = await serveWith("c8AuthCfg2M9kP4vR7nX1qT", "en", ["root"], {}, mockJson(authSsoRow));
	const authSsoIt = await serveWith("c8AuthCfg2M9kP4vR7nX1qT", "it", ["root"], {}, mockJson(authSsoRow));
	assert.match(authSsoEn.body, /Enterprise SSO configured \(SSO only\)/);
	assert.match(authSsoEn.body, /· https:\/\/idp\.example · claim: fiscal_number/);
	assert.match(authSsoIt.body, /Enterprise SSO configured \(SSO only\)/);

	// 7. Connector Setup: allReady, no_configure, no_sql, conn_error, missing+DDL, existing.
	const setupEmpty = await serveWith("c67SAxVjXLCXa39jZeEIii9", "en", ["root"], {}, async () => ({ fields: [], rows: [] }));
	assert.equal(setupEmpty.body, "");

	const baseSetup = {
		show_intro: "", target: "", executeddl: "false", controlsclass: "stwHide",
		no_configure: "", no_sql: "", conn_error: "", missing_chosen: "", missing_tables: "",
		missing_dialect: "", existing_chosen: "", existing_tables: "", ddl_dialect: "", ddl_code: ""
	};
	const setupNoCfg = await serveWith("c67SAxVjXLCXa39jZeEIii9", "en", ["user"], {}, mockJson({ ...baseSetup, no_configure: " " }));
	assert.match(setupNoCfg.body, /Tickets storage is not configured yet/);
	const setupNoSql = await serveWith("c67SAxVjXLCXa39jZeEIii9", "it", ["root"], {}, mockJson({ ...baseSetup, no_sql: " " }));
	assert.match(setupNoSql.body, /No PostgreSQL connectors are configured yet/);
	const setupErr = await serveWith("c67SAxVjXLCXa39jZeEIii9", "en", ["root"], {}, mockJson({ ...baseSetup, show_intro: " ", controlsclass: "", conn_error: "ECONNREFUSED" }));
	assert.match(setupErr.body, /Connection error: ECONNREFUSED/);
	const setupMissing = await serveWith("c67SAxVjXLCXa39jZeEIii9", "en", ["root"], {}, mockJson({
		...baseSetup, show_intro: " ", controlsclass: "", executeddl: "true", target: "pg1",
		missing_chosen: "pg1", missing_tables: "stw_tickets", missing_dialect: "PostgreSQL",
		ddl_dialect: "PostgreSQL", ddl_code: "CREATE TABLE &quot;stw_tickets&quot; (id INT);"
	}));
	assert.match(setupMissing.body, /Missing tables on <code>pg1<\/code>: <strong>stw_tickets<\/strong>/);
	assert.match(setupMissing.body, /<details><summary>Preview PostgreSQL DDL<\/summary><pre>CREATE TABLE &quot;stw_tickets&quot; \(id INT\);<\/pre><\/details>/);
	const setupExistingIt = await serveWith("c67SAxVjXLCXa39jZeEIii9", "it", ["root"], {}, mockJson({
		...baseSetup, show_intro: " ", controlsclass: "", target: "pg1",
		existing_chosen: "pg1", existing_tables: "stw_tickets"
	}));
	assert.match(setupExistingIt.body, /Table <strong>stw_tickets<\/strong> already exists on <code>pg1<\/code>/);
});

test("stwStudio queries are data-only and layouts handle localization and markup", async () => {
	const xml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	const studioDef = WBOL(xml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);

	// 1. Static guard: no UI language branching, HTML markup, or inline handlers in any <query>.
	const htmlTagRe = /<(?:a|i|p|span|button|div|details|summary|pre|code|strong|em|br|table|tr|td|form|input|select|option|label|dialog)\b/i;
	const inlineHandlerRe = /\bon[a-z]+\s*=/i;
	const uiLangRe = /\$it\b|@@stwlanguage["')]*\s*=/i;
	for (const contentEl of Array.from(doc.getElementsByTagName("content"))) {
		const uuid = contentEl.getAttribute("uuid");
		const queryEl = Array.from(contentEl.childNodes).find((n) => n.nodeType === 1 && n.localName === "query");
		const queryText = queryEl?.textContent || "";
		assert.doesNotMatch(queryText, uiLangRe, `${uuid} query must not branch on UI language`);
		assert.doesNotMatch(queryText, htmlTagRe, `${uuid} query must not contain HTML markup`);
		assert.doesNotMatch(queryText, inlineHandlerRe, `${uuid} query must not contain inline event handlers`);
	}

	const portal = STWPortal.instance;
	await portal.readyWebbaselets();
	const serveWith = async (uuid, Ctor, lang, roles = ["developer", "leaddeveloper", "root"], placeholders = {}, mockCommand = null) => {
		const def = findNode(studioDef, uuid);
		assert.ok(def, `Missing stwStudio content ${uuid}`);
		const instance = new Ctor(def);
		for (const role of roles) {
			if (!instance.visibility.has(role)) instance.visibility.set(role, true);
		}
		const prev = STWIndex.get(instance.uuid);
		const origCommand = STWConnectors.command;
		const origQuery = STWConnectors.query;
		const origInit = STWConnectors.initialize;
		STWIndex.set(instance.uuid, instance);
		STWConnectors.initialize = async () => {};
		if (mockCommand) {
			STWConnectors.command = mockCommand;
			STWConnectors.query = async () => ({ fields: ["value", "label"], rows: [{ value: "pg1", label: "pg1" }] });
		}
		try {
			const session = new STWSession(`studio-p2-${uuid}-${lang}-${roles.join("-")}`, {}, portal);
			session.setLanguage(lang);
			session.roles = roles;
			session.placeholders.set("@@stwlanguage", lang);
			session.placeholders.set("@@stwdefaultlanguage", "en");
			for (const [k, v] of Object.entries(placeholders)) session.placeholders.set(k, v);
			const res = await instance.serve(new Request("http://localhost/"), session);
			assert.equal(res.status, 200, `${uuid} (${lang}) should serve 200`);
			return await res.json();
		} finally {
			STWConnectors.command = origCommand;
			STWConnectors.query = origQuery;
			STWConnectors.initialize = origInit;
			if (prev) STWIndex.set(instance.uuid, prev);
			else STWIndex.delete(instance.uuid);
		}
	};
	const mockRows = (rows) => async () => ({ fields: rows.length ? Object.keys(rows[0]) : [], rows });

	// 2. Accordions & toolbars (en/it)
	const structDev = await serveWith("c0eBz1gqITmDJFQJBPWWqsk", STWAccordion, "en", ["developer"], {}, mockRows([{ can_save: "" }]));
	const structLead = await serveWith("c0eBz1gqITmDJFQJBPWWqsk", STWAccordion, "it", ["developer", "leaddeveloper"], {}, mockRows([{ can_save: " " }]));
	assert.match(structDev.body, /title='Hide sectionless contents'/);
	assert.doesNotMatch(structDev.body, /fa-floppy-disk/);
	assert.match(structLead.body, /title='Hide sectionless contents'/);
	assert.match(structLead.body, /title='Save webbase'/);

	const settingsEn = await serveWith("c54PFaiY9SbYGiO8RQXSiSt", STWAccordion, "en");
	const settingsIt = await serveWith("c54PFaiY9SbYGiO8RQXSiSt", STWAccordion, "it");
	assert.match(settingsEn.body, /title='New connector'/);
	assert.match(settingsEn.body, /title='New role'/);
	assert.match(settingsIt.body, /title='New connector'/);
	assert.match(settingsIt.body, /title='New role'/);

	const searchEn = await serveWith("c64HscPpcM9pByUEWIVTocq", STWForm, "en");
	const searchIt = await serveWith("c64HscPpcM9pByUEWIVTocq", STWForm, "it");
	assert.match(searchEn.body, /title="Match case"/);
	assert.match(searchIt.body, /title="Match case"/);

	const portalEn = await serveWith("c5LrmoXEnd3PMqGINzsj42E", STWForm, "en");
	const portalIt = await serveWith("c5LrmoXEnd3PMqGINzsj42E", STWForm, "it");
	assert.match(portalEn.body, /title="Reveal page in Webbase"/);
	assert.match(portalIt.body, /title="Reveal page in Webbase"/);

	const qbEn = await serveWith("c1HtWsQlMPhwi4Z9GjxVJLl", STWForm, "en");
	const qbIt = await serveWith("c1HtWsQlMPhwi4Z9GjxVJLl", STWForm, "it");
	assert.match(qbEn.body, /Execute query \(Ctrl\+Enter \/ F5\)/);
	assert.match(qbIt.body, /Execute query \(Ctrl\+Enter \/ F5\)/);

	// 3. Lists, tables, tabs & trees (en/it)
	const visPrev = await serveWith("c3yHmo0bcieKXdrs7oi5WU1", STWList, "en", ["developer"], {}, mockRows([{ displayRole: "editor", role: "editor" }]));
	assert.match(visPrev.body, /fa-user-tag[^>]*><\/i> editor/);

	const searchRes = await serveWith("c6azZKX5H52nsRwuWuGqYCW", STWList, "en", ["developer"], {}, mockRows([
		{ url: "/stws/edit/edit", uuid: "p1", icon: "file-lines", name: "Home", pathname: "/home" }
	]));
	assert.match(searchRes.body, /fa-file-lines/);
	assert.match(searchRes.body, /Home <span class='stwStudioSearchPath'>\(\/home\)<\/span>/);

	const editorTabs = await serveWith("c2wTDvvpusYceXR3MtZdGZQ", STWTabs, "en", ["developer", "leaddeveloper", "root"], { "@uuid": portal.uuid });
	assert.match(editorTabs.body, /<i class='fa-light fa-globe'><\/i> <span data-stw-name>/);

	const optsTreeEn = await serveWith("c3PZDwmWucheVDadShqbZno", STWTree, "en");
	const optsTreeIt = await serveWith("c3PZDwmWucheVDadShqbZno", STWTree, "it");
	assert.match(optsTreeEn.body, />Options<\/a>/);
	assert.match(optsTreeIt.body, />Options<\/a>/);

	const optVis = await serveWith("c4mcxQRh8MZKR4i5Sl6mUOP", STWTable, "it", ["developer"], {}, mockRows([{ displayRole: "guest", role: "guest" }]));
	assert.match(optVis.body, /fa-user-tag[^>]*><\/i> guest/);

	const elemVisEn = await serveWith("c7kASxh0FT5MOR18eP6R0V2", STWTable, "en", ["developer"], {}, mockRows([{ displayRole: "guest", role: "guest" }]));
	const elemVisIt = await serveWith("c7kASxh0FT5MOR18eP6R0V2", STWTable, "it", ["developer"], {}, mockRows([{ displayRole: "guest", role: "guest" }]));
	assert.match(elemVisEn.body, />Cancel<\/button>/);
	assert.match(elemVisIt.body, />Cancel<\/button>/);

	const connList = await serveWith("c3Gqrbh4m2zi4TLz40zUWSI", STWList, "en", ["leaddeveloper"], {}, mockRows([{ displayName: "Main DB", id: "db1" }]));
	assert.match(connList.body, /fa-database[^>]*><\/i> <a href="\/stws\/edit\/connector\?connector=db1"/);

	const roleList = await serveWith("c3pl7PUEW2xK77bnaqpjzfn", STWList, "en", ["leaddeveloper"], {}, mockRows([{ displayRole: "sales", role: "sales" }]));
	assert.match(roleList.body, /fa-user-tag[^>]*><\/i> <a href="\/stws\/edit\/role-details\?role=sales"/);

	const pickerTreeEn = await serveWith("c6ElemPickTree8K2mP4qR6", STWTree, "en", ["developer"], {}, mockRows([
		{
			shortcut_icon: "page", normal_icon: "", displayname: "Alias", escpath: "/alias", uuid: "pAlias", type: "Page", subtype: "Page", ref: "pTarget", slug: "alias", pathname: "/alias", plainname: "Alias", display: "Alias (/alias)", searchtext: "alias",
			children: [
				{ shortcut_icon: "", normal_icon: "folder", displayname: "Normal", escpath: "/normal", uuid: "aNormal", type: "Area", subtype: "Area", ref: "", slug: "normal", pathname: "/normal", plainname: "Normal", display: "Normal (/normal)", searchtext: "normal", children: [] }
			]
		}
	]));
	assert.equal((pickerTreeEn.body.match(/stwStudioShortcutIcon/g) || []).length, 1, "Only shortcut picker node should render shortcut overlay");
	assert.match(pickerTreeEn.body, /<span class='stwStudioShortcutIcon' title='Shortcut' aria-label='Shortcut'><span class='fa-light fa-fw fa-page' aria-hidden='true'><\/span><span class='fa-solid fa-arrow-up-right stwStudioShortcutArrow' aria-hidden='true'><\/span><\/span> <span class="stwStudioPickerNode"/);
	assert.doesNotMatch(pickerTreeEn.body, /stwStudioShortcutIcon[\s\S]*?<span class='fa-light fa-fw fa-page' aria-hidden='true'><\/span> <span class="stwStudioPickerNode"/);
	assert.match(pickerTreeEn.body, /<span class='fa-light fa-fw fa-folder' aria-hidden='true'><\/span> <span class="stwStudioPickerNode"/);
	assert.match(pickerTreeEn.body, /Alias<span class='stwStudioSearchPath'> \(\/alias\)<\/span>/);

	// 4. Connector bindings (ready / bound-missing / unbound / noSql / error / DDL)
	const baseBind = {
		uuid: "a1", slot: "s1", slot_esc: "s1", ready_bound: "", ready_dialect: "", missing_bound: "", missing_status: "",
		is_unbound: "", description: "Desc", target: "pg1", executeddl: "false", controlsclass: "", no_sql: "",
		conn_error: "", detail_missing: "", detail_existing: "", ddl_dialect: "", ddl_code: ""
	};
	const bindReady = await serveWith("c7ConnBind8K2mP4qR6vT9x", STWForm, "en", ["leaddeveloper"], { "@uuid": "a1" }, mockRows([
		{ ...baseBind, ready_bound: "pg1", ready_dialect: "PostgreSQL", detail_existing: "stw_tickets" }
	]));
	assert.match(bindReady.body, /<strong>s1<\/strong> \(Bound to pg1 \(PostgreSQL\) — ready\)/);
	assert.match(bindReady.body, /Tables and views ready: <code>stw_tickets<\/code>/);

	const bindMissingIt = await serveWith("c7ConnBind8K2mP4qR6vT9x", STWForm, "it", ["leaddeveloper"], { "@uuid": "a1" }, mockRows([
		{ ...baseBind, missing_bound: "pg1", missing_status: "t1", detail_missing: "t1", ddl_dialect: "PostgreSQL", ddl_code: "CREATE TABLE t1 (id INT);" }
	]));
	assert.match(bindMissingIt.body, /\(Bound to pg1 — missing: t1\)/);
	assert.match(bindMissingIt.body, /<details><summary>Preview PostgreSQL DDL<\/summary><pre>CREATE TABLE t1 \(id INT\);<\/pre><\/details>/);

	const bindUnbound = await serveWith("c7ConnBind8K2mP4qR6vT9x", STWForm, "en", ["leaddeveloper"], { "@uuid": "a1" }, mockRows([
		{ ...baseBind, is_unbound: ")", no_sql: " ", controlsclass: "stwHide" }
	]));
	assert.match(bindUnbound.body, /<strong>s1<\/strong> \(Unbound\)/);
	assert.match(bindUnbound.body, /No PostgreSQL connectors configured yet/);

	// 5. Editor & settings forms with footer HTML
	const contentUnlocked = await serveWith("c2jRaNVKsjvqdp0ojbtcsUv", STWForm, "en", ["developer"], {}, mockRows([
		{ uuid: "c1", name: "C", slug: "c", cssclass: "", type: "Text", section: "main", sequence: "1", ref: "", connector: "", params: "", query: "", layout: "", metadatalocked: false, footer_disabled: "" }
	]));
	assert.match(contentUnlocked.body, /<footer>.*>Cancel<\/button>.*>Save<\/button>.*>OK<\/button><\/footer>/);
	assert.doesNotMatch(contentUnlocked.body, /data-stw-editor-action='stwsave' disabled/);

	const contentLockedIt = await serveWith("c2jRaNVKsjvqdp0ojbtcsUv", STWForm, "it", ["developer"], {}, mockRows([
		{ uuid: "c1", name: "C", slug: "c", cssclass: "", type: "Text", section: "main", sequence: "1", ref: "", connector: "", params: "", query: "", layout: "", metadatalocked: true, footer_disabled: "disabled" }
	]));
	assert.match(contentLockedIt.body, /data-stw-editor-action='stwsave' disabled[^>]*>Save<\/button>/);

	const pickDefault = await serveWith("c6ElemPick3N8mQ5wS2kV9p", STWForm, "en", ["developer"], { "@title": "" });
	const pickCustom = await serveWith("c6ElemPick3N8mQ5wS2kV9p", STWForm, "it", ["developer"], { "@title": "Custom" });
	assert.match(pickDefault.body, /fa-sitemap[^>]*><\/i> Select element/);
	assert.match(pickCustom.body, /fa-sitemap[^>]*><\/i> Custom/);

	const connListAttrs = await serveWith("c3Gqrbh4m2zi4TLz40zUWSI", STWList, "en", ["leaddeveloper"], {}, mockRows([
		{ displayName: "DB", id: "db1" }
	]));
	assert.match(connListAttrs.body, /<a[^>]*href="\/stws\/edit\/connector\?connector=db1"[^>]*onclick="_stwStudioOpenSettingsDialog\(event\)"[^>]*aria-haspopup="dialog"[^>]*>DB<\/a>/);
	const connListEmpty = await serveWith("c3Gqrbh4m2zi4TLz40zUWSI", STWList, "en", ["leaddeveloper"], {}, mockRows([]));
	assert.match(connListEmpty.body, /class="stwNoData"[^>]*>No connectors configured<\/article>/);
	assert.match(connListEmpty.body, /data-stw-pathname="/);

	const roleListAttrs = await serveWith("c3pl7PUEW2xK77bnaqpjzfn", STWList, "en", ["leaddeveloper"], {}, mockRows([
		{ displayRole: "sales", role: "sales" }
	]));
	assert.match(roleListAttrs.body, /<a[^>]*href="\/stws\/edit\/role-details\?role=sales"[^>]*onclick="_stwStudioOpenSettingsDialog\(event\)"[^>]*aria-haspopup="dialog"[^>]*>sales<\/a>/);

	const connGenWithPwd = await serveWith("c5ConnGen3M7kP2wR8vN4xQ", STWForm, "en", ["leaddeveloper"], {}, mockRows([
		{ id: "c1", name: "DB", description: "", language: "sql", connection: "", passwordEnv: "", etagField: "", has_password: " ", id_readonly: "readonly" }
	]));
	assert.match(connGenWithPwd.body, /<input[^>]*name="language"[^>]*list="[^"]+"/);
	const langListMatch = connGenWithPwd.body.match(/<datalist id="[^"]+">([\s\S]*?)<\/datalist>/);
	assert.ok(langListMatch, "Expected language datalist in connector general form");
	for (const lang of ["sql", "jsonata", "xpath", "json", "javascript", "graphql", "dax", "ldap", "text"]) {
		assert.match(langListMatch[1], new RegExp(`<option value="${lang}"></option>`));
	}
	for (const forbidden of ["html", "css", "wbll"]) {
		assert.doesNotMatch(langListMatch[1], new RegExp(`<option value="${forbidden}"></option>`));
	}
	assert.match(connGenWithPwd.body, /placeholder="Leave blank to keep current\s*"/);
	assert.match(connGenWithPwd.body, /value="stwupdate"[^>]*>Save<\/button>/);
	assert.doesNotMatch(connGenWithPwd.body, /value="stwdelete"/);
	assert.doesNotMatch(connGenWithPwd.body, /value="stwinsert"/);
	assert.doesNotMatch(connGenWithPwd.body, /<h1/);
	assert.doesNotMatch(connGenWithPwd.body, /<footer>/);

	const connGenCreate = await serveWith("c5ConnGen3M7kP2wR8vN4xQ", STWForm, "en", ["leaddeveloper"], { "@@connection": "Upgrade" }, mockRows([]));
	assert.match(connGenCreate.body, /<input[^>]*name="connection"[^>]*value=""/);
	assert.doesNotMatch(connGenCreate.body, /value="Upgrade"/);
	assert.match(connGenCreate.body, /value="stwinsert"[^>]*>Create<\/button>/);
	assert.doesNotMatch(connGenCreate.body, /value="stwupdate"/);
	assert.doesNotMatch(connGenCreate.body, /value="stwdelete"/);

	const connOauthEdit = await serveWith("c6ConnOau9H4tL7zB3mY5pK", STWForm, "en", ["leaddeveloper"], {}, mockRows([
		{ id: "c1", oauthTokenUrl: "", oauthClientId: "", oauthClientSecretEnv: "", oauthClientAuthMethod: "client_secret_basic", oauthScope: "", oauthResource: "", oauthCsrfTokenUrl: "" }
	]));
	assert.match(connOauthEdit.body, /<option value="client_secret_post">Form body<\/option>/);
	assert.match(connOauthEdit.body, /<option value="client_secret_basic" selected>HTTP Basic<\/option>/);
	assert.match(connOauthEdit.body, /value="stwupdate"[^>]*>Save<\/button>/);

	const editRoleEn = await serveWith("c49pTqCkWHltosOtawL5XDz", STWForm, "en", ["leaddeveloper"], { "@role": "sales" }, mockRows([{ original: "sales", role: "sales" }]));
	const createRoleEn = await serveWith("c49pTqCkWHltosOtawL5XDz", STWForm, "en", ["leaddeveloper"], {}, mockRows([]));
	const linkWbIt = await serveWith("c6iNTo65Z8mDZrQOED3O4tf", STWForm, "it", ["leaddeveloper"], {}, mockRows([{ uuid: "w1" }]));
	assert.match(editRoleEn.body, /value="stwupdate"[^>]*>Save<\/button>/);
	assert.match(editRoleEn.body, /value="stwdelete"[^>]*>Delete<\/button>/);
	assert.doesNotMatch(editRoleEn.body, /value="stwinsert"/);
	assert.match(createRoleEn.body, /value="stwinsert"[^>]*>Create<\/button>/);
	assert.doesNotMatch(createRoleEn.body, /value="stwupdate"/);
	assert.doesNotMatch(createRoleEn.body, /value="stwdelete"/);
	assert.match(linkWbIt.body, /value="stwsubmit"[^>]*>Link<\/button>/);

	const serverDef = findNode(studioDef, "c7StwServerSet000000001");
	assert.ok(serverDef, "c7StwServerSet000000001 must exist in stwStudio.wbol");
	const serverForm = new STWForm(serverDef);
	const origCmd = STWConnectors.command;
	const origQry = STWConnectors.query;
	const origInit = STWConnectors.initialize;
	STWConnectors.initialize = async () => {};
	STWConnectors.command = mockRows([{ active: "data" }]);
	STWConnectors.query = async () => ({
		fields: ["id", "name"],
		rows: [
			{ id: "data", name: "Starter (.data)" },
			{ id: "sample", name: "ACME Corp (.sample)" }
		]
	});
	try {
		const serverSess = new STWSession("studio-server-settings-test", {}, portal);
		serverSess.roles = ["root"];
		serverSess.setLanguage("en");
		const serverRes = await serverForm.serve(new Request("http://localhost/stws/edit/server-settings"), serverSess);
		assert.equal(serverRes.status, 200);
		const serverBody = (await serverRes.json()).body;
		assert.match(serverBody, /<select[^>]*name="webbase"/);
		assert.match(serverBody, /<option value="data" selected>Starter \(\.data\)<\/option>/);
		assert.match(serverBody, /<option value="sample">ACME Corp \(\.sample\)<\/option>/);
		assert.match(serverBody, /value="stwupdate"[^>]*data-stw-action-token="[^"]+"[^>]*>Switch &amp; Restart<\/button>/);
		assert.match(serverBody, /value="stwsubmit"[^>]*data-stw-action-token="[^"]+"[^>]*>Restart Webspinner<\/button>/);
		assert.doesNotMatch(serverBody, /data-stw-server-root|_stwStudioServerInit/);
	} finally {
		STWConnectors.command = origCmd;
		STWConnectors.query = origQry;
		STWConnectors.initialize = origInit;
	}
});

test("/wbol/server/webbases and PATCH /wbol/server enforce root access and update configuration safely", async () => {
	const origUpdateConfig = STWSecurity.updateConfiguration;
	const updatedConfigs = [];
	let restartCalls = 0;
	const origWebbase = process.env.WEBBASE;
	process.env.WEBBASE = "./.data/webbase.wbol";
	STWSecurity.updateConfiguration = async (patch) => { updatedConfigs.push(patch); };
	registerRestartHandler(() => { restartCalls++; });
	try {
		assert.equal((await handleWbolApi(new Request("http://localhost/wbol/server/webbases"), { roles: ["leaddeveloper"] })).status, 403);
		const listRes = await handleWbolApi(new Request("http://localhost/wbol/server/webbases"), { roles: ["root"] });
		assert.equal(listRes.status, 200);
		const list = await listRes.json();
		assert.deepEqual(list[0], { id: "data", name: "Portal (.data)" });

		const invalidRes = await handleWbolApi(new Request("http://localhost/wbol/server", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ webbase: "unknown" })
		}), { roles: ["root"] });
		assert.equal(invalidRes.status, 400);

		const sameRes = await handleWbolApi(new Request("http://localhost/wbol/server", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ webbase: "data" })
		}), { roles: ["root"] });
		assert.equal(sameRes.status, 400);

		const hasSample = list.some((item) => item.id === "sample");
		if (hasSample) {
			const switchRes = await handleWbolApi(new Request("http://localhost/wbol/server", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ webbase: "sample" })
			}), { roles: ["root"] });
			assert.equal(switchRes.status, 202);
			assert.deepEqual(await switchRes.json(), { active: "sample", restarting: true });
			assert.equal(updatedConfigs.length, 1);
			assert.match(updatedConfigs[0].WEBBASE, /sample\/webbase\.wbol$/);
			await new Promise((r) => setTimeout(r, 200));
			assert.equal(restartCalls, 1);
		}
	} finally {
		registerRestartHandler(null);
		STWSecurity.updateConfiguration = origUpdateConfig;
		if (origWebbase === undefined) delete process.env.WEBBASE;
		else process.env.WEBBASE = origWebbase;
	}
});

test("Studio script has no JS localization and loads English-only messages from WBOL", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const parseErrors = [];
	const doc = new DOMParser({
		errorHandler: {
			error: (msg) => parseErrors.push(msg),
			fatalError: (msg) => parseErrors.push(msg)
		}
	}).parseFromString(studioXml, "application/xml");
	assert.equal(parseErrors.length, 0, "stwStudio.wbol should parse without XML errors");
	assert.equal(doc.getElementsByTagName("parsererror").length, 0, "stwStudio.wbol should have no parsererror");

	const studioDef = WBOL(studioXml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);
	const scriptDef = findNode(studioDef, "c5CcLFtRJ1UU9Ck4IMO7HDa");
	const msgDef = findNode(studioDef, "c6StwMsg9K2pN4vR8xL3qW1");
	assert.ok(scriptDef, "Studio script must exist");
	assert.ok(msgDef, "studio-messages.json content must exist");
	assert.equal(msgDef.slug?.en, "messages.json");
	assert.equal(msgDef.slug?.it, undefined);

	// 1. Static guard: Studio script contains no language detection or bilingual helpers.
	const scriptSource = scriptDef.layout.en;
	assert.doesNotMatch(scriptSource, /_stwStudioLang\b/);
	assert.doesNotMatch(scriptSource, /_stwStudioT\b/);
	assert.doesNotMatch(scriptSource, /\bstwStudioLanguage\b/);
	assert.doesNotMatch(scriptSource, /===\s*["']it["']/);
	assert.doesNotMatch(scriptSource, /documentElement\?\.lang/);
	assert.doesNotMatch(scriptSource, /navigator\.language/);

	const enCatalog = JSON.parse(msgDef.layout.en);
	const enKeys = Object.keys(enCatalog).sort();
	for (const key of enKeys) {
		assert.equal(typeof enCatalog[key], "string", `en["${key}"] must be a string`);
		assert.ok(enCatalog[key].trim().length > 0, `en["${key}"] must be non-empty`);
		assert.doesNotMatch(enCatalog[key], /@/, `en["${key}"] must not contain @ (WBPL safety)`);
	}

	// Extract all message keys referenced by _stwStudioMsg / _m in Studio script and confirm exact parity.
	const usedKeys = new Set();
	for (const match of scriptSource.matchAll(/(?:_stwStudioMsg|_m)\(\s*(?:[^,)]*?\?\s*)?"([^"]+)"/g)) {
		usedKeys.add(match[1]);
	}
	for (const match of scriptSource.matchAll(/_stwStudioMsg\(\s*side === "left" \? "([^"]+)" : "([^"]+)"/g)) {
		usedKeys.add(match[1]);
		usedKeys.add(match[2]);
	}
	assert.deepEqual([...usedKeys].sort(), enKeys, "Every key in studio-messages.json must be used and every referenced key must exist");

	// Verify Activity bar relies on stw:content instead of inline j(...) scripts.
	const activitiesDef = findNode(studioDef, "c0noSBwtDMLHBsBzHQTRC5W");
	assert.ok(activitiesDef, "Activity bar must exist");
	assert.doesNotMatch(activitiesDef.layout.en, /\bj\s*\(/);

	// 2. Runtime STWText.serveResource() test for en, it, and guest (403).
	const msgContent = new STWResource(msgDef);
	msgContent.visibility.set("developer", true);
	msgContent.visibility.set("seo", true);
	const makeSess = (id, lang, roles) => {
		const s = new STWSession(id, {}, STWPortal.instance);
		s.setLanguage(lang);
		s.roles = roles;
		s.placeholders.set("@@stwlanguage", lang);
		return s;
	};
	const enRes = await msgContent.serveResource(new Request("http://localhost/stws/messages.json"), makeSess("msg-en", "en", ["developer"]));
	assert.equal(enRes.status, 200);
	assert.equal(enRes.headers.get("content-type"), "application/json; charset=utf-8");
	assert.equal(enRes.headers.get("cache-control"), "private, no-store");
	const enServed = await enRes.json();
	assert.equal(enServed["section.header"], "Header");
	assert.equal(enServed["vis.hiddenInherited"], "Hidden by inheritance");
	assert.equal(enServed["ai.copy"], "Copy");

	const itRes = await msgContent.serveResource(new Request("http://localhost/stws/messages.json"), makeSess("msg-it", "it", ["developer"]));
	assert.equal(itRes.status, 200);
	assert.equal(itRes.headers.get("content-type"), "application/json; charset=utf-8");
	assert.equal(itRes.headers.get("cache-control"), "private, no-store");
	const itServed = await itRes.json();
	assert.equal(itServed["section.header"], "Header");
	assert.equal(itServed["vis.hiddenInherited"], "Hidden by inheritance");
	assert.equal(itServed["ai.copy"], "Copy");
	assert.deepEqual(Object.keys(itServed).sort(), Object.keys(enServed).sort());

	const guestRes = await msgContent.serveResource(new Request("http://localhost/stws/messages.json"), makeSess("msg-guest", "en", ["guest"]));
	assert.equal(guestRes.status, 403);

	// 3. Runtime _stwStudioLoadMessages / _stwStudioMsg + stwClient.js AUTH ordering.
	const helperStart = scriptSource.indexOf("let stwStudioMessages = Object.create(null);");
	const helperEnd = scriptSource.indexOf("class STWStudioAccessDenied");
	assert.ok(helperStart >= 0 && helperEnd > helperStart);
	const fetchedUrls = [];
	const helperCtx = {
		Object, String, Array,
		_stwStudioFetch: async (url) => {
			fetchedUrls.push(url);
			return itServed;
		}
	};
	runInNewContext(scriptSource.slice(helperStart, helperEnd), helperCtx);
	await helperCtx._stwStudioLoadMessages();
	assert.deepEqual(fetchedUrls, ["/stws/messages.json"]);
	assert.equal(helperCtx._stwStudioMsg("option.unresolvedRef", { ref: "missing-slug" }), "Unresolved reference: missing-slug");
	assert.equal(helperCtx._stwStudioMsg("query.valueFor", { name: "@@id" }), "Value for @@id");
	assert.equal(helperCtx._stwStudioMsg("ai.scopeSummary", { count: 12, locale: "it" }), "12 elements in {file} (it)");
	assert.equal(helperCtx._stwStudioMsg("unknown.key"), "unknown.key");

	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const order = [];
	let socket;
	let finishMessages;
	const messagesReady = new Promise((resolve) => { finishMessages = resolve; });
	const win = {
		addEventListener() {},
		location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/stws", href: "http://localhost/stws" }
	};
	win.self = win.top = win;
	class FakeWebSocket {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { socket = this; }
	}
	const clientCtx = {
		window: win, document: { addEventListener() {} }, WebSocket: FakeWebSocket,
		sessionStorage: { getItem: () => "x1" }, URL
	};
	runInNewContext(clientSource, clientCtx);
	clientCtx._stwLoadStyle = async (url) => { order.push(`style:${url}`); };
	clientCtx._stwLoadScript = async (url) => {
		order.push(`script:${url}`);
		clientCtx._stwStudioLoadMessages = async () => {
			order.push("messages:start");
			await messagesReady;
			order.push("messages:done");
		};
		clientCtx._stwStudioBlockChanged = (data) => order.push(`block:${data.id}`);
	};
	clientCtx.stwStartWebsocket();
	await socket.onmessage({ data: JSON.stringify({ method: "STW_BLOCK", id: "pending" }) });
	const authPromise = socket.onmessage({ data: JSON.stringify({ method: "AUTH", canStudio: true }) });
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual(order, ["style:/stws/style.css", "script:/stws/script.js", "messages:start"]);
	finishMessages();
	await authPromise;
	assert.deepEqual(order, ["style:/stws/style.css", "script:/stws/script.js", "messages:start", "messages:done", "block:pending"]);
});

test("Studio script has zero imperative DOM/HTML injection and English-only templates", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const commonXml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
	const studioDef = WBOL(studioXml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);

	// 1. Static guard: zero imperative DOM/HTML construction in Studio script and stwCommon.wbol.
	const scriptDef = findNode(studioDef, "c5CcLFtRJ1UU9Ck4IMO7HDa");
	assert.ok(scriptDef, "Studio script must exist");
	const scriptSource = scriptDef.layout.en;
	const forbidden = [/\bcreateElement\b/, /\bcreateDocumentFragment\b/, /\binnerHTML\s*=/, /\binsertAdjacentHTML\b/, /\bouterHTML\s*=/, /\bstyle\.cssText\s*=/];
	for (const re of forbidden) {
		assert.doesNotMatch(scriptSource, re, `Studio script must not contain ${re}`);
		assert.doesNotMatch(commonXml, re, `stwCommon.wbol must not contain ${re}`);
	}

	// 2. Every template ID referenced in Studio script must exist in the English layout.
	const tplIds = new Set();
	for (const m of scriptSource.matchAll(/(?:_stwStudioCloneTemplate|cloneTpl)\(\s*"([^"]+)"/g)) tplIds.add(m[1]);
	for (const m of scriptSource.matchAll(/getElementById\(\s*"(stwTpl[^"]+)"\s*\)/g)) tplIds.add(m[1]);
	assert.ok(tplIds.size >= 30, `Expected at least 30 template references, got ${tplIds.size}`);
	const enLayouts = [...studioXml.matchAll(/<text xml:lang="en">([\s\S]*?)<\/text>/g)].map((m) => m[1]);
	assert.deepEqual(studioDef.langs, ["en"]);
	assert.doesNotMatch(studioXml, /xml:lang="it"/);
	for (const id of tplIds) {
		assert.ok(enLayouts.some((txt) => txt.includes(`id="${id}"`) || txt.includes(`data-stw-tpl="${id}"`)), `Template "${id}" must exist in en layout`);
	}

	// 3. Render Studio templates (c6StwTpl4N8mK2vR9xP5qL1) in en and it via STWText.render().
	const tplDef = findNode(studioDef, "c6StwTpl4N8mK2vR9xP5qL1");
	assert.ok(tplDef, "Studio templates content must exist");
	assert.equal(tplDef.section, undefined);
	assert.equal(tplDef.slug?.en, "templates.html");
	const tplContent = new STWResource(tplDef);
	tplContent.visibility.set("developer", true);
	const makeSess = (id, lang) => {
		const s = new STWSession(id, {}, STWPortal.instance);
		s.setLanguage(lang);
		s.roles = ["developer"];
		s.placeholders.set("@@stwlanguage", lang);
		s.placeholders.set("@@stwallow_ai", "true");
		return s;
	};
	const tplEn = (await (await tplContent.serve(new Request("http://localhost/stws"), makeSess("tpl-en", "en"))).json()).body;
	const tplIt = (await (await tplContent.serve(new Request("http://localhost/stws"), makeSess("tpl-it", "it"))).json()).body;
	assert.equal(tplContent.resolveMime(makeSess("tpl-res", "en")).contentType, "text/html; charset=utf-8");
	assert.match(tplEn, /<button type="button" data-stw-ace-cancel>Cancel<\/button>/);
	assert.match(tplEn, /Clear selection/);
	assert.match(tplEn, /\+ Add policy/);
	assert.match(tplEn, /Show or hide AI Assistant/);
	assert.equal(tplContent.resolveMime(makeSess("tpl-res-it", "it")).contentType, "text/html; charset=utf-8");
	assert.match(tplIt, /<button type="button" data-stw-ace-cancel>Cancel<\/button>/);
	assert.match(tplIt, /Clear selection/);
	assert.match(tplIt, /\+ Add policy/);
	assert.match(tplIt, /Show or hide AI Assistant/);

	// 4. Render AI Assistant (c75TeuM2mX8shrmHxLIQpXW) in en and it via STWForm.serve().
	const aiDef = findNode(studioDef, "c75TeuM2mX8shrmHxLIQpXW");
	assert.ok(aiDef, "AI Assistant content must exist");
	const aiForm = new STWForm(aiDef);
	aiForm.visibility.set("developer", true);
	const aiEn = await (await aiForm.serve(new Request("http://localhost/stws"), makeSess("ai-en", "en"))).json();
	const aiIt = await (await aiForm.serve(new Request("http://localhost/stws"), makeSess("ai-it", "it"))).json();
	for (const body of [aiEn.body, aiIt.body]) {
		assert.match(body, /data-ai-no-selection/);
		assert.match(body, /data-ai-chip/);
		assert.match(body, /data-ai-icon-send/);
		assert.match(body, /data-ai-icon-stop/);
		assert.match(body, /data-stw-tpl="ai-hero"/);
		assert.match(body, /data-stw-tpl="ai-proposal"/);
		assert.match(body, /data-stw-tpl="ai-code-block"/);
	}
	assert.match(aiEn.body, /Webbase Assistant/);
	assert.match(aiIt.body, /Webbase Assistant/);
	assert.match(aiEn.body, /data-ai-action="reset"[\s\S]*?<button[^>]*data-ai-action="close"[^>]*aria-label="Close AI Assistant"[^>]*><i class="fa-light fa-xmark" aria-hidden="true"><\/i><\/button><\/div><\/header>/);

	// 5. Runtime _stwStudioNameFragment regression test (non-mutating document.importNode must not loop).
	const nfStart = scriptSource.indexOf("const stwStudioNameRemovedTags");
	const nfEnd = scriptSource.indexOf("// Server-rendered names arrive");
	assert.ok(nfStart >= 0 && nfEnd > nfStart);
	const makeText = (text) => ({ nodeType: 3, textContent: text, clone() { return makeText(this.textContent); } });
	const makeMockEl = (tag, attrs = {}, children = []) => {
		const el = {
			nodeType: 1,
			tagName: tag.toUpperCase(),
			attrs: new Map(Object.entries(attrs)),
			childNodes: children,
			get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); },
			get classList() { return (this.attrs.get("class") || "").split(/\s+/).filter(Boolean); },
			get className() { return this.attrs.get("class") || ""; },
			set className(v) { this.attrs.set("class", v); },
			removeAttribute(name) { this.attrs.delete(name); },
			remove() {
				if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this);
			},
			replaceWith(...nodes) {
				if (!this.parentNode) return;
				const idx = this.parentNode.childNodes.indexOf(this);
				if (idx < 0) return;
				for (const n of nodes) n.parentNode = this.parentNode;
				this.parentNode.childNodes.splice(idx, 1, ...nodes);
			},
			querySelectorAll(sel) {
				if (sel !== "*") return [];
				const out = [];
				const walk = (n) => {
					for (const c of n.childNodes || []) {
						if (c.nodeType === 1) { out.push(c); walk(c); }
					}
				};
				walk(this);
				return out;
			},
			clone() {
				return makeMockEl(this.tagName, Object.fromEntries(this.attrs), this.childNodes.map((c) => c.clone()));
			}
		};
		for (const c of el.childNodes) c.parentNode = el;
		return el;
	};
	const scriptNode = makeMockEl("script", {}, [makeText("alert(1)")]);
	const iconNode = makeMockEl("i", { class: "fa-light fa-home bogus", onclick: "evil()" });
	const anchorNode = makeMockEl("a", { href: "javascript:void(0)" }, [makeText("Home")]);
	const body = makeMockEl("body", {}, [iconNode, anchorNode, scriptNode]);
	Object.defineProperty(body, "firstChild", { get() { return this.childNodes[0] || null; } });
	let importCalls = 0;
	class MockDOMParser {
		parseFromString() { return { body }; }
	}
	class MockDocumentFragment {
		constructor() { this.nodes = []; }
		append(...nodes) { this.nodes.push(...nodes); }
	}
	const nfCtx = {
		DOMParser: MockDOMParser,
		DocumentFragment: MockDocumentFragment,
		Set,
		document: {
			importNode(node) {
				if (++importCalls > 20) throw new Error("Infinite loop detected in _stwStudioNameFragment");
				return node.clone(); // Real DOM importNode does NOT remove node from source doc.body
			}
		}
	};
	const frag = runInNewContext(`${scriptSource.slice(nfStart, nfEnd)}\n_stwStudioNameFragment("mock");`, nfCtx);
	assert.equal(frag.nodes.length, 2, "Expected sanitized icon and unwrapped link text (script removed)");
	assert.equal(frag.nodes[0].tagName, "I");
	assert.equal(frag.nodes[0].className, "fa-light fa-home");
	assert.equal(frag.nodes[0].attrs.has("onclick"), false);
	assert.equal(frag.nodes[1].nodeType, 3);
	assert.equal(frag.nodes[1].textContent, "Home");
	assert.equal(body.childNodes.length, 2, "Source doc.body nodes remain intact after importNode");

	// 6. Studio style enforces [hidden] over author icon/chip rules and aligns AI Assistant header with WEBBASE.
	const styleDef = findNode(studioDef, "c06chOzkLRQmflBFrVTIpT2");
	assert.ok(styleDef, "Studio style must exist");
	const styleCss = styleDef.layout.en;
	assert.match(styleCss, /\.stwStudioPage\s+\[hidden\][\s\S]*?display:\s*none\s*!important/);
	const aiHeaderRule = styleCss.match(/\.stwAiHeader\s*\{[^}]*\}/)?.[0] || "";
	const aiTitleRule = styleCss.match(/\.stwAiTitle\s*\{[^}]*\}/)?.[0] || "";
	assert.ok(aiHeaderRule, "Expected .stwAiHeader CSS rule");
	assert.ok(aiTitleRule, "Expected .stwAiTitle CSS rule");
	assert.doesNotMatch(aiHeaderRule, /background:\s*var\(--bg-faint\)/);
	assert.doesNotMatch(aiTitleRule, /font-weight:\s*600/);
});

test("WBPL backslash escape mode prevents JSONata/JSON/JS string breakouts while preserving SQL quote doubling", () => {
	const tricky = 'a\\b"c\'d\n\r\t\b\f\u0007\u2028\u2029\\';
	const ph = new PlaceholderMap([
		["@val", tricky],
		["@list", 'x"1,y\\2,O\'Brien'],
		["@raw", "123"]
	]);

	// Default mode stays quote-doubling (SQL/ANSI behavior)
	assert.equal(WBPL("'@val'", new PlaceholderMap([["@val", "O'Brien\\"]])), "'O''Brien\\'");
	assert.equal(WBPL('"@val"', new PlaceholderMap([["@val", 'say "hi"']])), '"say ""hi"""');

	// Backslash mode inside double quotes produces strictly valid JSON strings (single quotes stay unescaped)
	const jsonExpr = `{"v": ${WBPL('"@val"', new PlaceholderMap([["@val", 'hi "there" it\'s ok\\']]), { escape: "backslash" })}}`;
	assert.deepEqual(JSON.parse(jsonExpr), { v: 'hi "there" it\'s ok\\' });

	// Full control-character and delimiter escaping in double-quoted backslash mode
	const escapedDouble = WBPL('"@val"', ph, { escape: "backslash" });
	assert.equal(escapedDouble, '"a\\\\b\\"c\'d\\n\\r\\t\\b\\f\\u0007\\u2028\\u2029\\\\"');
	assert.equal(JSON.parse(escapedDouble), tricky);

	// Single-quoted backslash mode escapes single quotes and leaves double quotes unescaped
	const escapedSingle = WBPL("'@val'", ph, { escape: "backslash" });
	assert.equal(escapedSingle, "'a\\\\b\"c\\'d\\n\\r\\t\\b\\f\\u0007\\u2028\\u2029\\\\'");

	// List expansion with backslash escaping
	assert.equal(
		WBPL('"@list"...', ph, { escape: "backslash" }),
		'"x\\"1","y\\\\2","O\'Brien"'
	);

	// Unquoted placeholders are unchanged
	assert.equal(WBPL("@raw", ph, { escape: "backslash" }), "123");
});

test("wbol connector uses backslash escaping to block JSONata injection in quoted placeholders", async () => {
	const payload = 'a" or true) or ($ = "';
	const session = {
		user: "tester",
		roles: ["guest"],
		placeholders: new Map([["@name", payload]])
	};
	const result = await STWConnectors.execute(session, {
		connector: "wbol",
		params: "/session",
		query: '($n := "@name"; {"matched": ($n = "other"), "echo": $n})'
	}, { throwOnError: true });
	assert.equal(result.rows.length, 1);
	assert.equal(result.rows[0].matched, false);
	assert.equal(result.rows[0].echo, payload);
});

test("wbol admin and element APIs accept PUT and GET /:id with accurate Allow headers and auth guards", async () => {
	const prevConnectors = process.env.CONNECTORS;
	const prevUsers = process.env.USERS;
	const prevOidcLabel = process.env.OIDC_LABEL;
	const origReadCfg = STWSecurity.readConfiguration;
	const origUpdateCfg = STWSecurity.updateConfiguration;
	const storedEnv = { HOST: "localhost" };
	STWSecurity.readConfiguration = async () => ({ ...storedEnv });
	STWSecurity.updateConfiguration = async (patch) => { Object.assign(storedEnv, patch); };
	const directory = await mkdtemp(join(tmpdir(), "stw-api-verbs-"));
	const connectorsPath = join(directory, "connectors.json");
	const usersPath = join(directory, "users.json");
	await writeFile(connectorsPath, "[]");
	await writeFile(usersPath, "[]");
	process.env.CONNECTORS = connectorsPath;
	process.env.USERS = usersPath;
	const portal = new STWPortal({
		uuid: `w-verbs-${Date.now()}`,
		langs: ["en"],
		name: { en: "Verbs" },
		slug: { en: "" },
		visibility: { root: true, leaddeveloper: true, developer: true, administrator: true, user: true, guest: false }
	});
	const makeSession = (roles, user = "root") => ({
		sessionId: `verbs-${user}`,
		user,
		roles,
		placeholders: new PlaceholderMap([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]]),
		portal
	});
	const call = (session, path, method = "GET", body) => handleWbolApi(
		new Request(`http://localhost/wbol${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		session
	);
	const root = makeSession(["root", "leaddeveloper", "developer", "administrator", "user"], "root");
	const lead = makeSession(["leaddeveloper", "developer", "user"], "lead");
	const createdElements = [];
	try {
		await STWConnectors.resetRuntime();
		await STWSecurity.createUser("root", "Root", "Secret123!", ["root", "administrator", "leaddeveloper", "developer"], "root@example.test");

		// /wbol/connectors: PUT create, GET /:id, PUT /:id update & upsert, 405 Allow
		const putConn = await call(root, "/connectors", "PUT", {
			id: "api1",
			name: "API One",
			connection: "https://example.test/api"
		});
		assert.equal(putConn.status, 201);
		assert.equal((await call(root, "/connectors/api1", "GET")).status, 200);
		assert.equal((await call(root, "/connectors/missing", "GET")).status, 404);
		const putConnUpdate = await call(root, "/connectors/api1", "PUT", {
			name: "API One Updated",
			connection: "https://example.test/api2"
		});
		assert.equal(putConnUpdate.status, 200);
		assert.equal((await putConnUpdate.json()).name, "API One Updated");
		const putConnUpsert = await call(root, "/connectors/api2", "PUT", {
			name: "API Two",
			connection: "https://example.test/api2"
		});
		assert.equal(putConnUpsert.status, 201);
		const delConn = await call(root, "/connectors/api1", "DELETE");
		assert.equal(delConn.status, 204);
		const connBadMethod = await call(root, "/connectors", "DELETE");
		assert.equal(connBadMethod.status, 405);
		assert.equal(connBadMethod.headers.get("allow"), "GET, POST, PUT");
		const connItemBadMethod = await call(root, "/connectors/api2", "POST");
		assert.equal(connItemBadMethod.status, 405);
		assert.equal(connItemBadMethod.headers.get("allow"), "GET, PUT, PATCH, DELETE");

		// STWActionRouter stwinsert against wbol /connectors populates @@stwkeyvalue
		const router = new STWActionRouter();
		const actionFd = new FormData();
		actionFd.set("id", "api3");
		actionFd.set("name", "API Three");
		actionFd.set("connection", "https://example.test/api3");
		const actionSession = makeSession(["root", "leaddeveloper", "developer", "administrator", "user"], "root");
		const insertRes = await router.handleInsert({
			req: new Request("http://localhost/stws", { method: "POST" }),
			url: "http://localhost/stws",
			session: actionSession,
			formData: actionFd,
			args: ["wbol", "/connectors"],
			content: null
		});
		assert.equal(insertRes.ok, true);
		assert.equal(actionSession.placeholders.get("@@stwkeyvalue"), "api3");

		// /wbol/roles: PUT create, GET /:id, PUT /:id upsert & rename, 405 Allow
		const putRole = await call(root, "/roles", "PUT", { role: "auditor" });
		assert.equal(putRole.status, 201);
		assert.equal((await call(root, "/roles/auditor", "GET")).status, 200);
		assert.equal((await call(root, "/roles/nope", "GET")).status, 404);
		const putRoleUpsert = await call(root, "/roles/reviewer", "PUT", {});
		assert.equal(putRoleUpsert.status, 201);
		const putRoleRename = await call(root, "/roles/reviewer", "PUT", { role: "qa" });
		assert.equal(putRoleRename.status, 200);
		assert.equal((await putRoleRename.json()).role, "qa");
		assert.equal((await call(root, "/roles/qa", "GET")).status, 200);
		const role405 = await call(root, "/roles/qa", "POST");
		assert.equal(role405.status, 405);
		assert.equal(role405.headers.get("allow"), "GET, PUT, PATCH, DELETE");

		// /wbol/users: LeadDeveloper allowed for ai_agent via PUT, blocked for user; GET /:id & PUT /:id
		const leadAi = await call(lead, "/users", "PUT", { user: "bot1", password: "Password123!", roles: ["ai_agent"] });
		assert.equal(leadAi.status, 201);
		const leadUserDenied = await call(lead, "/users", "PUT", { user: "bob", password: "Password123!", roles: ["user"] });
		assert.equal(leadUserDenied.status, 403);
		assert.equal((await call(root, "/users/bot1", "GET")).status, 200);
		assert.equal((await call(root, "/users/missing", "GET")).status, 404);
		const userPutUpdate = await call(root, "/users/bot1", "PUT", { name: "Bot One" });
		assert.equal(userPutUpdate.status, 200);
		assert.equal((await userPutUpdate.json()).name, "Bot One");
		const user405 = await call(root, "/users/bot1", "POST");
		assert.equal(user405.status, 405);
		assert.equal(user405.headers.get("allow"), "GET, PUT, PATCH, DELETE");

		// /wbol/configuration, /wbol/authentication, /wbol/assistant/admin accept PUT
		const cfgPut = await call(root, "/configuration", "PUT", { HOST: "portal.example.test" });
		assert.equal(cfgPut.status, 200);
		assert.equal(storedEnv.HOST, "portal.example.test");
		const cfg405 = await call(root, "/configuration", "DELETE");
		assert.equal(cfg405.status, 405);
		assert.equal(cfg405.headers.get("allow"), "GET, PUT, PATCH");

		const authPut = await call(root, "/authentication", "PUT", { OIDC_LABEL: "Enterprise SSO" });
		assert.equal(authPut.status, 200);
		assert.equal(storedEnv.OIDC_LABEL, "Enterprise SSO");
		const auth405 = await call(root, "/authentication", "DELETE");
		assert.equal(auth405.status, 405);
		assert.equal(auth405.headers.get("allow"), "GET, POST, PUT, PATCH");

		const asst405 = await call(root, "/assistant/admin", "DELETE");
		assert.equal(asst405.status, 405);
		assert.equal(asst405.headers.get("allow"), "GET, POST, PUT, PATCH");

		// /wbol element PUT create and PUT update
		const elemCreate = await call(root, "", "PUT", {
			parentId: portal.uuid,
			element: { type: "Area", slug: { en: "put-area" } }
		});
		assert.equal(elemCreate.status, 201);
		const createdElem = await elemCreate.json();
		createdElements.push(createdElem.uuid);
		const elemUpdate = await call(root, `/${createdElem.uuid}`, "PUT", { name: "PUT Area" });
		assert.equal(elemUpdate.status, 200);
		assert.equal((await elemUpdate.json()).name, "PUT Area");
		const elem405 = await call(root, `/${createdElem.uuid}`, "POST");
		assert.equal(elem405.status, 405);
		assert.equal(elem405.headers.get("allow"), "GET, POST, PUT, PATCH, DELETE");
	} finally {
		for (const id of createdElements) STWIndex.delete(id);
		STWIndex.delete(portal.uuid);
		STWSecurity.readConfiguration = origReadCfg;
		STWSecurity.updateConfiguration = origUpdateCfg;
		resetOidcCache();
		if (prevConnectors === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = prevConnectors;
		if (prevUsers === undefined) delete process.env.USERS;
		else process.env.USERS = prevUsers;
		if (prevOidcLabel === undefined) delete process.env.OIDC_LABEL;
		else process.env.OIDC_LABEL = prevOidcLabel;
		await STWConnectors.resetRuntime();
		await rm(directory, { recursive: true, force: true });
	}
});

test("stwCommon logon has no demo credentials and user-roles is declarative", async () => {
	const commonXml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
	const commonDef = WBOL(commonXml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);

	// 1. Logon query does not prefill hardcoded demo credentials
	const logonDef = findNode(commonDef, "c5NFNrQaPOxr4yZ4Po3oMwV");
	assert.ok(logonDef);
	assert.doesNotMatch(logonDef.query, /"john"|"password"/);

	// 2. user-roles is a declarative editable table with no inline JS and PATCH accepts comma-separated roles
	const rolesDef = findNode(commonDef, "c3mFHBX2v8swPhs2Vkrbd4D");
	assert.ok(rolesDef);
	assert.equal(rolesDef.subtype, "Table");
	assert.doesNotMatch(rolesDef.layout.en, /\bj\(|stwUpdateManagedRoles|fetch\(/);

	const prevUsers = process.env.USERS;
	const dir = await mkdtemp(join(tmpdir(), "stw-common-roles-"));
	const usersPath = join(dir, "users.json");
	await writeFile(usersPath, "[]");
	process.env.USERS = usersPath;
	try {
		await STWSecurity.createUser("root", "Root", "Secret123!", ["root", "administrator"], "root@example.test");
		await STWSecurity.createUser("alice", "Alice", "Secret123!", ["user"], "alice@example.test");
		const patchRes = await handleWbolApi(new Request("http://localhost/wbol/users/alice", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ roles: "user, developer" })
		}), {
			roles: ["root", "administrator"],
			user: "root",
			portal: STWPortal.instance,
			placeholders: new PlaceholderMap([["@@stwlanguage", "en"]])
		});
		assert.equal(patchRes.status, 200);
		const updated = await patchRes.json();
		assert.equal(updated.roles, "user,developer");
	} finally {
		if (prevUsers === undefined) delete process.env.USERS;
		else process.env.USERS = prevUsers;
		await rm(dir, { recursive: true, force: true });
	}
});


test("stwCommon admin Users table links to User page, bars disabled rows, and User page edits roles via editable table", async () => {
	const commonXml = await readFile("./webbaselets/stwCommon.wbol", "utf8");
	const commonDef = WBOL(commonXml);
	const findNode = (node, id) => node.uuid === id ? node : (node.children || []).reduce((found, ch) => found || findNode(ch, id), null);

	const usersTableDef = findNode(commonDef, "c4kGaf3MFGyDasFe6MMYyWy");
	const userPageDef = findNode(commonDef, "p3RHBqfeUhVwwl9haQ9ZRjo");
	const userRolesDef = findNode(commonDef, "c3mFHBX2v8swPhs2Vkrbd4D");
	assert.ok(usersTableDef);
	assert.ok(userPageDef);
	assert.ok(userRolesDef);
	assert.equal(userPageDef.visibility?.administrator, true);
	assert.equal(userRolesDef.subtype, "Table");

	const prevUsers = process.env.USERS;
	const dir = await mkdtemp(join(tmpdir(), "stw-admin-users-"));
	const usersPath = join(dir, "users.json");
	await writeFile(usersPath, "[]");
	process.env.USERS = usersPath;
	try {
		await STWSecurity.createUser("root", "Root", "Secret123!", ["root", "administrator"], "root@example.test");
		await STWSecurity.createUser("admin", "Admin", "Secret123!", ["administrator"], "admin@example.test");
		await STWSecurity.createUser("alice", "Alice Active", "Secret123!", ["user"], "alice@example.test");
		await STWSecurity.createUser("bob", "Bob Disabled", "Secret123!", ["user"], "bob@example.test");
		const rawUsers = JSON.parse(await readFile(usersPath, "utf8"));
		rawUsers.find((u) => u.user === "bob").disabled = true;
		await writeFile(usersPath, JSON.stringify(rawUsers, null, 2));

		const adminSession = new STWSession("admin-users-table", {}, STWPortal.instance);
		adminSession.setLanguage("en");
		adminSession.user = "admin";
		adminSession.roles = ["administrator"];
		adminSession.placeholders.set("@@stwlanguage", "en");

		// 1. Users table shows User, Name, Email, links User to User page, and bars disabled rows
		const usersTable = new STWTable(usersTableDef);
		usersTable.visibility.set("administrator", true);
		const usersRes = await usersTable.serve(new Request("http://localhost/stwc/admin/users"), adminSession);
		const usersPayload = await usersRes.json();
		assert.match(usersPayload.body, /<th>User<\/th><th>Name<\/th><th>Email<\/th>/);
		assert.doesNotMatch(usersPayload.body, /<th>Roles<\/th>/);
		assert.match(usersPayload.body, /<a href="\/(?:stwc\/admin\/user|p3RHBqfeUhVwwl9haQ9ZRjo)\?manageduser=alice">alice<\/a>/);
		assert.match(usersPayload.body, /<tr style="text-decoration:line-through"><td><a href="\/(?:stwc\/admin\/user|p3RHBqfeUhVwwl9haQ9ZRjo)\?manageduser=bob">bob<\/a><\/td><td>Bob Disabled<\/td><td>bob@example\.test<\/td><\/tr>/);

		// 2. Existing /wbol/roles/visibility?assignable=true excludes guest, user, and root
		const visRes = await handleWbolApi(new Request("http://localhost/wbol/roles/visibility?assignable=true"), adminSession);
		assert.equal(visRes.status, 200);
		const visRoles = await visRes.json();
		assert.ok(Array.isArray(visRoles) && visRoles.includes("administrator"));
		assert.ok(!visRoles.includes("guest") && !visRoles.includes("user") && !visRoles.includes("root"));

		// 3. guest, user, and root cannot be assigned or removed via single-role endpoints
		for (const forbidden of ["guest", "user", "root"]) {
			const badAdd = await handleWbolApi(new Request("http://localhost/wbol/users/alice", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ role: forbidden })
			}), adminSession);
			assert.equal(badAdd.status, 400);
		}
		const badDel = await handleWbolApi(new Request("http://localhost/wbol/users/alice/user", { method: "DELETE" }), adminSession);
		assert.equal(badDel.status, 400);

		// 4. Existing PUT /wbol/users/:user accepts assignable { role } and DELETE /wbol/users/:user/:role removes it
		const addRes = await handleWbolApi(new Request("http://localhost/wbol/users/alice", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ role: "administrator" })
		}), adminSession);
		assert.equal(addRes.status, 200);
		assert.equal((await addRes.json()).roles, "user,administrator");

		// 5. User page roles table renders dropdown without guest/user/root, insert row, and delete action
		adminSession.placeholders.set("@manageduser", "alice");
		const rolesTable = new STWTable(userRolesDef);
		rolesTable.visibility.set("administrator", true);
		const rolesRes = await rolesTable.serve(new Request("http://localhost/stwc/admin/user?manageduser=alice"), adminSession);
		const rolesPayload = await rolesRes.json();
		assert.match(rolesPayload.body, /data-stw-insert-row/);
		assert.match(rolesPayload.body, /value="stwinsert"/);
		assert.match(rolesPayload.body, /value="stwdelete"/);
		assert.match(rolesPayload.body, /<option value="administrator"(?: selected)?>administrator<\/option>/);
		assert.doesNotMatch(rolesPayload.body, /<option value="(?:guest|user|root)"/);

		// Removing the last assignable role leaves insert row visible
		const delRes = await handleWbolApi(new Request("http://localhost/wbol/users/alice/administrator", { method: "DELETE" }), adminSession);
		assert.equal(delRes.status, 204);
		const emptyRolesRes = await rolesTable.serve(new Request("http://localhost/stwc/admin/user?manageduser=alice"), adminSession);
		const emptyRolesPayload = await emptyRolesRes.json();
		assert.match(emptyRolesPayload.body, /data-stw-insert-row/);
	} finally {
		if (prevUsers === undefined) delete process.env.USERS;
		else process.env.USERS = prevUsers;
		await rm(dir, { recursive: true, force: true });
	}
});

test("stwClient submit handler ignores form.id and form.action shadowed by named inputs", async () => {
	const formSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const listeners = {}, fetches = [], alerts = [];
	const win = {
		addEventListener() {},
		alert: msg => alerts.push(msg),
		location: { href: "http://localhost/stws", origin: "http://localhost", assign() {}, reload() {} }
	};
	win.self = win.top = win;
	const ctx = {
		window: win,
		document: { addEventListener: (type, fn) => { listeners[type] = fn; } },
		console: { warn() {} },
		crypto: { randomUUID: () => "00000000-0000-0000-0000-000000000001" },
		history: { replaceState() {} },
		sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		FormData: class { set() {} has() { return false; } entries() { return []; } },
		URL,
		fetch: async (url, opts) => {
			fetches.push({ url: String(url), method: opts.method });
			return { status: 200, ok: true, url: String(url), headers: { get: () => "" } };
		}
	};
	runInNewContext(formSource, ctx);
	const shadowedForm = {
		id: { name: "id", value: "mysqlsample" },
		action: { name: "action", value: "save" },
		getAttribute: () => null,
		querySelector: () => null,
		closest: () => null
	};
	const submitter = {
		value: "stwupdate",
		dataset: { stwActionToken: "tok", stwParams: "[]", stwCurrentUrl: "true" },
		getAttribute: () => "",
		closest: () => null
	};
	await listeners.submit({ target: shadowedForm, submitter, preventDefault() {} });
	assert.deepEqual(alerts, []);
	assert.equal(fetches.length, 1);
	assert.equal(fetches[0].method, "PATCH");
});

test("Studio Settings refresh does not loop when tree is unmounted and nav handler skips dialog links", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const sliceFn = (startMarker, endMarker) => {
		const start = studioXml.indexOf(startMarker);
		const end = studioXml.indexOf(endMarker, start);
		assert.ok(start > 0 && end > start, `Missing markers: ${startMarker} .. ${endMarker}`);
		return studioXml.slice(start, end);
	};
	const snippet = [
		"let stwStudioTreeRefreshPending = false;",
		"let stwStudioPendingPreviewPath;",
		"let stwStudioMoveSource;",
		"const stwStudioBlockStates = new Map();",
		"const stwStudioOptionPanels = new Set();",
		"let _stwStudioAssistantRefresh = () => {};",
		sliceFn("function _stwStudioTreeChanged()", "function _stwStudioMoveStatus("),
		sliceFn("function _stwStudioApplyBlockStates()", "const _STW_MANIFEST_SCALES = {"),
		sliceFn("function _stwRefreshStudioTree()", "function _stwStudioSelectTreeAnchor("),
		sliceFn("function _stwHandleNavClick(event)", "function _stwAiInlineMarkdown(")
	].join("\n");

	const sent = [];
	const elements = new Map([
		["c3Gqrbh4m2zi4TLz40zUWSI", { id: "c3Gqrbh4m2zi4TLz40zUWSI" }],
		["c3pl7PUEW2xK77bnaqpjzfn", { id: "c3pl7PUEW2xK77bnaqpjzfn" }]
	]);
	let currentHref = "https://example.test/stws";
	const win = {
		location: {
			origin: "https://example.test",
			search: "",
			get href() { return currentHref; },
			set href(value) { currentHref = value; }
		}
	};
	const ctx = {
		window: win,
		URL,
		stwIsEmbedded: false,
		document: { getElementById: id => elements.get(id) || null },
		_stwStudioConnected: () => true,
		_stwStudioSend: (resource, search) => sent.push({ resource, search }),
		_stwStudioMetadataInit: () => {},
		_stwStudioPrepareAceEditors: () => {},
		_stwStudioUpdateTreeVisibility: () => {},
		_stwStudioFrame: () => null,
		_stwStudioMessage: () => {},
		_stwStudioMsg: key => key,
		_isStudioPreview: () => false,
		_isStudioUrl: url => url.pathname.startsWith("/stws")
	};
	runInNewContext(snippet, ctx);

	// 1. Tree change on Settings tab sends each mounted Settings list once; subsequent PUTs do not re-trigger.
	ctx._stwStudioTreeChanged();
	assert.deepEqual(sent.map(item => item.resource), ["c3Gqrbh4m2zi4TLz40zUWSI", "c3pl7PUEW2xK77bnaqpjzfn"]);
	ctx._stwStudioApplyBlockStates();
	ctx._stwStudioApplyBlockStates();
	assert.equal(sent.length, 2);

	// 2. Once the Webbase tree mounts, _stwStudioApplyBlockStates refreshes it once and clears pending state.
	elements.set("c4dbQEFRScZngYaMWKoW8em", { id: "c4dbQEFRScZngYaMWKoW8em", querySelectorAll: () => [] });
	ctx._stwStudioApplyBlockStates();
	assert.deepEqual(sent.map(item => item.resource), [
		"c3Gqrbh4m2zi4TLz40zUWSI",
		"c3pl7PUEW2xK77bnaqpjzfn",
		"c4dbQEFRScZngYaMWKoW8em"
	]);
	ctx._stwStudioApplyBlockStates();
	assert.equal(sent.length, 3);

	// 3. Capture-phase nav click handler leaves dialog/onclick links alone.
	let prevented = false;
	const dialogAnchor = {
		nodeType: 1,
		dataset: {},
		href: "https://example.test/stws/edit/role-details",
		getAttribute: name => name === "href" ? "/stws/edit/role-details" : name === "aria-haspopup" ? "dialog" : null,
		hasAttribute: name => name === "onclick",
		closest: sel => sel === "a[href]" ? dialogAnchor : null
	};
	ctx._stwHandleNavClick({
		target: dialogAnchor,
		composedPath: () => [dialogAnchor],
		preventDefault: () => { prevented = true; }
	});
	assert.equal(prevented, false);
	assert.equal(currentHref, "https://example.test/stws");

	// Regular same-origin links without aria-haspopup="dialog" or onclick still navigate.
	const normalAnchor = {
		nodeType: 1,
		dataset: {},
		href: "https://example.test/home",
		getAttribute: name => name === "href" ? "/home" : null,
		hasAttribute: () => false,
		closest: sel => sel === "a[href]" ? normalAnchor : null
	};
	ctx._stwHandleNavClick({
		target: normalAnchor,
		composedPath: () => [normalAnchor],
		preventDefault: () => { prevented = true; }
	});
	assert.equal(prevented, true);
	assert.equal(currentHref, "/home");
});
test("stwContents fixes preserve timezone alignment, boolean settings, shortcut sequence, and error routing", async () => {
	const baseSession = { placeholders: new Map([["@@stwlanguage", "en"]]), langs: ["en"], tz: "UTC" };

	// 1. STWCalendar buckets events in session.tz and coerces null placeholders to empty string.
	const cal = new STWCalendar({
		uuid: "cCalTz00000000000000001",
		subtype: "Calendar",
		layout: { en: `\\s('mode="month" field="when" date="2026-11-15T12:00:00Z"')f` }
	});
	const calSession = { placeholders: new Map([["@@stwlanguage", "en-US"]]), langs: ["en-US"], tz: "Europe/Rome" };
	// 2026-11-14T23:30:00Z is 2026-11-15 00:30 CET in Europe/Rome.
	const calHtml = await cal.render(null, calSession, {
		fields: ["when", "note"],
		rows: [{ when: "2026-11-14T23:30:00Z", note: null }]
	});
	assert.match(calHtml, /<div class="stwCalendarDayNum">15<\/div><div>2026-11-14T23:30:00Z<\/div>/);
	assert.doesNotMatch(calHtml, /\bnull\b/);

	// 2. STWList parses rownumber as boolean.
	const list = new STWList({
		uuid: "cListBool00000000000001",
		subtype: "List",
		layout: { en: `\\s('rownumber="false"')f` }
	});
	const listHtml = await list.render(null, baseSession, { fields: ["name"], rows: [{ name: "One" }] });
	assert.match(listHtml, /^<ul>/);

	// 3. STWTree.buildTreeFromPaths does not mutate input array and uses plain dash in Error.
	const tree = new STWTree({ uuid: "cTreeNoMut0000000000001", subtype: "Tree" });
	const inputRows = [{ path: "b/item" }, { path: "a/item" }];
	tree.buildTreeFromPaths(inputRows, "path");
	assert.deepEqual(inputRows.map((r) => r.path), ["b/item", "a/item"]);
	await assert.rejects(
		() => tree.render(null, baseSession, { fields: ["title"], rows: [{ title: "flat" }] }),
		/information — the path separator/
	);

	// 4. STWResource uses shortcut sequence on <article> and envelope.
	const resource = new STWResource({
		uuid: "cResSeq0000000000000001",
		subtype: "Resource",
		sequence: 1,
		slug: { en: "note.txt" },
		layout: { en: "hello" },
		visibility: { user: true }
	});
	resource.isVisible = () => 1;
	resource.pathname = () => "/note.txt";
	const resSession = { roles: ["user"], placeholders: new Map([["@@stwlanguage", "en"]]) };
	const resRef = { section: "aside", sequence: 7, cssClass: "customRes", isVisible: () => 1 };
	const resPayload = await (await resource.serve(null, resSession, resRef)).json();
	assert.equal(resPayload.sequence, 7);
	assert.match(resPayload.body, /data-sequence="7"/);
	assert.match(resPayload.body, /class="customRes"/);

	// 5. STWText sanitizes Content-Disposition parameters, coerces null to "", and routes serve errors via errorResponse.
	const text = new STWText({
		uuid: "cTextFix000000000000001",
		subtype: "Text",
		sequence: 2,
		slug: { en: "report" },
		layout: { en: `\\s('disposition="attachment; filename=../evil.txt; x=injected"')@@label` },
		visibility: { user: true }
	});
	text.pathname = () => "/report";
	const meta = text.resolveTextMeta(resSession);
	assert.equal(meta.contentDisposition, 'attachment; filename="evil.txt"');

	const htmlText = new STWText({
		uuid: "cTextNull00000000000001",
		subtype: "Text",
		sequence: 3,
		layout: { en: `<p>@@val</p>` },
		visibility: { user: true }
	});
	htmlText.pathname = () => "/null-check";
	const renderedNull = await htmlText.render(null, resSession, { fields: ["val"], rows: [{ val: null }] }, resRef);
	assert.match(renderedNull, /data-sequence="7"/);
	assert.match(renderedNull, /data-stw-pathname="\/null-check"/);
	assert.match(renderedNull, /<p><\/p>/);

	const failingText = new STWText({
		uuid: "cTextErr000000000000001",
		subtype: "Text",
		connector: "missing-connector",
		layout: { en: `<p>hi</p>` },
		visibility: { user: true }
	});
	failingText.isVisible = () => 1;
	failingText.pathname = () => "/fail-text";
	const errResp = await failingText.serve(null, { ...resSession, dev: true });
	const errJson = await errResp.json();
	assert.equal(errJson.error, true);
	assert.equal(errJson.id, failingText.uuid);
});

test("Studio splitters refresh localized aria-label after messages load and layer above panels", async () => {
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	assert.match(studioXml, /function _stwStudioUpdateSplitterLabels\(\) \{[\s\S]*?_stwStudioMsg\("splitter\.leftWidth"\)[\s\S]*?_stwStudioMsg\("splitter\.rightWidth"\)/);
	assert.match(studioXml, /stwStudioMessages = Object\.assign\(Object\.create\(null\), data\);\s*_stwStudioUpdateSplitterLabels\(\);/);
	assert.match(studioXml, /\.stwStudioSplitter \{[\s\S]*?z-index:\s*10;[\s\S]*?grid-row:\s*1;[\s\S]*?align-self:\s*stretch;[\s\S]*?justify-self:\s*stretch;/);
	assert.match(studioXml, /\.stwStudioSplitter\[hidden\] \{\s*display:\s*none;\s*\}/);
	assert.match(studioXml, /aria-valuemax", String\(Math\.round\(Math\.max\(minimum, Math\.min\(maximum, available - other\)\)\)\)/);
});


test("updating or deleting a connector via /wbol/connectors only reloads the affected connector", async () => {
	const previousConnectorsPath = process.env.CONNECTORS;
	const originalConnectDatabase = STWConnectors.connectDatabase;
	const directory = await mkdtemp(join(tmpdir(), "webspinner-single-connector-reload-"));
	const connectorsPath = join(directory, "connectors.json");
	const initial = [
		{
			id: "adventureworks2025",
			name: "AdventureWorks2025",
			language: "sql",
			connection: "mssql://localhost/AdventureWorks2025;windowsAuth=true;odbcDriver=ODBC Driver 18 for SQL Server"
		},
		{
			id: "other_mssql",
			name: "Other MSSQL",
			language: "sql",
			connection: "mssql://localhost/OtherDB;windowsAuth=true;odbcDriver=ODBC Driver 18 for SQL Server"
		},
		{
			id: "adventureworkslt",
			name: "Adventure Works LT 2025",
			language: "sql",
			connection: "postgres://localhost/postgres;user=postgres"
		}
	];
	await writeFile(connectorsPath, JSON.stringify(initial, null, 2));
	process.env.CONNECTORS = connectorsPath;
	const closedPools = [];
	const connectCalls = [];
	STWConnectors.connectDatabase = async (settings) => {
		connectCalls.push({ id: settings.id, type: settings.type, database: settings.database });
		if (settings.type === "mssql") {
			throw new Error(`SQL Server unavailable for ${settings.id}`);
		}
		if (settings.database === "broken_pg") {
			throw new Error('database "broken_pg" does not exist');
		}
		const pool = {
			database: settings.database,
			async end() {
				closedPools.push(settings.database);
			}
		};
		return { type: settings.type, client: pool };
	};
	try {
		await STWConnectors.resetRuntime();
		const session = { roles: ["root"] };

		// 1. Cold-start update of adventureworkslt succeeds despite unreachable MSSQL connectors.
		const coldUpdate = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/adventureworkslt", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ connection: "postgres://localhost/adventureworkslt;user=postgres" })
			}),
			session
		);
		assert.equal(coldUpdate.status, 200);
		assert.equal(STWConnectors.connectors.get("adventureworkslt")?.client?.database, "adventureworkslt");

		// 2. Warm update of adventureworkslt only connects adventureworkslt and closes its previous pool.
		connectCalls.length = 0;
		const warmUpdate = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/adventureworkslt", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ connection: "postgres://localhost/adventureworkslt_v2;user=postgres" })
			}),
			session
		);
		assert.equal(warmUpdate.status, 200);
		assert.deepEqual(connectCalls, [{ id: "adventureworkslt", type: "postgres", database: "adventureworkslt_v2" }]);
		assert.deepEqual(closedPools, ["adventureworkslt"]);
		assert.equal(STWConnectors.connectors.get("adventureworkslt")?.client?.database, "adventureworkslt_v2");

		// 3. Failing update to adventureworkslt rolls back connectors.json and keeps previous live pool.
		connectCalls.length = 0;
		const failedUpdate = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/adventureworkslt", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ connection: "postgres://localhost/broken_pg;user=postgres" })
			}),
			session
		);
		assert.equal(failedUpdate.status, 503);
		const failedBody = await failedUpdate.json();
		assert.match(failedBody.error, /Connector "adventureworkslt" failed to initialize: database "broken_pg" does not exist/);
		assert.doesNotMatch(failedBody.error, /SQL Server/);
		assert.equal(STWConnectors.connectors.get("adventureworkslt")?.client?.database, "adventureworkslt_v2");
		const savedAfterFail = JSON.parse(await readFile(connectorsPath, "utf8"));
		assert.equal(
			savedAfterFail.find((item) => item.id === "adventureworkslt")?.connection,
			"postgres://localhost/adventureworkslt_v2;user=postgres"
		);

		// 4. Deleting one unreachable MSSQL connector succeeds even while another MSSQL connector remains unreachable.
		connectCalls.length = 0;
		const delResponse = await handleWbolApi(
			new Request("http://localhost/wbol/connectors/adventureworks2025", { method: "DELETE" }),
			session
		);
		assert.equal(delResponse.status, 204);
		assert.deepEqual(connectCalls, []);
		const savedAfterDelete = JSON.parse(await readFile(connectorsPath, "utf8"));
		assert.equal(savedAfterDelete.some((item) => item.id === "adventureworks2025"), false);
	} finally {
		STWConnectors.connectDatabase = originalConnectDatabase;
		await STWConnectors.resetRuntime();
		if (previousConnectorsPath === undefined) delete process.env.CONNECTORS;
		else process.env.CONNECTORS = previousConnectorsPath;
		await rm(directory, { recursive: true, force: true });
	}
});


test("UUID validation enforces 23-char canonical IDs, warns on load, falls back to STWIndex, and all built-in WBOL UUIDs are canonical", async () => {
	assert.equal(isValidId(newId("c"), "c"), true);
	assert.equal(isValidId(newId("p")), true);
	assert.equal(isValidId("c" + "0".repeat(21), "c"), false);
	assert.equal(isValidId("c" + "0".repeat(23), "c"), false);
	assert.equal(isValidId("p" + "0".repeat(22), "c"), false);

	const xsd = await readFile("./public/schemas/wbol.xsd", "utf8");
	for (const prefix of ["w", "a", "p", "c"]) {
		assert.match(xsd, new RegExp(`<xs:pattern value="${prefix}\\[0-9A-Za-z\\]\\{22\\}"\\s*/>`));
	}

	const tagPrefix = { webbase: "w", webbaselet: "a", area: "a", page: "p", content: "c" };
	for (const file of ["./webbaselets/stwCommon.wbol", "./webbaselets/stwStudio.wbol", "./.sample/webbase.wbol"]) {
		const xml = await readFile(file, "utf8");
		const doc = new DOMParser().parseFromString(xml, "application/xml");
		const walk = (node) => {
			if (node.nodeType === 1) {
				const prefix = tagPrefix[node.localName];
				if (prefix && node.hasAttribute("uuid")) {
					const uuid = node.getAttribute("uuid");
					assert.equal(
						isValidId(uuid, prefix),
						true,
						`${file}: <${node.localName} uuid="${uuid}"> must be canonical 23-char "${prefix}" + 22 base62 chars`
					);
				}
			}
			for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
		};
		walk(doc.documentElement);
	}

	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	const badUuid = "cNonCanonicalLengthUuid24";
	let created;
	try {
		created = new STWText({ uuid: badUuid, subtype: "Text", layout: { en: "ok" } });
		STWIndex.set(badUuid, created);
		const portal = new STWPortal({
			uuid: newId("w"),
			mainpage: newId("p"),
			langs: ["en"],
			children: []
		});
		const session = new STWSession({ portal, roles: ["root"] });
		assert.equal(portal.find(session, badUuid), created);
		assert.equal(portal.resolve(session, badUuid)?.element, created);
		assert.ok(warnings.some((line) => line.includes(badUuid) && line.includes("22 base62 chars")));
	} finally {
		console.warn = originalWarn;
		STWIndex.delete(badUuid);
	}
});


test("stwConfirm opens stwCommon Confirm dialog, resolves OK/Cancel via returnValue, and falls back to window.confirm", async () => {
	const script = await readFile("./stwScripts/stwClient.js", "utf8");
	const sent = [];
	const confirms = [];
	let confirmAnswer = true;
	let socket;
	let lastDialog = null;
	class FakeWebSocket {
		static OPEN = 1;
		readyState = 1;
		constructor() { socket = this; }
		send(payload) { sent.push(JSON.parse(payload)); }
	}
	const makeFakeDialog = () => {
		const listeners = new Map();
		return {
			dataset: {},
			returnValue: "",
			addEventListener(type, fn) { listeners.set(type, fn); },
			showModal() {},
			querySelector() { return null; },
			close(val = "") {
				this.returnValue = val;
				listeners.get("close")?.();
			}
		};
	};
	const context = {
		console,
		URL,
		URLSearchParams,
		WebSocket: FakeWebSocket,
		setTimeout,
		clearTimeout,
		Promise,
		window: {
			location: { protocol: "https:", host: "example.test", pathname: "/home", search: "", hash: "" },
			alert() {},
			confirm(msg) { confirms.push(msg); return confirmAnswer; },
			addEventListener() {},
			self: null,
			top: null
		},
		document: {
			getElementById() { return null; },
			querySelector(sel) { return sel === "dialog" ? lastDialog : null; },
			querySelectorAll() { return []; },
			addEventListener() {},
			body: {
				querySelectorAll() { return []; },
				insertAdjacentHTML() { lastDialog = makeFakeDialog(); }
			}
		},
		sessionStorage: { getItem: () => "xCfm1", setItem() {}, removeItem() {} },
		MutationObserver: class { observe() {} }
	};
	context.window.self = context.window;
	context.window.top = context.window;
	runInNewContext(script, context);

	// Offline: falls back to window.confirm
	confirmAnswer = true;
	assert.equal(await context.stwConfirm("Offline confirm?", "warning"), true);
	assert.deepEqual(confirms, ["Offline confirm?"]);
	assert.equal(sent.length, 0);

	// Connected socket: dispatches PATCH to stwCommon Confirm widget and resolves true on close("ok")
	context.stwStartWebsocket();
	const okPromise = context.stwConfirm("Delete item?", "warning");
	assert.deepEqual(sent[0], {
		method: "PATCH",
		resource: "c4CfRm9Kp2Tx7Wn3Qv8BjY1",
		options: { placeholder: "" },
		search: "?severity=warning&message=Delete+item%3F"
	});
	await socket.onmessage({ data: JSON.stringify({ method: "PUT", id: "c4CfRm9Kp2Tx7Wn3Qv8BjY1", section: "message", body: "<article></article>" }) });
	assert.ok(lastDialog);
	lastDialog.close("ok");
	assert.equal(await okPromise, true);

	// Cancel / Escape resolves false
	const cancelPromise = context.stwConfirm("Discard changes?");
	await socket.onmessage({ data: JSON.stringify({ method: "PUT", id: "c4CfRm9Kp2Tx7Wn3Qv8BjY1", section: "message", body: "<article></article>" }) });
	lastDialog.close("");
	assert.equal(await cancelPromise, false);

	// DELETE response falls back to window.confirm
	confirmAnswer = false;
	const fallbackPromise = context.stwConfirm("Missing confirm widget");
	await socket.onmessage({ data: JSON.stringify({ method: "DELETE", id: "c4CfRm9Kp2Tx7Wn3Qv8BjY1" }) });
	assert.equal(await fallbackPromise, false);
	assert.deepEqual(confirms, ["Offline confirm?", "Missing confirm widget"]);

	// Server-side stwCommon Confirm widget renders for all standard roles, escapes HTML, and provides Cancel/OK buttons
	const portal = STWPortal.instance;
	await portal.readyWebbaselets();
	const widget = portal.find(new STWSession("cfm-lookup", {}, portal), "c4CfRm9Kp2Tx7Wn3Qv8BjY1");
	assert.ok(widget);
	for (const role of ["guest", "user", "administrator", "developer", "leaddeveloper", "seo", "root"]) {
		const session = new STWSession(`cfm-${role}`, {}, portal);
		session.roles = [role];
		assert.ok(widget.isVisible(session) & 1, `Confirm widget should be visible to ${role}`);
	}
	const renderSession = new STWSession("cfm-render", {}, portal);
	renderSession.roles = ["leaddeveloper"];
	const unsafe = 'Delete "DB" & <script>alert(1)</script>?';
	const req = new Request(`http://localhost/stwc/widgets/confirm?severity=warning&message=${encodeURIComponent(unsafe)}`);
	renderSession.setPlaceholders(req);
	const res = await widget.serve(req, renderSession);
	assert.equal(res.status, 200);
	const { body: html } = await res.json();
	assert.match(html, /fa-triangle-exclamation/);
	assert.match(html, /Delete "DB" &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;\?/);
	assert.match(html, /onclick="this\.closest\(`dialog`\)\.close\(\)"[^>]*>Cancel<\/button>/);
	assert.match(html, /onclick="this\.closest\(`dialog`\)\.close\(`ok`\)"[^>]*>OK<\/button>/);
});

test("Studio centralizes content initialization via stw:content and unnamed inline scripts are removed from head", async () => {
	// 1. Verify zero j(...) calls remain in stwStudio.wbol and multi-row role layouts emit zero <script> tags.
	const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
	const studioDef = WBOL(studioXml);
	const allContents = [];
	const collect = (node) => {
		if (node.subtype) allContents.push(node);
		for (const child of node.children || []) collect(child);
	};
	collect(studioDef);
	for (const content of allContents) {
		if (["Text", "Resource", "Shortcut"].includes(content.subtype)) continue;
		for (const [lang, layout] of Object.entries(content.layout || {})) {
			assert.doesNotMatch(layout, /(?:^|[^A-Za-z0-9_])j\s*\(/, `${content.uuid} (${lang}) should not emit inline j() scripts`);
		}
	}

	const session = { sessionId: "studio-scripts-test", placeholders: new Map([["@@stwlanguage", "en"], ["@stwoptioneditor", "opt-1"], ["@uuid", "p0pW96J9Jr3ZXfO7Adwq3zZ"]]), baseurl: "", tz: "UTC" };
	const roles = Array.from({ length: 10 }, (_, idx) => ({ displayRole: `role${idx}`, role: `role${idx}` }));
	const findContent = (id) => allContents.find(item => item.uuid === id);

	const visList = new STWList(findContent("c3yHmo0bcieKXdrs7oi5WU1"));
	const visListHtml = await visList.render(null, session, { fields: ["displayRole", "role"], rows: roles });
	assert.equal((visListHtml.match(/<li\b/g) || []).length, 10);
	assert.doesNotMatch(visListHtml, /<script\b/i);

	const visTable = new STWTable(findContent("c7kASxh0FT5MOR18eP6R0V2"));
	const visTableHtml = await visTable.render(null, session, { fields: ["displayRole", "role"], rows: roles });
	assert.doesNotMatch(visTableHtml, /_stwStudioVisibilityInit/);

	const optVisTable = new STWTable(findContent("c4mcxQRh8MZKR4i5Sl6mUOP"));
	const optVisTableHtml = await optVisTable.render(null, session, { fields: ["displayRole", "role"], rows: roles });
	assert.doesNotMatch(optVisTableHtml, /_stwStudioOptionVisibilityInit/);

	// 2. Verify _stwLoadContentResources removes unnamed inline scripts from document.head after execution while keeping named scripts once.
	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const headChildren = [];
	const order = [];
	let currentScripts = [];
	const makeInlineScript = (text, name = null, onload = null) => ({
		src: "",
		textContent: text,
		attributes: name ? [{ name: "name", value: name }] : [],
		isConnected: true,
		onload,
		getAttribute: attr => attr === "name" ? name : null,
		remove() { this.isConnected = false; }
	});
	const dispatched = [];
	const clientCtx = {
		window: { addEventListener() {} },
		document: {
			addEventListener() {},
			dispatchEvent(event) { dispatched.push(event.type); order.push(`event:${event.type}`); },
			body: {
				querySelectorAll: selector => selector === "script" ? currentScripts : []
			},
			head: {
				appendChild(node) {
					headChildren.push(node);
					runInNewContext(node.textContent, clientCtx);
				}
			},
			createElement() {
				const el = {
					attrs: new Map(),
					setAttribute(k, v) { this.attrs.set(k, v); },
					remove() {
						const idx = headChildren.indexOf(el);
						if (idx >= 0) headChildren.splice(idx, 1);
					}
				};
				return el;
			}
		},
		URL, Event, CustomEvent,
		sessionStorage: { getItem: () => "x1" },
		order
	};
	runInNewContext(clientSource, clientCtx);
	clientCtx.setup = () => order.push("setup");
	currentScripts = [
		makeInlineScript("order.push('named-def');", "TestWidget", () => order.push("named-onload")),
		makeInlineScript("order.push('unnamed-1');"),
		makeInlineScript("order.push('unnamed-2');")
	];
	await clientCtx._stwSetupContent();
	assert.deepEqual(order, ["setup", "named-def", "named-onload", "unnamed-1", "unnamed-2", "event:stw:content"]);
	assert.equal(headChildren.length, 1, "Only named inline scripts should persist in document.head");
	assert.equal(headChildren[0].attrs.get("name"), "TestWidget");
	assert.deepEqual(dispatched, ["stw:content"]);

	// 3. Verify _stwStudioLoadMessages reuses preloaded window.stwMessages without a duplicate fetch.
	const scriptSource = findContent("c5CcLFtRJ1UU9Ck4IMO7HDa").layout.en;
	const helperStart = scriptSource.indexOf("let stwStudioMessages = Object.create(null);");
	const helperEnd = scriptSource.indexOf("class STWStudioAccessDenied");
	let fetchCount = 0;
	const msgCtx = {
		Object, String, Array,
		window: { stwMessages: { "splitter.leftWidth": "Resize left panel", "test.key": "Loaded" } },
		_stwStudioFetch: async () => { fetchCount++; return {}; }
	};
	runInNewContext(scriptSource.slice(helperStart, helperEnd), msgCtx);
	await msgCtx._stwStudioLoadMessages();
	assert.equal(fetchCount, 0);
	assert.equal(msgCtx._stwStudioMsg("test.key"), "Loaded");

	// 4. Verify _stwStudioContentReady wires Studio views once and skips already-ready nodes.
	const readyStart = scriptSource.indexOf("function _stwStudioContentReady()");
	const readyEnd = scriptSource.indexOf('document.addEventListener("stw:content"');
	assert.ok(readyStart > 0 && readyEnd > readyStart);
	const visStart = scriptSource.indexOf("function _stwStudioVisibilityRolesInit()");
	const visEnd = scriptSource.indexOf("function _stwStudioPreviewRolesChanged");
	const calls = [];
	const roleBoxes = [
		{ dataset: { stwPreviewRole: "developer" }, checked: false },
		{ dataset: { stwPreviewRole: "seo" }, checked: false }
	];
	const previewFrame = { dataset: {} };
	const optVisBoxes = [
		{ dataset: { optionEditor: "tok-opt" } },
		{ dataset: { optionEditor: "tok-opt" } }
	];
	const qbHost = { dataset: { qbPlaceholders: "tok-qb" } };
	const byId = new Map([
		["c0noSBwtDMLHBsBzHQTRC5W", {}],
		["c75TeuM2mX8shrmHxLIQpXW", {}],
		["stwStudioPreview", previewFrame]
	]);
	const readyCtx = {
		Set,
		stwStudioVisibilityRoles: new Set(["developer"]),
		_isStudioPage: () => true,
		document: {
			getElementById: id => byId.get(id) || null,
			querySelector: () => null,
			querySelectorAll: selector => {
				if (selector === "input[data-stw-preview-role]") return roleBoxes;
				if (selector === "input[data-stw-option-role][data-option-editor]:not([data-stw-option-role-ready])") {
					return optVisBoxes.filter(b => !b.dataset.stwOptionRoleReady);
				}
				if (selector === "[data-qb-placeholders]") return [qbHost];
				return [];
			}
		},
		_stwStudioPrepareActivities: arg => calls.push(`activities:${arg}`),
		_stwStudioInitializePreview: () => calls.push("preview"),
		_stwStudioFileEditor: () => {},
		_stwStudioAssistantInit: () => {},
		_stwStudioPrepareTreeMenu: () => calls.push("treeMenu"),
		_stwStudioPrepareOptionMenu: () => calls.push("optionMenu"),
		_stwStudioPrepareConnectorMenu: () => calls.push("connectorMenu"),
		_stwStudioPrepareEditors: () => {},
		_stwStudioOptionsInit: () => {},
		_stwStudioVisibilityInit: () => {},
		_stwStudioElementPickerInit: () => {},
		_stwStudioOptionEditorInit: () => {},
		_stwStudioOptionVisibilityInit: token => {
			calls.push(`optVis:${token}`);
			optVisBoxes.forEach(b => { b.dataset.stwOptionRoleReady = "true"; });
		},
		_stwStudioQueryBuilderInit: () => {},
		_stwStudioQBPlaceholdersReady: token => calls.push(`qbPh:${token}`)
	};
	runInNewContext(scriptSource.slice(visStart, visEnd) + "\n" + scriptSource.slice(readyStart, readyEnd), readyCtx);
	readyCtx._stwStudioContentReady();
	assert.deepEqual(calls, ["activities:true", "preview", "optVis:tok-opt", "qbPh:tok-qb"]);
	assert.equal(roleBoxes[0].checked, true);
	assert.equal(roleBoxes[1].checked, false);
	// Second run does not re-init preview, option visibility, or placeholders.
	calls.length = 0;
	readyCtx._stwStudioContentReady();
	assert.deepEqual(calls, ["activities:true"]);
});

test("WBOL tree/visibility/size projections, elementMatchesBaseline, and Studio tree refresh deduplication", async () => {
	const { elementMatchesBaseline, serializeSTWElement, snapshotSTWElement } = await import("../stwElements/stwElement.js");
	const { getWBOLElementFragmentSize } = await import("../stwComponents/stwWBOLExport.js");
	const xml = `<?xml version="1.0" encoding="utf-8"?>
<webbase xmlns="https://spintheweb.org/schemas/wbol.xsd" uuid="w-perf-test" langs="en" mainpage="p-perf-test">
	<name><text xml:lang="en">Perf Portal</text></name>
	<children>
		<area uuid="a-perf-test" origin="w-perf-test">
			<name><text xml:lang="en" slug="area">Area</text></name>
			<visibility><role id="developer" visibility="true"/></visibility>
			<children>
				<page uuid="p-perf-test" origin="w-perf-test">
					<name><text xml:lang="en" slug="page">Page</text></name>
					<children>
						<content uuid="c-perf-test" origin="w-perf-test" type="text" section="main" sequence="1">
							<name><text xml:lang="en" slug="item">Item</text></name>
							<layout><text xml:lang="en">Hello large layout body</text></layout>
							<metadata><text xml:lang="en">{"purpose":"test"}</text></metadata>
						</content>
					</children>
				</page>
			</children>
		</area>
	</children>
</webbase>`;
	const portal = new STWPortal(WBOL(xml));
	const area = STWIndex.get("a-perf-test");
	const page = STWIndex.get("p-perf-test");
	const content = STWIndex.get("c-perf-test");
	try {
		// 1. Shallow serializeSTWElement omits children; elementMatchesBaseline matches exact snapshot semantics.
		const shallowPortal = serializeSTWElement(portal, false, false);
		assert.equal("children" in shallowPortal, false);
		const snap = snapshotSTWElement(content);
		assert.equal(elementMatchesBaseline(content, snap), true);
		content.layout.set("en", "Changed layout");
		assert.equal(elementMatchesBaseline(content, snap), false);
		content.layout.set("en", "Hello large layout body");
		assert.equal(elementMatchesBaseline(content, snap), true);

		// 2. Single-element fragment size matches full getWBOLFragmentSizes byte-for-byte.
		const allSizes = getWBOLFragmentSizes(portal);
		for (const el of [portal, area, page, content]) {
			assert.equal(getWBOLElementFragmentSize(portal, el), allSizes.get(el.uuid));
		}

		// 3. Slim API views (?view=tree, ?view=visibility, ?view=size, ?size=false).
		const session = {
			roles: ["developer"],
			portal,
			placeholders: new Map([["@@stwlanguage", "en"], ["@@stwdefaultlanguage", "en"]])
		};
		const treeView = await (await handleWbolApi(new Request("http://localhost/wbol?view=tree"), session)).json();
		const treeContentNode = treeView.children[0].children[0].children[0];
		assert.equal(treeContentNode.uuid, "c-perf-test");
		assert.equal(treeContentNode.type, "Content");
		assert.equal(treeContentNode.subtype, "Text");
		assert.equal(treeContentNode.section, "main");
		assert.equal("layout" in treeContentNode, false);
		assert.equal("metadata" in treeContentNode, false);
		assert.equal("size" in treeContentNode, false);

		const visView = await (await handleWbolApi(new Request("http://localhost/wbol?view=visibility"), session)).json();
		assert.deepEqual(Object.keys(visView).sort(), ["children", "uuid", "visibility"]);
		assert.equal(visView.children[0].children[0].children[0].uuid, "c-perf-test");

		const sizeView = await (await handleWbolApi(new Request("http://localhost/wbol/c-perf-test?view=size"), session)).json();
		assert.deepEqual(sizeView, { uuid: "c-perf-test", size: allSizes.get("c-perf-test") });

		const noSizeItem = await (await handleWbolApi(new Request("http://localhost/wbol/c-perf-test?size=false"), session)).json();
		assert.equal("size" in noSizeItem, false);

		// 4. Studio visibility skip on default roles & refresh deduplication across broadcast/local ordering.
		const studioXml = await readFile("./webbaselets/stwStudio.wbol", "utf8");
		const sliceFn = (startMarker, endMarker) => {
			const start = studioXml.indexOf(startMarker);
			const end = studioXml.indexOf(endMarker, start);
			assert.ok(start > 0 && end > start, `Missing markers: ${startMarker} .. ${endMarker}`);
			return studioXml.slice(start, end);
		};
		const fetchedUrls = [];
		const mockTree = { isConnected: true, dataset: {}, querySelectorAll: () => [] };
		const visCtx = {
			document: { getElementById: id => id === "c4dbQEFRScZngYaMWKoW8em" ? mockTree : null },
			stwStudioVisibilityRoles: new Set(),
			stwStudioVisibilityTree: undefined,
			stwStudioVisibilityGeneration: 0,
			_stwStudioMsg: k => k,
			_stwStudioFetch: async url => { fetchedUrls.push(url); return { uuid: "w1", visibility: 1, children: [] }; },
			_stwStudioReportError: err => { throw err; },
			URLSearchParams
		};
		runInNewContext(sliceFn("function _stwStudioSectionBadgeInfo(section)", "function _stwRefreshStudioTree("), visCtx);
		await visCtx._stwStudioUpdateTreeVisibility();
		assert.deepEqual(fetchedUrls, [], "Default visibility roles should not trigger redundant GET /wbol");
		visCtx.stwStudioVisibilityRoles.add("user");
		visCtx.stwStudioVisibilityTree = undefined;
		await visCtx._stwStudioUpdateTreeVisibility();
		assert.deepEqual(fetchedUrls, ["/wbol?view=visibility&roles=user"]);
		assert.equal(mockTree.dataset.stwVisibilityOverridden, "true");
		visCtx.stwStudioVisibilityRoles.clear();
		visCtx.stwStudioVisibilityTree = undefined;
		await visCtx._stwStudioUpdateTreeVisibility();
		assert.deepEqual(fetchedUrls, ["/wbol?view=visibility&roles=user", "/wbol?view=visibility"]);
		assert.equal(mockTree.dataset.stwVisibilityOverridden, undefined);

		const sent = [];
		const refreshCtx = {
			window: { location: { search: "" } },
			document: { getElementById: id => id === "c4dbQEFRScZngYaMWKoW8em" ? { id } : null },
			stwStudioBlockStates: new Map(),
			stwStudioOptionPanels: new Set(),
			stwStudioTreeRefreshPending: false,
			_stwStudioConnected: () => true,
			_stwStudioSend: resource => sent.push(resource),
			_stwStudioMessage: () => {},
			_stwStudioMsg: k => k,
			_stwStudioAssistantRefresh: () => {}
		};
		runInNewContext(
			sliceFn("function _stwStudioTreeChanged()", "function _stwStudioMoveStatus(") + "\n" +
			sliceFn("function _stwRefreshStudioTree(", "function _stwStudioSelectTreeAnchor("),
			refreshCtx
		);
		// Broadcast first, then local call -> sends once.
		refreshCtx._stwStudioTreeChanged();
		refreshCtx._stwRefreshStudioTree();
		assert.deepEqual(sent, ["c4dbQEFRScZngYaMWKoW8em"]);
		// Local call first, then broadcast -> sends once more (total 2).
		refreshCtx._stwRefreshStudioTree();
		refreshCtx._stwStudioTreeChanged();
		assert.deepEqual(sent, ["c4dbQEFRScZngYaMWKoW8em", "c4dbQEFRScZngYaMWKoW8em"]);
	} finally {
		for (const id of ["c-perf-test", "p-perf-test", "a-perf-test", "w-perf-test"]) STWIndex.delete(id);
	}
});

test("stwClient parallelizes page resources, boots on DOMContentLoaded, scopes setup, and uses backoff reconnect", async () => {
	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");

	// 1. Parallel styles/templates/messages with deterministic outer-to-inner message merge + sequential scripts.
	const pending = new Map();
	const defer = (key) => new Promise(resolve => pending.set(key, resolve));
	const events = [];
	const win1 = { addEventListener() {}, location: { protocol: "http:", host: "localhost", pathname: "/home", href: "http://localhost/home" } };
	win1.self = win1.top = win1;
	const ctx1 = {
		window: win1,
		document: { addEventListener() {}, body: null },
		sessionStorage: { getItem: () => "x1" },
		fetch: async url => {
			events.push(`fetch:${url}`);
			const payload = await defer(url);
			return { ok: true, json: async () => payload, text: async () => payload };
		}
	};
	runInNewContext(clientSource, ctx1);
	ctx1._stwLoadStyle = async url => { events.push(`style:${url}`); await defer(url); };
	ctx1._stwLoadScript = async url => { events.push(`script:${url}`); };
	const loading = ctx1._stwLoadPageResources({
		styles: ["/s1.css"],
		templates: ["/t1.html"],
		messages: ["/m-portal.json", "/m-area.json"],
		scripts: ["/a.js", "/b.js"]
	});
	// All non-script assets are in flight concurrently before any resolves; scripts have not started yet.
	assert.deepEqual(events, ["style:/s1.css", "fetch:/t1.html", "fetch:/m-portal.json", "fetch:/m-area.json"]);
	// Resolve area messages BEFORE portal messages to confirm deterministic outer-to-inner merge order.
	pending.get("/m-area.json")({ shared: "area", areaOnly: "yes" });
	pending.get("/m-portal.json")({ shared: "portal", portalOnly: "yes" });
	pending.get("/t1.html")("<template id='x'></template>");
	pending.get("/s1.css")();
	await loading;
	assert.deepEqual(events.slice(-2), ["script:/a.js", "script:/b.js"]);
	assert.equal(ctx1.stwMsg("shared"), "area");
	assert.equal(ctx1.stwMsg("portalOnly"), "yes");
	assert.equal(ctx1.stwMsg("areaOnly"), "yes");

	// 2. DOMContentLoaded boots WebSocket early; subsequent load does not open a second socket; onclose backs off and settles confirms.
	const docListeners = new Map(), winListeners = new Map();
	const timers = [], alerts = [], confirms = [];
	let socketsCreated = 0, lastSocket = null;
	const win2 = {
		addEventListener: (k, fn) => winListeners.set(k, fn),
		alert: msg => alerts.push(msg),
		confirm: msg => { confirms.push(msg); return true; },
		location: { protocol: "http:", host: "localhost", pathname: "/home", href: "http://localhost/home", search: "" }
	};
	win2.self = win2.top = win2;
	class FakeWS {
		static OPEN = 1;
		static CONNECTING = 0;
		constructor() { this.readyState = 1; this.closed = false; socketsCreated++; lastSocket = this; }
		send() {}
		close() { this.closed = true; }
	}
	const ctx2 = {
		window: win2,
		document: { addEventListener: (k, fn) => docListeners.set(k, fn), location: win2.location, readyState: "loading" },
		WebSocket: FakeWS,
		sessionStorage: { getItem: () => "x1", removeItem() {} },
		URLSearchParams,
		setTimeout: (_fn, ms) => { timers.push(ms); return timers.length; },
		clearTimeout() {}
	};
	runInNewContext(clientSource, ctx2);
	docListeners.get("DOMContentLoaded")();
	winListeners.get("load")();
	assert.equal(socketsCreated, 1, "load after DOMContentLoaded must not open a duplicate socket");
	const confirmPromise = ctx2.stwConfirm("Proceed?");
	ctx2.stwMessage("Notice");
	lastSocket.onerror(new Error("boom"));
	assert.equal(lastSocket.closed, true);
	lastSocket.onclose();
	assert.equal(await confirmPromise, true);
	assert.deepEqual(confirms, ["Proceed?"]);
	assert.deepEqual(alerts, ["Notice"]);
	assert.deepEqual(timers, [500]);
	ctx2.stwStartWebsocket();
	lastSocket.onclose();
	assert.deepEqual(timers, [500, 1000]);

	// 3. _stwSetupContent(scope) queries only the passed scope rather than document.body.
	let bodyQueried = 0, scopeQueried = 0;
	const scope = {
		matches: () => false,
		querySelectorAll: () => { scopeQueried++; return []; }
	};
	const ctx3 = {
		window: { addEventListener() {}, matchMedia: () => ({ addEventListener() {} }), location: { protocol: "http:", host: "localhost", pathname: "/home" } },
		document: {
			addEventListener() {},
			documentElement: null,
			querySelectorAll: () => [],
			body: { querySelectorAll: () => { bodyQueried++; return []; } }
		},
		MutationObserver: class { observe() {} },
		requestAnimationFrame() {},
		sessionStorage: { getItem: () => "x1" },
		URL
	};
	ctx3.window.self = ctx3.window.top = ctx3.window;
	runInNewContext(clientSource, ctx3);
	await ctx3._stwSetupContent(scope);
	assert.equal(bodyQueried, 0, "_stwSetupContent(scope) must not scan document.body");
	assert.ok(scopeQueried > 0);
});
