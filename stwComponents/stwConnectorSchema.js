/**
 * @fileoverview Extracts structural schemas (tables, columns, primary keys,
 * foreign keys, and table/column comments) from configured connectors without
 * ever reading user data rows, documents, emails, or exposing credentials.
 *
 * @author Giancarlo Trevisan
 * @version 1.1.0
 * @module stwConnectorSchema
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWConnectors } from "./stwConnectors.js";

const DEFAULT_MAX_TABLES = 500;
const DEFAULT_MAX_COLUMNS = 120;
const MAX_COMMENT_LENGTH = 200;

function trimComment(value) {
	if (typeof value !== "string") return "";
	const cleaned = value.replace(/\s+/g, " ").trim();
	return cleaned.length > MAX_COMMENT_LENGTH ? cleaned.slice(0, MAX_COMMENT_LENGTH) : cleaned;
}

function extractJsonSchemaFields(schema, prefix = "", out = [], maxColumns = DEFAULT_MAX_COLUMNS) {
	if (!schema || typeof schema !== "object" || out.length >= maxColumns) return out;
	const properties = schema.properties;
	if (!properties || typeof properties !== "object") return out;
	const required = new Set(Array.isArray(schema.required) ? schema.required : []);
	for (const [key, def] of Object.entries(properties)) {
		if (out.length >= maxColumns) break;
		const name = prefix ? `${prefix}.${key}` : key;
		const rawType = def?.bsonType ?? def?.type ?? "any";
		const type = Array.isArray(rawType) ? rawType.join("|") : String(rawType);
		const comment = trimComment(def?.description);
		const col = { name, type, nullable: !required.has(key) };
		if (comment) col.comment = comment;
		out.push(col);
		if (def?.properties && prefix.split(".").length < 2) {
			extractJsonSchemaFields(def, name, out, maxColumns);
		}
	}
	return out;
}

async function introspectSqlSchema(connection, { maxTables = DEFAULT_MAX_TABLES, maxColumns = DEFAULT_MAX_COLUMNS } = {}) {
	const tables = [];
	const columnsByTable = new Map();
	const fksByTable = new Map();
	const pkSet = new Set();

	const addFk = (tbl, fk) => {
		const list = fksByTable.get(tbl) || [];
		if (!list.some((item) => item.column === fk.column && item.refTable === fk.refTable && item.refColumn === fk.refColumn)) {
			list.push(fk);
		}
		fksByTable.set(tbl, list);
	};

	if (connection.type === "mysql") {
		const [tblRows] = await connection.client.query(
			"SELECT TABLE_NAME AS name, TABLE_TYPE AS kind, TABLE_COMMENT AS comment FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME"
		);
		const [colRows] = await connection.client.query(
			"SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable, COLUMN_KEY AS ckey, COLUMN_COMMENT AS comment FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION"
		);
		try {
			const [fkRows] = await connection.client.query(
				"SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS refTbl, REFERENCED_COLUMN_NAME AS refCol FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME, ORDINAL_POSITION"
			);
			for (const row of fkRows || []) {
				addFk(row.tbl, { column: row.col, refTable: row.refTbl, refColumn: row.refCol });
			}
		} catch {}
		for (const row of colRows || []) {
			const list = columnsByTable.get(row.tbl) || [];
			if (list.length < maxColumns) {
				const col = { name: row.col, type: row.dtype };
				if (row.ckey === "PRI") col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				const comment = trimComment(row.comment);
				if (comment) col.comment = comment;
				list.push(col);
			}
			columnsByTable.set(row.tbl, list);
		}
		const totalTables = (tblRows || []).length;
		for (const row of (tblRows || []).slice(0, maxTables)) {
			const entry = {
				name: row.name,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(row.name) || []
			};
			const comment = trimComment(row.comment);
			if (comment && comment !== "VIEW") entry.comment = comment;
			const fks = fksByTable.get(row.name);
			if (fks?.length) entry.foreignKeys = fks;
			tables.push(entry);
		}
		return { tables, totalTables, truncated: totalTables > maxTables };
	}

	if (connection.type === "postgres") {
		const tblRes = await connection.client.query(
			"SELECT table_schema AS schema, table_name AS name, table_type AS kind FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name"
		);
		const tableComments = new Map();
		const colComments = new Map();
		try {
			const pkRes = await connection.client.query(
				"SELECT k.table_schema AS schema, k.table_name AS tbl, k.column_name AS col FROM information_schema.table_constraints c JOIN information_schema.key_column_usage k ON c.constraint_name = k.constraint_name AND c.table_schema = k.table_schema WHERE c.constraint_type = 'PRIMARY KEY'"
			);
			for (const row of pkRes.rows || []) pkSet.add(`${row.schema}.${row.tbl}.${row.col}`);
		} catch {}
		try {
			const fkRes = await connection.client.query(
				"SELECT kcu.table_schema AS schema, kcu.table_name AS tbl, kcu.column_name AS col, ccu.table_schema AS refSchema, ccu.table_name AS refTbl, ccu.column_name AS refCol FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema WHERE tc.constraint_type = 'FOREIGN KEY'"
			);
			for (const row of fkRes.rows || []) {
				const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
				const refFull = row.refSchema === "public" ? row.refTbl : `${row.refSchema}.${row.refTbl}`;
				addFk(full, { column: row.col, refTable: refFull, refColumn: row.refCol });
			}
		} catch {}
		try {
			const descRes = await connection.client.query(
				"SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS col, d.description AS comment FROM pg_catalog.pg_description d JOIN pg_catalog.pg_class c ON c.oid = d.objoid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid WHERE n.nspname NOT IN ('pg_catalog','information_schema')"
			);
			for (const row of descRes.rows || []) {
				const comment = trimComment(row.comment);
				if (!comment) continue;
				const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
				if (row.col) colComments.set(`${full}.${row.col}`, comment);
				else tableComments.set(full, comment);
			}
		} catch {}
		const colRes = await connection.client.query(
			"SELECT table_schema AS schema, table_name AS tbl, column_name AS col, data_type AS dtype, is_nullable AS nullable FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position"
		);
		for (const row of colRes.rows || []) {
			const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
			const list = columnsByTable.get(full) || [];
			if (list.length < maxColumns) {
				const col = { name: row.col, type: row.dtype };
				if (pkSet.has(`${row.schema}.${row.tbl}.${row.col}`)) col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				const comment = colComments.get(`${full}.${row.col}`);
				if (comment) col.comment = comment;
				list.push(col);
			}
			columnsByTable.set(full, list);
		}
		const totalTables = (tblRes.rows || []).length;
		for (const row of (tblRes.rows || []).slice(0, maxTables)) {
			const full = row.schema === "public" ? row.name : `${row.schema}.${row.name}`;
			const entry = {
				name: full,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(full) || []
			};
			const comment = tableComments.get(full);
			if (comment) entry.comment = comment;
			const fks = fksByTable.get(full);
			if (fks?.length) entry.foreignKeys = fks;
			tables.push(entry);
		}
		return { tables, totalTables, truncated: totalTables > maxTables };
	}

	if (connection.type === "mssql") {
		const tblRes = await connection.client.request().query(
			"SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name, TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA, TABLE_NAME"
		);
		const tableComments = new Map();
		const colComments = new Map();
		try {
			const pkRes = await connection.client.request().query(
				"SELECT k.TABLE_SCHEMA AS schemaName, k.TABLE_NAME AS tbl, k.COLUMN_NAME AS col FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS c JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON c.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND c.TABLE_SCHEMA = k.TABLE_SCHEMA WHERE c.CONSTRAINT_TYPE = 'PRIMARY KEY'"
			);
			for (const row of pkRes.recordset || []) pkSet.add(`${row.schemaName}.${row.tbl}.${row.col}`);
		} catch {}
		try {
			const fkRes = await connection.client.request().query(
				"SELECT s1.name AS schemaName, t1.name AS tbl, c1.name AS col, s2.name AS refSchema, t2.name AS refTbl, c2.name AS refCol FROM sys.foreign_key_columns fkc JOIN sys.tables t1 ON t1.object_id = fkc.parent_object_id JOIN sys.schemas s1 ON s1.schema_id = t1.schema_id JOIN sys.columns c1 ON c1.object_id = t1.object_id AND c1.column_id = fkc.parent_column_id JOIN sys.tables t2 ON t2.object_id = fkc.referenced_object_id JOIN sys.schemas s2 ON s2.schema_id = t2.schema_id JOIN sys.columns c2 ON c2.object_id = t2.object_id AND c2.column_id = fkc.referenced_column_id"
			);
			for (const row of fkRes.recordset || []) {
				const full = row.schemaName === "dbo" ? row.tbl : `${row.schemaName}.${row.tbl}`;
				const refFull = row.refSchema === "dbo" ? row.refTbl : `${row.refSchema}.${row.refTbl}`;
				addFk(full, { column: row.col, refTable: refFull, refColumn: row.refCol });
			}
		} catch {}
		try {
			const propRes = await connection.client.request().query(
				"SELECT s.name AS schemaName, o.name AS tbl, c.name AS col, CAST(ep.value AS NVARCHAR(400)) AS comment FROM sys.extended_properties ep JOIN sys.objects o ON o.object_id = ep.major_id JOIN sys.schemas s ON s.schema_id = o.schema_id LEFT JOIN sys.columns c ON c.object_id = ep.major_id AND c.column_id = ep.minor_id WHERE ep.name = 'MS_Description' AND ep.class = 1"
			);
			for (const row of propRes.recordset || []) {
				const comment = trimComment(row.comment);
				if (!comment) continue;
				const full = row.schemaName === "dbo" ? row.tbl : `${row.schemaName}.${row.tbl}`;
				if (row.col) colComments.set(`${full}.${row.col}`, comment);
				else tableComments.set(full, comment);
			}
		} catch {}
		const colRes = await connection.client.request().query(
			"SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable FROM INFORMATION_SCHEMA.COLUMNS ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION"
		);
		for (const row of colRes.recordset || []) {
			const full = row.schemaName === "dbo" ? row.tbl : `${row.schemaName}.${row.tbl}`;
			const list = columnsByTable.get(full) || [];
			if (list.length < maxColumns) {
				const col = { name: row.col, type: row.dtype };
				if (pkSet.has(`${row.schemaName}.${row.tbl}.${row.col}`)) col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				const comment = colComments.get(`${full}.${row.col}`);
				if (comment) col.comment = comment;
				list.push(col);
			}
			columnsByTable.set(full, list);
		}
		const totalTables = (tblRes.recordset || []).length;
		for (const row of (tblRes.recordset || []).slice(0, maxTables)) {
			const full = row.schemaName === "dbo" ? row.name : `${row.schemaName}.${row.name}`;
			const entry = {
				name: full,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(full) || []
			};
			const comment = tableComments.get(full);
			if (comment) entry.comment = comment;
			const fks = fksByTable.get(full);
			if (fks?.length) entry.foreignKeys = fks;
			tables.push(entry);
		}
		return { tables, totalTables, truncated: totalTables > maxTables };
	}

	return { tables, totalTables: 0, truncated: false };
}

async function introspectMongoSchema(connection, { maxTables = DEFAULT_MAX_TABLES, maxColumns = DEFAULT_MAX_COLUMNS } = {}) {
	const raw = await connection.database.listCollections({}, { nameOnly: false }).toArray();
	const totalTables = raw.length;
	const collections = raw
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, maxTables)
		.map((col) => {
			const jsonSchema = col.options?.validator?.$jsonSchema;
			const entry = {
				name: col.name,
				kind: col.type === "view" ? "view" : "collection",
				columns: jsonSchema ? extractJsonSchemaFields(jsonSchema, "", [], maxColumns) : []
			};
			const comment = trimComment(jsonSchema?.description);
			if (comment) entry.comment = comment;
			return entry;
		});
	return { collections, totalTables, truncated: totalTables > maxTables };
}

/**
 * Searches structural connector schemas (tables, collections, columns, FKs,
 * and comments) without touching any live data rows or credentials.
 *
 * @param {object[]} schemas Output of `collectConnectorSchemas`.
 * @param {{ connector?: string, query?: string, limit?: number }} [options]
 * @returns {{ totalMatches: number, matches: object[] }}
 */
