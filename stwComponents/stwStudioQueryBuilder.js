/**
 * @fileoverview Authenticated Studio Query Builder API for connector schema
 * introspection and command preview execution.
 *
 * Runs in-process inside Webspinner under the authenticated developer session
 * so Studio does not rely on privileged `NODE_LAUNCHER` scripts to read
 * `.data/connectors.json` or open database/network connections.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwStudioQueryBuilder
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import jsonata from "jsonata";
import { BSON } from "mongodb";
import { STWConnectors, resolveApiUrl } from "./stwConnectors.js";
import { executeImapQuery } from "./stwMailConnector.js";
import { PlaceholderMap, WBPL } from "./stwWBPL.js";
import { secureResponse } from "./stwResponse.js";

const MAX_BODY_SIZE = 2 * 1024 * 1024;
const MAX_PREVIEW_ROWS = 100;

function jsonResponse(body, status = 200, headers = {}) {
	return secureResponse(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "private, no-store",
			...headers
		}
	});
}

function escapeHtml(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function escapeCellHtml(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function iconHtml(name) {
	return `<i class="fa-light fa-fw fa-${name}" aria-hidden="true"></i>`;
}

function treeNode(icon, label, opts = {}) {
	return {
		icon: iconHtml(icon),
		name: opts.rawLabel ? label : escapeHtml(label),
		id: opts.id || String(label),
		insert: escapeHtml(opts.insert || ""),
		kind: opts.kind || "",
		meta: escapeHtml(opts.meta || ""),
		role: opts.insert ? "button" : "",
		children: opts.children || []
	};
}

function columnIcon(type, isPk) {
	if (isPk) return "key";
	const normalized = String(type || "").toLowerCase();
	if (/int|dec|num|float|real|double|money|serial|bigint|smallint|tinyint|number/.test(normalized)) return "hashtag";
	if (/date|time|year/.test(normalized)) return "calendar";
	if (/bit|bool/.test(normalized)) return "toggle-on";
	if (/json|xml|object|array/.test(normalized)) return "code";
	if (/bin|blob|bytea|image/.test(normalized)) return "file-binary";
	if (/char|text|clob|string|uuid|uniqueidentifier/.test(normalized)) return "font";
	return "columns-3";
}

function columnNode(tableId, colName, dataType, nullable, isPk) {
	return treeNode(
		columnIcon(dataType, isPk),
		`${escapeHtml(colName)}${dataType ? ` <span class="stwStudioQBColType">${escapeHtml(dataType)}</span>` : ""}`,
		{
			rawLabel: true,
			id: `${tableId}.${colName}`,
			insert: colName,
			kind: "column",
			meta: `${colName}${dataType ? ` (${dataType})` : ""}${isPk ? " · Primary key" : ""}${nullable ? " · Nullable" : ""} — Double-click to insert`
		}
	);
}

function formatCell(value) {
	if (value === null || value === undefined) return '<span class="stwStudioQBNull">NULL</span>';
	if (value instanceof Date) return escapeCellHtml(value.toISOString());
	if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
		return `<span class="stwStudioQBNull">[Binary ${value.length} bytes]</span>`;
	}
	if (typeof value === "object") return escapeCellHtml(JSON.stringify(value));
	if (typeof value === "string") return value === "" ? "&nbsp;" : escapeCellHtml(value);
	return value;
}

function normalizeRows(rows, fields = [], affectedRows = 0) {
	const list = Array.isArray(rows) ? rows : (rows === undefined || rows === null ? [] : [rows]);
	if (!list.length) {
		const cols = fields.length ? ` (${fields.join(", ")})` : "";
		return [{ Status: escapeCellHtml(`0 rows returned${cols}`), AffectedRows: affectedRows ?? 0 }];
	}
	return list.slice(0, MAX_PREVIEW_ROWS).map((item) => {
		if (item === null || typeof item !== "object" || Array.isArray(item)) {
			return { value: formatCell(item) };
		}
		const keys = fields.length ? fields : Object.keys(item);
		const out = {};
		for (const key of keys) out[key] = formatCell(item[key]);
		return out;
	});
}

async function acquireDatabaseConnection(cfg) {
	try {
		await STWConnectors.initialize();
	} catch {}
	const existing = STWConnectors.connectors.get(cfg.id);
	if (existing && existing.type === cfg.type) {
		if (cfg.type === "mysql") {
			const live = await STWConnectors.getMySqlConnection(cfg.id);
			if (live) return { conn: live, owned: false };
		} else {
			return { conn: existing, owned: false };
		}
	}
	return { conn: await STWConnectors.connectDatabase(cfg), owned: true };
}

async function releaseDatabaseConnection(handle) {
	if (!handle?.owned || !handle.conn) return;
	try {
		if (handle.conn.type === "mysql" || handle.conn.type === "postgres") await handle.conn.client.end();
		else if (handle.conn.type === "mssql" || handle.conn.type === "mongodb") await handle.conn.client.close();
	} catch {}
}

/**
 * Builds the Studio Query Builder schema tree for a built-in or configured connector.
 *
 * @param {string} rawConnector Connector ID.
 * @returns {Promise<object>} Tree root descriptor compatible with `STWTree`.
 */
