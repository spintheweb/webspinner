import assert from "node:assert/strict";
import { test } from "node:test";
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWPage } from "../stwElements/stwPage.js";
import { STWIndex } from "../stwElements/stwIndex.js";

const sessionFor = (portal, extra = {}) => ({
	roles: ["root"],
	portal,
	placeholders: new Map([["@@stwlanguage", "en"]]),
	baseurl: "https://example.test/",
	...extra
});

function makePortal() {
	return new STWPortal({
		type: "Portal",
		uuid: "w-elements-test",
		name: { en: "Test" },
		mainpage: "p-home",
		children: [
			{
				type: "Area", uuid: "a-docs", name: { en: "Docs" }, visibility: { root: true }, mainpage: "p-home",
				children: [
					{ type: "Page", uuid: "p-home", name: { en: "Home" }, visibility: { root: true } },
					{ type: "Page", uuid: "p-a", name: { en: "A & B" }, visibility: { root: true } },
					{ type: "Page", uuid: "p-b", name: { en: "B" }, visibility: { root: true } },
					{ type: "Page", uuid: "p-c", name: { en: "C" }, visibility: { root: true } }
				]
			},
			{ type: "Area", uuid: "a-mirror", name: { en: "Mirror" }, visibility: { root: true }, ref: "a-docs" },
			{ type: "Page", uuid: "p-shortcut", name: { en: "Shortcut" }, visibility: { root: true }, ref: "p-b" }
		]
	});
}

test("portal.remove detaches every descendant and the element itself", () => {
	const portal = makePortal();
	const docs = STWIndex.get("a-docs");
	assert.equal(docs.children.length, 4);
	portal.remove("a-docs");
	for (const id of ["a-docs", "p-home", "p-a", "p-b", "p-c"]) assert.equal(STWIndex.has(id), false, id);
	assert.equal(portal.children.includes(docs), false);
	assert.equal(docs.children.length, 0);
	portal.remove(portal.uuid);
	assert.equal(STWIndex.has(portal.uuid), true, "the portal cannot remove itself");
});

test("unknown child element types are skipped with a warning", () => {
	const warnings = [];
	const original = console.warn;
	console.warn = (message) => warnings.push(message);
	try {
		const page = new STWPage({ type: "Page", uuid: "p-unknown", children: [{ type: "Nope", uuid: "x-nope" }] });
		assert.equal(page.children.length, 0);
	} finally {
		console.warn = original;
	}
	assert.ok(warnings.some((message) => /unknown element type 'Nope'/i.test(message)));
});

test("area and portal mainpage updates are validated, and areas can clear theirs", () => {
	const portal = makePortal();
	const session = sessionFor(portal);
	const docs = STWIndex.get("a-docs");
	assert.throws(() => docs.update(session, { mainpage: "missing" }), /not an existing page/);
	assert.throws(() => docs.update(session, { mainpage: "a-mirror" }), /not an existing page/);
	assert.equal(docs.mainpage, "p-home");
	docs.update(session, { mainpage: "p-a" });
	assert.equal(docs.mainpage, "p-a");
	docs.update(session, { mainpage: "" });
	assert.equal(docs.mainpage, "");
	portal.update(session, { mainpage: "" });
	assert.equal(portal.mainpage, "p-home", "an empty portal mainpage is ignored");
	assert.throws(() => portal.update(session, { mainpage: "missing" }), /not an existing page/);
});

test("area serve resolves its own or its shortcut target's main page", async () => {
	const portal = makePortal();
	const session = sessionFor(portal);
	const docs = STWIndex.get("a-docs");
	const mirror = STWIndex.get("a-mirror");
	const served = [];
	for (const page of ["p-home", "p-a"]) STWIndex.get(page).serve = async (_req, _session, resolved) => (served.push([page, resolved]), "ok");
	assert.equal(await docs.serve(null, session), "ok");
	assert.equal(await mirror.serve(null, session), "ok");
	assert.deepEqual(served.map(([page]) => page), ["p-home", "p-home"]);
	mirror.mainpage = "p-a";
	await mirror.serve(null, session);
	assert.equal(served.at(-1)[0], "p-a");
	docs.mainpage = "";
	mirror.mainpage = "";
	const response = await docs.serve(null, session);
	assert.equal(response.status, 404);
	assert.ok(mirror instanceof STWArea);
});