function searchConnectorSchemas(schemas, { connector = "", query = "", limit = 25 } = {}) {
	if (!Array.isArray(schemas) || !schemas.length) return { totalMatches: 0, matches: [] };
	const connFilter = String(connector || "").trim().toLowerCase();
	const tokens = String(query || "").trim().toLowerCase().split(/[\s,;/]+/).filter(Boolean);
	const cappedLimit = Math.max(1, Math.min(50, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 25));
	const scored = [];

	for (const conn of schemas) {
		if (connFilter && String(conn.id || "").toLowerCase() !== connFilter && String(conn.name || "").toLowerCase() !== connFilter) {
			continue;
		}
		const items = [
			...(Array.isArray(conn.tables) ? conn.tables : []),
			...(Array.isArray(conn.collections) ? conn.collections : [])
		];
		for (const tbl of items) {
			const cols = Array.isArray(tbl.columns) ? tbl.columns : [];
			const fks = Array.isArray(tbl.foreignKeys) ? tbl.foreignKeys : [];
			const tblName = String(tbl.name || "").toLowerCase();
			const tblComment = String(tbl.comment || "").toLowerCase();
			const colHaystack = cols.map((c) => `${c.name || ""} ${c.type || ""} ${c.comment || ""}`).join(" ").toLowerCase();
			const fkHaystack = fks.map((fk) => `${fk.column || ""} ${fk.refTable || ""} ${fk.refColumn || ""}`).join(" ").toLowerCase();
			const full = `${tblName} ${tblComment} ${colHaystack} ${fkHaystack}`;
			let score = 0;
			if (!tokens.length) {
				score = 1;
			} else {
				let matchedAll = true;
				for (const token of tokens) {
					if (!full.includes(token)) {
						matchedAll = false;
						break;
					}
					if (tblName === token) score += 20;
					else if (tblName.includes(token)) score += 10;
					if (colHaystack.includes(token)) score += 5;
					if (fkHaystack.includes(token)) score += 4;
					if (tblComment.includes(token)) score += 3;
				}
				if (!matchedAll) continue;
			}
			scored.push({
				score,
				entry: {
					connector: conn.id,
					type: conn.type,
					name: tbl.name,
					kind: tbl.kind || "table",
					...(tbl.comment ? { comment: tbl.comment } : {}),
					columns: cols.slice(0, 80),
					...(fks.length ? { foreignKeys: fks.slice(0, 40) } : {})
				}
			});
		}
	}

	scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
	return {
		totalMatches: scored.length,
		matches: scored.slice(0, cappedLimit).map((item) => item.entry)
	};
}