async function buildConnectorSchemaTree(rawConnector = "") {
	const id = String(rawConnector ?? "").trim();
	if (!id || id === "@connector") {
		return treeNode("plug", "No connector selected", {
			id: "none",
			meta: "Choose a connector in the Content editor",
			children: [treeNode("circle-info", "Select a connector in the Content editor to inspect its schema.", { id: "none:hint" })]
		});
	}
	if (id === "wbol") {
		const endpoints = ["/", "/content-types", "/connectors", "/connectors/names", "/roles", "/roles/visibility", "/users", "/session", "/search"];
		const fields = ["uuid", "name", "slug", "type", "subtype", "icon", "section", "sequence", "connector", "command", "params", "layout", "children", "visibility"];
		return treeNode("sitemap", "wbol", {
			id: "wbol",
			children: [
				treeNode("folder", "Endpoints", {
					id: "wbol:endpoints",
					children: endpoints.map((ep) => treeNode("link", ep, {
						id: `wbol:ep:${ep}`,
						insert: ep,
						kind: "endpoint",
						meta: `WBOL resource ${ep} — Double-click to insert`
					}))
				}),
				treeNode("folder", "Element fields", {
					id: "wbol:fields",
					children: fields.map((field) => treeNode("font", field, {
						id: `wbol:f:${field}`,
						insert: field,
						kind: "field",
						meta: `JSONata field ${field} — Double-click to insert`
					}))
				})
			]
		});
	}
	if (id === "json") {
		return treeNode("brackets-curly", "json", {
			id: "json",
			children: [
				treeNode("code", "Array template", {
					id: "json:template",
					insert: '[\n  { "id": 1, "name": "Example" }\n]',
					kind: "template",
					meta: "Double-click to insert sample JSON array"
				})
			]
		});
	}
	if (id === "node") {
		return treeNode("terminal", "node", {
			id: "node",
			children: [
				treeNode("code", "JSON stdout template", {
					id: "node:template",
					insert: 'console.log(JSON.stringify([{ id: 1, name: "Example" }]));',
					kind: "template",
					meta: "Double-click to insert Node JSON output template"
				})
			]
		});
	}
	if (id === "assistant") {
		return treeNode("sparkles", "assistant", {
			id: "assistant",
			children: ["/state", "/history", "/proposal"].map((ep) => treeNode("link", ep, {
				id: `assistant:${ep}`,
				insert: ep,
				kind: "endpoint",
				meta: "Double-click to insert"
			}))
		});
	}

	let handle;
	try {
		const configs = await STWConnectors.getConfigurations();
		const found = configs.find((cfg) => cfg.id === id);
		if (!found) {
			return treeNode("triangle-exclamation", id, {
				id: `missing:${id}`,
				children: [treeNode("circle-info", `Connector "${id}" is not configured.`, { id: `missing:${id}:msg` })]
			});
		}
		const cfg = STWConnectors.resolveConfiguration(found);
		if (cfg.type === "api") {
			const helpers = String(cfg.language || "").toLowerCase() === "xpath"
				? treeNode("folder", "XPath helpers", {
					id: `api:${cfg.id}:helpers`,
					children: [
						treeNode("code", "//item", { id: `api:${cfg.id}:xpath-item`, insert: "//item", meta: "Select item nodes — Double-click to insert" }),
						treeNode("code", "@attribute", { id: `api:${cfg.id}:xpath-attr`, insert: "@id", meta: "Select attribute — Double-click to insert" }),
						treeNode("code", "text()", { id: `api:${cfg.id}:xpath-text`, insert: "text()", meta: "Node text content — Double-click to insert" })
					]
				})
				: treeNode("folder", "JSONata helpers", {
					id: `api:${cfg.id}:helpers`,
					children: [
						treeNode("code", "$", { id: `api:${cfg.id}:root`, insert: "$", meta: "Root JSON response — Double-click to insert" }),
						treeNode("code", "$map($, function($v) { ... })", { id: `api:${cfg.id}:map`, insert: "$map($, function($v) { $v })", meta: "Map array — Double-click to insert" }),
						treeNode("code", "$filter($, function($v) { ... })", { id: `api:${cfg.id}:filter`, insert: "$filter($, function($v) { true })", meta: "Filter array — Double-click to insert" })
					]
				});
			return treeNode("globe", cfg.name || cfg.id, {
				id: `api:${cfg.id}`,
				children: [
					treeNode("link", cfg.host || "(no host)", { id: `api:${cfg.id}:host`, meta: "API endpoint URL" }),
					helpers
				]
			});
		}
		if (cfg.type === "imap") {
			return treeNode("envelope", cfg.name || cfg.id, {
				id: `imap:${cfg.id}`,
				children: [
					treeNode("folder", "Commands", {
						id: `imap:${cfg.id}:cmds`,
						children: [
							treeNode("code", "List messages", {
								id: `imap:${cfg.id}:list`,
								insert: '{\n  "action": "list",\n  "mailbox": "INBOX",\n  "limit": 25\n}',
								meta: "Double-click to insert list command"
							}),
							treeNode("code", "Read message", {
								id: `imap:${cfg.id}:read`,
								insert: '{\n  "action": "read",\n  "mailbox": "INBOX",\n  "uid": 1\n}',
								meta: "Double-click to insert read command"
							})
						]
					}),
					treeNode("folder", "Message fields", {
						id: `imap:${cfg.id}:fields`,
						children: ["uid", "subject", "from", "date", "text"].map((field) => treeNode("font", field, {
							id: `imap:${cfg.id}:f:${field}`,
							insert: field,
							meta: "Double-click to insert"
						}))
					})
				]
			});
		}
		if (cfg.type === "smtp") {
			return treeNode("paper-plane", cfg.name || cfg.id, {
				id: `smtp:${cfg.id}`,
				children: [
					treeNode("code", "send", { id: `smtp:${cfg.id}:send`, insert: "send", meta: "SMTP action command — Double-click to insert" })
				]
			});
		}
		if (cfg.type === "node") {
			return treeNode("terminal", cfg.name || cfg.id, {
				id: `node:${cfg.id}`,
				children: [treeNode("circle-info", cfg.host || "Node launcher", { id: `node:${cfg.id}:host` })]
			});
		}

		handle = await acquireDatabaseConnection(cfg);
		const conn = handle.conn;

		if (cfg.type === "mongodb") {
			const cols = (await conn.database.listCollections().toArray()).sort((a, b) => a.name.localeCompare(b.name));
			const collectionNodes = [];
			for (const col of cols.slice(0, 60)) {
				let sample = null;
				try {
					sample = await conn.database.collection(col.name).findOne({});
				} catch {}
				const fieldNodes = sample && typeof sample === "object"
					? Object.entries(sample).map(([key, value]) => {
						const type = value === null ? "null" : Array.isArray(value) ? "array" : value instanceof Date ? "date" : typeof value;
						return columnNode(`${cfg.id}:${col.name}`, key, type, false, key === "_id");
					})
					: [];
				collectionNodes.push(treeNode("table", col.name, {
					id: `${cfg.id}:col:${col.name}`,
					insert: JSON.stringify({ collection: col.name, filter: {}, limit: 25 }, null, 2),
					kind: "collection",
					meta: `Collection ${col.name} — Double-click to insert find template`,
					children: fieldNodes
				}));
			}
			return treeNode("database", cfg.name || cfg.id, {
				id: cfg.id,
				children: [treeNode("folder", "Collections", { id: `${cfg.id}:Collections`, children: collectionNodes })]
			});
		}

		const tables = [];
		const views = [];
		const columnsByObj = new Map();
		const pkSet = new Set();

		if (cfg.type === "mysql") {
			const [tblRows] = await conn.client.query(
				"SELECT TABLE_NAME AS name, TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME"
			);
			const [colRows] = await conn.client.query(
				"SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable, COLUMN_KEY AS ckey FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION"
			);
			for (const row of colRows || []) {
				if (row.ckey === "PRI") pkSet.add(`${row.tbl}.${row.col}`);
				const list = columnsByObj.get(row.tbl) || [];
				list.push(columnNode(`${cfg.id}:${row.tbl}`, row.col, row.dtype, row.nullable === "YES", row.ckey === "PRI"));
				columnsByObj.set(row.tbl, list);
			}
			for (const row of tblRows || []) {
				const isView = /VIEW/i.test(row.kind);
				const item = treeNode(isView ? "eye" : "table", row.name, {
					id: `${cfg.id}:${isView ? "v" : "t"}:${row.name}`,
					insert: row.name,
					kind: isView ? "view" : "table",
					meta: `${isView ? "View" : "Table"} ${row.name} — Double-click to insert`,
					children: columnsByObj.get(row.name) || []
				});
				(isView ? views : tables).push(item);
			}
		} else if (cfg.type === "postgres") {
			const tblRes = await conn.client.query(
				"SELECT table_schema AS schema, table_name AS name, table_type AS kind FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name"
			);
			try {
				const pkRes = await conn.client.query(
					"SELECT k.table_schema AS schema, k.table_name AS tbl, k.column_name AS col FROM information_schema.table_constraints c JOIN information_schema.key_column_usage k ON c.constraint_name = k.constraint_name AND c.table_schema = k.table_schema WHERE c.constraint_type = 'PRIMARY KEY'"
				);
				for (const row of pkRes.rows || []) pkSet.add(`${row.schema}.${row.tbl}.${row.col}`);
			} catch {}
			const colRes = await conn.client.query(
				"SELECT table_schema AS schema, table_name AS tbl, column_name AS col, data_type AS dtype, is_nullable AS nullable FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position"
			);
			for (const row of colRes.rows || []) {
				const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
				const list = columnsByObj.get(full) || [];
				list.push(columnNode(`${cfg.id}:${full}`, row.col, row.dtype, row.nullable === "YES", pkSet.has(`${row.schema}.${row.tbl}.${row.col}`)));
				columnsByObj.set(full, list);
			}
			for (const row of tblRes.rows || []) {
				const full = row.schema === "public" ? row.name : `${row.schema}.${row.name}`;
				const isView = /VIEW/i.test(row.kind);
				const item = treeNode(isView ? "eye" : "table", full, {
					id: `${cfg.id}:${isView ? "v" : "t"}:${full}`,
					insert: full,
					kind: isView ? "view" : "table",
					meta: `${isView ? "View" : "Table"} ${full} — Double-click to insert`,
					children: columnsByObj.get(full) || []
				});
				(isView ? views : tables).push(item);
			}
		} else if (cfg.type === "mssql") {
			const tblRes = await conn.client.request().query(
				"SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name, TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA, TABLE_NAME"
			);
			try {
				const pkRes = await conn.client.request().query(
					"SELECT k.TABLE_SCHEMA AS schemaName, k.TABLE_NAME AS tbl, k.COLUMN_NAME AS col FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS c JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON c.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND c.TABLE_SCHEMA = k.TABLE_SCHEMA WHERE c.CONSTRAINT_TYPE = 'PRIMARY KEY'"
				);
				for (const row of pkRes.recordset || []) pkSet.add(`${row.schemaName}.${row.tbl}.${row.col}`);
			} catch {}
			const colRes = await conn.client.request().query(
				"SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable FROM INFORMATION_SCHEMA.COLUMNS ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION"
			);
			for (const row of colRes.recordset || []) {
				const full = `${row.schemaName}.${row.tbl}`;
				const list = columnsByObj.get(full) || [];
				list.push(columnNode(`${cfg.id}:${full}`, row.col, row.dtype, row.nullable === "YES", pkSet.has(`${row.schemaName}.${row.tbl}.${row.col}`)));
				columnsByObj.set(full, list);
			}
			for (const row of tblRes.recordset || []) {
				const full = `${row.schemaName}.${row.name}`;
				const isView = /VIEW/i.test(row.kind);
				const item = treeNode(isView ? "eye" : "table", full, {
					id: `${cfg.id}:${isView ? "v" : "t"}:${full}`,
					insert: full,
					kind: isView ? "view" : "table",
					meta: `${isView ? "View" : "Table"} ${full} — Double-click to insert`,
					children: columnsByObj.get(full) || []
				});
				(isView ? views : tables).push(item);
			}
		}

		const folders = [];
		if (tables.length) folders.push(treeNode("folder", `Tables (${tables.length})`, { id: `${cfg.id}:Tables`, children: tables }));
		if (views.length) folders.push(treeNode("folder", `Views (${views.length})`, { id: `${cfg.id}:Views`, children: views }));
		if (!folders.length) folders.push(treeNode("circle-info", "No tables or views found.", { id: `${cfg.id}:empty` }));
		return treeNode("database", cfg.name || cfg.id, {
			id: cfg.id,
			meta: `${cfg.type}${cfg.database ? ` · ${cfg.database}` : ""}`,
			children: folders
		});
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		return treeNode("database", id, {
			id: `err:${id}`,
			children: [treeNode("triangle-exclamation", msg, { id: `err:${id}:msg`, meta: msg })]
		});
	} finally {
		await releaseDatabaseConnection(handle);
	}
}