test("sitemap lists absolute URLs with ISO dates and follows shortcuts", async () => {
	const portal = makePortal();
	const session = sessionFor(portal);
	const response = await portal.sitemap(session);
	const xml = await response.text();
	assert.match(response.headers.get("content-type"), /xml/);
	assert.match(xml, /<loc>https:\/\/example\.test\/docs\/home<\/loc>/);
	assert.match(xml, /<loc>https:\/\/example\.test\/docs\/ab<\/loc>/);
	assert.match(xml, /<loc>https:\/\/example\.test\/mirror\/home<\/loc>/, "shortcut areas are mounted");
	assert.match(xml, /<loc>https:\/\/example\.test\/shortcut<\/loc>/, "shortcut pages are listed");
	assert.match(xml, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
	assert.doesNotMatch(xml, /<lastmod>\d{10,}<\/lastmod>/);
});

test("resolve returns shortcut resolutions for uuids, root and overridden find", () => {
	const portal = makePortal();
	const session = sessionFor(portal);
	const byId = portal.resolve(session, "p-shortcut");
	assert.equal(byId, null, "short test uuids do not match the uuid pattern");
	const root = portal.resolve(session, "/");
	assert.equal(root.target.uuid, "p-home");
	const mounted = portal.resolve(session, "/mirror/home");
	assert.equal(mounted.target.uuid, "p-home");
	assert.equal(mounted.node.uuid, "p-home");
	portal.find = () => STWIndex.get("p-shortcut");
	try {
		assert.equal(portal.resolve(session, "/anything").target.uuid, "p-b");
		portal.find = () => undefined;
		assert.equal(portal.resolve(session, "/anything"), null);
	} finally {
		delete portal.find;
	}
});

test("elements without uuid or type get an id from their class name", () => {
	const page = new STWPage({ name: { en: "Fresh" } });
	assert.equal(page.type, "Page");
	assert.match(page.uuid, /^p/);
});

test("update is atomic: an invalid metadata payload leaves every field untouched", () => {
	const portal = makePortal();
	const session = sessionFor(portal);
	const page = STWIndex.get("p-a");
	const before = { name: page.name.get("en"), slug: page.slug.get("en"), visibility: [...page.visibility], modified: page.modified };
	assert.throws(() => page.update(session, { name: "Changed", slug: "changed", visibility: { guest: true }, metadata: "not json" }), /metadata must be a JSON object/);
	assert.equal(page.name.get("en"), before.name);
	assert.equal(page.slug.get("en"), before.slug);
	assert.deepEqual([...page.visibility], before.visibility);
	assert.equal(page.modified, before.modified);
});

test("visibility updates replace the map and ignore null roles", () => {
	const portal = makePortal();
	const session = sessionFor(portal);
	const page = STWIndex.get("p-a");
	page.update(session, { visibility: { guest: true, user: null, admin: false } });
	assert.deepEqual(Object.fromEntries(page.visibility), { guest: true, admin: false });
});

test("isContent distinguishes content elements and survives snapshots", async () => {
	const { STWForm } = await import("../stwContents/stwForm.js");
	const { snapshotSTWElement, serializeSTWElement } = await import("../stwElements/stwElement.js");
	const form = new STWForm({ uuid: "c-iscontent", subtype: "Form", layout: { en: "t('x')" } });
	assert.equal(form.isContent, true);
	assert.equal(new STWPage({ uuid: "p-ic" }).isContent, false);
	assert.equal(snapshotSTWElement(form).type, "Content");
	assert.equal(serializeSTWElement(form).subtype, "Form");
	assert.equal(form.localize({ placeholders: new Map([["@@stwlanguage", "en"]]) }, "metadata"), "");
});

test("dialog icon labels come from localized STW Commons text and never from JS", async () => {
	const { STWForm } = await import("../stwContents/stwForm.js");
	const { STWText } = await import("../stwContents/stwText.js");
	const { DIALOG_LABELS_UUID } = await import("../stwComponents/stwDialogLabels.js");
	const previous = STWIndex.get(DIALOG_LABELS_UUID);
	try {
		STWIndex.delete(DIALOG_LABELS_UUID);
		const form = new STWForm({
			uuid: "c-dlg-i18n",
			subtype: "Form",
			section: "modal",
			layout: { en: "\\s('caption=\"Details\" expandable')t('Body')" }
		});
		form.isVisible = () => 1;
		form.pathname = () => "/dlg";
		const enSess = { placeholders: new Map([["@@stwlanguage", "en"]]), roles: ["guest"], isVisible: () => 1 };
		const noLabelsBody = (await (await form.serve(null, enSess)).json()).body;
		assert.doesNotMatch(noLabelsBody, /Expand dialog|Close dialog|data-stw-label-expand/);

		STWIndex.set(DIALOG_LABELS_UUID, new STWText({
			uuid: DIALOG_LABELS_UUID,
			subtype: "Text",
			layout: {
				en: '{"expand":"Expand dialog","restore":"Restore dialog","close":"Close dialog"}',
				it: '{"expand":"Espandi finestra","restore":"Ripristina finestra","close":"Chiudi finestra"}'
			}
		}));
		const itSess = { placeholders: new Map([["@@stwlanguage", "it"]]), roles: ["guest"], isVisible: () => 1 };
		const itBody = (await (await form.serve(null, itSess)).json()).body;
		assert.match(itBody, /title="Espandi finestra" aria-label="Espandi finestra" data-stw-label-expand="Espandi finestra" data-stw-label-restore="Ripristina finestra"/);
		assert.match(itBody, /title="Chiudi finestra" aria-label="Chiudi finestra"/);
	} finally {
		if (previous) STWIndex.set(DIALOG_LABELS_UUID, previous);
		else STWIndex.delete(DIALOG_LABELS_UUID);
	}
});

test("STWPage.resources collects conventional bundle resources outer-to-inner with RBV and inheritContents", async () => {
	const { STWResource } = await import("../stwContents/stwResource.js");
	const { STWText } = await import("../stwContents/stwText.js");
	const portal = new STWPortal({
		type: "Portal",
		uuid: "w-bundle-test",
		name: { en: "Bundle" },
		mainpage: "p-bundle-page",
		children: [
			{ type: "Content", subtype: "Resource", uuid: "c-p-style", name: { en: "Portal style" }, slug: { en: "style.css" }, visibility: { guest: true }, layout: { en: "body{}" } },
			{ type: "Content", subtype: "Resource", uuid: "c-p-msg", name: { en: "Portal messages" }, slug: { en: "messages.json" }, visibility: { guest: true }, layout: { en: '{"a":"portal","b":"portal"}' } },
			{ type: "Content", subtype: "Resource", uuid: "c-p-tpl-sec", section: "main", name: { en: "Sectioned" }, slug: { en: "templates.html" }, visibility: { guest: true }, layout: { en: "<template></template>" } },
			{ type: "Content", subtype: "Text", uuid: "c-p-text-msg", name: { en: "Dynamic text" }, slug: { en: "messages.json" }, visibility: { guest: true }, layout: { en: '{"ignored":"text"}' } },
			{
				type: "Area", uuid: "a-bundle-area", name: { en: "App" }, slug: { en: "app" }, visibility: { guest: true },
				children: [
					{ type: "Content", subtype: "Resource", uuid: "c-a-style", name: { en: "Area style" }, slug: { en: "style.css" }, visibility: { guest: true }, layout: { en: ".app{}" } },
					{ type: "Content", subtype: "Resource", uuid: "c-a-tpl", name: { en: "Area templates" }, slug: { en: "templates.html" }, visibility: { guest: true }, layout: { en: '<template id="t1"><span>ok</span></template>' } },
					{ type: "Content", subtype: "Resource", uuid: "c-a-msg", name: { en: "Area messages" }, slug: { en: "messages.json" }, visibility: { guest: true }, layout: { en: '{"b":"area"}' } },
					{ type: "Content", subtype: "Resource", uuid: "c-a-js", name: { en: "Area script" }, slug: { en: "script.js" }, visibility: { guest: true }, layout: { en: "// area" } },
					{ type: "Content", subtype: "Resource", uuid: "c-a-js-admin", name: { en: "Admin script" }, slug: { en: "script.js" }, visibility: { guest: false, admin: true }, layout: { en: "// admin" } },
					{
						type: "Page", uuid: "p-bundle-page", name: { en: "Home" }, slug: { en: "home" }, visibility: { guest: true },
						children: [
							{ type: "Content", subtype: "Resource", uuid: "c-pg-js", name: { en: "Page script" }, slug: { en: "script.js" }, visibility: { guest: true }, layout: { en: "// page" } }
						]
					}
				]
			}
		]
	});
	const guestSess = sessionFor(portal, { roles: ["guest"] });
	const page = STWIndex.get("p-bundle-page");
	const res = page.resources(guestSess);
	assert.deepEqual(res, {
		styles: ["/style.css", "/app/style.css"],
		templates: ["/app/templates.html"],
		messages: ["/messages.json", "/app/messages.json"],
		scripts: ["/app/script.js", "/app/home/script.js"]
	});

	assert.ok(STWIndex.get("c-a-tpl") instanceof STWResource);
	assert.equal(STWIndex.get("c-a-tpl").resolveMime(guestSess).contentType, "text/html; charset=utf-8");
	assert.ok(STWIndex.get("c-p-text-msg") instanceof STWText);

	// inheritContents=false stops climbing above the area.
	STWIndex.get("a-bundle-area").inheritContents = false;
	const isolated = page.resources(guestSess);
	assert.deepEqual(isolated.styles, ["/app/style.css"]);
	assert.deepEqual(isolated.messages, ["/app/messages.json"]);
});

test("client _stwLoadPageResources loads styles, templates, messages, scripts in deterministic order", async () => {
	const { readFile } = await import("node:fs/promises");
	const { runInNewContext } = await import("node:vm");
	const clientSource = await readFile("./stwScripts/stwClient.js", "utf8");
	const order = [];
	const win = { addEventListener() {}, location: { protocol: "http:", host: "localhost", pathname: "/app/home" } };
	win.self = win.top = win;
	const ctx = {
		window: win,
		document: { addEventListener() {}, body: null },
		sessionStorage: { getItem: () => "x1" },
		fetch: async (url) => {
			order.push(`fetch:${url}`);
			if (url.endsWith("messages.json")) {
				return { ok: true, json: async () => (url === "/messages.json" ? { a: "portal", b: "portal {name}" } : { b: "area {name}" }) };
			}
			return { ok: true, text: async () => "<template id='t1'></template>" };
		}
	};
	runInNewContext(clientSource, ctx);
	ctx._stwLoadStyle = async (url) => { order.push(`style:${url}`); };
	ctx._stwLoadScript = async (url) => { order.push(`script:${url}`); };
	await ctx._stwLoadPageResources({
		styles: ["/style.css", "/app/style.css"],
		templates: ["/app/templates.html"],
		messages: ["/messages.json", "/app/messages.json"],
		scripts: ["/app/script.js"]
	});
	assert.deepEqual(order, [
		"style:/style.css",
		"style:/app/style.css",
		"fetch:/app/templates.html",
		"fetch:/messages.json",
		"fetch:/app/messages.json",
		"script:/app/script.js"
	]);
	assert.equal(ctx.stwMsg("a"), "portal");
	assert.equal(ctx.stwMsg("b", { name: "STW" }), "area STW");
	assert.equal(ctx.stwMsg("missing"), "");
});