/**
 * Queries a connected database's metadata catalog directly using bound
 * parameters for tables/collections matching `query` keywords. Never reads
 * user data rows.
 *
 * @param {string} connectorId
 * @param {{ query?: string, limit?: number, maxColumns?: number }} [options]
 * @returns {Promise<object[]|null>}
 */
async function searchLiveConnectorSchema(connectorId, { query = "", limit = 25, maxColumns = DEFAULT_MAX_COLUMNS } = {}) {
	const keywords = String(query || "").trim().toLowerCase().split(/[\s,;/]+/).filter(Boolean).slice(0, 6);
	if (!keywords.length) return null;
	const connection = STWConnectors.connectors.get(connectorId);
	if (!connection) return null;

	const cappedLimit = Math.max(1, Math.min(50, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 25));
	const candidateLimit = Math.min(100, cappedLimit * 3);
	const patterns = keywords.map((kw) => `%${kw}%`);

	if (connection.type === "mysql") {
		const tblConds = patterns.map(() => "(LOWER(TABLE_NAME) LIKE ? OR LOWER(TABLE_COMMENT) LIKE ?)").join(" OR ");
		const tblParams = patterns.flatMap((p) => [p, p]);
		const colConds = patterns.map(() => "(LOWER(COLUMN_NAME) LIKE ? OR LOWER(COLUMN_COMMENT) LIKE ?)").join(" OR ");
		const colParams = patterns.flatMap((p) => [p, p]);

		const [candRows] = await connection.client.query(
			`SELECT DISTINCT name FROM (
				SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND (${tblConds})
				UNION
				SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND (${colConds})
			) AS matches ORDER BY name LIMIT ?`,
			[...tblParams, ...colParams, candidateLimit]
		);
		const names = (candRows || []).map((r) => r.name).filter(Boolean);
		if (!names.length) return [];

		const placeholders = names.map(() => "?").join(", ");
		const [tblRows] = await connection.client.query(
			`SELECT TABLE_NAME AS name, TABLE_TYPE AS kind, TABLE_COMMENT AS comment FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME`,
			names
		);
		const [colRows] = await connection.client.query(
			`SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable, COLUMN_KEY AS ckey, COLUMN_COMMENT AS comment FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME, ORDINAL_POSITION`,
			names
		);
		const fksByTable = new Map();
		try {
			const [fkRows] = await connection.client.query(
				`SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS refTbl, REFERENCED_COLUMN_NAME AS refCol FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME, ORDINAL_POSITION`,
				names
			);
			for (const row of fkRows || []) {
				const list = fksByTable.get(row.tbl) || [];
				list.push({ column: row.col, refTable: row.refTbl, refColumn: row.refCol });
				fksByTable.set(row.tbl, list);
			}
		} catch {}
		const columnsByTable = new Map();
		for (const row of colRows || []) {
			const list = columnsByTable.get(row.tbl) || [];
			if (list.length < maxColumns) {
				const col = { name: row.col, type: row.dtype };
				if (row.ckey === "PRI") col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				const comment = trimComment(row.comment);
				if (comment) col.comment = comment;
				list.push(col);
			}
			columnsByTable.set(row.tbl, list);
		}
		return (tblRows || []).map((row) => {
			const entry = {
				name: row.name,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(row.name) || []
			};
			const comment = trimComment(row.comment);
			if (comment && comment !== "VIEW") entry.comment = comment;
			const fks = fksByTable.get(row.name);
			if (fks?.length) entry.foreignKeys = fks;
			return entry;
		});
	}

	if (connection.type === "postgres") {
		const tblConds = patterns.map((_, i) => `LOWER(table_name) LIKE $${i + 1}`).join(" OR ");
		const colConds = patterns.map((_, i) => `LOWER(column_name) LIKE $${i + 1}`).join(" OR ");
		const limitIdx = patterns.length + 1;
		const candRes = await connection.client.query(
			`SELECT DISTINCT schema, name FROM (
				SELECT table_schema AS schema, table_name AS name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') AND (${tblConds})
				UNION
				SELECT table_schema AS schema, table_name AS name FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') AND (${colConds})
			) AS matches ORDER BY schema, name LIMIT $${limitIdx}`,
			[...patterns, candidateLimit]
		);
		const pairs = (candRes.rows || []).filter((r) => r.schema && r.name);
		if (!pairs.length) return [];

		const names = [...new Set(pairs.map((r) => r.name))];
		const schemasSet = [...new Set(pairs.map((r) => r.schema))];
		const candKeys = new Set(pairs.map((r) => `${r.schema}.${r.name}`));
		const tblRes = await connection.client.query(
			"SELECT table_schema AS schema, table_name AS name, table_type AS kind FROM information_schema.tables WHERE table_schema = ANY($1) AND table_name = ANY($2) ORDER BY table_schema, table_name",
			[schemasSet, names]
		);
		const colRes = await connection.client.query(
			"SELECT table_schema AS schema, table_name AS tbl, column_name AS col, data_type AS dtype, is_nullable AS nullable FROM information_schema.columns WHERE table_schema = ANY($1) AND table_name = ANY($2) ORDER BY table_schema, table_name, ordinal_position",
			[schemasSet, names]
		);
		const pkSet = new Set();
		const fksByTable = new Map();
		try {
			const pkRes = await connection.client.query(
				"SELECT k.table_schema AS schema, k.table_name AS tbl, k.column_name AS col FROM information_schema.table_constraints c JOIN information_schema.key_column_usage k ON c.constraint_name = k.constraint_name AND c.table_schema = k.table_schema WHERE c.constraint_type = 'PRIMARY KEY' AND k.table_schema = ANY($1) AND k.table_name = ANY($2)",
				[schemasSet, names]
			);
			for (const row of pkRes.rows || []) pkSet.add(`${row.schema}.${row.tbl}.${row.col}`);
		} catch {}
		try {
			const fkRes = await connection.client.query(
				"SELECT kcu.table_schema AS schema, kcu.table_name AS tbl, kcu.column_name AS col, ccu.table_schema AS refSchema, ccu.table_name AS refTbl, ccu.column_name AS refCol FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema WHERE tc.constraint_type = 'FOREIGN KEY' AND kcu.table_schema = ANY($1) AND kcu.table_name = ANY($2)",
				[schemasSet, names]
			);
			for (const row of fkRes.rows || []) {
				const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
				const refFull = row.refSchema === "public" ? row.refTbl : `${row.refSchema}.${row.refTbl}`;
				const list = fksByTable.get(full) || [];
				list.push({ column: row.col, refTable: refFull, refColumn: row.refCol });
				fksByTable.set(full, list);
			}
		} catch {}
		const columnsByTable = new Map();
		for (const row of colRes.rows || []) {
			if (!candKeys.has(`${row.schema}.${row.tbl}`)) continue;
			const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
			const list = columnsByTable.get(full) || [];
			if (list.length < maxColumns) {
				const col = { name: row.col, type: row.dtype };
				if (pkSet.has(`${row.schema}.${row.tbl}.${row.col}`)) col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				list.push(col);
			}
			columnsByTable.set(full, list);
		}
		return (tblRes.rows || [])
			.filter((row) => candKeys.has(`${row.schema}.${row.name}`))
			.map((row) => {
				const full = row.schema === "public" ? row.name : `${row.schema}.${row.name}`;
				const entry = {
					name: full,
					kind: /VIEW/i.test(row.kind) ? "view" : "table",
					columns: columnsByTable.get(full) || []
				};
				const fks = fksByTable.get(full);
				if (fks?.length) entry.foreignKeys = fks;
				return entry;
			});
	}

	if (connection.type === "mssql") {
		const candReq = connection.client.request();
		patterns.forEach((p, i) => candReq.input(`p${i}`, p));
		const tblConds = patterns.map((_, i) => `LOWER(TABLE_NAME) LIKE @p${i}`).join(" OR ");
		const colConds = patterns.map((_, i) => `LOWER(COLUMN_NAME) LIKE @p${i}`).join(" OR ");
		const candRes = await candReq.query(
			`SELECT DISTINCT TOP (${candidateLimit}) schemaName, name FROM (
				SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE (${tblConds})
				UNION
				SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE (${colConds})
			) AS matches ORDER BY schemaName, name`
		);
		const pairs = (candRes.recordset || []).filter((r) => r.schemaName && r.name);
		if (!pairs.length) return [];

		const candKeys = new Set(pairs.map((r) => `${r.schemaName}.${r.name}`));
		const uniqueNames = [...new Set(pairs.map((r) => r.name))];
		const nameParams = uniqueNames.map((_, i) => `@n${i}`).join(", ");
		const bindNames = (req) => {
			uniqueNames.forEach((n, i) => req.input(`n${i}`, n));
			return req;
		};
		const tblRes = await bindNames(connection.client.request()).query(
			`SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name, TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME IN (${nameParams}) ORDER BY TABLE_SCHEMA, TABLE_NAME`
		);
		const colRes = await bindNames(connection.client.request()).query(
			`SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME IN (${nameParams}) ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`
		);
		const pkSet = new Set();
		const fksByTable = new Map();
		try {
			const pkRes = await bindNames(connection.client.request()).query(
				`SELECT k.TABLE_SCHEMA AS schemaName, k.TABLE_NAME AS tbl, k.COLUMN_NAME AS col FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS c JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON c.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND c.TABLE_SCHEMA = k.TABLE_SCHEMA WHERE c.CONSTRAINT_TYPE = 'PRIMARY KEY' AND k.TABLE_NAME IN (${nameParams})`
			);
			for (const row of pkRes.recordset || []) pkSet.add(`${row.schemaName}.${row.tbl}.${row.col}`);
		} catch {}
		try {
			const fkRes = await bindNames(connection.client.request()).query(
				`SELECT s1.name AS schemaName, t1.name AS tbl, c1.name AS col, s2.name AS refSchema, t2.name AS refTbl, c2.name AS refCol FROM sys.foreign_key_columns fkc JOIN sys.tables t1 ON t1.object_id = fkc.parent_object_id JOIN sys.schemas s1 ON s1.schema_id = t1.schema_id JOIN sys.columns c1 ON c1.object_id = t1.object_id AND c1.column_id = fkc.parent_column_id JOIN sys.tables t2 ON t2.object_id = fkc.referenced_object_id JOIN sys.schemas s2 ON s2.schema_id = t2.schema_id JOIN sys.columns c2 ON c2.object_id = t2.object_id AND c2.column_id = fkc.referenced_column_id WHERE t1.name IN (${nameParams})`
			);
			for (const row of fkRes.recordset || []) {
				const full = row.schemaName === "dbo" ? row.tbl : `${row.schemaName}.${row.tbl}`;
				const refFull = row.refSchema === "dbo" ? row.refTbl : `${row.refSchema}.${row.refTbl}`;
				const list = fksByTable.get(full) || [];
				list.push({ column: row.col, refTable: refFull, refColumn: row.refCol });
				fksByTable.set(full, list);
			}
		} catch {}
		const columnsByTable = new Map();
		for (const row of colRes.recordset || []) {
			if (!candKeys.has(`${row.schemaName}.${row.tbl}`)) continue;
			const full = row.schemaName === "dbo" ? row.tbl : `${row.schemaName}.${row.tbl}`;
			const list = columnsByTable.get(full) || [];
			if (list.length < maxColumns) {
				const col = { name: row.col, type: row.dtype };
				if (pkSet.has(`${row.schemaName}.${row.tbl}.${row.col}`)) col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				list.push(col);
			}
			columnsByTable.set(full, list);
		}
		return (tblRes.recordset || [])
			.filter((row) => candKeys.has(`${row.schemaName}.${row.name}`))
			.map((row) => {
				const full = row.schemaName === "dbo" ? row.name : `${row.schemaName}.${row.name}`;
				const entry = {
					name: full,
					kind: /VIEW/i.test(row.kind) ? "view" : "table",
					columns: columnsByTable.get(full) || []
				};
				const fks = fksByTable.get(full);
				if (fks?.length) entry.foreignKeys = fks;
				return entry;
			});
	}

	if (connection.type === "mongodb") {
		const raw = await connection.database.listCollections({}, { nameOnly: false }).toArray();
		return raw
			.map((col) => {
				const jsonSchema = col.options?.validator?.$jsonSchema;
				const entry = {
					name: col.name,
					kind: col.type === "view" ? "view" : "collection",
					columns: jsonSchema ? extractJsonSchemaFields(jsonSchema, "", [], maxColumns) : []
				};
				const comment = trimComment(jsonSchema?.description);
				if (comment) entry.comment = comment;
				return entry;
			})
			.filter((entry) => {
				const hay = `${entry.name} ${entry.comment || ""} ${entry.columns.map((c) => `${c.name} ${c.comment || ""}`).join(" ")}`.toLowerCase();
				return keywords.some((kw) => hay.includes(kw));
			})
			.slice(0, candidateLimit);
	}

	return null;
}

