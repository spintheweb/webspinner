import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../deployment/build-server.sh", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const start = source.indexOf("# Check prerequisites", source.indexOf("# Update package lists"));
const end = source.indexOf("# Auto-install nginx if missing", start);
assert.ok(start !== -1 && end !== -1);
const prerequisites = source.slice(start, end).replaceAll("/usr/local/bin/node", "/nonexistent-stw-test/node");

function runPrerequisites(env = {}) {
	const script = `
set -e
apt-get() {
  if [ "\${APT_FAILURE:-0}" = 1 ]; then return 42; fi
  LIBATOMIC_READY=1
}
node() {
  if [ "\${LIBATOMIC_READY:-0}" != 1 ] || [ "\${NODE_FAILURE:-0}" = 1 ]; then return 1; fi
  if [ "$1" = "-v" ]; then
    if [ "\${VERSION_FAILURE:-0}" = 1 ]; then return 1; fi
    echo v26.0.0
  fi
}
uname() { echo x86_64; }
curl() { :; }
tar() { :; }
rm() { :; }
${prerequisites}
echo PREREQUISITES_PASSED
`;
	return spawnSync("bash", ["-c", script], {
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
}

test("Linux installer installs libatomic before checking Node.js", { skip: process.platform === "win32" }, () => {
	const result = runPrerequisites();
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Using Node\.js v26\.0\.0 at node/);
	assert.match(result.stdout, /PREREQUISITES_PASSED/);
});

test("Linux installer stops when libatomic installation fails", { skip: process.platform === "win32" }, () => {
	const result = runPrerequisites({ APT_FAILURE: "1" });
	assert.equal(result.status, 42);
	assert.doesNotMatch(result.stdout, /PREREQUISITES_PASSED/);
});

test("Linux installer stops when the downloaded Node.js cannot run", { skip: process.platform === "win32" }, () => {
	const result = runPrerequisites({ NODE_FAILURE: "1" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Node\.js at node cannot run or is older than 22\.18/);
	assert.doesNotMatch(result.stdout, /PREREQUISITES_PASSED/);
});

test("Linux installer stops when the Node.js version cannot be read", { skip: process.platform === "win32" }, () => {
	const result = runPrerequisites({ VERSION_FAILURE: "1" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unable to determine Node\.js version at node/);
	assert.doesNotMatch(result.stdout, /PREREQUISITES_PASSED/);
});

test("Deployments align on .data and .sample with embedded initSql", async () => {
	const { DOMParser } = await import("@xmldom/xmldom");
	const { existsSync } = await import("node:fs");
	const root = new URL("../", import.meta.url);

	// Old redundant seed folders must be removed.
	assert.equal(existsSync(new URL("deployment/seed", root)), false);
	assert.equal(existsSync(new URL("deployment/docker", root)), false);

	// Starter .data and ACME .sample webbase.wbol parse cleanly.
	const parser = new DOMParser();
	const dataXml = readFileSync(new URL(".data/webbase.wbol", root), "utf8");
	const sampleXml = readFileSync(new URL(".sample/webbase.wbol", root), "utf8");
	assert.equal(parser.parseFromString(dataXml, "application/xml").getElementsByTagName("parsererror").length, 0);
	const sampleDoc = parser.parseFromString(sampleXml, "application/xml");
	assert.equal(sampleDoc.getElementsByTagName("parsererror").length, 0);

	// .sample/webbase.wbol metadata contains valid JSON with non-empty initSql.
	let metaEl = null;
	for (let i = 0; i < sampleDoc.documentElement.childNodes.length; i++) {
		const n = sampleDoc.documentElement.childNodes[i];
		if (n.nodeType === 1 && n.localName === "metadata") { metaEl = n; break; }
	}
	assert.ok(metaEl, ".sample/webbase.wbol must have root <metadata>");
	let textEl = null;
	for (let i = 0; i < metaEl.childNodes.length; i++) {
		const n = metaEl.childNodes[i];
		if (n.nodeType === 1 && n.localName === "text") { textEl = n; break; }
	}
	assert.ok(textEl, ".sample/webbase.wbol <metadata> must have <text>");
	const meta = JSON.parse(textEl.textContent || "{}");
	assert.equal(typeof meta.initSql, "string");
	assert.match(meta.initSql, /CREATE TABLE IF NOT EXISTS acme_products/);

	// Canonical connectors.json files must be empty arrays (no credentials).
	assert.deepEqual(JSON.parse(readFileSync(new URL(".data/connectors.json", root), "utf8")), []);
	assert.deepEqual(JSON.parse(readFileSync(new URL(".sample/connectors.json", root), "utf8")), []);

	// All 3 deployment definitions reference .data and .sample, not removed seed dirs.
	const dockerfile = readFileSync(new URL("deployment/Dockerfile", root), "utf8");
	const entrypoint = readFileSync(new URL("deployment/entrypoint.sh", root), "utf8");
	const winScript = readFileSync(new URL("deployment/build-windows.ps1", root), "utf8");
	for (const [name, text] of [["Dockerfile", dockerfile], ["entrypoint.sh", entrypoint], ["build-server.sh", source], ["build-windows.ps1", winScript]]) {
		assert.doesNotMatch(text, /deployment[\\/](seed|docker)(?!\.env)\b/, `${name} must not reference removed seed directories`);
		assert.match(text, /\.sample/, `${name} must reference .sample`);
	}
	assert.match(entrypoint, /EXIT_CODE.*42/);
	assert.match(winScript, /Install-PostgresServer/);
	assert.doesNotMatch(winScript, /Install-MssqlServer|Setup-MssqlDatabase/);
	assert.match(winScript, /webspinner-windows\.ps1/);
	assert.match(source, /webspinner-linux\.sh/);

	const releaseScript = readFileSync(new URL("tasks/release.js", root), "utf8");
	assert.match(releaseScript, /webspinner-linux\.sh/);
	assert.match(releaseScript, /webspinner-windows\.ps1/);
	assert.match(releaseScript, /ghcr\.io\/spintheweb\/webspinner/);
});

test("/wbol/server and /wbol/server/restart require root and invoke restart handler", async () => {
	const { handleWbolApi, registerRestartHandler } = await import("../stwComponents/stwWBOLApi.js");
	const { STWSession } = await import("../stwComponents/stwSession.js");
	const { STWPortal } = await import("../stwElements/stwPortal.js");

	const makeSess = (id, roles) => {
		const s = new STWSession(id, {}, STWPortal.instance);
		s.roles = roles;
		return s;
	};

	for (const roles of [["guest"], ["user"], ["administrator"], ["developer"], ["leaddeveloper"]]) {
		const getRes = await handleWbolApi(new Request("http://localhost/wbol/server"), makeSess(`srv-${roles[0]}`, roles));
		assert.equal(getRes.status, 403, `GET /wbol/server must deny ${roles.join(",")}`);
		const postRes = await handleWbolApi(new Request("http://localhost/wbol/server/restart", { method: "POST" }), makeSess(`rst-${roles[0]}`, roles));
		assert.equal(postRes.status, 403, `POST /wbol/server/restart must deny ${roles.join(",")}`);
	}

	const rootRes = await handleWbolApi(new Request("http://localhost/wbol/server"), makeSess("srv-root", ["root"]));
	assert.equal(rootRes.status, 200);
	const body = await rootRes.json();
	assert.equal(body.dataDir, "./.data");
	assert.equal(body.sampleDir, "./.sample");
	assert.ok(["data", "sample", "custom"].includes(body.active));

	registerRestartHandler(null);
	const unavailableRes = await handleWbolApi(new Request("http://localhost/wbol/server/restart", { method: "POST" }), makeSess("rst-root-unavail", ["root"]));
	assert.equal(unavailableRes.status, 503);

	let called = 0;
	registerRestartHandler(() => { called += 1; });
	const okRes = await handleWbolApi(new Request("http://localhost/wbol/server/restart", { method: "POST" }), makeSess("rst-root-ok", ["root"]));
	assert.equal(okRes.status, 202);
	assert.deepEqual(await okRes.json(), { restarting: true });
	await new Promise((r) => setTimeout(r, 250));
	assert.equal(called, 1);
	registerRestartHandler(null);
});
