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
