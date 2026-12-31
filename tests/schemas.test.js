import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser } from "@xmldom/xmldom";
import { STWLayout } from "../stwComponents/stwWBLL.js";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const publicSchemasDir = resolve(rootDir, "public/schemas");
const upstreamSchemasDir = resolve(rootDir, "../schemas");

const SCHEMA_FILES = [
	"wbol.xsd",
	"wbpl.ebnf",
	"wbll.ebnf",
	"wbpl-builtins.json",
	"wbll-catalog.json",
	"connectors.schema.json"
];

const NON_WBLL_CONTENT_TYPES = new Set([
	"text", "resource", "api", "shortcut", "error", "serverside", "languages", "breadcrumbs"
]);

function extractWbllLayouts(xml) {
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	const results = [];
	const walk = (node) => {
		if (node.nodeType === 1 && node.localName === "content") {
			const type = (node.getAttribute("type") || "text").toLowerCase();
			if (!NON_WBLL_CONTENT_TYPES.has(type)) {
				for (let child = node.firstChild; child; child = child.nextSibling) {
					if (child.nodeType === 1 && child.localName === "layout") {
						for (let text = child.firstChild; text; text = text.nextSibling) {
							if (text.nodeType === 1 && text.localName === "text") {
								const body = text.textContent || "";
								if (body.trim()) {
									results.push({ uuid: node.getAttribute("uuid"), type, body });
								}
							}
						}
					}
				}
			}
		}
		for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
	};
	walk(doc.documentElement);
	return results;
}