/**
 * Searches in-memory connector schemas and falls back to live catalog search
 * when a matching connector's cached schema was truncated or yielded no hits.
 *
 * @param {object[]} schemas Output of `collectConnectorSchemas`.
 * @param {{ connector?: string, query?: string, limit?: number }} [options]
 * @returns {Promise<{ totalMatches: number, matches: object[] }>}
 */
async function searchConnectorSchemasLive(schemas, { connector = "", query = "", limit = 25 } = {}) {
	const inMemory = searchConnectorSchemas(schemas, { connector, query, limit });
	const tokens = String(query || "").trim().toLowerCase().split(/[\s,;/]+/).filter(Boolean);
	if (!tokens.length || !Array.isArray(schemas) || !schemas.length) return inMemory;

	const connFilter = String(connector || "").trim().toLowerCase();
	const dbTypes = new Set(["mysql", "postgres", "mssql", "mongodb"]);
	const augmented = await Promise.all(schemas.map(async (conn) => {
		if (connFilter && String(conn.id || "").toLowerCase() !== connFilter && String(conn.name || "").toLowerCase() !== connFilter) {
			return conn;
		}
		if (!dbTypes.has(conn.type)) return conn;
		if (!conn.truncated && inMemory.matches.length > 0) return conn;

		try {
			const liveItems = await searchLiveConnectorSchema(conn.id, { query, limit });
			if (!Array.isArray(liveItems) || !liveItems.length) return conn;
			const existing = Array.isArray(conn.tables) ? conn.tables : Array.isArray(conn.collections) ? conn.collections : [];
			const byName = new Map(existing.map((item) => [item.name, item]));
			for (const item of liveItems) byName.set(item.name, item);
			const merged = [...byName.values()];
			return conn.type === "mongodb"
				? { ...conn, collections: merged }
				: { ...conn, tables: merged };
		} catch {
			return conn;
		}
	}));

	return searchConnectorSchemas(augmented, { connector, query, limit });
}