/**
 * Executes a Query Builder preview command in-process for an authenticated developer session.
 *
 * @param {object} session Current authenticated session.
 * @param {object} payload Query payload (`connector`, `command`, `params`, `placeholders`, optional `wbolData`).
 * @returns {Promise<object[]>} Formatted preview rows for `STWTable`.
 */
async function executeQueryBuilderCommand(session, payload) {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return [{ Error: "Invalid query payload." }];
	}
	let handle;
	try {
		const ph = new PlaceholderMap();
		if (session?.placeholders) {
			for (const key of ["@@stwlanguage", "@@stwdefaultlanguage", "@@stwlogin", "@@stwloginid", "@@stwroles"]) {
				const value = session.placeholders.get(key);
				if (value !== undefined && value !== null && value !== "") ph.set(key, String(value));
			}
		}
		if (payload.placeholders && typeof payload.placeholders === "object" && !Array.isArray(payload.placeholders)) {
			for (const [key, value] of Object.entries(payload.placeholders)) {
				ph.set(key, String(value ?? ""));
			}
		}
		const qbSession = { ...session, placeholders: ph };
		const connector = String(payload.connector || "").trim();
		const rawCommand = String(payload.command || "");
		const command = WBPL(rawCommand, ph);
		const backslashCommand = WBPL(rawCommand, ph, { escape: "backslash" });
		const params = WBPL(String(payload.params || ""), ph);

		if (!connector) {
			throw new TypeError("Select a connector in the Content editor first.");
		}
		if (connector === "json") {
			const data = JSON.parse(rawCommand);
			return normalizeRows(data);
		}
		if (connector === "wbol") {
			if (payload.wbolData !== undefined) {
				const evaluated = await jsonata(backslashCommand).evaluate(payload.wbolData, { stwlogin: session?.user });
				return normalizeRows(evaluated);
			}
			const result = await STWConnectors.execute(
				qbSession,
				{ connector: "wbol", query: String(payload.command || ""), params: String(payload.params || "") },
				{ throwOnError: true }
			);
			return normalizeRows(result.rows, result.fields, result.affectedRows);
		}
		if (connector === "assistant") {
			const result = await STWConnectors.execute(
				qbSession,
				{ connector: "assistant", query: String(payload.command || ""), params: String(payload.params || "") },
				{ throwOnError: true }
			);
			return normalizeRows(result.rows, result.fields, result.affectedRows);
		}
		if (connector === "node") {
			if (!session?.roles?.includes("root")) {
				throw new Error("Only root can execute Node connector commands.");
			}
			const result = await STWConnectors.execute(
				qbSession,
				{ connector: "node", query: String(payload.command || ""), params: String(payload.params || "") },
				{ throwOnError: true }
			);
			if (!result.rows.length) return [{ Status: "Command completed with no output" }];
			return normalizeRows(result.rows, result.fields, result.affectedRows);
		}

		const configs = await STWConnectors.getConfigurations();
		const found = configs.find((cfg) => cfg.id === connector);
		if (!found) throw new Error(`Connector "${connector}" is not configured.`);
		const cfg = STWConnectors.resolveConfiguration(found);

		if (cfg.type === "api") {
			const url = resolveApiUrl(cfg.host, params);
			const response = await fetch(url, { headers: { "Content-Type": cfg.contentType || "application/json" } });
			if (!response.ok) throw new Error(`API query failed with status ${response.status}`);
			const json = await response.json();
			const evaluated = await jsonata(backslashCommand).evaluate(json);
			return normalizeRows(evaluated);
		}
		if (cfg.type === "imap") {
			const result = await executeImapQuery(qbSession, cfg, String(payload.command || ""));
			return normalizeRows(result.rows, result.fields, result.affectedRows);
		}
		if (cfg.type === "smtp") {
			return [{ Status: "SMTP is an action-only connector and does not return a record set." }];
		}
		if (cfg.type === "node") {
			if (!session?.roles?.includes("root")) {
				throw new Error("Only root can execute Node connector commands.");
			}
			const result = await STWConnectors.execute(
				qbSession,
				{ connector, query: String(payload.command || ""), params: String(payload.params || "") },
				{ throwOnError: true }
			);
			if (!result.rows.length) return [{ Status: "Command completed with no output" }];
			return normalizeRows(result.rows, result.fields, result.affectedRows);
		}

		handle = await acquireDatabaseConnection(cfg);
		const conn = handle.conn;

		if (cfg.type === "mysql") {
			const [result, fields] = await conn.client.query(command);
			const rows = Array.isArray(result) ? result : [];
			const names = (fields || []).map((field) => field.name);
			const affected = Array.isArray(result) ? rows.length : Number(result?.affectedRows ?? 0);
			return normalizeRows(rows, names, affected);
		}
		if (cfg.type === "postgres") {
			const result = await conn.client.query(command);
			const names = (result.fields || []).map((field) => field.name);
			return normalizeRows(result.rows || [], names, Number(result.rowCount ?? 0));
		}
		if (cfg.type === "mssql") {
			const result = await conn.client.request().query(command);
			const rows = result.recordset || [];
			const names = rows.length ? Object.keys(rows[0]) : Object.keys(result.recordset?.columns || {});
			const affected = Number(result.rowsAffected?.reduce((total, count) => total + count, 0) ?? rows.length);
			return normalizeRows(rows, names, affected);
		}
		if (cfg.type === "mongodb") {
			const spec = BSON.EJSON.parse(backslashCommand);
			if (!spec || typeof spec !== "object" || Array.isArray(spec) || typeof spec.collection !== "string" || !spec.collection.trim()) {
				throw new TypeError("MongoDB query must be a JSON object with a collection name.");
			}
			let cursor = conn.database.collection(spec.collection).find(spec.filter || {}, {
				projection: spec.projection,
				sort: spec.sort
			});
			const limit = spec.limit !== undefined ? Math.min(Number(spec.limit), MAX_PREVIEW_ROWS) : MAX_PREVIEW_ROWS;
			cursor = cursor.limit(limit);
			const rows = await cursor.toArray();
			const names = rows.length && rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [];
			return normalizeRows(rows, names, rows.length);
		}
		throw new TypeError(`Unsupported connector type: ${cfg.type}`);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		return [{ Error: escapeCellHtml(msg) }];
	} finally {
		await releaseDatabaseConnection(handle);
	}
}

