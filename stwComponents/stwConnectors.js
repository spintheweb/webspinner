/**
 * @fileoverview Manages database, API, Node, and built-in WBOL connectors.
 *
 * Initializes configured connectors, executes queries and CRUD actions across
 * supported backends (MySQL, PostgreSQL, SQL Server, MongoDB, REST, Node,
 * and in-process WBOL), and supports dynamic connector configuration reloads.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwConnectors
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { WBPL } from "./stwWBPL.js";
import { envGet } from "./stwConfig.js";
import { dirname, isAbsolute } from "node:path";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createPool } from "mysql2/promise";
import { Pool } from "pg";
import sql from "mssql";
import { BSON, MongoClient, ObjectId } from "mongodb";
import jsonata from "jsonata";
import { isNotFoundError, runCommand } from "./stwNode.js";
import { executeFsQuery } from "./stwFsConnector.js";
import { executeImapQuery, executeSmtpAction } from "./stwMailConnector.js";
import { isDeployed } from "./stwWebbaselets.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { localizedValue } from "./stwLocalization.js";

const reservedConnectorIds = new Set(["json", "node", "wbol", "assistant", "names", "reconnect"]);
const connectorContext = new AsyncLocalStorage();
const CONNECTOR_LANGUAGE_PATTERN = /^[a-z0-9][a-z0-9._+-]{0,63}$/i;
const suggestedConnectorLanguages = Object.freeze(["sql", "jsonata", "xpath", "json", "javascript", "graphql", "dax", "ldap", "text"]);

function normalizeConnectorLanguage(language) {
	if (language === void 0) return "text";
	if (typeof language !== "string") throw new TypeError("Connector language must be a string");
	const trimmed = language.trim().toLowerCase();
	if (!trimmed) return "text";
	if (!CONNECTOR_LANGUAGE_PATTERN.test(trimmed)) {
		throw new TypeError(`Invalid connector language: ${language}`);
	}
	return trimmed;
}
const CONNECTION_SCHEMES = new Map([
	["http", "api"],
	["https", "api"],
	["mysql", "mysql"],
	["postgres", "postgres"],
	["postgresql", "postgres"],
	["mssql", "mssql"],
	["mongodb", "mongodb"],
	["mongodb+srv", "mongodb"],
	["imap", "imap"],
	["imaps", "imap"],
	["smtp", "smtp"],
	["smtps", "smtp"],
	["node", "node"],
	["file", "fs"]
]);
const CONNECTION_OPTION_KEYS = new Map([
	["from", "from"],
	["contenttype", "contentType"],
	["windowsauth", "windowsAuth"],
	["odbcdriver", "odbcDriver"],
	["secure", "secure"],
	["port", "port"],
	["database", "database"],
	["user", "user"],
	["extensions", "extensions"]
]);
const ALLOWED_CONNECTION_OPTIONS = {
	mysql: new Set(["port", "user", "database"]),
	postgres: new Set(["port", "user", "database"]),
	mssql: new Set(["port", "user", "database", "windowsAuth", "odbcDriver"]),
	mongodb: new Set(["user", "database"]),
	api: new Set(["contentType"]),
	imap: new Set(["port", "secure", "user"]),
	smtp: new Set(["port", "secure", "user", "from"]),
	node: new Set(),
	fs: new Set(["extensions"])
};
const MAX_API_PAGES = 100;
const DEFAULT_API_TIMEOUT_MS = 30000;
const oauthTokens = new Map();
const oauthTokenRequests = new Map();
let oauthGeneration = 0;

function apiFetchTimeoutMs() {
	const raw = envGet("API_TIMEOUT_MS", "").trim();
	if (/^\d+$/.test(raw)) {
		const value = Number(raw);
		if (Number.isSafeInteger(value) && value > 0) return value;
	}
	return DEFAULT_API_TIMEOUT_MS;
}

function isTransientSqlDisconnect(type, error) {
	const message = error instanceof Error ? error.message : String(error);
	if (type === "mysql") return /closed|gone away|ECONNRESET|PROTOCOL_CONNECTION_LOST/i.test(message);
	if (type === "postgres") return /terminat|closed|ECONNRESET|EPIPE|not queryable|connection error/i.test(message);
	return false;
}

function parseConnectionBoolean(value, name) {
	const normalized = String(value).trim().toLowerCase();
	if (normalized === "true") return true;
	if (normalized === "false") return false;
	throw new TypeError(`${name} must be true or false`);
}

function parseConnectionPort(value) {
	if (!/^\d+$/.test(String(value).trim())) {
		throw new TypeError("port must be an integer from 1 to 65535");
	}
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new TypeError("port must be an integer from 1 to 65535");
	}
	return port;
}

function splitConnectionOptions(raw, type) {
	const allowed = ALLOWED_CONNECTION_OPTIONS[type];
	if (!allowed) throw new TypeError(`Unsupported connector type: ${type}`);
	const options = new Map();
	const suffix = [];
	let base = String(raw ?? "").trim();
	while (true) {
		const semi = base.lastIndexOf(";");
		if (semi < 0) break;
		const segment = base.slice(semi + 1).trim();
		const eq = segment.indexOf("=");
		if (eq <= 0) break;
		const rawKey = segment.slice(0, eq).trim();
		if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(rawKey)) break;
		const canonical = CONNECTION_OPTION_KEYS.get(rawKey.toLowerCase());
		if (!canonical || !allowed.has(canonical)) {
			if (type === "api") break;
			throw new TypeError(`Unsupported connection option "${rawKey}" for ${type} connector`);
		}
		const val = segment.slice(eq + 1).trim();
		if (!options.has(canonical)) options.set(canonical, val);
		suffix.unshift(`${canonical}=${val}`);
		base = base.slice(0, semi).trim();
	}
	return { base, options, suffix };
}

function decodeConnectionComponent(value) {
	try {
		return decodeURIComponent(value);
	} catch {
		throw new TypeError("Invalid percent-encoding in connection string");
	}
}

function parseAuthorityHostPort(hostPort) {
	if (!hostPort) throw new TypeError("Missing host in connection string");
	if (hostPort.startsWith("[")) {
		const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(hostPort);
		if (!match) throw new TypeError("Invalid host in connection string");
		return { host: match[1], port: match[2] !== undefined ? parseConnectionPort(match[2]) : undefined };
	}
	const colon = hostPort.lastIndexOf(":");
	if (colon > 0 && /^\d+$/.test(hostPort.slice(colon + 1))) {
		return { host: hostPort.slice(0, colon), port: parseConnectionPort(hostPort.slice(colon + 1)) };
	}
	if (colon >= 0) throw new TypeError("Invalid port in connection string");
	return { host: hostPort, port: undefined };
}

function inferConnectorType(rawConnection = "") {
	const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(String(rawConnection ?? "").trim());
	if (!match) {
		throw new TypeError("Connector connection must start with a supported scheme (http://, https://, mysql://, postgres://, mssql://, mongodb://, imap://, smtp://, node://, file://)");
	}
	const type = CONNECTION_SCHEMES.get(match[1].toLowerCase());
	if (!type) {
		throw new TypeError(`Unsupported connector scheme: ${match[1]}://`);
	}
	return type;
}

function parseFileConnectorExtensions(raw) {
	const parts = String(raw ?? "").split(",").map((part) => part.trim()).filter(Boolean);
	if (!parts.length) {
		throw new TypeError("extensions must be a comma-separated list of file extensions");
	}
	const seen = new Set();
	const result = [];
	for (const part of parts) {
		const cleaned = part.replace(/^\./, "").toLowerCase();
		if (!/^[a-z0-9][a-z0-9+-]{0,15}$/.test(cleaned)) {
			throw new TypeError("extensions must be a comma-separated list of file extensions");
		}
		const normalized = `.${cleaned}`;
		if (!seen.has(normalized)) {
			seen.add(normalized);
			result.push(normalized);
		}
	}
	return result;
}

function parseFileConnectorRoot(base) {
	const raw = String(base ?? "").replace(/^file:\/\//i, "");
	if (!raw || /[\0\r\n]/.test(raw)) {
		throw new TypeError("fs connector requires an absolute directory path in connection");
	}
	let root;
	if (/^(?:\/\/|\\\\)[^\\/]+[\\/][^\\/]+/.test(raw)) {
		const parts = raw.replace(/^[\\/]+/, "").split(/[\\/]+/).filter(Boolean).map(decodeConnectionComponent);
		if (parts.length < 2 || !parts[0] || !parts[1]) {
			throw new TypeError("fs connector requires an absolute directory path in connection");
		}
		root = `\\\\${parts[0]}\\${parts[1]}${parts.length > 2 ? `\\${parts.slice(2).join("\\")}` : ""}`;
	} else if (/^\/[A-Za-z]:(?:[\\/]|$)/.test(raw)) {
		root = decodeConnectionComponent(raw.slice(1));
	} else if (/^[A-Za-z]:(?:[\\/]|$)/.test(raw)) {
		root = decodeConnectionComponent(raw);
	} else if (raw.startsWith("/")) {
		root = decodeConnectionComponent(raw);
	} else {
		throw new TypeError("fs connector requires an absolute directory path in connection");
	}
	const isValidRoot = isAbsolute(root) || /^[A-Za-z]:(?:[\\/]|$)/.test(root) || /^\\\\[^\\/]+\\[^\\/]+/.test(root);
	if (!isValidRoot) {
		throw new TypeError("fs connector requires an absolute directory path in connection");
	}
	return root;
}

function parseConnectorConnection(rawConnection = "") {
	const type = inferConnectorType(rawConnection);
	const { base, options, suffix } = splitConnectionOptions(rawConnection, type);
	const suffixText = suffix.length ? `;${suffix.join(";")}` : "";

	if (type === "node") {
		const launcher = base.replace(/^node:\/\//i, "");
		if (launcher && !isAbsolute(launcher)) {
			throw new TypeError("node connector requires an absolute launcher path in connection");
		}
		return { type, host: launcher, connection: `node://${launcher}` };
	}

	if (type === "fs") {
		const root = parseFileConnectorRoot(base);
		const extensions = options.has("extensions") ? parseFileConnectorExtensions(options.get("extensions")) : undefined;
		const canonicalSuffix = extensions ? `;extensions=${extensions.join(",")}` : "";
		return {
			type,
			root,
			...(extensions ? { extensions } : {}),
			connection: `${base}${canonicalSuffix}`
		};
	}

	if (type === "api") {
		let parsed;
		try {
			parsed = new URL(base);
		} catch {
			throw new TypeError("api connector connection must be a valid HTTP or HTTPS URL");
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			throw new TypeError("api connector connection must use http:// or https://");
		}
		const contentType = options.get("contentType");
		return {
			type,
			host: base,
			...(contentType ? { contentType } : {}),
			connection: `${base}${suffixText}`
		};
	}

	if (type === "mongodb") {
		let parsed;
		try {
			parsed = new URL(base);
		} catch {
			throw new TypeError("mongodb connector connection must be a valid MongoDB URI");
		}
		const embeddedPassword = parsed.password ? decodeConnectionComponent(parsed.password) : undefined;
		const user = options.get("user") || (parsed.username ? decodeConnectionComponent(parsed.username) : undefined);
		const pathDb = decodeConnectionComponent(parsed.pathname.replace(/^\/+/, "").split("/")[0] || "");
		const database = options.get("database") || pathDb;
		if (!parsed.hostname || !database) {
			throw new TypeError("mongodb connector requires host and database in connection");
		}
		const cleanUrl = new URL(base);
		cleanUrl.password = "";
		const cleanBase = cleanUrl.href;
		const clientUrl = new URL(base);
		if (user) {
			clientUrl.username = "";
			clientUrl.password = "";
		}
		return {
			type,
			host: clientUrl.href,
			database,
			...(user ? { user } : {}),
			...(embeddedPassword !== undefined ? { embeddedPassword } : {}),
			connection: `${cleanBase}${suffixText}`
		};
	}

	const expectedSchemes = {
		mysql: ["mysql"],
		postgres: ["postgres", "postgresql"],
		mssql: ["mssql"],
		imap: ["imap", "imaps"],
		smtp: ["smtp", "smtps"]
	}[type];
	const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(?:\/([^?#]*))?$/i.exec(base);
	if (!match) {
		throw new TypeError(`${type} connector connection must be a valid ${expectedSchemes[0]}:// URI`);
	}
	const scheme = match[1].toLowerCase();
	const authority = match[2];
	const atIndex = authority.lastIndexOf("@");
	const rawUserInfo = atIndex >= 0 ? authority.slice(0, atIndex) : undefined;
	const hostPortPart = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
	let uriUser;
	let embeddedPassword;
	if (rawUserInfo !== undefined) {
		const sep = rawUserInfo.indexOf(":");
		if (sep >= 0) {
			uriUser = decodeConnectionComponent(rawUserInfo.slice(0, sep));
			embeddedPassword = decodeConnectionComponent(rawUserInfo.slice(sep + 1));
		} else {
			uriUser = decodeConnectionComponent(rawUserInfo);
		}
	}
	const { host, port: uriPort } = parseAuthorityHostPort(hostPortPart);
	const port = options.has("port") ? parseConnectionPort(options.get("port")) : uriPort;
	const user = options.get("user") || uriUser || "";
	const pathValue = match[3] !== undefined ? decodeConnectionComponent(match[3]) : "";
	const cleanUserPart = uriUser !== undefined ? `${encodeURIComponent(uriUser)}@` : "";
	const cleanPathPart = match[3] !== undefined ? `/${match[3]}` : "";
	const cleanConnection = `${scheme}://${cleanUserPart}${hostPortPart}${cleanPathPart}${suffixText}`;

	if (type === "mysql" || type === "postgres") {
		const database = options.get("database") || pathValue;
		if (!host || !user || !database) {
			throw new TypeError(`${type} connector requires host, user, and database in connection`);
		}
		return {
			type,
			host,
			user,
			database,
			...(port !== undefined ? { port } : {}),
			...(embeddedPassword !== undefined ? { embeddedPassword } : {}),
			connection: cleanConnection
		};
	}

	if (type === "mssql") {
		const database = options.get("database") || pathValue;
		const windowsAuth = options.has("windowsAuth") ? parseConnectionBoolean(options.get("windowsAuth"), "windowsAuth") : false;
		const odbcDriver = options.get("odbcDriver");
		if (odbcDriver !== undefined && !windowsAuth) {
			throw new TypeError("odbcDriver requires windowsAuth=true on an mssql connector");
		}
		if (!host || !database || (!windowsAuth && !user)) {
			throw new TypeError(windowsAuth
				? "mssql connector requires host and database in connection"
				: "mssql connector requires host, user, and database in connection");
		}
		return {
			type,
			host,
			database,
			...(user ? { user } : {}),
			...(port !== undefined ? { port } : {}),
			...(windowsAuth ? { windowsAuth: true } : {}),
			...(odbcDriver ? { odbcDriver } : {}),
			...(embeddedPassword !== undefined ? { embeddedPassword } : {}),
			connection: cleanConnection
		};
	}

	if (type === "imap" || type === "smtp") {
		if (pathValue) {
			throw new TypeError(`${type} connector connection must not include a path`);
		}
		if (!host || !user) {
			throw new TypeError(`${type} connector requires host and user in connection`);
		}
		const effectivePort = port ?? (type === "imap" ? 993 : (scheme === "smtps" ? 465 : 587));
		const secure = options.has("secure")
			? parseConnectionBoolean(options.get("secure"), "secure")
			: (type === "imap" || scheme === "smtps" || effectivePort === 465);
		if (type === "imap" && !secure) {
			throw new TypeError("imap connector requires TLS");
		}
		const from = options.get("from");
		if (type === "smtp" && !from) {
			throw new TypeError("smtp connector requires ;from=<address> in connection");
		}
		return {
			type,
			host,
			user,
			port: effectivePort,
			secure,
			...(from ? { from } : {}),
			...(embeddedPassword !== undefined ? { embeddedPassword } : {}),
			connection: cleanConnection
		};
	}

	throw new TypeError(`Unsupported connector type: ${type}`);
}

function resolveConnectorConfiguration(configuration) {
	if (!configuration || typeof configuration !== "object") return configuration;
	const parsed = parseConnectorConnection(configuration.connection ?? "");
	const { password: rawPassword, ...rest } = configuration;
	const password = configuration.passwordEnv ? envGet(configuration.passwordEnv) : rawPassword;
	return {
		...rest,
		...parsed,
		...(password !== undefined ? { password } : {})
	};
}

function resolveApiUrl(baseHost, rawParams) {
	const params = String(rawParams ?? "").trim();
	if (!params) return baseHost;
	if (params.startsWith("/")) {
		const base = new URL(baseHost);
		const resolved = new URL(params, base);
		if (resolved.origin !== base.origin) {
			throw new TypeError("API query URL must use the configured connector origin");
		}
		return resolved.href;
	}
	const cleaned = params.replace(/^[?&]/, "");
	return `${baseHost}${baseHost.includes("?") ? "&" : "?"}${cleaned}`;
}

function oauthConfiguration(configuration) {
	const oauth = configuration.oauth;
	if (!oauth) return null;
	if (typeof oauth !== "object" || Array.isArray(oauth)) {
		throw new TypeError("API connector OAuth configuration must be an object");
	}
	const allowed = new Set([
		"type", "tokenUrl", "clientId", "clientSecretEnv", "clientAuthMethod",
		"scope", "resource", "csrfTokenUrl"
	]);
	for (const key of Object.keys(oauth)) {
		if (!allowed.has(key)) throw new TypeError(`Unsupported API connector OAuth field: ${key}`);
	}
	if (oauth.type !== "client_credentials") {
		throw new TypeError("API connector OAuth type must be client_credentials");
	}
	let tokenUrl;
	try {
		tokenUrl = new URL(oauth.tokenUrl);
	} catch {
		throw new TypeError("OAuth tokenUrl must be a valid HTTPS URL");
	}
	if (tokenUrl.protocol !== "https:" || tokenUrl.username || tokenUrl.password || tokenUrl.hash) {
		throw new TypeError("OAuth tokenUrl must be an HTTPS URL without credentials or a fragment");
	}
	if (typeof oauth.clientId !== "string" || !oauth.clientId.trim()) {
		throw new TypeError("OAuth clientId is required");
	}
	if (typeof oauth.clientSecretEnv !== "string" || !/^[A-Z_][A-Z0-9_]*$/.test(oauth.clientSecretEnv)) {
		throw new TypeError("OAuth clientSecretEnv must be an environment variable name");
	}
	const clientAuthMethod = oauth.clientAuthMethod || "client_secret_post";
	if (!["client_secret_post", "client_secret_basic"].includes(clientAuthMethod)) {
		throw new TypeError("OAuth clientAuthMethod must be client_secret_post or client_secret_basic");
	}
	for (const field of ["scope", "resource"]) {
		if (oauth[field] !== undefined && typeof oauth[field] !== "string") {
			throw new TypeError(`OAuth ${field} must be a string`);
		}
	}
	if (oauth.scope && oauth.resource) {
		throw new TypeError("OAuth scope and resource cannot both be configured");
	}
	let csrfTokenUrl;
	if (oauth.csrfTokenUrl !== undefined && typeof oauth.csrfTokenUrl !== "string") {
		throw new TypeError("OAuth csrfTokenUrl must be a string");
	}
	if (oauth.csrfTokenUrl) {
		try {
			csrfTokenUrl = new URL(oauth.csrfTokenUrl);
		} catch {
			throw new TypeError("OAuth csrfTokenUrl must be a valid HTTPS URL");
		}
		if (csrfTokenUrl.protocol !== "https:" || csrfTokenUrl.origin !== new URL(configuration.host).origin ||
			csrfTokenUrl.username || csrfTokenUrl.password || csrfTokenUrl.hash) {
			throw new TypeError("OAuth csrfTokenUrl must be an HTTPS URL on the configured API origin");
		}
	}
	return {
		...oauth,
		tokenUrl: tokenUrl.href,
		clientId: oauth.clientId.trim(),
		clientAuthMethod,
		...(csrfTokenUrl ? { csrfTokenUrl: csrfTokenUrl.href } : {})
	};
}

async function getOAuthToken(configuration) {
	const oauth = oauthConfiguration(configuration);
	if (!oauth) return null;
	const secret = envGet(oauth.clientSecretEnv);
	if (typeof secret !== "string" || !secret) {
		throw new TypeError(`Environment variable ${oauth.clientSecretEnv} is not set`);
	}
	const key = JSON.stringify([
		configuration.id, oauth.tokenUrl, oauth.clientId, oauth.clientSecretEnv,
		oauth.clientAuthMethod, oauth.scope || "", oauth.resource || ""
	]);
	const cached = oauthTokens.get(key);
	if (cached && cached.expiresAt > Date.now()) return cached.accessToken;
	const pending = oauthTokenRequests.get(key);
	if (pending) return await pending;

	const generation = oauthGeneration;
	const form = new URLSearchParams({ grant_type: "client_credentials" });
	const headers = {
		"Accept": "application/json",
		"Content-Type": "application/x-www-form-urlencoded"
	};
	if (oauth.clientAuthMethod === "client_secret_basic") {
		const encodeCredential = (value) => new URLSearchParams({ value }).toString().slice(6);
		const credentials = `${encodeCredential(oauth.clientId)}:${encodeCredential(secret)}`;
		headers.Authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
	} else {
		form.set("client_id", oauth.clientId);
		form.set("client_secret", secret);
	}
	if (oauth.scope) form.set("scope", oauth.scope);
	if (oauth.resource) form.set("resource", oauth.resource);
	const request = (async () => {
		let response;
		try {
			response = await fetch(oauth.tokenUrl, {
				method: "POST",
				headers,
				body: form.toString(),
				redirect: "error",
				signal: AbortSignal.timeout(apiFetchTimeoutMs())
			});
		} catch (error) {
			throw new Error("OAuth token request failed", { cause: error });
		}
		if (!response.ok) {
			throw new Error(`OAuth token request failed with status ${response.status}`);
		}
		let token;
		try {
			token = await response.json();
		} catch (error) {
			throw new Error("OAuth token response was not valid JSON", { cause: error });
		}
		if (!token || typeof token.access_token !== "string" || !token.access_token) {
			throw new TypeError("OAuth token response did not contain an access_token");
		}
		if (token.token_type && String(token.token_type).toLowerCase() !== "bearer") {
			throw new TypeError("OAuth token response must use the Bearer token type");
		}
		const lifetime = Number(token.expires_in);
		const expiresAt = Number.isFinite(lifetime) && lifetime > 0
			? Date.now() + Math.max(0, lifetime - Math.min(60, lifetime * 0.1)) * 1000
			: 0;
		if (expiresAt > Date.now() && generation === oauthGeneration) {
			oauthTokens.set(key, { accessToken: token.access_token, expiresAt });
		}
		return token.access_token;
	})();
	oauthTokenRequests.set(key, request);
	try {
		return await request;
	} finally {
		if (oauthTokenRequests.get(key) === request) {
			oauthTokenRequests.delete(key);
		}
	}
}

async function apiRequestHeaders(configuration) {
	const headers = new Headers({
		"Accept": "application/json",
		"Content-Type": configuration.contentType || "application/json"
	});
	const token = await getOAuthToken(configuration);
	if (token) headers.set("Authorization", `Bearer ${token}`);
	return headers;
}

async function apiActionHeaders(configuration, method) {
	const headers = await apiRequestHeaders(configuration);
	const oauth = oauthConfiguration(configuration);
	if (!oauth?.csrfTokenUrl || ["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase())) {
		return headers;
	}
	const csrfResponse = await fetch(oauth.csrfTokenUrl, {
		method: "GET",
		headers: new Headers([...headers, ["X-CSRF-Token", "Fetch"]]),
		redirect: "error",
		signal: AbortSignal.timeout(apiFetchTimeoutMs())
	});
	if (!csrfResponse.ok) {
		throw new Error(`API CSRF token request failed with status ${csrfResponse.status}`);
	}
	const csrfToken = csrfResponse.headers.get("x-csrf-token");
	if (!csrfToken || csrfToken.toLowerCase() === "required") {
		throw new Error("API CSRF token response did not contain a token");
	}
	headers.set("X-CSRF-Token", csrfToken);
	const setCookies = typeof csrfResponse.headers.getSetCookie === "function"
		? csrfResponse.headers.getSetCookie()
		: [csrfResponse.headers.get("set-cookie")].filter(Boolean);
	const cookies = setCookies.map((cookie) => cookie.split(";", 1)[0]).filter(Boolean);
	if (cookies.length) headers.set("Cookie", cookies.join("; "));
	return headers;
}

function connectorErrorMessage(error) {
	if (error instanceof AggregateError && !error.message && error.errors.length)
		return error.errors.map(connectorErrorMessage).join("; ");
	if (error instanceof Error)
		return error.message || error.code || error.name;
	return String(error);
}

function clearOAuthCacheForConnector(id) {
	for (const key of oauthTokens.keys()) {
		try {
			if (JSON.parse(key)[0] === id) oauthTokens.delete(key);
		} catch {
			// Ignore malformed cache keys
		}
	}
	for (const key of oauthTokenRequests.keys()) {
		try {
			if (JSON.parse(key)[0] === id) oauthTokenRequests.delete(key);
		} catch {
			// Ignore malformed cache keys
		}
	}
	oauthGeneration++;
}

function connectorReloadErrorMessages(error) {
	if (error instanceof AggregateError && error.errors.length) {
		return error.errors.flatMap(connectorReloadErrorMessages);
	}
	const message = connectorErrorMessage(error);
	return message ? [message] : [];
}

function createConnectorReloadError(message, { cause, errors } = {}) {
	const reloadError = errors ? new AggregateError(errors, message) : new Error(message, { cause });
	reloadError.code = "STW_CONNECTOR_RELOAD_FAILED";
	return reloadError;
}

function assertConnectorId(id) {
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id) || reservedConnectorIds.has(id)) {
		throw new TypeError("Invalid or reserved connector ID");
	}
}

function validateConnectorIdentities(configurations) {
	if (!Array.isArray(configurations)) throw new TypeError("Connector configuration must be a JSON array");
	const ids = new Set();
	for (const configuration of configurations) {
		if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) {
			throw new TypeError("Each connector configuration must be an object");
		}
		assertConnectorId(configuration.id);
		if (typeof configuration.name !== "string" || !configuration.name.trim()) {
			throw new TypeError(`Connector "${configuration.id}" requires a name`);
		}
		if (configuration.language !== void 0) {
			try {
				normalizeConnectorLanguage(configuration.language);
			} catch {
				throw new TypeError(`Connector "${configuration.id}" has an invalid language: ${configuration.language}`);
			}
		}
		if (ids.has(configuration.id)) throw new TypeError(`Duplicate connector ID: ${configuration.id}`);
		ids.add(configuration.id);
	}
}

class STWConnectors {
	static connectors = new Map();
	static #initializationPromise = null;
	static #initializationError = null;
	static #connectorErrors = new Map();
	static #sqlReconnectPromises = new Map();
	static connectorConfigs = new Map();
	static async getConfigurations() {
		const path = envGet("CONNECTORS") || "./.data/connectors.json";
		try {
			const configurations = JSON.parse(await readFile(path, "utf8"));
			validateConnectorIdentities(configurations);
			return configurations.map(configuration => ({
				...configuration,
				language: normalizeConnectorLanguage(configuration.language)
			}));
		} catch (error) {
			if (isNotFoundError(error)) return [];
			throw error;
		}
	}
	static async saveConfigurations(configurations, options = {}) {
		validateConnectorIdentities(configurations);
		const targetId = typeof options?.targetId === "string" && options.targetId.length > 0
			? options.targetId
			: null;
		const path = envGet("CONNECTORS") || "./.data/connectors.json";
		await mkdir(dirname(path), { recursive: true });
		let previousConfiguration;
		try {
			previousConfiguration = await readFile(path, "utf8");
		} catch (error) {
			if (!isNotFoundError(error)) throw error;
			previousConfiguration = null;
		}
		await writeFile(path, JSON.stringify(configurations, null, 2));
		if (targetId !== null) {
			const nextRaw = configurations.find((item) => item.id === targetId);
			if (!this.#initializationPromise) {
				try {
					await this.initialize();
					if (this.#initializationError) throw this.#initializationError;
					if (nextRaw && this.#connectorErrors.has(targetId)) {
						throw this.#connectorErrors.get(targetId);
					}
					return;
				} catch (error) {
					await this.#rollbackSavedConfigurations(path, previousConfiguration, error, true);
				}
			}
			await this.#initializationPromise;
			const previousConnector = this.connectors.get(targetId);
			if (!nextRaw) {
				this.connectors.delete(targetId);
				this.connectorConfigs.delete(targetId);
				this.#connectorErrors.delete(targetId);
				this.#sqlReconnectPromises.delete(targetId);
				clearOAuthCacheForConnector(targetId);
				if (isDatabaseConnection(previousConnector)) {
					try {
						await closeDatabaseConnection(previousConnector);
					} catch (closeError) {
						console.warn(
							`Connector "${targetId}" closed with error after deletion: ${connectorErrorMessage(closeError)}`
						);
					}
				}
				return;
			}
			let settings;
			let nextEntry;
			try {
				({ settings, entry: nextEntry } = await this.#createRuntimeConnector(nextRaw));
			} catch (error) {
				const wrapped = new Error(
					`Connector "${targetId}" failed to initialize: ${connectorErrorMessage(error)}`,
					{ cause: error }
				);
				await this.#rollbackSavedConfigurations(path, previousConfiguration, wrapped, false);
			}
			if (SQL_CONNECTOR_TYPES.has(settings.type) || settings.type === "mongodb") {
				this.connectorConfigs.set(targetId, settings);
			} else {
				this.connectorConfigs.delete(targetId);
			}
			this.connectors.set(targetId, nextEntry);
			this.#connectorErrors.delete(targetId);
			this.#sqlReconnectPromises.delete(targetId);
			clearOAuthCacheForConnector(targetId);
			if (isDatabaseConnection(previousConnector)) {
				try {
					await closeDatabaseConnection(previousConnector);
				} catch (closeError) {
					console.warn(
						`Previous connection for connector "${targetId}" closed with error: ${connectorErrorMessage(closeError)}`
					);
				}
			}
			return;
		}
		try {
			await this.resetRuntime();
			await this.initialize(true);
		} catch (error) {
			await this.#rollbackSavedConfigurations(path, previousConfiguration, error, true);
		}
	}
	static async #rollbackSavedConfigurations(path, previousConfiguration, error, reloadRuntime) {
		const details = connectorReloadErrorMessages(error).join("; ");
		let resetError;
		if (reloadRuntime) {
			try {
				await this.resetRuntime();
			} catch (error2) {
				resetError = error2;
			}
		}
		try {
			if (previousConfiguration === null) {
				await rm(path);
			} else {
				await writeFile(path, previousConfiguration);
			}
			if (reloadRuntime) await this.initialize();
		} catch (restoreError) {
			throw createConnectorReloadError(
				details
					? `${details} (previous configuration could not be restored)`
					: "Connector reload failed and the previous configuration could not be restored",
				{ errors: [error, ...resetError === void 0 ? [] : [resetError], restoreError] }
			);
		}
		if (resetError !== void 0) {
			throw createConnectorReloadError(
				details
					? `${details} (previous configuration restored, but a connection did not close cleanly)`
					: "Connector reload failed; the previous configuration was restored but a connection did not close cleanly",
				{ errors: [error, resetError] }
			);
		}
		throw createConnectorReloadError(
			details
				? `${details} (previous configuration restored)`
				: "Connector reload failed; the previous configuration was restored",
			{ cause: error }
		);
	}
	static async #createRuntimeConnector(rawSettings) {
		const settings = resolveConnectorConfiguration(rawSettings);
		let entry;
		switch (settings.type) {
			case "api":
			case "imap":
			case "smtp":
			case "node":
			case "fs":
				entry = settings;
				break;
			case "mysql":
			case "postgres":
			case "mssql":
			case "mongodb":
				entry = await this.connectDatabase(settings);
				break;
			default:
				throw new TypeError(`Unsupported connector type: ${settings.type}`);
		}
		return { settings, entry };
	}
	static async resetRuntime() {
		const closeErrors = [];
		for (const connector of this.connectors.values()) {
			if (isDatabaseConnection(connector)) {
				try {
					await closeDatabaseConnection(connector);
				} catch (error) {
					closeErrors.push(error);
				}
			}
		}
		this.connectors.clear();
		this.#sqlReconnectPromises.clear();
		oauthTokens.clear();
		oauthTokenRequests.clear();
		oauthGeneration++;
		this.connectorConfigs.clear();
		this.#connectorErrors.clear();
		this.#initializationError = null;
		this.#initializationPromise = null;
		if (closeErrors.length > 0) {
			throw new AggregateError(closeErrors, "One or more database connections could not be closed");
		}
	}
	static async initialize(strict = false) {
		if (!this.#initializationPromise) {
			this.#initializationPromise = (async () => {
				let connectors = [];
				try {
					connectors = JSON.parse(readFileSync(envGet("CONNECTORS") || "./.data/connectors.json", "utf8"));
					validateConnectorIdentities(connectors);
				} catch (error) {
					this.#initializationError = error;
					console.error(
						`Error reading connectors.json: ${error instanceof Error ? error.message : String(error)}`
					);
					return;
				}
				for (const rawSettings of connectors) {
					try {
						const settings = resolveConnectorConfiguration(rawSettings);
						if (SQL_CONNECTOR_TYPES.has(settings.type) || settings.type === "mongodb") {
							this.connectorConfigs.set(settings.id, settings);
						}
						switch (settings.type) {
							case "api":
								this.connectors.set(settings.id, settings);
								break;
							case "imap":
							case "smtp":
								this.connectors.set(settings.id, settings);
								break;
							case "node":
								this.connectors.set(settings.id, settings);
								break;
							case "fs":
								this.connectors.set(settings.id, settings);
								break;
							case "mysql":
							case "postgres":
							case "mssql":
							case "mongodb": {
								const connection = await this.connectDatabase(settings);
								this.connectors.set(settings.id, connection);
								break;
							}
							default:
								throw new TypeError(`Unsupported connector type: ${settings.type}`);
						}
					} catch (error) {
						this.#connectorErrors.set(rawSettings.id, new Error(
							`Connector "${rawSettings.id}" failed to initialize: ${connectorErrorMessage(error)}`,
							{ cause: error }
						));
						console.error(
							`Error processing connector configuration: ${connectorErrorMessage(error)}`
						);
						continue;
					}
				}
			})();
		}
		await this.#initializationPromise;
		if (strict && this.#initializationError) throw this.#initializationError;
		if (strict && this.#connectorErrors.size)
			throw new AggregateError([...this.#connectorErrors.values()], "One or more connectors failed to initialize");
	}
	static resolveConfiguration(configuration) {
		return resolveConnectorConfiguration(configuration);
	}
	static async connectDatabase(settings) {
		const resolved = settings && "connection" in settings && !settings.host
			? resolveConnectorConfiguration(settings)
			: settings;
		return await createDatabaseConnection(resolved);
	}
	static async reconnectAll() {
		let resetError;
		try {
			await this.resetRuntime();
		} catch (error) {
			resetError = error;
		}
		let initializationError;
		try {
			await this.initialize(true);
		} catch (error) {
			initializationError = error;
		}
		if (resetError && initializationError) {
			throw new AggregateError([resetError, initializationError], "Reconnect completed with errors");
		}
		if (resetError) throw resetError;
		if (initializationError) throw initializationError;
		return { reconnected: true };
	}
	static async query(session, connector, query, options) {
		const content = connector === "wbol"
			? { connector, query: "$", params: query }
			: { connector, query, params: "" };
		return await this.execute(session, content, options);
	}
	static async command(session, content) {
		return await this.withContent(content, () => this.execute(session, content, { throwOnError: true }));
	}
	static withContent(content, callback) {
		return connectorContext.run(content, callback);
	}
	static areaRequirement(area, session) {
		if (!(area?.metadata instanceof Map)) return undefined;
		const localized = localizedValue(area.metadata, session, area.getLocalizationDefaultLanguage?.(session));
		const values = localized ? [localized, ...area.metadata.values()] : [...area.metadata.values()];
		for (const value of new Set(values)) {
			if (!value) continue;
			const spec = JSON.parse(value)?.requires?.connector;
			if (spec === undefined) continue;
			if (!spec || typeof spec !== "object" || Array.isArray(spec))
				throw new TypeError(`Invalid connector requirement on area "${area.uuid}"`);
			assertConnectorId(spec.name);
			if (spec.kind !== "sql" || typeof spec.ddl !== "string" || !spec.ddl.trim() ||
				!Array.isArray(spec.tables) || !spec.tables.length ||
				spec.tables.some(name => typeof name !== "string" || !name.trim()) ||
				(spec.views !== undefined && (!Array.isArray(spec.views) ||
					spec.views.some(name => typeof name !== "string" || !name.trim()))))
				throw new TypeError(`Invalid PostgreSQL connector requirement on area "${area.uuid}"`);
			return spec;
		}
		return undefined;
	}
	static resolveConnectorId(connector, session) {
		if (!connector || reservedConnectorIds.has(connector)) return connector;
		let area = connectorContext.getStore();
		while (area && area.type !== "Area") area = area.parent;
		if (area) {
			const requirement = this.areaRequirement(area, session);
			if (requirement) {
				if (requirement?.name === connector) {
					const mapped = session?.portal?.connectors?.get(area.uuid);
					if (typeof mapped !== "string" || !mapped.trim())
						throw new Error(`Connector "${connector}" is not bound for area "${area.uuid}"`);
					const target = mapped.trim();
					const type = this.connectorConfigs.get(target)?.type || this.connectors.get(target)?.type;
					if (type !== "postgres")
						throw new Error(`Connector "${target}" for area "${area.uuid}" must be PostgreSQL`);
					return target;
				}
				const directType = this.connectorConfigs.get(connector)?.type || this.connectors.get(connector)?.type;
				if (SQL_CONNECTOR_TYPES.has(directType))
					throw new Error(`Area "${area.uuid}" uses connector "${requirement.name}", not "${connector}"`);
			}
			for (let ancestor = area.parent; ancestor; ancestor = ancestor.parent) {
				if (ancestor.type === "Area" && this.areaRequirement(ancestor, session)?.name === connector)
					throw new Error(`Area "${area.uuid}" must declare its own connector "${connector}"`);
			}
		}
		if (this.connectors.has(connector) || this.connectorConfigs.has(connector)) return connector;
		const portal = session?.portal;
		const mapped = portal?.connectors instanceof Map ? portal.connectors.get(connector) : undefined;
		if (typeof mapped === "string" && mapped.trim()) return mapped.trim();
		return connector;
	}
	static async listSqlConnectors() {
		await this.initialize();
		const result = [];
		for (const [id, cfg] of this.connectorConfigs.entries()) {
			if (!SQL_CONNECTOR_TYPES.has(cfg.type)) continue;
			const live = this.connectors.get(id);
			const error = this.#connectorErrors.get(id);
			result.push({
				id,
				name: cfg.name || id,
				type: cfg.type,
				connected: Boolean(live && SQL_CONNECTOR_TYPES.has(live.type)),
				...(error ? { error: error instanceof Error ? error.message : String(error) } : {})
			});
		}
		return result;
	}
	static async listTables(connector, session) {
		await this.initialize();
		const resolved = this.resolveConnectorId(connector, session);
		const connection = requireSqlConnection(resolved, this.connectors.get(resolved));
		let query;
		if (connection.type === "postgres") {
			query = "SELECT tablename AS table_name FROM pg_catalog.pg_tables WHERE schemaname = current_schema() UNION ALL SELECT viewname AS table_name FROM pg_catalog.pg_views WHERE schemaname = current_schema()";
		} else if (connection.type === "mysql") {
			query = "SELECT table_name AS table_name FROM information_schema.tables WHERE table_schema = DATABASE()";
		} else {
			query = "SELECT name AS table_name FROM sys.tables";
		}
		const result = await this.executeSqlCommand(resolved, connection, query);
		return result.rows.map((row) => String(row.table_name ?? row.TABLE_NAME ?? "").toLowerCase()).filter(Boolean);
	}
	static async executeDdl(connector, ddl, session) {
		await this.initialize();
		const resolved = this.resolveConnectorId(connector, session);
		const connection = requireSqlConnection(resolved, this.connectors.get(resolved));
		const rawStatements = Array.isArray(ddl)
			? ddl
			: String(ddl || "").split(/;\s*(?:\r?\n|$)/);
		const statements = rawStatements
			.map((stmt) => String(stmt || "").trim().replace(/;+$/, "").trim())
			.filter(Boolean);
		if (!statements.length) {
			throw new TypeError("No DDL statements provided");
		}
		for (const statement of statements) {
			if (statement.includes(";")) {
				throw new TypeError("DDL statements must not contain embedded semicolons");
			}
			if (!/^(?:CREATE\s+(?:(?:UNIQUE|OR\s+REPLACE)\s+)?(?:TABLE|INDEX|VIEW)|ALTER\s+TABLE|IF\s+(?:NOT\s+)?EXISTS|IF\s+OBJECT_ID\s*\()/i.test(statement)) {
				throw new TypeError(`Unsupported DDL statement: ${statement.slice(0, 60)}`);
			}
			if (/^IF\b/i.test(statement) && /\b(?:DROP|DELETE|UPDATE|INSERT|TRUNCATE|EXEC|EXECUTE|GRANT|REVOKE)\b/i.test(statement)) {
				throw new TypeError(`Unsupported conditional DDL statement: ${statement.slice(0, 60)}`);
			}
		}
		for (const statement of statements) {
			if (connection.type === "mysql") {
				await connection.client.query(statement);
			} else if (connection.type === "postgres") {
				await connection.client.query(statement);
			} else {
				await connection.client.request().query(statement);
			}
		}
		return {
			connector: resolved,
			dialect: connection.type,
			executedStatements: statements.length
		};
	}
	static async executeBoundCommand(connector, query, values = [], session = undefined) {
		if (!connector) throw new TypeError("Connector ID is required");
		await this.initialize();
		const resolved = this.resolveConnectorId(connector, session);
		const connection = requireSqlConnection(resolved, this.connectors.get(resolved));
		return await this.executeSqlCommand(resolved, connection, query, values);
	}
	static async executeSqlCommand(name, connection, query, values = []) {
		try {
			return await executeSql(connection, query, values);
		} catch (error) {
			if (!isTransientSqlDisconnect(connection.type, error)) {
				throw error;
			}
			const reconnected = connection.type === "mysql"
				? await this.getMySqlConnection(name)
				: await this.reconnectSqlConnection(name, connection.type);
			if (!reconnected) throw error;
			return await executeSql(reconnected, query, values);
		}
	}
	static async reconnectSqlConnection(name, expectedType) {
		const connection = this.connectors.get(name);
		if (!connection || connection.type !== expectedType) return null;
		const existing = this.#sqlReconnectPromises.get(name);
		if (existing) return await existing;
		const label = expectedType === "postgres" ? "PostgreSQL" : expectedType === "mysql" ? "MySQL" : expectedType.toUpperCase();
		const promise = (async () => {
			try {
				await executeSql(connection, "SELECT 1");
				return connection;
			} catch {
				const settings = this.connectorConfigs.get(name);
				if (!settings) return null;
				try {
					const reconnected = await this.connectDatabase(settings);
					this.connectors.set(name, reconnected);
					await closeDatabaseConnection(connection).catch(() => {});
					return reconnected;
				} catch (error) {
					console.warn(`${label} reconnect failed for connector "${name}": ${connectorErrorMessage(error)}`);
					throw new Error(`Connector "${name}" failed to reconnect: ${connectorErrorMessage(error)}`, { cause: error });
				}
			}
		})();
		this.#sqlReconnectPromises.set(name, promise);
		try {
			return await promise;
		} finally {
			if (this.#sqlReconnectPromises.get(name) === promise) {
				this.#sqlReconnectPromises.delete(name);
			}
		}
	}
	static async getMySqlConnection(name) {
		return await this.reconnectSqlConnection(name, "mysql");
	}
	static async getType(connector, session = undefined) {
		if (connector === "node") return "node";
		await this.initialize();
		const resolved = this.resolveConnectorId(connector, session);
		const configuration = this.connectors.get(resolved);
		if (isDatabaseConnection(configuration)) return configuration.type;
		return configuration?.type ?? this.connectorConfigs.get(resolved)?.type ?? null;
	}
	static async supportsCrud(connector, session = undefined) {
		if (connector === "wbol" || connector === "assistant") return false;
		const type = await this.getType(connector, session);
		return SQL_CONNECTOR_TYPES.has(type) || type === "mongodb";
	}
	static async executeAction(session, connector, command, method, fields = {}) {
		if (!connector) throw new TypeError("Connector ID is required");
		if (connector === "wbol") {
			return await executeWbolConnector(session, command, method, fields);
		}
		if (connector === "assistant") {
			return await executeAssistantConnector(session, command, method, fields);
		}
		if (connector === "node") {
			return await executeNodeConnector({ id: "node", host: envGet("NODE_LAUNCHER") }, WBPL(command, session.placeholders, { escape: "backslash" }));
		}
		await this.initialize();
		const resolved = this.resolveConnectorId(connector, session);
		const configuration = this.connectors.get(resolved);
		if (isDatabaseConnection(configuration)) {
			if (configuration.type === "mongodb") {
				throw new TypeError("MongoDB writes must use stwinsert, stwupdate, or stwdelete");
			}
			const query = WBPL(command, session.placeholders);
			return await this.withContent(undefined, () => this.executeBoundCommand(resolved, query, [], session));
		}
		if (!configuration) throw new TypeError(`Connector "${connector}" is not configured`);
		if (configuration.type === "smtp") {
			if (method !== "POST") throw new TypeError("SMTP actions must use POST");
			return await executeSmtpAction(configuration, WBPL(command, session.placeholders), fields);
		}
		if (configuration.type === "node") {
			return await executeNodeConnector(configuration, WBPL(command, session.placeholders, { escape: "backslash" }));
		}
		if (configuration.type === "fs") {
			throw new TypeError("Filesystem connectors are read-only");
		}
		if (configuration.type === "api") {
			const base = new URL(configuration.host);
			const endpoint = new URL(WBPL(command, session.placeholders), base);
			if (endpoint.origin !== base.origin) {
				throw new TypeError("API action URL must use the configured connector origin");
			}
			const headers = await apiActionHeaders(configuration, method);
			const actionFields = { ...fields };
			const etagField = configuration.etagField;
			if (etagField !== undefined && (typeof etagField !== "string" || !etagField.trim())) {
				throw new TypeError("API etagField must be a non-empty string");
			}
			if (etagField && Object.hasOwn(actionFields, etagField)) {
				const etag = actionFields[etagField];
				if (typeof etag !== "string" || !etag.trim()) {
					throw new TypeError(`API ETag field "${etagField}" must contain a non-empty string`);
				}
				headers.set("If-Match", etag);
				delete actionFields[etagField];
			}
			const response = await fetch(endpoint, {
				method,
				headers,
				signal: AbortSignal.timeout(apiFetchTimeoutMs()),
				...(method === "GET" ? {} : { body: JSON.stringify(actionFields) })
			});
			if (!response.ok) {
				throw new Error(`API action failed with status ${response.status}`);
			}
			const text = await response.text();
			let data = {};
			if (text) {
				try {
					data = JSON.parse(text);
				} catch {
					data = { value: text };
				}
			}
			const rows = Array.isArray(data) ? data : [data];
			return {
				affectedRows: rows.length,
				fields: rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [],
				rows
			};
		}
		throw new TypeError(`Connector "${connector}" does not support actions`);
	}
	static async executeCrud(session, content, operation, submittedFields, keyField) {
		if (!["insert", "update", "delete"].includes(operation)) {
			throw new TypeError(`Unsupported CRUD operation: ${operation}`);
		}
		await this.initialize();
		const resolved = this.resolveConnectorId(content.connector, session);
		const connection = this.connectors.get(resolved);
		if (!isDatabaseConnection(connection)) {
			throw new TypeError(`Connector "${content.connector}" does not support database CRUD`);
		}
		const command = WBPL(content.query, session.placeholders, connection.type === "mongodb" ? { escape: "backslash" } : undefined);
		if (connection.type === "mongodb") {
			return await executeMongoCrud(connection, command, operation, submittedFields, keyField || "_id");
		}
		if (!keyField) throw new TypeError("SQL CUD actions require a configured key field");
		if (!/^\s*SELECT\b/i.test(command)) {
			const procedure = connection.type === "mssql" ? /^\s*EXEC(?:UTE)?\b/i : /^\s*CALL\b/i;
			if (!procedure.test(command)) {
				throw new TypeError("SQL CUD actions require a SELECT or a connector-specific stored-procedure call");
			}
			const recordKey = Object.entries(submittedFields).find(([name]) => name.toLowerCase() === keyField.toLowerCase())?.[1];
			if (operation !== "insert" && (recordKey === undefined || recordKey === "")) {
				throw new TypeError(`Missing key field: ${keyField}`);
			}
			const result = await this.withContent(undefined, () => this.executeBoundCommand(resolved, command, [], session));
			const firstRow = result.rows[0];
			const insertedKey = firstRow && firstRow[result.fields[0]];
			if (operation === "insert" && (insertedKey === undefined || insertedKey === null || insertedKey === "")) {
				throw new TypeError("Insert procedure executed but did not return the new key in the first column of its first row");
			}
			return {
				fields: submittedFields,
				affectedRows: result.affectedRows,
				keyValue: operation === "insert" ? insertedKey : recordKey
			};
		}
		return await executeSqlCrud(
			connection,
			command,
			operation,
			submittedFields,
			keyField,
			(query, values) => this.withContent(undefined, () => this.executeBoundCommand(resolved, query, values, session))
		);
	}
	static async execute(session, content, { throwOnError = false } = {}) {
		if (!content.connector) {
			return { affectedRows: 0, fields: [], rows: [{}] };
		}
		let records = { affectedRows: 0, fields: [], rows: [{}] };
		let connectorType;
		try {
			if (content.connector === "node") {
				connectorType = "node";
				return await executeNodeConnector({ id: "node", host: envGet("NODE_LAUNCHER") }, WBPL(content.query, session.placeholders, { escape: "backslash" }));
			}
			if (content.connector === "wbol") {
				return await executeWbolConnector(session, content.params, "GET", {}, content.query);
			}
			if (content.connector === "assistant") {
				return await executeAssistantConnector(session, content.params, "GET", {}, content.query);
			}
			if (content.connector === "json") {
				const json = JSON.parse(content.query);
				const rows = Array.isArray(json) ? json : [json];
				return {
					affectedRows: rows.length,
					fields: rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [],
					rows
				};
			}
			await this.initialize();
			const resolvedConnector = this.resolveConnectorId(content.connector, session);
			const configuration = STWConnectors.connectors.get(resolvedConnector) || {};
			if (!configuration.type) {
				const initializationError = this.#connectorErrors.get(resolvedConnector) || this.#initializationError;
				if (initializationError) throw initializationError;
			}
			connectorType = configuration.type;
			if ("type" in configuration && configuration.type === "api") {
				records = await fetchAPIData(session, content, configuration);
			} else if (configuration.type === "imap") {
				return await executeImapQuery(session, configuration, content.query);
			} else if (configuration.type === "fs") {
				return await executeFsQuery(session, configuration, content.query);
			} else if (configuration.type === "node") {
				records = await executeNodeConnector(configuration, WBPL(content.query, session.placeholders, { escape: "backslash" }));
			} else if (isDatabaseConnection(configuration)) {
				const command = WBPL(content.query, session.placeholders, configuration.type === "mongodb" ? { escape: "backslash" } : undefined);
				if (configuration.type === "mongodb") {
					records = await executeMongoQuery(configuration, command);
				} else if (configuration.type === "mysql") {
					try {
						records = await this.executeSqlCommand(resolvedConnector, configuration, command);
					} catch (error) {
						if (throwOnError) throw error;
						const message = error instanceof Error ? error.message : String(error);
						console.warn(`MySQL query failed for connector "${resolvedConnector}": ${message}`);
						records = { affectedRows: 0, fields: [], rows: [] };
					}
				} else if (configuration.type === "postgres") {
					records = await this.executeSqlCommand(resolvedConnector, configuration, command);
				} else {
					records = await executeSql(configuration, command);
				}
			} else if (throwOnError) throw new TypeError(`Connector "${content.connector}" is not configured`);
		} catch (error) {
			if (throwOnError || connectorType === "node") throw error;
			console.warn(
				`Connector error for connector "${content.connector}": ${error instanceof Error ? error.message : String(error)}`
			);
			records = { affectedRows: 0, fields: [], rows: [{}] };
		}
		return records;
	}
}
async function executeNodeConnector(configuration, script) {
	let output;
	if (isDeployed()) {
		if (typeof configuration.host !== "string" || !isAbsolute(configuration.host)) {
			throw new TypeError(`Node connector "${configuration.id}" requires an absolute launcher path in ${configuration.id === "node" ? "NODE_LAUNCHER" : "host"}`);
		}
		const env = {};
		for (const name of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP"]) {
			if (process.env[name] !== undefined) env[name] = process.env[name];
		}
		output = await runCommand(configuration.host, [], { input: script, env, timeoutMs: 30000 });
	} else {
		output = await runCommand(process.execPath, [], { input: script });
	}
	if (output.code !== 0) {
		throw new Error(output.stderr.trim() || `Node launcher exited with code ${output.code}`);
	}
	const stdout = output.stdout.trim();
	if (!stdout) return { affectedRows: 0, fields: [], rows: [] };
	let parsed;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		const rows = stdout.split(/\r?\n/).map((value, index) => ({ line: index + 1, value }));
		return { affectedRows: rows.length, fields: ["line", "value"], rows };
	}
	const rows = (Array.isArray(parsed) ? parsed : [parsed])
		.map((row) => row !== null && typeof row === "object" && !Array.isArray(row) ? row : { value: row });
	return { affectedRows: rows.length, fields: rows.length ? Object.keys(rows[0]) : [], rows };
}
const SQL_CONNECTOR_TYPES = new Set(["mysql", "postgres", "mssql"]);
function isDatabaseConnection(value) {
	return value !== null && typeof value === "object" && (SQL_CONNECTOR_TYPES.has(value.type) || value.type === "mongodb");
}
function requireSqlConnection(name, connection) {
	if (!isDatabaseConnection(connection) || !SQL_CONNECTOR_TYPES.has(connection.type)) {
		throw new TypeError(`Connector "${name}" is not a configured SQL database connector`);
	}
	return connection;
}
async function createDatabaseConnection(settings) {
	if (settings.passwordEnv && (typeof settings.password !== "string" || !settings.password)) {
		throw new TypeError(`Environment variable ${settings.passwordEnv} is not set`);
	}
	switch (settings.type) {
		case "mysql": {
			const client = createPool({
				host: settings.host,
				port: settings.port ?? 3306,
				user: settings.user,
				password: settings.password,
				database: settings.database,
				waitForConnections: true,
				connectionLimit: 10,
				queueLimit: 0,
				enableKeepAlive: true,
				keepAliveInitialDelay: 0,
				connectTimeout: 10000
			});
			try {
				await client.query("SELECT 1");
			} catch (error) {
				await client.end().catch(() => {});
				throw error;
			}
			return { type: settings.type, client };
		}
		case "postgres": {
			const client = new Pool({
				host: settings.host,
				port: settings.port ?? 5432,
				user: settings.user,
				password: settings.password,
				database: settings.database,
				max: 10,
				idleTimeoutMillis: 30000,
				connectionTimeoutMillis: 10000,
				keepAlive: true
			});
			client.on("error", (error) => {
				console.warn(`PostgreSQL pool error for connector "${settings.id ?? settings.database}": ${connectorErrorMessage(error)}`);
			});
			try {
				await client.query("SELECT 1");
			} catch (error) {
				await client.end().catch(() => {});
				throw error;
			}
			return { type: settings.type, client };
		}
		case "mssql": {
			const windowsAuth = settings.windowsAuth === true;
			let driver = sql;
			if (windowsAuth) {
				try {
					driver = (await import("mssql/msnodesqlv8.js")).default;
				} catch (error) {
					if (error?.code === "MODULE_NOT_FOUND" && /^Cannot find module 'msnodesqlv8'/.test(error.message))
						throw new Error("SQL Server integrated authentication requires msnodesqlv8; it is not included in standard Linux installations or the Docker image", { cause: error });
					throw error;
				}
			}
			const config = windowsAuth
				? {
					connectionString: [
						`Driver=${quoteOdbcValue(settings.odbcDriver ?? "ODBC Driver 18 for SQL Server")}`,
						`Server=${quoteOdbcValue(settings.port ? `${settings.host},${settings.port}` : settings.host)}`,
						`Database=${quoteOdbcValue(settings.database)}`,
						"Trusted_Connection=Yes",
						"TrustServerCertificate=Yes"
					].join(";")
				}
				: {
					server: settings.host,
					port: settings.port ?? 1433,
					database: settings.database,
					user: settings.user,
					password: settings.password
				};
			const client = await new driver.ConnectionPool(config).connect();
			return { type: settings.type, client };
		}
		case "mongodb": {
			const uri = /^(mongodb(?:\+srv)?:\/\/)/i.test(settings.host)
				? settings.host
				: `mongodb://${settings.host}`;
			const client = new MongoClient(uri, settings.user
				? { auth: { username: settings.user, password: settings.password ?? "" } }
				: {});
			await client.connect();
			return { type: settings.type, client, database: client.db(settings.database) };
		}
		default:
			throw new TypeError(`Unsupported database connector type: ${settings.type}`);
	}
}
function quoteOdbcValue(value) {
	return `{${value.replaceAll("}", "}}")}}`;
}
async function closeDatabaseConnection(connection) {
	if (connection.type === "mysql") await connection.client.end();
	else if (connection.type === "postgres") await connection.client.end();
	else if (connection.type === "mssql") await connection.client.close();
	else if (connection.type === "mongodb") await connection.client.close();
}
async function executeSql(connection, query, values = []) {
	if (connection.type === "mysql") {
		const [result, fields] = await connection.client.execute(query, values);
		const procedureResult = Array.isArray(result) &&
			(Array.isArray(result[0]) || Array.isArray(fields?.[0]) ||
				result.length === 1 && result[0]?.affectedRows !== undefined && !fields?.[0]);
		const rows = procedureResult ? (Array.isArray(result[0]) ? result[0] : []) : Array.isArray(result) ? result : [];
		const resultFields = procedureResult ? (Array.isArray(fields?.[0]) ? fields[0] : []) : fields;
		const status = procedureResult ? result.at(-1) : result;
		return {
			affectedRows: Array.isArray(status) ? rows.length : Number(status?.affectedRows ?? rows.length),
			insertId: Array.isArray(status) ? 0 : status?.insertId ?? 0,
			fields: (resultFields ?? []).map((field) => field.name),
			rows
		};
	}
	if (connection.type === "postgres") {
		const result = await connection.client.query(query, values);
		return {
			affectedRows: Number(result.rowCount ?? result.rows.length),
			insertId: 0,
			fields: (result.fields ?? []).map((field) => field.name),
			rows: result.rows
		};
	}
	const request = connection.client.request();
	values.forEach((value, index) => request.input(`p${index}`, value));
	const result = await request.query(query);
	const rows = result.recordset ?? [];
	return {
		affectedRows: Number(result.rowsAffected?.reduce((total, count) => total + count, 0) ?? rows.length),
		insertId: 0,
		fields: rows.length ? Object.keys(rows[0]) : Object.keys(result.recordset?.columns ?? {}),
		rows
	};
}
async function executeSqlCrud(connection, command, operation, submittedFields, keyField, execute = executeSql) {
	const table = getTableFromQuery(command);
	if (!/^[A-Za-z0-9_$]+$/.test(keyField)) throw new TypeError("Invalid SQL key field");
	const select = command.trim().replace(/;+\s*$/, "");
	const metadataQuery = `SELECT * FROM (${select}) AS stw_cud_fields WHERE 1 = 0`;
	const tableInfo = await execute(metadataQuery);
	const columns = new Map(tableInfo.fields.map((column) => [column.toLowerCase(), column]));
	const canonicalKey = columns.get(keyField.toLowerCase()) ?? keyField;
	columns.set(keyField.toLowerCase(), canonicalKey);
	const fields = {};
	for (const [name, value] of Object.entries(submittedFields)) {
		const column = columns.get(name.toLowerCase());
		if (column) fields[column] = value;
	}
	let query;
	let values;
	let recordKey;
	if (operation === "insert") {
		recordKey = canonicalKey ? fields[canonicalKey] : void 0;
		if (recordKey === "") delete fields[canonicalKey];
		const names = Object.keys(fields);
		const placeholders = names.map((_, index) => sqlPlaceholder(connection.type, index));
		const output = connection.type === "mssql" && canonicalKey
			? ` OUTPUT INSERTED.${quoteIdentifier(canonicalKey, connection.type)}`
			: "";
		query = names.length
			? `INSERT INTO ${quoteIdentifier(table, connection.type)} (${names.map((name) => quoteIdentifier(name, connection.type)).join(", ")})${output} VALUES (${placeholders.join(", ")})`
			: connection.type === "mysql"
				? `INSERT INTO ${quoteIdentifier(table, connection.type)} () VALUES ()`
				: `INSERT INTO ${quoteIdentifier(table, connection.type)}${output} DEFAULT VALUES`;
		if (connection.type === "postgres" && canonicalKey) {
			query += ` RETURNING ${quoteIdentifier(canonicalKey, connection.type)}`;
		}
		values = names.map((name) => fields[name]);
	} else {
		recordKey = Object.entries(submittedFields).find(([name]) => name.toLowerCase() === canonicalKey.toLowerCase())?.[1];
		if (recordKey === void 0 || recordKey === "") throw new TypeError(`Missing key field: ${canonicalKey}`);
		if (operation === "update") {
			delete fields[canonicalKey];
			const names = Object.keys(fields);
			if (!names.length) throw new TypeError("No submitted fields to update");
			query = `UPDATE ${quoteIdentifier(table, connection.type)} SET ${names.map((name, index) => `${quoteIdentifier(name, connection.type)} = ${sqlPlaceholder(connection.type, index)}`).join(", ")} WHERE ${quoteIdentifier(canonicalKey, connection.type)} = ${sqlPlaceholder(connection.type, names.length)}`;
			values = [...names.map((name) => fields[name]), recordKey];
		} else {
			query = `DELETE FROM ${quoteIdentifier(table, connection.type)} WHERE ${quoteIdentifier(canonicalKey, connection.type)} = ${sqlPlaceholder(connection.type, 0)}`;
			values = [recordKey];
		}
	}
	const result = await execute(query, values);
	const generatedKey = result.rows[0]?.[canonicalKey] ?? result.insertId;
	return {
		fields,
		affectedRows: result.affectedRows,
		keyValue: operation === "insert" && (recordKey === void 0 || recordKey === "")
			? generatedKey ?? ""
			: recordKey
	};
}
async function executeMongoCrud(connection, command, operation, submittedFields, keyField) {
	const specification = parseMongoCommand(command);
	const collection = connection.database.collection(specification.collection);
	const fields = { ...submittedFields };
	const recordKey = fields[keyField];
	if (operation === "insert") {
		if (fields[keyField] === "") delete fields[keyField];
		if (!Object.keys(fields).length) throw new TypeError("No submitted fields to insert");
		const result = await collection.insertOne(fields);
		return {
			fields,
			affectedRows: result.acknowledged ? 1 : 0,
			keyValue: recordKey !== void 0 && recordKey !== "" ? recordKey : result.insertedId
		};
	}
	if (recordKey === void 0 || recordKey === "") throw new TypeError(`Missing key field: ${keyField}`);
	const keyValue = keyField === "_id" && /^[a-f\d]{24}$/i.test(recordKey) ? new ObjectId(recordKey) : recordKey;
	const filter = { ...specification.filter, [keyField]: keyValue };
	if (operation === "update") {
		delete fields[keyField];
		if (!Object.keys(fields).length) throw new TypeError("No submitted fields to update");
		const result = await collection.updateOne(filter, { $set: fields });
		return { fields, affectedRows: result.modifiedCount, keyValue: recordKey };
	}
	const result = await collection.deleteOne(filter);
	return { fields: {}, affectedRows: result.deletedCount, keyValue: recordKey };
}
async function executeMongoQuery(connection, command) {
	const specification = parseMongoCommand(command);
	let cursor = connection.database.collection(specification.collection).find(specification.filter, {
		projection: specification.projection,
		sort: specification.sort
	});
	if (specification.limit !== void 0) cursor = cursor.limit(specification.limit);
	const rows = await cursor.toArray();
	return {
		affectedRows: rows.length,
		fields: rows.length && rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [],
		rows
	};
}
function parseMongoCommand(command) {
	let specification;
	try {
		specification = BSON.EJSON.parse(command);
	} catch (error) {
		throw new TypeError("MongoDB connector queries must be JSON objects", { cause: error });
	}
	if (!specification || typeof specification !== "object" || Array.isArray(specification)) {
		throw new TypeError("MongoDB connector queries must be JSON objects");
	}
	if (typeof specification.collection !== "string" || !specification.collection.trim()) {
		throw new TypeError("MongoDB connector queries require a collection name");
	}
	for (const key of ["filter", "projection", "sort"]) {
		if (specification[key] !== void 0 && (!specification[key] || typeof specification[key] !== "object" || Array.isArray(specification[key]))) {
			throw new TypeError(`MongoDB query ${key} must be an object`);
		}
	}
	if (specification.limit !== void 0 && (!Number.isInteger(specification.limit) || specification.limit < 0)) {
		throw new TypeError("MongoDB query limit must be a non-negative integer");
	}
	return {
		collection: specification.collection,
		filter: specification.filter ?? {},
		projection: specification.projection,
		sort: specification.sort,
		limit: specification.limit
	};
}
function sqlPlaceholder(type, index) {
	return type === "postgres" ? `$${index + 1}` : type === "mssql" ? `@p${index}` : "?";
}
function getTableFromQuery(query) {
	const identifier = "(?:`[^`]+`|\"[^\"]+\"|\\[[^\\]]+\\]|[A-Za-z0-9_$]+)";
	const match = new RegExp(`^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(${identifier}(?:\\s*\\.\\s*${identifier}){0,2})([\\s\\S]*)$`, "i").exec(query ?? "");
	if (!match) {
		throw new TypeError("CUD actions require a SELECT query with a single table source");
	}
	const table = match[1].split(".").map((part) => part.trim().replace(/^(?:`([^`]+)`|"([^"]+)"|\[([^\]]+)\])$/, "$1$2$3")).join(".");
	if (!table.split(".").every((part) => /^[A-Za-z0-9_$]+$/.test(part))) {
		throw new TypeError("The SELECT query contains an unsupported table identifier");
	}
	if (/^\s*(?:(?:AS\s+)?[A-Za-z0-9_$]+)?\s*(?:,|\bJOIN\b)/i.test(match[2])) {
		throw new TypeError("CUD actions require a SELECT query with a single table source");
	}
	return table;
}
function quoteIdentifier(identifier, type) {
	return identifier.split(".").map((part) => {
		if (type === "mssql") return `[${part.replaceAll("]", "]]")}]`;
		if (type === "postgres") return `"${part.replaceAll("\"", "\"\"")}"`;
		return `\`${part.replaceAll("`", "``")}\``;
	}).join(".");
}
async function fetchAPIData(session, content, connector) {
	const query = WBPL(content.query, session.placeholders, { escape: "backslash" });
	const expr = jsonata(query);
	const url = resolveApiUrl(connector.host, WBPL(content.params, session.placeholders));
	const baseOrigin = new URL(connector.host).origin;
	const visited = new Set([new URL(url).href]);
	const response = await fetch(url, {
		headers: await apiRequestHeaders(connector),
		signal: AbortSignal.timeout(apiFetchTimeoutMs())
	});
	if (!response.ok) throw new Error(`API query failed with status ${response.status}`);
	let json = await response.json();
	const page = getODataPage(json);
	if (page?.nextLink) {
		const rows = [...page.rows];
		let nextLink = page.nextLink;
		let pageCount = 1;
		while (nextLink) {
			if (pageCount >= MAX_API_PAGES) {
				throw new Error(`OData response exceeded the ${MAX_API_PAGES}-page limit`);
			}
			const nextUrl = new URL(nextLink, url);
			if (nextUrl.origin !== baseOrigin) {
				throw new TypeError("OData nextLink must use the configured connector origin");
			}
			if (visited.has(nextUrl.href)) {
				throw new TypeError("OData pagination returned a repeated nextLink");
			}
			visited.add(nextUrl.href);
			const nextResponse = await fetch(nextUrl, {
				headers: await apiRequestHeaders(connector),
				signal: AbortSignal.timeout(apiFetchTimeoutMs())
			});
			if (!nextResponse.ok) throw new Error(`API query failed with status ${nextResponse.status}`);
			const nextJson = await nextResponse.json();
			const nextPage = getODataPage(nextJson);
			if (!nextPage) throw new TypeError("OData page did not contain a result collection");
			rows.push(...nextPage.rows);
			nextLink = nextPage.nextLink;
			pageCount++;
		}
		json = mergeODataPages(json, rows);
	}
	json = expr.evaluate(json);
	if (json instanceof Promise) {
		json = await json;
	}
	if (Array.isArray(json)) {
		return new Promise(
			(resolve) => resolve({
				affectedRows: json.length,
				fields: json.length && json[0] && typeof json[0] === "object" ? Object.keys(json[0]) : [],
				rows: Array.isArray(json) ? json : [json]
			})
		);
	}

	function getODataPage(json) {
		if (json && Array.isArray(json.value)) {
			return { rows: json.value, nextLink: json["@odata.nextLink"] || "" };
		}
		if (json?.d && Array.isArray(json.d.results)) {
			return { rows: json.d.results, nextLink: json.d.__next || "" };
		}
		return null;
	}

	function mergeODataPages(firstPage, rows) {
		if (Array.isArray(firstPage.value)) {
			const result = { ...firstPage, value: rows };
			delete result["@odata.nextLink"];
			return result;
		}
		const result = { ...firstPage, d: { ...firstPage.d, results: rows } };
		delete result.d.__next;
		return result;
	}
	return new Promise(
		(resolve) => resolve({
			affectedRows: 1,
			fields: json && typeof json === "object" && !Array.isArray(json) ? Object.keys(json) : [],
			rows: Array.isArray(json) ? json : [json]
		})
	);
}
async function executeWbolConnector(session, command, method, fields = {}, query) {
	const resource = WBPL(command, session.placeholders);
	if (typeof resource !== "string" || !resource.startsWith("/") || resource.startsWith("//")) {
		throw new TypeError("WBOL connector resources must start with a single slash");
	}
	let body = fields;
	if (method === "PATCH" && Object.hasOwn(fields, "uuid")) {
		const target = new URL(`http://wbol.internal${resource}`).pathname.slice(1);
		if (fields.uuid !== target) throw new TypeError("Submitted UUID does not match the WBOL resource");
		body = { ...fields };
		delete body.uuid;
	}
	const request = new Request(`http://wbol.internal/wbol${resource}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(method === "GET" ? {} : { body: JSON.stringify(body) })
	});
	const { handleWbolApi } = await import("./stwWBOLApi.js");
	const response = await handleWbolApi(request, session);
	const text = await response.text();
	let data;
	try {
		data = text ? JSON.parse(text) : {};
	} catch {
		throw new TypeError("WBOL API returned invalid JSON");
	}
	if (!response.ok) {
		throw new Error(typeof data?.error === "string" ? data.error : `WBOL API request failed with status ${response.status}`);
	}
	if (query !== undefined) {
		data = await jsonata(WBPL(query, session.placeholders, { escape: "backslash" })).evaluate(data, {
			stwlogin: session.user,
			stwplaceholder: (name) => {
				const value = session.placeholders?.get(String(name ?? ""));
				return value === undefined || value === null ? "" : String(value);
			}
		});
	}
	const keyValue = method !== "GET" && data && typeof data === "object" && !Array.isArray(data)
		? (data.uuid ?? data.id ?? data.role ?? data.user)
		: undefined;
	const rows = data === undefined ? [] : Array.isArray(data) ? data : [data];
	return {
		affectedRows: rows.length,
		fields: rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [],
		rows,
		...(keyValue !== undefined ? { keyValue } : {})
	};
}
async function executeAssistantConnector(session, command, method, fields = {}, query) {
	const resource = WBPL(command, session.placeholders);
	if (typeof resource !== "string" || !resource.startsWith("/") || resource.startsWith("//")) {
		throw new TypeError("Assistant connector resources must start with a single slash");
	}
	const { executeAssistant } = await import("./stwAssistant.js");
	let data = await executeAssistant(session, resource, method, fields);
	if (query !== undefined) data = await jsonata(WBPL(query, session.placeholders, { escape: "backslash" })).evaluate(data);
	const rows = data === undefined ? [] : Array.isArray(data) ? data : [data];
	return {
		affectedRows: rows.length,
		fields: rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [],
		rows
	};
}
export {
	STWConnectors, assertConnectorId, inferConnectorType, normalizeConnectorLanguage, parseConnectorConnection, resolveApiUrl, resolveConnectorConfiguration, suggestedConnectorLanguages
};
