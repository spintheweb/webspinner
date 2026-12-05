/**
 * @fileoverview Extracts structural schemas from configured connectors without
 * reading user data rows, documents, emails, or exposing credentials.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwConnectorSchema
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import { STWConnectors } from "./stwConnectors.js";

const MAX_TABLES = 80;
const MAX_COLUMNS = 80;

function extractJsonSchemaFields(schema, prefix = "", out = []) {
	if (!schema || typeof schema !== "object" || out.length >= MAX_COLUMNS) return out;
	const properties = schema.properties;
	if (!properties || typeof properties !== "object") return out;
	const required = new Set(Array.isArray(schema.required) ? schema.required : []);
	for (const [key, def] of Object.entries(properties)) {
		if (out.length >= MAX_COLUMNS) break;
		const name = prefix ? `${prefix}.${key}` : key;
		const rawType = def?.bsonType ?? def?.type ?? "any";
		const type = Array.isArray(rawType) ? rawType.join("|") : String(rawType);
		out.push({ name, type, nullable: !required.has(key) });
		if (def?.properties && prefix.split(".").length < 2) {
			extractJsonSchemaFields(def, name, out);
		}
	}
	return out;
}

async function introspectSqlSchema(connection) {
	const tables = [];
	const columnsByTable = new Map();
	const pkSet = new Set();

	if (connection.type === "mysql") {
		const [tblRows] = await connection.client.query(
			"SELECT TABLE_NAME AS name, TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME"
		);
		const [colRows] = await connection.client.query(
			"SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable, COLUMN_KEY AS ckey FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION"
		);
		for (const row of colRows || []) {
			const list = columnsByTable.get(row.tbl) || [];
			if (list.length < MAX_COLUMNS) {
				const col = { name: row.col, type: row.dtype };
				if (row.ckey === "PRI") col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				list.push(col);
			}
			columnsByTable.set(row.tbl, list);
		}
		for (const row of (tblRows || []).slice(0, MAX_TABLES)) {
			tables.push({
				name: row.name,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(row.name) || []
			});
		}
		return tables;
	}

	if (connection.type === "postgres") {
		const tblRes = await connection.client.query(
			"SELECT table_schema AS schema, table_name AS name, table_type AS kind FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name"
		);
		try {
			const pkRes = await connection.client.query(
				"SELECT k.table_schema AS schema, k.table_name AS tbl, k.column_name AS col FROM information_schema.table_constraints c JOIN information_schema.key_column_usage k ON c.constraint_name = k.constraint_name AND c.table_schema = k.table_schema WHERE c.constraint_type = 'PRIMARY KEY'"
			);
			for (const row of pkRes.rows || []) pkSet.add(`${row.schema}.${row.tbl}.${row.col}`);
		} catch {}
		const colRes = await connection.client.query(
			"SELECT table_schema AS schema, table_name AS tbl, column_name AS col, data_type AS dtype, is_nullable AS nullable FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position"
		);
		for (const row of colRes.rows || []) {
			const full = row.schema === "public" ? row.tbl : `${row.schema}.${row.tbl}`;
			const list = columnsByTable.get(full) || [];
			if (list.length < MAX_COLUMNS) {
				const col = { name: row.col, type: row.dtype };
				if (pkSet.has(`${row.schema}.${row.tbl}.${row.col}`)) col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				list.push(col);
			}
			columnsByTable.set(full, list);
		}
		for (const row of (tblRes.rows || []).slice(0, MAX_TABLES)) {
			const full = row.schema === "public" ? row.name : `${row.schema}.${row.name}`;
			tables.push({
				name: full,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(full) || []
			});
		}
		return tables;
	}

	if (connection.type === "mssql") {
		const tblRes = await connection.client.request().query(
			"SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name, TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA, TABLE_NAME"
		);
		try {
			const pkRes = await connection.client.request().query(
				"SELECT k.TABLE_SCHEMA AS schemaName, k.TABLE_NAME AS tbl, k.COLUMN_NAME AS col FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS c JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON c.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND c.TABLE_SCHEMA = k.TABLE_SCHEMA WHERE c.CONSTRAINT_TYPE = 'PRIMARY KEY'"
			);
			for (const row of pkRes.recordset || []) pkSet.add(`${row.schemaName}.${row.tbl}.${row.col}`);
		} catch {}
		const colRes = await connection.client.request().query(
			"SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS tbl, COLUMN_NAME AS col, DATA_TYPE AS dtype, IS_NULLABLE AS nullable FROM INFORMATION_SCHEMA.COLUMNS ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION"
		);
		for (const row of colRes.recordset || []) {
			const full = row.schemaName === "dbo" ? row.tbl : `${row.schemaName}.${row.tbl}`;
			const list = columnsByTable.get(full) || [];
			if (list.length < MAX_COLUMNS) {
				const col = { name: row.col, type: row.dtype };
				if (pkSet.has(`${row.schemaName}.${row.tbl}.${row.col}`)) col.pk = true;
				if (row.nullable === "YES") col.nullable = true;
				list.push(col);
			}
			columnsByTable.set(full, list);
		}
		for (const row of (tblRes.recordset || []).slice(0, MAX_TABLES)) {
			const full = row.schemaName === "dbo" ? row.name : `${row.schemaName}.${row.name}`;
			tables.push({
				name: full,
				kind: /VIEW/i.test(row.kind) ? "view" : "table",
				columns: columnsByTable.get(full) || []
			});
		}
		return tables;
	}

	return tables;
}

async function introspectMongoSchema(connection) {
	const raw = await connection.database.listCollections({}, { nameOnly: false }).toArray();
	return raw
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, MAX_TABLES)
		.map((col) => {
			const jsonSchema = col.options?.validator?.$jsonSchema;
			return {
				name: col.name,
				kind: col.type === "view" ? "view" : "collection",
				columns: jsonSchema ? extractJsonSchemaFields(jsonSchema) : []
			};
		});
}

/**
 * Collects schema-only metadata for all configured connectors (plus built-in
 * connectors) without reading any user table rows, documents, or credentials.
 *
 * @param {{ connectorIds?: Iterable<string>, initialize?: boolean, timeoutMs?: number }} [options]
 * @returns {Promise<object[]>} Schema descriptors safe to share with the assistant.
 */
async function collectConnectorSchemas({ connectorIds, initialize = false, timeoutMs = 4000 } = {}) {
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
				entry.tables = await introspectSqlSchema(connection);
			} else if (cfg.type === "mongodb") {
				entry.collections = await introspectMongoSchema(connection);
			}
		} catch (error) {
			entry.schemaError = error instanceof Error ? error.message : String(error);
		}
		schemas.push(entry);
	}

	return schemas;
}

export { collectConnectorSchemas };