/**
 * Collects schema-only metadata for all configured connectors (plus built-in
 * connectors) without reading any user table rows, documents, or credentials.
 *
 * @param {{ connectorIds?: Iterable<string>, initialize?: boolean, timeoutMs?: number, maxTables?: number, maxColumns?: number }} [options]
 * @returns {Promise<object[]>} Schema descriptors safe to share with the assistant.
 */
async function collectConnectorSchemas({
	connectorIds,
	initialize = false,
	timeoutMs = 4000,
	maxTables = DEFAULT_MAX_TABLES,
	maxColumns = DEFAULT_MAX_COLUMNS
} = {}) {
	const schemas = [
		{ id: "json", name: "json", type: "builtin", language: "json", description: "Inline JSON array/object in query" },
		{
			id: "wbol",
			name: "wbol",
			type: "builtin",
			language: "text",
			description: "Built-in WBOL API with JSONata query",
			endpoints: ["/", "/content-types", "/connectors/names", "/roles", "/roles/visibility", "/session"]
		},
		{ id: "node", name: "node", type: "builtin", language: "javascript", description: "Node script outputting JSON to stdout" }
	];

	let configs = [];
	try {
		configs = await STWConnectors.getConfigurations();
	} catch {
		return schemas;
	}

	const referenced = connectorIds ? new Set(connectorIds) : null;
	const dbTypes = new Set(["mysql", "postgres", "mssql", "mongodb"]);
	const resolvedConfigs = configs.map((cfg) => {
		try {
			return STWConnectors.resolveConfiguration(cfg);
		} catch {
			return cfg;
		}
	});
	const needsInit = initialize || (
		STWConnectors.connectors.size === 0 &&
		resolvedConfigs.some((cfg) => dbTypes.has(cfg.type) && (!referenced || referenced.has(cfg.id)))
	);
	if (needsInit) {
		try {
			await Promise.race([
				STWConnectors.initialize(),
				new Promise((resolve) => setTimeout(resolve, timeoutMs))
			]);
		} catch {}
	}

	for (const cfg of resolvedConfigs) {
		const entry = {
			id: cfg.id,
			name: cfg.name || cfg.id,
			type: cfg.type,
			language: cfg.language || (["mysql", "postgres", "mssql"].includes(cfg.type) ? "sql" : cfg.type === "mongodb" ? "json" : "text")
		};
		if (typeof cfg.description === "string" && cfg.description.trim()) {
			entry.description = cfg.description.trim().slice(0, 300);
		}

		if (cfg.type === "api") {
			entry.host = cfg.host || "";
			if (cfg.contentType) entry.contentType = cfg.contentType;
			schemas.push(entry);
			continue;
		}
		if (cfg.type === "imap") {
			entry.fields = ["uid", "subject", "from", "date", "text"];
			schemas.push(entry);
			continue;
		}
		if (cfg.type === "smtp") {
			entry.actions = ["send"];
			schemas.push(entry);
			continue;
		}
		if (cfg.type === "node") {
			schemas.push(entry);
			continue;
		}
		if (cfg.type === "fs") {
			entry.fields = ["name", "path", "type", "ext", "size", "mtime", "mime"];
			entry.actions = ["list", "stat", "read"];
			if (Array.isArray(cfg.extensions) && cfg.extensions.length) {
				entry.extensions = cfg.extensions;
			}
			schemas.push(entry);
			continue;
		}

		const connection = STWConnectors.connectors.get(cfg.id);
		if (!connection) {
			if (!referenced || referenced.has(cfg.id)) {
				entry.schemaError = "Connector is not connected";
			}
			schemas.push(entry);
			continue;
		}
		try {
			if (["mysql", "postgres", "mssql"].includes(cfg.type)) {
				const res = await introspectSqlSchema(connection, { maxTables, maxColumns });
				entry.tables = res.tables;
				entry.totalTables = res.totalTables;
				if (res.truncated) entry.truncated = true;
			} else if (cfg.type === "mongodb") {
				const res = await introspectMongoSchema(connection, { maxTables, maxColumns });
				entry.collections = res.collections;
				entry.totalTables = res.totalTables;
				if (res.truncated) entry.truncated = true;
			}
		} catch (error) {
			entry.schemaError = error instanceof Error ? error.message : String(error);
		}
		schemas.push(entry);
	}

	return schemas;
}

export { collectConnectorSchemas, searchConnectorSchemas, searchLiveConnectorSchema, searchConnectorSchemasLive };