// Lightweight validator implementing the Draft 2020-12 subset used by connectors.schema.json.
function validateAgainstConnectorSchema(value, schema, defs = schema.$defs) {
	const errors = [];
	const resolveRef = (node) => {
		if (!node.$ref) return node;
		const key = node.$ref.replace(/^#\/\$defs\//, "");
		return defs[key];
	};
	const check = (val, rawNode, path) => {
		const node = resolveRef(rawNode);
		if (node.const !== undefined && val !== node.const) {
			errors.push(`${path}: expected ${JSON.stringify(node.const)}`);
		}
		if (node.enum && !node.enum.includes(val)) {
			errors.push(`${path}: must be one of ${node.enum.join(", ")}`);
		}
		if (node.type === "array") {
			if (!Array.isArray(val)) {
				errors.push(`${path}: expected array`);
				return;
			}
			if (node.items) {
				val.forEach((item, index) => check(item, node.items, `${path}[${index}]`));
			}
		} else if (node.type === "object") {
			if (!val || typeof val !== "object" || Array.isArray(val)) {
				errors.push(`${path}: expected object`);
				return;
			}
		} else if (node.type === "string") {
			if (typeof val !== "string") {
				errors.push(`${path}: expected string`);
				return;
			}
		}
		if (typeof val === "string") {
			if (node.minLength !== undefined && val.length < node.minLength) {
				errors.push(`${path}: length < ${node.minLength}`);
			}
			if (node.maxLength !== undefined && val.length > node.maxLength) {
				errors.push(`${path}: length > ${node.maxLength}`);
			}
			if (node.pattern && !new RegExp(node.pattern).test(val)) {
				errors.push(`${path}: does not match pattern ${node.pattern}`);
			}
		}
		if (val && typeof val === "object" && !Array.isArray(val)) {
			for (const req of node.required || []) {
				if (!(req in val)) errors.push(`${path}: missing required property "${req}"`);
			}
			if (node.additionalProperties === false && node.properties) {
				for (const key of Object.keys(val)) {
					if (!(key in node.properties)) errors.push(`${path}.${key}: additional property not allowed`);
				}
			}
			for (const [key, propSchema] of Object.entries(node.properties || {})) {
				if (key in val) check(val[key], propSchema, `${path}.${key}`);
			}
		}
		if (node.not) {
			const sub = validateAgainstConnectorSchema(val, { ...node.not, $defs: defs }, defs);
			if (sub.length === 0) errors.push(`${path}: matched forbidden "not" subschema`);
		}
		if (node.allOf) {
			for (const clause of node.allOf) check(val, clause, path);
		}
		if (node.anyOf) {
			const anyOk = node.anyOf.some((clause) => validateAgainstConnectorSchema(val, { ...clause, $defs: defs }, defs).length === 0);
			if (!anyOk) errors.push(`${path}: failed anyOf`);
		}
		if (node.if && node.then) {
			const condOk = validateAgainstConnectorSchema(val, { ...node.if, $defs: defs }, defs).length === 0;
			if (condOk) check(val, node.then, path);
		}
	};
	check(value, schema, "$");
	return errors;
}

test("ADR-0001 schemas are synchronized in public/schemas and structurally valid", async () => {
	for (const file of SCHEMA_FILES) {
		const publicPath = resolve(publicSchemasDir, file);
		assert.equal(existsSync(publicPath), true, `Missing synchronized schema artifact: ${file}`);
		const publicContent = await readFile(publicPath, "utf8");
		assert.ok(publicContent.trim().length > 0, `Empty schema artifact: ${file}`);
		const upstreamPath = resolve(upstreamSchemasDir, file);
		if (existsSync(upstreamPath)) {
			const upstreamContent = await readFile(upstreamPath, "utf8");
			assert.equal(publicContent, upstreamContent, `public/schemas/${file} is out of sync with ../schemas/${file}`);
		}
	}

	const wbplEbnf = await readFile(resolve(publicSchemasDir, "wbpl.ebnf"), "utf8");
	assert.match(wbplEbnf, /Version:\s*WBPL 1\.0/);
	for (const prod of ["Template", "EscapedAt", "QuotedValueList", "UnquotedValueList", "Placeholder", "BracketClause", "BraceClause"]) {
		assert.match(wbplEbnf, new RegExp(`^${prod}\\s*::=`, "m"), `Missing WBPL EBNF production ${prod}`);
	}

	const wbllEbnf = await readFile(resolve(publicSchemasDir, "wbll.ebnf"), "utf8");
	assert.match(wbllEbnf, /Version:\s*WBLL 1\.0/);
	for (const prod of ["Layout", "Token", "CursorShift", "FlowBreak", "ModifierRequired", "ModifierOptional", "ScriptToken", "SymbolOptional", "SymbolRequired", "ArgList"]) {
		assert.match(wbllEbnf, new RegExp(`^${prod}\\s*::=`, "m"), `Missing WBLL EBNF production ${prod}`);
	}
});

test("wbll-catalog.json and wbpl-builtins.json match runtime vocabulary and validate all real webbaselet WBLL layouts", async () => {
	const xsd = await readFile(resolve(publicSchemasDir, "wbol.xsd"), "utf8");
	const catalog = JSON.parse(await readFile(resolve(publicSchemasDir, "wbll-catalog.json"), "utf8"));
	const builtins = JSON.parse(await readFile(resolve(publicSchemasDir, "wbpl-builtins.json"), "utf8"));

	assert.equal(catalog.specification, "WBLL 1.0");
	assert.equal(builtins.specification, "WBPL 1.0");

	// Every ContentKindType enum in wbol.xsd must appear in wbll-catalog.json contentTypes.
	const kindMatch = xsd.match(/<xs:simpleType name="ContentKindType">([\s\S]*?)<\/xs:simpleType>/);
	assert.ok(kindMatch);
	const xsdKinds = [...kindMatch[1].matchAll(/<xs:enumeration value="([^"]+)"\s*\/>/g)].map((m) => m[1]);
	assert.deepEqual([...catalog.contentTypes].sort(), [...xsdKinds].sort());

	// Verify wbpl-builtins.json includes core runtime built-ins.
	const builtinNames = new Set(builtins.builtins.map((b) => b.name.toLowerCase()));
	for (const expected of [
		"@@stwlogin", "@@stwloginname", "@@stwloginid", "@@stwroles",
		"@@stwlanguage", "@@stwdefaultlanguage", "@@stwversion", "@@stwnow",
		"@@stwallow_ai", "@@stwoidc_enabled", "@@stwoidc_label",
		"@@query_string", "@@stwrows", "@@stwkeyvalue", "@stworderby",
		"@@stworigin", "@@stwuuid"
	]) {
		assert.ok(builtinNames.has(expected), `Missing built-in placeholder ${expected} in wbpl-builtins.json`);
	}

	const catalogSymbols = new Set(catalog.symbols.map((s) => s.token));
	const catalogModifiers = new Set(catalog.modifiers.map((m) => m.token));
	const catalogSettings = new Set(catalog.settings.map((s) => s.key));

	const tokenRe = /(\\r)|(\\[aAs])\('([^]*?)'\)|(\\[nt])(?:\('([^]*?)'\))?|(j)(?:\('((?:\\'|\\(?!')|[^\\])*?)'\))?|([aAcCefhilmoOpquwxyz])(?:\('([^]*?)'\))?|([bdDnrsStvk])\('([^]*?)'\)|\/\/.*$|\/\*[^]*?\*\/|(<+|>+)|(?<error>[\S])/gmu;

	const wbolPaths = [
		resolve(rootDir, "webbaselets/stwCommon.wbol"),
		resolve(rootDir, "webbaselets/stwStudio.wbol"),
		resolve(rootDir, ".sample/webbase.wbol"),
		resolve(rootDir, ".data/webbase.wbol")
	].filter((p) => existsSync(p));

	let checkedLayouts = 0;
	for (const wbolPath of wbolPaths) {
		const xml = await readFile(wbolPath, "utf8");
		const layouts = extractWbllLayouts(xml);
		for (const { uuid, type, body } of layouts) {
			checkedLayouts++;
			assert.doesNotThrow(() => new STWLayout(body), `STWLayout failed on ${wbolPath} ${uuid} (${type})`);
			for (const match of body.matchAll(tokenRe)) {
				assert.equal(match.groups?.error, undefined, `WBLL EBNF syntax mismatch in ${wbolPath} ${uuid}: ${match[0]}`);
				const mod = match[1] || match[2] || match[4];
				const sym = match[6] || match[8] || match[10];
				const shift = match[12];
				if (mod) assert.ok(catalogModifiers.has(mod), `Uncataloged modifier ${mod} in ${uuid}`);
				if (sym) assert.ok(catalogSymbols.has(sym), `Uncataloged symbol ${sym} in ${uuid}`);
				if (shift) assert.ok(catalogModifiers.has(shift[0]), `Uncataloged cursor shift ${shift} in ${uuid}`);
				if (match[2] === "\\s" && match[3]) {
					const stripped = match[3]
						.replace(/\{([^{}]*)\}/g, "$1")
						.replace(/\[([^\[\]]*)\]/g, "$1")
						.replace(/@{1,2}[A-Za-z0-9_$.]*[A-Za-z0-9_]/g, "1");
					for (const [, key] of stripped.matchAll(/(?:^|\s+)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
						assert.ok(catalogSettings.has(key), `Uncataloged \\s() setting "${key}" in ${wbolPath} ${uuid} (${type})`);
					}
				}
			}
		}
	}
	assert.ok(checkedLayouts > 20, `Expected to validate real webbaselet layouts, only found ${checkedLayouts}`);
});

test("connectors.schema.json validates positive and negative connector fixtures and workspace connectors.json files", async () => {
	const schema = JSON.parse(await readFile(resolve(publicSchemasDir, "connectors.schema.json"), "utf8"));
	assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
	assert.equal(schema.$id, "https://spintheweb.org/schemas/connectors.schema.json");

	const positiveFixtures = [
		{ id: "pg_main", name: "PostgreSQL", language: "sql", connection: "postgres://localhost/adventureworkslt;user=postgres", passwordEnv: "POSTGRES_PASSWORD" },
		{ id: "mssql_win", name: "SQL Server", language: "sql", connection: "mssql://localhost/AdventureWorks2025;windowsAuth=true;odbcDriver=ODBC Driver 18 for SQL Server" },
		{ id: "mysql_db", name: "MySQL", language: "sql", connection: "mysql://user@db.example.test:3306/app", password: "secret" },
		{ id: "mongo_db", name: "Mongo", language: "json", connection: "mongodb+srv://cluster.example.test/app;user=reader", passwordEnv: "MONGO_PASS" },
		{
			id: "erp_api",
			name: "ERP API",
			description: "REST API with OAuth2 client credentials",
			language: "jsonata",
			connection: "https://api.example.test/v1;contentType=application/json",
			etagField: "etag",
			oauth: {
				type: "client_credentials",
				tokenUrl: "https://auth.example.test/oauth/token",
				clientId: "portal-client",
				clientSecretEnv: "ERP_CLIENT_SECRET",
				clientAuthMethod: "client_secret_basic",
				scope: "orders.read",
				csrfTokenUrl: "https://api.example.test/csrf"
			}
		},
		{ id: "mail_in", name: "IMAP", language: "text", connection: "imaps://imap.example.test;user=bot@example.test", passwordEnv: "IMAP_PASS" },
		{ id: "mail_out", name: "SMTP", language: "text", connection: "smtps://smtp.example.test:465;user=bot@example.test;from=bot@example.test", passwordEnv: "SMTP_PASS" },
		{ id: "local_files", name: "Docs", language: "text", connection: "file:///var/data/docs;extensions=.md,.txt" },
		{ id: "node_exec", name: "Node", language: "javascript", connection: "node:///usr/bin/node" }
	];
	assert.deepEqual(validateAgainstConnectorSchema(positiveFixtures, schema), []);

	// Validate existing workspace connectors.json files if present.
	for (const rel of [".sample/connectors.json", ".data/connectors.json", ".data-local/connectors.json"]) {
		const path = resolve(rootDir, rel);
		if (!existsSync(path)) continue;
		const parsed = JSON.parse(await readFile(path, "utf8"));
		assert.deepEqual(validateAgainstConnectorSchema(parsed, schema), [], `${rel} failed connectors.schema.json validation`);
	}

	// Negative fixtures matching validateConnector rules.
	const negativeCases = [
		{ name: "reserved connector id", value: [{ id: "wbol", connection: "https://api.example.test" }] },
		{ name: "both password and passwordEnv", value: [{ id: "db1", connection: "postgres://localhost/db;user=u", password: "a", passwordEnv: "DB_PASS" }] },
		{ name: "lowercase passwordEnv", value: [{ id: "db1", connection: "postgres://localhost/db;user=u", passwordEnv: "db_pass" }] },
		{ name: "oauth on non-HTTP connector", value: [{ id: "db1", connection: "postgres://localhost/db;user=u", oauth: { type: "client_credentials", tokenUrl: "https://auth.example.test/t", clientId: "c", clientSecretEnv: "SEC" } }] },
		{ name: "etagField on non-HTTP connector", value: [{ id: "db1", connection: "postgres://localhost/db;user=u", etagField: "etag" }] },
		{ name: "both oauth scope and resource", value: [{ id: "api1", connection: "https://api.example.test", oauth: { type: "client_credentials", tokenUrl: "https://auth.example.test/t", clientId: "c", clientSecretEnv: "SEC", scope: "a", resource: "b" } }] },
		{ name: "unsupported field", value: [{ id: "api1", connection: "https://api.example.test", extraFlag: true }] },
		{ name: "unsupported scheme", value: [{ id: "bad1", connection: "ftp://files.example.test/dir" }] }
	];
	for (const { name, value } of negativeCases) {
		const errors = validateAgainstConnectorSchema(value, schema);
		assert.ok(errors.length > 0, `Expected negative fixture "${name}" to fail connectors.schema.json validation`);
	}
});


test("Studio WBLL and SQL Ace completers consume wbll-catalog.json, wbpl-builtins.json, and connector schemas", async () => {
	const studioXml = await readFile(resolve(rootDir, "webbaselets/stwStudio.wbol"), "utf8");
	const doc = new DOMParser().parseFromString(studioXml, "application/xml");
	let scriptSource = "";
	const findScript = (node) => {
		if (node.nodeType === 1 && node.localName === "content" && node.getAttribute("type") === "resource") {
			const nameText = node.getElementsByTagName("text")[0];
			if (nameText?.getAttribute("slug") === "script.js") {
				const layout = node.getElementsByTagName("layout")[0];
				scriptSource = layout?.getElementsByTagName("text")[0]?.textContent || "";
			}
		}
		for (let child = node.firstChild; child; child = child.nextSibling) findScript(child);
	};
	findScript(doc.documentElement);
	assert.ok(scriptSource.includes("/schemas/wbll-catalog.json"));
	assert.ok(scriptSource.includes("/schemas/wbpl-builtins.json"));
	assert.ok(scriptSource.includes("/wbol/query-builder/schema?connector="));
	assert.ok(scriptSource.includes("function _stwStudioBuildWBLLCompleter("));
	assert.ok(scriptSource.includes("function _stwStudioBuildSQLCompleter("));
	assert.doesNotMatch(scriptSource, /const stwStudioWBLLSymbols\s*=/);

	// Execute the extracted completion helpers in a minimal sandbox against real schema files.
	const { runInNewContext } = await import("node:vm");
	const wbllCatalog = JSON.parse(await readFile(resolve(publicSchemasDir, "wbll-catalog.json"), "utf8"));
	const wbplBuiltins = JSON.parse(await readFile(resolve(publicSchemasDir, "wbpl-builtins.json"), "utf8"));
	const mockSchemaTree = {
		id: "adventureworkslt",
		meta: "postgres · adventureworkslt",
		children: [
			{
				id: "adventureworkslt:Tables",
				children: [
					{
						kind: "table",
						insert: "SalesLT.Product",
						children: [
							{ kind: "column", insert: "ProductNumber", meta: "ProductNumber (character varying) — Double-click to insert" },
							{ kind: "column", insert: "ListPrice", meta: "ListPrice (numeric) — Double-click to insert" }
						]
					},
					{
						kind: "table",
						insert: "SalesLT.ProductCategory",
						children: [
							{ kind: "column", insert: "Name", meta: "Name (character varying) — Double-click to insert" }
						]
					}
				]
			}
		]
	};

	const helperStart = scriptSource.indexOf("let stwStudioSchemaCatalogsPromise;");
	const helperEnd = scriptSource.indexOf("function _stwStudioWBLLMode()");
	const completerStart = scriptSource.indexOf("function _stwStudioFormatWBLLSignature(");
	const completerEnd = scriptSource.indexOf("function _stwStudioEnableCompleter(");
	const snippet = `${scriptSource.slice(helperStart, helperEnd)}\n${scriptSource.slice(completerStart, completerEnd)}`;

	const ctx = {
		Map,
		Set,
		Promise,
		RegExp,
		Array,
		String,
		Math,
		encodeURIComponent,
		fetch: async (url) => ({
			ok: true,
			async json() {
				if (url === "/schemas/wbll-catalog.json") return wbllCatalog;
				if (url === "/schemas/wbpl-builtins.json") return wbplBuiltins;
				throw new Error(`Unexpected fetch ${url}`);
			}
		}),
		_stwStudioFetch: async (url) => {
			assert.equal(url, "/wbol/query-builder/schema?connector=adventureworkslt");
			return mockSchemaTree;
		}
	};
	runInNewContext(snippet, ctx);

	const runCompleter = (completer, text, state = "start", prefix = "") => new Promise((resolveDone) => {
		const lines = text.split("\n");
		const row = lines.length - 1;
		const column = lines[row].length;
		const session = {
			getLine: (r) => lines[r],
			getValue: () => text,
			getState: () => state,
			getTextRange: () => text,
			getMode: () => ({ getTokenizer: () => ({ getLineTokens: () => ({ state }) }) })
		};
		completer.getCompletions(null, session, { row, column }, prefix, (_err, items) => resolveDone(items));
	});

	// 1. WBLL completer: top-level symbols + modifiers with parameter signatures from wbll-catalog.json
	const wbllCompleter = ctx._stwStudioBuildWBLLCompleter(() => "table");
	const topSymbols = await runCompleter(wbllCompleter, "", "start", "");
	assert.ok(topSymbols.some((i) => i.value === "C" && i.caption === "C[('name;value;arity_or_connector;options_or_query...')]" && i.meta === "choice"));
	assert.ok(topSymbols.some((i) => i.value === "b" && i.caption === "b('url;action;connector_or_args...')" && i.meta === "action"));
	assert.ok(topSymbols.some((i) => i.value === "\\s" && i.caption === "\\s('key=\"value\" ...')" && i.meta === "modifier"));

	// 1b. WBLL completer: active parameter hint inside a symbol argument
	const argHint = await runCompleter(wbllCompleter, "e('#,##0.00;", "argument", "");
	assert.ok(argHint.some((i) => i.caption === "e('format;[name];value;arity_or_connector;options_or_query...')" && i.meta === "arg 2"));

	// 2. WBLL completer: \s(...) settings filtered by content type (table includes break/rows, excludes mime)
	const settingItems = await runCompleter(wbllCompleter, "\\s('", "argument", "");
	assert.ok(settingItems.some((i) => i.caption === "break"));
	assert.ok(settingItems.some((i) => i.caption === "rows"));
	assert.equal(settingItems.some((i) => i.caption === "mime"), false);

	// 3. WBLL completer: b(...) actions
	const actionItems = await runCompleter(wbllCompleter, "b('.;stw", "argument", "stw");
	assert.ok(actionItems.some((i) => i.value === "stwupdate"));
	assert.ok(actionItems.some((i) => i.value === "stwfilter"));

	// 4. WBLL completer: WBPL built-ins from wbpl-builtins.json
	const wbplItems = await runCompleter(wbllCompleter, "v(';;@@stw", "argument", "@@stw");
	assert.ok(wbplItems.some((i) => i.value === "@@stwlanguage"));
	assert.ok(wbplItems.some((i) => i.value === "@@stwkeyvalue"));

	// 5. SQL completer: alias-resolved dot completion with PostgreSQL quoting
	const sqlCompleter = ctx._stwStudioBuildSQLCompleter(() => "adventureworkslt");
	const aliasCols = await runCompleter(sqlCompleter, 'SELECT p. FROM "SalesLT"."Product" p'.slice(0, 9) + '\nFROM "SalesLT"."Product" p', "start", "");
	// Test cursor right after "p." in full query
	const sqlSessionItems = await new Promise((resolveDone) => {
		const full = 'SELECT p.\nFROM "SalesLT"."Product" p';
		const lines = full.split("\n");
		const session = {
			getLine: (r) => lines[r],
			getValue: () => full
		};
		sqlCompleter.getCompletions(null, session, { row: 0, column: 9 }, "", (_err, items) => resolveDone(items));
	});
	assert.ok(sqlSessionItems.some((i) => i.caption === "ProductNumber" && i.value === '"ProductNumber"'));
	assert.ok(sqlSessionItems.some((i) => i.caption === "ListPrice" && i.value === '"ListPrice"'));
	assert.equal(sqlSessionItems.some((i) => i.caption === "Name"), false);

	// 6. SQL completer: top-level tables + SQL keywords + WBPL built-ins
	const sqlTop = await runCompleter(sqlCompleter, "SELECT * FROM ", "start", "");
	assert.ok(sqlTop.some((i) => i.caption === "SalesLT.Product" && i.value === '"SalesLT"."Product"' && i.meta === "Table"));
	assert.ok(sqlTop.some((i) => i.value === "WHERE" && i.meta === "SQL"));

	const sqlWbpl = await runCompleter(sqlCompleter, "SELECT * FROM t WHERE u = '@@stw", "start", "@@stw");
	assert.ok(sqlWbpl.some((i) => i.value === "@@stwlogin"));
	assert.ok(aliasCols.length > 0);
});