async function handleQueryBuilderSchema(request, session) {
	if (!session?.roles?.includes("developer")) return jsonResponse({ error: "Forbidden" }, 403);
	if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
	const url = new URL(request.url);
	return jsonResponse(await buildConnectorSchemaTree(url.searchParams.get("connector") ?? ""));
}

async function handleQueryBuilderRun(request, session) {
	if (!session?.roles?.includes("developer")) return jsonResponse({ error: "Forbidden" }, 403);
	const url = new URL(request.url);
	if (url.hostname === "wbol.internal" && request.method === "GET") {
		const encoded = url.searchParams.get("stwqb") || "";
		if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return jsonResponse([]);
		let payload;
		try {
			payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
		} catch {
			return jsonResponse([{ Error: "Invalid query payload." }]);
		}
		return jsonResponse(await executeQueryBuilderCommand(session, payload));
	}
	if (request.method !== "POST") {
		return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
	}
	if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		return jsonResponse({ error: "Content-Type must be application/json" }, 415);
	}
	const origin = request.headers.get("origin");
	if (origin && origin !== url.origin) return jsonResponse({ error: "Forbidden" }, 403);
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_SIZE) {
		return jsonResponse({ error: "Request body is too large" }, 413);
	}
	const text = await request.text();
	if (Buffer.byteLength(text) > MAX_BODY_SIZE) {
		return jsonResponse({ error: "Request body is too large" }, 413);
	}
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		return jsonResponse({ error: "Invalid JSON" }, 400);
	}
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return jsonResponse({ error: "Invalid query payload" }, 400);
	}
	return jsonResponse(await executeQueryBuilderCommand(session, payload));
}

export {
	buildConnectorSchemaTree,
	executeQueryBuilderCommand,
	handleQueryBuilderRun,
	handleQueryBuilderSchema
};
