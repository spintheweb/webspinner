/**
 * @fileoverview Manages Studio assistant conversations, webbase.wbol context,
 * schema-only connector inspection, and change proposals.
 *
 * @author Copilot
 * @module stwAssistant
 * @license AGPL-3.0-or-later
 */
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { envGet, envSet, readBooleanSetting } from "./stwConfig.js";
import { handleWbolApi } from "./stwWBOLApi.js";
import { STWSecurity } from "./stwSecurity.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWContent } from "../stwElements/stwContent.js";
import {
	applyPersistentProposal,
	captureRevision,
	captureWebbaseRevision,
	isWebbaseElement,
	validateChanges,
	validateCreates,
	validateMoves
} from "./stwAssistantPersistence.js";
import { canDevelopElement } from "./stwWebbaselets.js";
import { broadcastStudioTreeChange } from "./stwStudioEvents.js";
import { collectConnectorSchemas, searchConnectorSchemas, searchConnectorSchemasLive } from "./stwConnectorSchema.js";
import { collectPeerBlueprints, fetchPeerBlueprint, listPeers, readPeers } from "./stwAgentPeers.js";
import { localizedValue } from "./stwLocalization.js";
import { secureResponse } from "./stwResponse.js";

const proposalKey = "stwAssistantProposal";
const historyKey = "stwAssistantHistory";
const schemaKey = "stwAssistantSchemas";
const peerBlueprintsKey = "stwAssistantPeerBlueprints";
const SCHEMA_TTL_MS = 5 * 60 * 1000;
const MAX_CHAT_PAYLOAD_BYTES = 48000;
const DEFAULT_CLOUD_PAYLOAD_BYTES = 512000;
const ASSISTANT_HEALTH_TIMEOUT_MS = 1500;
const ASSISTANT_START_TIMEOUT_MS = 6000;
const ASSISTANT_START_POLL_MS = 150;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const ASSISTANT_ENV_PASS = [
	"PATH", "SystemRoot", "WINDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "NODE_ENV",
	"STW_ASSISTANT_PROVIDER", "STW_ASSISTANT_MODEL", "GEMINI_API_KEY", "GEMINI_API_BASE",
	"STW_ASSISTANT_LOG", "STW_ASSISTANT_MAX_REQUEST_BYTES", "OLLAMA_HOST", "OLLAMA_NO_CLOUD",
	"STW_ASSISTANT_KNOWLEDGE", "STW_TRAINING_KNOWLEDGE_DIR"
];

let managedAssistant = null;
let assistantStartPromise = null;
let assistantCleanupRegistered = false;

function isManagedAssistantAlive() {
	return Boolean(managedAssistant?.child && managedAssistant.child.exitCode === null && !managedAssistant.child.killed);
}

function registerAssistantCleanup() {
	if (assistantCleanupRegistered) return;
	assistantCleanupRegistered = true;
	const cleanup = () => {
		if (isManagedAssistantAlive()) {
			try {
				managedAssistant.child.kill();
			} catch {
			}
		}
	};
	process.once("exit", cleanup);
}

function resolveAssistantEndpoint() {
	const rawUrl = (envGet("STW_ASSISTANT_URL") || "").trim();
	if (rawUrl) {
		let parsed;
		try {
			parsed = new URL(rawUrl);
		} catch {
			throw new TypeError("Invalid STW_ASSISTANT_URL");
		}
		if (!["http:", "https:"].includes(parsed.protocol)) {
			throw new TypeError("STW_ASSISTANT_URL must use http or https");
		}
		const baseUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
		const port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
		return {
			baseUrl,
			port,
			isLoopback: LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()),
			customUrl: rawUrl
		};
	}
	const port = Number(envGet("STW_ASSISTANT_PORT") || 11435);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid assistant port");
	return {
		baseUrl: `http://127.0.0.1:${port}`,
		port,
		isLoopback: true,
		customUrl: ""
	};
}

function isAutostartEnabled() {
	const raw = (envGet("STW_ASSISTANT_AUTOSTART") || "").trim().toLowerCase();
	if (!raw) return true;
	return !["false", "0", "no", "off"].includes(raw);
}

function assistantScriptPath() {
	const configured = (envGet("STW_ASSISTANT_SCRIPT") || "").trim();
	if (configured) {
		const resolved = resolve(configured);
		return existsSync(resolved) ? resolved : "";
	}
	const candidates = [
		fileURLToPath(new URL("../../assistant/server.js", import.meta.url)),
		fileURLToPath(new URL("../../../assistant/server.js", import.meta.url))
	];
	return candidates.find((candidate) => existsSync(candidate)) || "";
}

function buildAssistantEnv(port, token) {
	const env = {
		STW_ASSISTANT_TOKEN: token,
		STW_ASSISTANT_PORT: String(port)
	};
	for (const key of ASSISTANT_ENV_PASS) {
		const value = envGet(key);
		if (value !== undefined && String(value) !== "") env[key] = String(value);
	}
	return env;
}

async function probeAssistantHealth(fetchImpl = fetch) {
	let endpoint;
	try {
		endpoint = resolveAssistantEndpoint();
	} catch (error) {
		return {
			running: false,
			status: "misconfigured",
			managed: isManagedAssistantAlive(),
			pid: isManagedAssistantAlive() ? managedAssistant.child.pid : null,
			endpoint: "",
			isLoopback: true,
			error: error instanceof Error ? error.message : String(error)
		};
	}
	const token = (envGet("STW_ASSISTANT_TOKEN") || "").trim();
	const headers = token ? { Authorization: `Bearer ${token}` } : {};
	try {
		const response = await fetchImpl(`${endpoint.baseUrl}/health`, {
			method: "GET",
			headers,
			signal: AbortSignal.timeout(ASSISTANT_HEALTH_TIMEOUT_MS)
		});
		if (response.status === 401) {
			return {
				running: false,
				status: "unauthorized",
				managed: isManagedAssistantAlive(),
				pid: isManagedAssistantAlive() ? managedAssistant.child.pid : null,
				endpoint: endpoint.baseUrl,
				isLoopback: endpoint.isLoopback,
				error: "Assistant token mismatch (HTTP 401)"
			};
		}
		if (!response.ok) {
			return {
				running: false,
				status: "error",
				managed: isManagedAssistantAlive(),
				pid: isManagedAssistantAlive() ? managedAssistant.child.pid : null,
				endpoint: endpoint.baseUrl,
				isLoopback: endpoint.isLoopback,
				error: `Assistant health check returned HTTP ${response.status}`
			};
		}
		const data = await response.json().catch(() => ({}));
		return {
			running: true,
			status: "running",
			managed: isManagedAssistantAlive(),
			pid: isManagedAssistantAlive() ? managedAssistant.child.pid : null,
			endpoint: endpoint.baseUrl,
			isLoopback: endpoint.isLoopback,
			liveProvider: typeof data.provider === "string" ? data.provider : "",
			liveModel: typeof data.model === "string" ? data.model : "",
			ollamaUrl: typeof data.ollamaUrl === "string" ? data.ollamaUrl : "",
			knowledge: data.knowledge,
			error: ""
		};
	} catch (error) {
		return {
			running: false,
			status: "stopped",
			managed: false,
			pid: null,
			endpoint: endpoint.baseUrl,
			isLoopback: endpoint.isLoopback,
			error: error instanceof Error ? error.message : String(error)
		};
	}
}

async function stopManagedAssistant() {
	if (assistantStartPromise) {
		try {
			await assistantStartPromise;
		} catch {
		}
	}
	if (!isManagedAssistantAlive()) {
		managedAssistant = null;
		return { stopped: false, wasManaged: false };
	}
	const child = managedAssistant.child;
	await new Promise((resolveStop) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolveStop();
		};
		child.once("exit", finish);
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
			}
			finish();
		}, 2000);
		try {
			child.kill();
		} catch {
			finish();
		}
	});
	managedAssistant = null;
	return { stopped: true, wasManaged: true };
}

async function startManagedAssistant({ fetchImpl = fetch, spawnImpl = spawn, timeoutMs = ASSISTANT_START_TIMEOUT_MS, pollMs = ASSISTANT_START_POLL_MS } = {}) {
	if (assistantStartPromise) return assistantStartPromise;
	assistantStartPromise = (async () => {
		const endpoint = resolveAssistantEndpoint();
		if (!endpoint.isLoopback) {
			throw new Error(`Cannot auto-start a remote assistant (${endpoint.baseUrl}); start it on that host`);
		}
		const token = (envGet("STW_ASSISTANT_TOKEN") || "").trim();
		if (!token || token.length < 32) {
			throw new Error("STW_ASSISTANT_TOKEN is not configured (must be at least 32 characters)");
		}
		const { provider } = assistantProviderConfig();
		if (provider === "gemini" && !(envGet("GEMINI_API_KEY") || "").trim()) {
			throw new Error("GEMINI_API_KEY is required when STW_ASSISTANT_PROVIDER=gemini");
		}
		const scriptPath = assistantScriptPath();
		if (!scriptPath) {
			throw new Error("Local assistant service (assistant/server.js) was not found");
		}
		const existing = await probeAssistantHealth(fetchImpl);
		if (existing.running) return existing;
		if (existing.status === "unauthorized") throw new Error(existing.error);

		registerAssistantCleanup();
		const env = buildAssistantEnv(endpoint.port, token);
		const child = spawnImpl(process.execPath, [scriptPath], {
			cwd: dirname(scriptPath),
			env,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true
		});
		let stderr = "";
		let exitDetail = "";
		child.stderr?.on("data", (chunk) => {
			stderr = (stderr + chunk.toString("utf8")).slice(-2000);
		});
		child.on("error", (error) => {
			exitDetail = error instanceof Error ? error.message : String(error);
		});
		child.on("exit", (code, signal) => {
			if (managedAssistant?.child === child) managedAssistant = null;
			if (!exitDetail) {
				exitDetail = stderr.trim() || `Assistant exited early (code ${code ?? "null"}${signal ? `, signal ${signal}` : ""})`;
			}
		});
		managedAssistant = { child, port: endpoint.port, startedAt: Date.now() };

		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			if (exitDetail) {
				managedAssistant = null;
				throw new Error(`Failed to start AI assistant: ${exitDetail}`);
			}
			const health = await probeAssistantHealth(fetchImpl);
			if (health.running) return health;
			if (health.status === "unauthorized") {
				await stopManagedAssistant();
				throw new Error(health.error);
			}
			await new Promise((r) => setTimeout(r, pollMs));
		}
		try {
			child.kill();
		} catch {
		}
		managedAssistant = null;
		const suffix = stderr.trim() ? `: ${stderr.trim()}` : "";
		throw new Error(`Timed out waiting for AI assistant on ${endpoint.baseUrl}${suffix}`);
	})();
	try {
		return await assistantStartPromise;
	} finally {
		assistantStartPromise = null;
	}
}

async function ensureAssistantRunning({ fetchImpl = fetch, spawnImpl = spawn } = {}) {
	const health = await probeAssistantHealth(fetchImpl);
	if (health.running) return health;
	if (health.status === "unauthorized" || health.status === "misconfigured") {
		throw new Error(health.error);
	}
	if (!health.isLoopback) {
		throw new Error(`AI assistant at ${health.endpoint} is unreachable`);
	}
	if (!isAutostartEnabled()) {
		throw new Error("AI assistant is not running and STW_ASSISTANT_AUTOSTART is disabled");
	}
	return startManagedAssistant({ fetchImpl, spawnImpl });
}

function assistantProviderConfig() {
	const explicit = (envGet("STW_ASSISTANT_PROVIDER") || "").trim().toLowerCase();
	const provider = explicit || (envGet("GEMINI_API_KEY") ? "gemini" : "ollama");
	const model = (envGet("STW_ASSISTANT_MODEL") || "").trim()
		|| (provider === "gemini" ? "gemini-4-hydrogen" : "qwen2.5-coder:7b");
	return { provider, model };
}

function configuredMaxChatBytes(provider) {
	const raw = Number(envGet("STW_ASSISTANT_MAX_BYTES"));
	if (Number.isFinite(raw) && raw >= 8192) return Math.floor(raw);
	return provider === "gemini" ? DEFAULT_CLOUD_PAYLOAD_BYTES : MAX_CHAT_PAYLOAD_BYTES;
}

function parsePrivacyScore(metadataText) {
	if (typeof metadataText !== "string" || !metadataText.trim()) return 0;
	try {
		const parsed = JSON.parse(metadataText);
		const value = Number(parsed?.privacy);
		return Number.isFinite(value) ? value : 0;
	} catch {
		return 0;
	}
}

function redactForCloudPrivacy(webbase, element, maxPrivacy) {
	if (!Number.isFinite(maxPrivacy)) return { webbase, element };
	const redactItem = (item) => {
		if (!item || parsePrivacyScore(item.metadata) <= maxPrivacy) return item;
		const copy = { ...item, redactedByPrivacy: true };
		delete copy.query;
		delete copy.layout;
		delete copy.metadata;
		delete copy.params;
		return copy;
	};
	return {
		element: redactItem(element),
		webbase: webbase
			? { ...webbase, elements: (webbase.elements || []).map(redactItem) }
			: webbase
	};
}

function truncateText(value, maxChars) {
	if (typeof value !== "string" || value.length <= maxChars) return value;
	return `${value.slice(0, maxChars)}… [truncated ${value.length - maxChars} chars]`;
}

function compactWebbaseForModel(webbase, selectedUuid, { includeCode = true, codeLimit = 400, metaLimit = 200 } = {}) {
	if (!webbase) return null;
	return {
		locale: webbase.locale,
		langs: webbase.langs,
		webbaseName: webbase.webbaseName,
		elements: (webbase.elements || []).map((item) => {
			const compact = {
				uuid: item.uuid,
				type: item.type,
				...(item.subtype ? { subtype: item.subtype } : {}),
				name: item.name,
				...(item.slug ? { slug: item.slug } : {}),
				path: item.path,
				...(item.parentUuid ? { parentUuid: item.parentUuid } : {}),
				...(item.section ? { section: item.section } : {}),
				...(item.sequence ? { sequence: item.sequence } : {}),
				...(item.cssClass ? { cssClass: item.cssClass } : {}),
				...(item.connector ? { connector: item.connector } : {}),
				...(item.params ? { params: item.params } : {}),
				...(item.redactedByPrivacy ? { redactedByPrivacy: true } : {})
			};
			if (includeCode && item.uuid !== selectedUuid) {
				if (metaLimit > 0 && item.metadata) compact.metadata = truncateText(item.metadata, metaLimit);
				if (item.query) {
					compact.query = item.connector === "json" && item.query.length > 240
						? `[inline json (${item.query.length} chars) omitted]`
						: truncateText(item.query, codeLimit);
				}
				if (item.layout) compact.layout = truncateText(item.layout, codeLimit);
				if (Array.isArray(item.options) && item.options.length) {
					compact.options = item.options.slice(0, 12).map((opt) => opt.ref || opt.name || "");
				}
			}
			return compact;
		})
	};
}

function formatTableSchema(table, maxCols) {
	const entry = { name: table.name };
	if (table.kind === "view") entry.kind = "view";
	if (table.comment) entry.comment = truncateText(table.comment, 120);
	const cols = Array.isArray(table.columns) ? table.columns : [];
	if (cols.length && maxCols > 0) {
		const shown = cols.slice(0, maxCols).map((col) => {
			const parts = [col.name, col.type];
			if (col.pk) parts.push("PK");
			const text = parts.filter(Boolean).join(" ");
			return col.nullable ? `${text}?` : text;
		});
		if (cols.length > maxCols) shown.push(`+${cols.length - maxCols} cols`);
		entry.columns = shown.join(", ");
	}
	if (Array.isArray(table.foreignKeys) && table.foreignKeys.length && maxCols > 0) {
		entry.foreignKeys = table.foreignKeys.slice(0, 20).map((fk) => `${fk.column}->${fk.refTable}.${fk.refColumn}`);
	}
	return entry;
}

function compactConnectorsForModel(connectors, referencedIds, { refMaxTables = 60, refMaxCols = 40, otherMaxTables = 30, otherMaxCols = 20 } = {}) {
	if (!Array.isArray(connectors)) return null;
	return connectors.map((conn) => {
		const isRef = referencedIds.has(conn.id);
		const maxTables = isRef ? refMaxTables : otherMaxTables;
		const maxCols = isRef ? refMaxCols : otherMaxCols;
		const entry = {
			id: conn.id,
			name: conn.name,
			type: conn.type,
			language: conn.language
		};
		if (conn.description) entry.description = conn.description;
		if (conn.host) entry.host = conn.host;
		if (conn.contentType) entry.contentType = conn.contentType;
		if (conn.endpoints) entry.endpoints = conn.endpoints;
		if (conn.fields) entry.fields = conn.fields;
		if (conn.actions) entry.actions = conn.actions;
		if (conn.schemaError) entry.schemaError = conn.schemaError;
		if (typeof conn.totalTables === "number") entry.totalTables = conn.totalTables;
		if (conn.truncated) entry.truncated = true;
		if (Array.isArray(conn.tables)) {
			entry.tables = conn.tables.slice(0, maxTables).map((t) => formatTableSchema(t, maxCols));
			if (conn.tables.length > maxTables) entry.totalTables = conn.tables.length;
		}
		if (Array.isArray(conn.collections)) {
			entry.collections = conn.collections.slice(0, maxTables).map((c) => formatTableSchema(c, maxCols));
			if (conn.collections.length > maxTables) entry.totalCollections = conn.collections.length;
		}
		return entry;
	});
}

function compactPeersForModel(peers, { includeLayout = true, layoutLimit = 300, metaLimit = 200, maxContents = 12 } = {}) {
	if (!Array.isArray(peers) || !peers.length) return undefined;
	return peers.map((peer) => {
		const entry = { id: peer.id, name: peer.name, url: peer.url };
		if (peer.error) {
			entry.error = peer.error;
			return entry;
		}
		const bp = peer.blueprint;
		if (!bp) return entry;
		if (bp.portal) {
			entry.portal = {
				name: bp.portal.name,
				locale: bp.portal.locale,
				...(bp.portal.governance ? { governance: bp.portal.governance } : {}),
				...(metaLimit > 0 && bp.portal.metadata ? { metadata: truncateText(bp.portal.metadata, metaLimit) } : {})
			};
		}
		if (bp.element) {
			entry.element = {
				type: bp.element.type,
				name: bp.element.name,
				path: bp.element.path,
				...(bp.element.governance ? { governance: bp.element.governance } : {}),
				...(metaLimit > 0 && bp.element.metadata ? { metadata: truncateText(bp.element.metadata, metaLimit) } : {}),
				...(Array.isArray(bp.element.children) && bp.element.children.length
					? {
						children: bp.element.children.slice(0, 20).map((child) => ({
							type: child.type,
							name: child.name,
							path: child.path,
							...(child.governance ? { governance: child.governance } : {}),
							...(metaLimit > 0 && child.metadata ? { metadata: truncateText(child.metadata, Math.min(metaLimit, 120)) } : {})
						}))
					}
					: {})
			};
		}
		if (Array.isArray(bp.contents) && bp.contents.length && maxContents > 0) {
			entry.contents = bp.contents.slice(0, maxContents).map((content) => ({
				subtype: content.subtype,
				name: content.name,
				path: content.path,
				...(content.section ? { section: content.section } : {}),
				...(content.governance ? { governance: content.governance } : {}),
				...(metaLimit > 0 && content.metadata ? { metadata: truncateText(content.metadata, metaLimit) } : {}),
				...(includeLayout && content.scaffolding?.layout ? { layout: truncateText(content.scaffolding.layout, layoutLimit) } : {}),
				...(content.scaffolding?.settings ? { settings: content.scaffolding.settings } : {}),
				...(content.scaffolding?.actions?.length ? { actions: content.scaffolding.actions } : {}),
				...(content.schema?.fields?.length ? { fields: content.schema.fields } : {}),
				...(content.schema?.syntheticExample && Object.keys(content.schema.syntheticExample).length
					? { syntheticExample: content.schema.syntheticExample }
					: {})
			}));
		}
		return entry;
	});
}

function buildChatPayload({ messages, element, webbase, connectors, peers, schemaCatalog }, maxBytes = MAX_CHAT_PAYLOAD_BYTES) {
	const selectedUuid = element?.uuid || "";
	const referencedIds = new Set((webbase?.elements || []).map((item) => item.connector).filter(Boolean));
	if (element?.connector) referencedIds.add(element.connector);

	const stages = maxBytes > MAX_CHAT_PAYLOAD_BYTES
		? [
			{
				webbase: { includeCode: true, codeLimit: 2000, metaLimit: 600 },
				conn: { refMaxTables: 120, refMaxCols: 60, otherMaxTables: 60, otherMaxCols: 30 },
				peers: { includeLayout: true, layoutLimit: 600, metaLimit: 400, maxContents: 25 }
			},
			{
				webbase: { includeCode: true, codeLimit: 800, metaLimit: 300 },
				conn: { refMaxTables: 80, refMaxCols: 40, otherMaxTables: 40, otherMaxCols: 20 },
				peers: { includeLayout: true, layoutLimit: 300, metaLimit: 200, maxContents: 12 }
			},
			{
				webbase: { includeCode: true, codeLimit: 400, metaLimit: 200 },
				conn: { refMaxTables: 60, refMaxCols: 40, otherMaxTables: 30, otherMaxCols: 20 },
				peers: { includeLayout: true, layoutLimit: 300, metaLimit: 200, maxContents: 12 }
			},
			{
				webbase: { includeCode: false },
				conn: { refMaxTables: 30, refMaxCols: 6, otherMaxTables: 15, otherMaxCols: 0 },
				peers: null
			}
		]
		: [
			{
				webbase: { includeCode: true, codeLimit: 400, metaLimit: 200 },
				conn: { refMaxTables: 60, refMaxCols: 40, otherMaxTables: 30, otherMaxCols: 20 },
				peers: { includeLayout: true, layoutLimit: 300, metaLimit: 200, maxContents: 12 }
			},
			{
				webbase: { includeCode: true, codeLimit: 240, metaLimit: 120 },
				conn: { refMaxTables: 40, refMaxCols: 20, otherMaxTables: 20, otherMaxCols: 8 },
				peers: { includeLayout: true, layoutLimit: 180, metaLimit: 100, maxContents: 6 }
			},
			{
				webbase: { includeCode: true, codeLimit: 160, metaLimit: 0 },
				conn: { refMaxTables: 30, refMaxCols: 10, otherMaxTables: 15, otherMaxCols: 0 },
				peers: { includeLayout: false, metaLimit: 80, maxContents: 4 }
			},
			{
				webbase: { includeCode: false },
				conn: { refMaxTables: 30, refMaxCols: 6, otherMaxTables: 15, otherMaxCols: 0 },
				peers: { includeLayout: false, metaLimit: 0, maxContents: 0 }
			},
			{
				webbase: { includeCode: false },
				conn: { refMaxTables: 20, refMaxCols: 0, otherMaxTables: 10, otherMaxCols: 0 },
				peers: null
			}
		];

	let payload;
	let serialized = "";
	for (const stage of stages) {
		const compactedPeers = stage.peers ? compactPeersForModel(peers, stage.peers) : undefined;
		payload = {
			messages,
			element,
			webbase: compactWebbaseForModel(webbase, selectedUuid, stage.webbase),
			connectors: compactConnectorsForModel(connectors, referencedIds, stage.conn),
			...(compactedPeers ? { peers: compactedPeers } : {}),
			...(Array.isArray(schemaCatalog) && schemaCatalog.length ? { schemaCatalog } : {})
		};
		serialized = JSON.stringify(payload);
		if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return serialized;
	}

	if (payload?.schemaCatalog) {
		delete payload.schemaCatalog;
		serialized = JSON.stringify(payload);
		if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return serialized;
	}

	for (let keep = Math.min(messages.length, 6); keep >= 1; keep--) {
		payload.messages = messages.slice(-keep);
		serialized = JSON.stringify(payload);
		if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return serialized;
	}
	return serialized;
}

function history(session) {
	let state = session.states.get(historyKey);
	if (!state) session.states.set(historyKey, state = { uuid: "", consent: false, messages: [] });
	return state;
}

function webbaseElement(session, uuid) {
	const element = STWIndex.get(uuid);
	if (!element || !canDevelopElement(session, element)) throw new Error("Element is unavailable");
	if (!isWebbaseElement(element)) throw new Error("Assistant only works on elements in webbase.wbol");
	return element;
}

function validateProposalAccess(session, creates, moves) {
	for (const create of creates) {
		if (!(typeof create.parentRefId === "string" && create.parentRefId.trim())) {
			webbaseElement(session, create.parentUuid.trim());
		}
	}
	for (const move of moves) {
		webbaseElement(session, move.uuid.trim());
		if (!(typeof move.parentRefId === "string" && move.parentRefId.trim())) {
			webbaseElement(session, move.parentUuid.trim());
		}
	}
}

function elementDisplayName(element, session) {
	const name = localizedValue(element?.name, session, element?.getLocalizationDefaultLanguage?.(session));
	return (typeof name === "string" && name.trim()) || element?.uuid || "";
}

function elementLocalizedString(element, map, session) {
	const value = localizedValue(map, session, element?.getLocalizationDefaultLanguage?.(session));
	if (typeof value === "string") return value;
	if (value && typeof value.wbll === "string") return value.wbll;
	return "";
}

function serializeWebbaseElement(element, session, path, parentUuid) {
	const name = elementDisplayName(element, session);
	const slug = elementLocalizedString(element, element.slug, session);
	const item = {
		uuid: element.uuid,
		type: element instanceof STWContent ? "Content" : element.type,
		name,
		path
	};
	if (element instanceof STWContent && element.type) item.subtype = element.type;
	if (slug) item.slug = slug;
	if (parentUuid) item.parentUuid = parentUuid;
	const metadata = elementLocalizedString(element, element.metadata, session);
	if (metadata) item.metadata = metadata;
	if (element instanceof STWContent) {
		if (element.section) item.section = element.section;
		if (element.sequence) item.sequence = element.sequence;
		if (element.cssClass) item.cssClass = element.cssClass;
		if (element.connector) item.connector = element.connector;
		if (element.params) item.params = element.params;
		if (element.query) item.query = element.query;
		const layout = elementLocalizedString(element, element.layout, session);
		if (layout) item.layout = layout;
		if (Array.isArray(element.options) && element.options.length) {
			item.options = element.options.map((opt) => ({
				ref: opt.ref || "",
				name: localizedValue(opt.name, session, element.getLocalizationDefaultLanguage(session)) || "",
				...(opt.parameters ? { parameters: opt.parameters } : {})
			}));
		}
	}
	return item;
}

function collectWebbaseContext(session) {
	const locale = session.placeholders?.get("@@stwlanguage") || "en";
	const portal = session.portal;
	if (!portal || !isWebbaseElement(portal)) {
		return { locale, langs: [], webbaseName: "", elements: [] };
	}
	const elements = [];
	const visit = (node, parentPath, parentUuid) => {
		if (!isWebbaseElement(node)) return;
		const slug = elementLocalizedString(node, node.slug, session);
		const path = !parentUuid
			? "/"
			: parentPath === "/"
				? `/${slug || node.uuid}`
				: `${parentPath}/${slug || node.uuid}`;
		if (canDevelopElement(session, node)) {
			elements.push(serializeWebbaseElement(node, session, path, parentUuid));
		}
		for (const child of node.children || []) {
			visit(child, path, node.uuid);
		}
	};
	visit(portal, "", "");
	return {
		locale,
		langs: Array.isArray(portal.langs) ? [...portal.langs] : [],
		webbaseName: elementDisplayName(portal, session),
		elements
	};
}

async function getPeerBlueprints(session, { refresh = false, peerIds, path = "/", fetchImpl = fetch } = {}) {
	const locale = session.placeholders?.get("@@stwlanguage") || "en";
	const cacheable = path === "/" && (!peerIds || !peerIds.length);
	const cached = session.states?.get(peerBlueprintsKey);
	if (cacheable && !refresh && cached && cached.locale === locale && Date.now() - cached.loadedAt < SCHEMA_TTL_MS) {
		return cached.peers;
	}
	const peers = await collectPeerBlueprints({ peerIds, path, locale, fetchImpl });
	if (cacheable) {
		session.states?.set(peerBlueprintsKey, { loadedAt: Date.now(), locale, peers });
	}
	return peers;
}

async function getConnectorSchemas(session, { refresh = false, webbase = null, collectSchemas = collectConnectorSchemas } = {}) {
	const cached = session.states?.get(schemaKey);
	if (!refresh && cached && Date.now() - cached.loadedAt < SCHEMA_TTL_MS) {
		return cached.schemas;
	}
	const connectorIds = webbase
		? new Set(webbase.elements.map((item) => item.connector).filter(Boolean))
		: undefined;
	const schemas = await collectSchemas({ connectorIds, initialize: refresh });
	session.states?.set(schemaKey, { loadedAt: Date.now(), schemas });
	return schemas;
}

function formatProposal(proposal, session) {
	if (!proposal || Date.now() > proposal.expires) return null;
	const element = proposal.uuid ? STWIndex.get(proposal.uuid) : null;
	const formatted = {
		id: proposal.id,
		uuid: proposal.uuid || "",
		elementName: proposal.elementName || (element ? elementDisplayName(element, session) : proposal.uuid || ""),
		elementType: proposal.elementType || (element ? element.type : ""),
		locale: proposal.locale,
		changes: Object.entries(proposal.changes || {}).map(([field, proposed]) => ({
			field,
			current: String(proposal.current?.[field] ?? ""),
			proposed: String(proposed)
		}))
	};
	if (Array.isArray(proposal.edits) && proposal.edits.length) {
		formatted.edits = proposal.edits.map((edit) => ({
			uuid: edit.uuid,
			elementName: edit.elementName,
			elementType: edit.elementType,
			changes: Object.entries(edit.changes || {}).map(([field, proposed]) => ({
				field,
				current: String(edit.current?.[field] ?? ""),
				proposed: String(proposed)
			}))
		}));
	}
	if (Array.isArray(proposal.moves) && proposal.moves.length) {
		formatted.moves = proposal.moves.map((move) => ({
			uuid: move.uuid,
			elementName: move.elementName,
			elementType: move.elementType,
			fromParentName: move.fromParentName,
			targetParentUuid: move.targetParentUuid,
			parentRefId: move.parentRefId || "",
			targetParentName: move.targetParentName,
			...(move.section !== undefined ? { section: move.section } : {}),
			...(move.sequence !== undefined ? { sequence: move.sequence } : {})
		}));
	}
	if (Array.isArray(proposal.creates) && proposal.creates.length) {
		formatted.creates = proposal.creates.map((item) => ({
			type: item.type,
			subtype: item.subtype || (item.type === "Content" ? "Text" : item.type),
			name: item.name,
			slug: item.slug,
			parentUuid: item.parentUuid || "",
			parentRefId: item.parentRefId || "",
			...(item.refId ? { refId: item.refId } : {}),
			...(item.section !== undefined ? { section: item.section } : {}),
			...(item.connector ? { connector: item.connector } : {}),
			...(Array.isArray(item.options) && item.options.length ? { optionsCount: item.options.length } : {})
		}));
	}
	return formatted;
}

async function sendFeedback(proposal, outcome, fetchImpl) {
	if (!proposal?.proposalId) return;
	try {
		const { baseUrl } = resolveAssistantEndpoint();
		await fetchImpl(`${baseUrl}/feedback`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${envGet("STW_ASSISTANT_TOKEN")}` },
			body: JSON.stringify({ id: proposal.proposalId, outcome }),
			signal: AbortSignal.timeout(5000)
		});
	} catch (error) {
		console.error("Could not report assistant feedback:", error.message);
	}
}

async function readElementContext(session, uuid) {
	const element = webbaseElement(session, uuid);
	const response = await handleWbolApi(new Request(`http://wbol.internal/wbol/${encodeURIComponent(uuid)}`), session);
	if (!response.ok) throw new Error("Selected element is unavailable");
	const data = await response.json();
	const context = Object.fromEntries(
		["uuid", "type", "subtype", "name", "slug", "cssClass", "section", "sequence", "metadata", "layout", "query", "params", "connector"]
			.filter((key) => data[key] !== undefined)
			.map((key) => [key, data[key]])
	);
	context.locale = session.placeholders.get("@@stwlanguage");
	return { element, context };
}

const activeChats = new WeakMap();

function cancelChat(session) {
	const controller = activeChats.get(session);
	if (!controller) return false;
	activeChats.delete(session);
	controller.abort(new Error("Assistant request cancelled"));
	return true;
}

async function chat(session, fields, fetchImpl, collectSchemas = collectConnectorSchemas, ensureRunning) {
	cancelChat(session);
	const controller = new AbortController();
	activeChats.set(session, controller);
	try {
		return await runChat(session, fields, fetchImpl, collectSchemas, ensureRunning, controller.signal);
	} finally {
		if (activeChats.get(session) === controller) activeChats.delete(session);
	}
}

async function runChat(session, fields, fetchImpl, collectSchemas, ensureRunning, signal) {
	const consented = fields.consent === "yes" || fields.consent === true;
	if (!consented) throw new TypeError("Confirm local context sharing first");
	const uuid = String(fields.uuid ?? "").trim();
	const message = String(fields.message ?? "").trim();
	if (uuid.length > 128 || !message || message.length > 12000) throw new TypeError("Invalid assistant request");
	const token = envGet("STW_ASSISTANT_TOKEN");
	if (!token || token.length < 32) throw new Error("STW_ASSISTANT_TOKEN is not configured");
	const { baseUrl } = resolveAssistantEndpoint();

	const { provider } = assistantProviderConfig();
	if (provider === "gemini") {
		const cloudFlag = (envGet("STW_ASSISTANT_CLOUD_OK") || "").trim().toLowerCase();
		if (cloudFlag === "false" || cloudFlag === "0" || cloudFlag === "no") {
			throw new Error("Cloud AI assistant is disabled; set STW_ASSISTANT_CLOUD_OK=true or use STW_ASSISTANT_PROVIDER=ollama");
		}
	}

	if (typeof ensureRunning === "function") {
		await ensureRunning({ fetchImpl });
	} else if (fetchImpl === fetch) {
		await ensureAssistantRunning({ fetchImpl });
	}
	signal.throwIfAborted();

	const state = history(session);
	state.consent = true;
	let context = null;
	let element = null;
	if (uuid) {
		({ element, context } = await readElementContext(session, uuid));
	}

	const rawWebbase = collectWebbaseContext(session);
	const maxPrivacyRaw = envGet("STW_ASSISTANT_MAX_CLOUD_PRIVACY");
	const maxPrivacy = provider === "gemini" && maxPrivacyRaw !== undefined && String(maxPrivacyRaw).trim() !== ""
		? Number(maxPrivacyRaw)
		: NaN;
	const { webbase, element: safeContext } = redactForCloudPrivacy(rawWebbase, context, maxPrivacy);
	const connectors = await getConnectorSchemas(session, { webbase: rawWebbase, collectSchemas });
	const peerIds = Array.isArray(fields.peerIds)
		? fields.peerIds.filter((id) => typeof id === "string" && id.trim())
		: undefined;
	const peerPath = typeof fields.peerPath === "string" && fields.peerPath.trim() ? fields.peerPath.trim() : "/";
	const configuredPeers = await listPeers();
	const peers = configuredPeers.length
		? await getPeerBlueprints(session, { peerIds, path: peerPath, fetchImpl })
		: [];
	signal.throwIfAborted();
	// A new exchange supersedes any pending, never-applied proposal.
	await sendFeedback(session.states.get(proposalKey), "rejected", fetchImpl);
	session.states.delete(proposalKey);

	const modelHistory = state.messages.map(({ role, content }) => ({ role, content }));
	const pending = [...modelHistory, { role: "user", content: message }].slice(-19);
	const maxBytes = configuredMaxChatBytes(provider);
	let payloadBody = buildChatPayload({
		messages: pending,
		element: safeContext,
		webbase,
		connectors,
		peers,
		...(provider === "gemini" ? { schemaCatalog: connectors, allowLiveSchemaSearch: true } : {})
	}, maxBytes);
	let result = null;
	for (let step = 0; step <= 4; step++) {
		const response = await fetchImpl(`${baseUrl}/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: payloadBody,
			signal: AbortSignal.any([signal, AbortSignal.timeout(185000)])
		}).catch((error) => {
			if (signal.aborted) throw signal.reason;
			throw error;
		});
		signal.throwIfAborted();
		if (!response.ok) throw new Error(`Assistant service error: ${(await response.text()).slice(0, 1000)}`);
		result = await response.json();
		signal.throwIfAborted();
		if (!result || !Array.isArray(result.pendingToolCalls) || !result.pendingToolCalls.length || !result.continuation || step === 4) {
			break;
		}
		const toolResults = [];
		for (const call of result.pendingToolCalls) {
			if (call?.name === "search_connector_schema") {
				const searchResult = await searchConnectorSchemasLive(connectors, call.arguments || {});
				toolResults.push({ id: call.id, name: call.name, response: searchResult });
			} else {
				toolResults.push({ id: call?.id, name: call?.name, response: { error: `Unsupported tool: ${call?.name}` } });
			}
		}
		signal.throwIfAborted();
		payloadBody = JSON.stringify({ continuation: result.continuation, toolResults });
	}
	if (!result || typeof result.answer !== "string" || !result.changes || typeof result.changes !== "object" || Array.isArray(result.changes)) {
		throw new Error("Assistant service returned an invalid response");
	}
	if (result.creates !== undefined && !Array.isArray(result.creates)) {
		throw new Error("Assistant service returned invalid creates");
	}
	if (result.edits !== undefined && !Array.isArray(result.edits)) {
		throw new Error("Assistant service returned invalid edits");
	}
	if (result.moves !== undefined && !Array.isArray(result.moves)) {
		throw new Error("Assistant service returned invalid moves");
	}
	let answer = result.answer;
	let proposal = null;
	const editMap = new Map();
	if (Object.keys(result.changes).length > 0) {
		const targetId = (typeof result.targetUuid === "string" && result.targetUuid.trim()) || uuid;
		if (!targetId) throw new TypeError("Proposal requires an element");
		editMap.set(targetId, { ...result.changes });
	}
	for (const item of result.edits || []) {
		const targetId = typeof item?.uuid === "string" ? item.uuid.trim() : "";
		if (!targetId || !item?.changes || typeof item.changes !== "object" || Array.isArray(item.changes)) {
			throw new TypeError("Invalid edit entry in proposal");
		}
		editMap.set(targetId, { ...(editMap.get(targetId) || {}), ...item.changes });
	}
	const hasEdits = editMap.size > 0;
	const hasCreates = Array.isArray(result.creates) && result.creates.length > 0;
	const hasMoves = Array.isArray(result.moves) && result.moves.length > 0;
	const locale = session.placeholders.get("@@stwlanguage");
	if (hasEdits || hasCreates || hasMoves) {
		const normalizedEdits = [];
		let createPlan = [];
		let movePlan = [];
		let webbaseRevision = null;
		let sourceError = "";
		if (hasEdits) {
			for (const [targetId, changes] of editMap) {
				let targetElement = element;
				let targetContext = context;
				if (!targetElement || targetElement.uuid !== targetId) {
					({ element: targetElement, context: targetContext } = await readElementContext(session, targetId));
				}
				validateChanges(targetElement, locale, changes);
				let elementHash = "";
				try {
					const rev = captureRevision(targetElement, { webbaseOnly: true });
					elementHash = rev.elementHash;
				} catch (error) {
					sourceError = sourceError || error.message;
				}
				normalizedEdits.push({
					uuid: targetElement.uuid,
					elementName: elementDisplayName(targetElement, session),
					elementType: targetElement.type,
					changes,
					current: targetContext,
					elementHash
				});
			}
		}
		if (hasCreates) {
			createPlan = validateCreates(session.portal, locale, result.creates);
		}
		if (hasMoves) {
			movePlan = validateMoves(session.portal, locale, result.moves, createPlan);
		}
		validateProposalAccess(session, hasCreates ? result.creates : [], hasMoves ? result.moves : []);
		try {
			webbaseRevision = captureWebbaseRevision();
		} catch (error) {
			sourceError = sourceError || error.message;
		}
		if (!sourceError && webbaseRevision) {
			const primaryEdit = normalizedEdits[0] || null;
			proposal = {
				id: randomUUID(),
				proposalId: typeof result.proposalId === "string" ? result.proposalId : "",
				uuid: primaryEdit?.uuid || "",
				elementName: primaryEdit?.elementName || "",
				elementType: primaryEdit?.elementType || "",
				locale,
				changes: primaryEdit ? primaryEdit.changes : {},
				current: primaryEdit ? primaryEdit.current : null,
				edits: normalizedEdits,
				creates: hasCreates ? result.creates : [],
				moves: movePlan.map((m) => ({
					uuid: m.uuid,
					elementName: elementDisplayName(m.element, session),
					elementType: m.type,
					fromParentUuid: m.element.parent?.uuid || "",
					fromParentName: m.element.parent ? elementDisplayName(m.element.parent, session) : "",
					targetParentUuid: m.targetParentUuid,
					parentRefId: m.targetParentRefId || "",
					targetParentName: m.targetParentName,
					...(m.section !== undefined ? { section: m.section } : {}),
					...(m.sequence !== undefined ? { sequence: m.sequence } : {})
				})),
				rawMoves: hasMoves ? result.moves : [],
				webbaseRevision,
				expires: Date.now() + 600000
			};
			signal.throwIfAborted();
			session.states.set(proposalKey, proposal);
		} else {
			answer += `\n(Cannot save this proposal: ${sourceError || "webbase.wbol is unavailable"})`;
		}
	}
	state.uuid = uuid;
	signal.throwIfAborted();
	const userEntry = { role: "user", content: message, ...(uuid ? { uuid, elementName: elementDisplayName(element, session) } : {}) };
	const assistantEntry = { role: "assistant", content: answer, ...(proposal ? { proposalId: proposal.id } : {}) };
	state.messages = [...state.messages, userEntry, assistantEntry].slice(-40);
	return { answer, proposal: formatProposal(proposal, session) };
}

async function apply(session, fetchImpl) {
	const proposal = session.states.get(proposalKey);
	if (!proposal || Date.now() > proposal.expires) throw new Error("Proposal expired or not found");
	if (session.placeholders.get("@@stwlanguage") !== proposal.locale) throw new Error("Language changed; request a new proposal");
	if (!session.portal.langs.includes(proposal.locale)) throw new Error("Language is no longer available");
	const edits = Array.isArray(proposal.edits) && proposal.edits.length
		? proposal.edits
		: (proposal.changes && Object.keys(proposal.changes).length
			? [{ uuid: proposal.uuid, elementName: proposal.elementName, changes: proposal.changes }]
			: []);
	const creates = Array.isArray(proposal.creates) ? proposal.creates : [];
	const rawMoves = Array.isArray(proposal.rawMoves) ? proposal.rawMoves : [];
	for (const edit of edits) webbaseElement(session, edit.uuid);
	validateProposalAccess(session, creates, rawMoves);
	const { created, moved, edited } = applyPersistentProposal(
		session.portal,
		proposal.locale,
		{ edits, creates, moves: rawMoves },
		proposal.webbaseRevision
	);
	const summaryParts = [];
	if (edited.length === 1) {
		summaryParts.push(`Applied changes to ${edits[0].elementName || edits[0].uuid}`);
	} else if (edited.length > 1) {
		summaryParts.push(`Applied changes to ${edited.length} elements`);
	}
	if (created.length) {
		summaryParts.push(`Created ${created.length} element${created.length === 1 ? "" : "s"}`);
	}
	if (moved.length) {
		summaryParts.push(`Moved ${moved.length} element${moved.length === 1 ? "" : "s"}`);
	}
	broadcastStudioTreeChange();
	await sendFeedback(proposal, "accepted", fetchImpl);
	session.states.delete(proposalKey);
	const message = `${summaryParts.join(" and ")} and saved to webbase.wbol.`;
	history(session).messages.push({ role: "assistant", content: message, status: "applied" });
}

async function reject(session, fetchImpl) {
	const proposal = session.states.get(proposalKey);
	if (!proposal) return;
	await sendFeedback(proposal, "rejected", fetchImpl);
	session.states.delete(proposalKey);
}

async function reset(session, fetchImpl) {
	cancelChat(session);
	await reject(session, fetchImpl);
	const state = history(session);
	state.messages = [];
	state.uuid = "";
}

/**
 * Serves the reserved `assistant` connector. Resources: GET /state, GET /history, GET /proposal,
 * POST /chat (uuid, message, consent), POST /cancel (aborts the running chat) and POST /apply.
 * State lives in the session.
 *
 * @returns {Promise<object[]>} Rows for the requested resource.
 */
async function executeAssistant(session, resource, method, fields = {}, fetchImpl = fetch) {
	if (!session.roles.includes("developer")) throw new Error("Developer access required");
	if (!readBooleanSetting("ALLOW_AI")) throw new Error("AI assistant is disabled; set ALLOW_AI=true to enable it");
	const route = `${method} ${resource}`;
	if (route === "GET /state") return [{ uuid: history(session).uuid }];
	if (route === "GET /history") {
		return history(session).messages.map(({ role, content }) => ({ role: role === "user" ? "You" : "Assistant", message: content }));
	}
	if (route === "GET /proposal") {
		const proposal = formatProposal(session.states.get(proposalKey), session);
		return proposal ? proposal.changes : [];
	}
	if (route === "POST /chat") {
		await chat(session, fields, fetchImpl);
		return [];
	}
	if (route === "POST /apply") {
		await apply(session, fetchImpl);
		return [];
	}
	if (route === "POST /reject") {
		await reject(session, fetchImpl);
		return [];
	}
	if (route === "POST /reset") {
		await reset(session, fetchImpl);
		return [];
	}
	throw new TypeError(`Unsupported assistant resource: ${route}`);
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
	return secureResponse(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "private, no-store",
			...extraHeaders
		}
	});
}

function summarizeScope(webbase, connectors, peers = []) {
	return {
		webbaseName: webbase.webbaseName,
		locale: webbase.locale,
		elements: webbase.elements.map((item) => ({
			uuid: item.uuid,
			type: item.type,
			subtype: item.subtype || "",
			name: item.name,
			path: item.path,
			connector: item.connector || ""
		})),
		connectors: connectors.map((conn) => ({
			id: conn.id,
			name: conn.name,
			type: conn.type,
			language: conn.language,
			tables: Array.isArray(conn.tables) ? conn.tables.length : 0,
			collections: Array.isArray(conn.collections) ? conn.collections.length : 0,
			...(conn.schemaError ? { schemaError: conn.schemaError } : {})
		})),
		peers: peers.map((peer) => ({
			id: peer.id,
			name: peer.name,
			url: peer.url,
			...(peer.description ? { description: peer.description } : {})
		}))
	};
}

async function readAssistantAdminState(fetchImpl = fetch) {
	const fileConfig = await STWSecurity.readConfiguration().catch(() => ({}));
	const pick = (key, fallback = "") => {
		const fromFile = Object.hasOwn(fileConfig, key) ? fileConfig[key] : undefined;
		const fromEnv = envGet(key);
		return String(fromFile !== undefined && fromFile !== "" ? fromFile : (fromEnv ?? fallback));
	};
	const { provider: effectiveProvider, model: effectiveModel } = assistantProviderConfig();
	const health = await probeAssistantHealth(fetchImpl);
	const apiKey = pick("GEMINI_API_KEY");
	const token = pick("STW_ASSISTANT_TOKEN");
	const scriptPath = assistantScriptPath();
	return {
		...health,
		canAutostart: health.isLoopback && isAutostartEnabled() && Boolean(scriptPath),
		scriptFound: Boolean(scriptPath),
		config: {
			ALLOW_AI: pick("ALLOW_AI", "false").toLowerCase() === "true" ? "true" : "false",
			STW_ASSISTANT_PROVIDER: pick("STW_ASSISTANT_PROVIDER", effectiveProvider).toLowerCase() || effectiveProvider,
			STW_ASSISTANT_MODEL: pick("STW_ASSISTANT_MODEL", effectiveModel),
			STW_ASSISTANT_CLOUD_OK: pick("STW_ASSISTANT_CLOUD_OK", "true").toLowerCase() === "false" ? "false" : "true",
			STW_ASSISTANT_MAX_CLOUD_PRIVACY: pick("STW_ASSISTANT_MAX_CLOUD_PRIVACY", ""),
			STW_ASSISTANT_AUTOSTART: pick("STW_ASSISTANT_AUTOSTART", "true").toLowerCase() === "false" ? "false" : "true",
			STW_ASSISTANT_PORT: pick("STW_ASSISTANT_PORT", "11435"),
			STW_ASSISTANT_URL: pick("STW_ASSISTANT_URL", ""),
			OLLAMA_HOST: pick("OLLAMA_HOST", ""),
			hasApiKey: apiKey.trim().length > 0,
			hasToken: token.trim().length >= 32
		}
	};
}

function validateAssistantConfigPatch(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new TypeError("Expected assistant configuration object");
	}
	const patch = {};
	const readBool = (key) => {
		if (!(key in body)) return;
		const value = String(body[key] ?? "").trim().toLowerCase();
		if (value !== "true" && value !== "false") throw new TypeError(`${key} must be "true" or "false"`);
		patch[key] = value;
	};
	readBool("ALLOW_AI");
	readBool("STW_ASSISTANT_CLOUD_OK");
	readBool("STW_ASSISTANT_AUTOSTART");

	if ("STW_ASSISTANT_PROVIDER" in body) {
		const provider = String(body.STW_ASSISTANT_PROVIDER ?? "").trim().toLowerCase();
		if (!["gemini", "ollama"].includes(provider)) {
			throw new TypeError('STW_ASSISTANT_PROVIDER must be "gemini" or "ollama"');
		}
		patch.STW_ASSISTANT_PROVIDER = provider;
	}
	if ("STW_ASSISTANT_MODEL" in body) {
		const model = String(body.STW_ASSISTANT_MODEL ?? "").trim();
		if (model.length > 120 || /[\r\n]/.test(model)) throw new TypeError("Invalid STW_ASSISTANT_MODEL");
		patch.STW_ASSISTANT_MODEL = model;
	}
	if ("STW_ASSISTANT_MAX_CLOUD_PRIVACY" in body) {
		const raw = String(body.STW_ASSISTANT_MAX_CLOUD_PRIVACY ?? "").trim();
		if (raw !== "") {
			const n = Number(raw);
			if (!Number.isInteger(n) || n < 0 || n > 5) {
				throw new TypeError("STW_ASSISTANT_MAX_CLOUD_PRIVACY must be empty or an integer from 0 to 5");
			}
			patch.STW_ASSISTANT_MAX_CLOUD_PRIVACY = String(n);
		} else {
			patch.STW_ASSISTANT_MAX_CLOUD_PRIVACY = "";
		}
	}
	if ("STW_ASSISTANT_PORT" in body) {
		const raw = String(body.STW_ASSISTANT_PORT ?? "").trim() || "11435";
		const port = Number(raw);
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			throw new TypeError("STW_ASSISTANT_PORT must be an integer from 1 to 65535");
		}
		patch.STW_ASSISTANT_PORT = String(port);
	}
	if ("STW_ASSISTANT_URL" in body) {
		const raw = String(body.STW_ASSISTANT_URL ?? "").trim();
		if (raw) {
			let parsed;
			try {
				parsed = new URL(raw);
			} catch {
				throw new TypeError("STW_ASSISTANT_URL must be a valid http(s) URL");
			}
			if (!["http:", "https:"].includes(parsed.protocol)) {
				throw new TypeError("STW_ASSISTANT_URL must use http or https");
			}
		}
		patch.STW_ASSISTANT_URL = raw;
	}
	if ("OLLAMA_HOST" in body) {
		const raw = String(body.OLLAMA_HOST ?? "").trim();
		if (raw) {
			const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
			let parsed;
			try {
				parsed = new URL(candidate);
			} catch {
				throw new TypeError("OLLAMA_HOST must be a valid host:port or http(s) URL");
			}
			if (!["http:", "https:"].includes(parsed.protocol)) {
				throw new TypeError("OLLAMA_HOST must use http or https");
			}
		}
		patch.OLLAMA_HOST = raw;
	}
	if (body.clearApiKey === true || body.clearApiKey === "true") {
		patch.GEMINI_API_KEY = "";
	} else if ("GEMINI_API_KEY" in body) {
		const key = String(body.GEMINI_API_KEY ?? "").trim();
		if (key) {
			if (/[\r\n]/.test(key)) throw new TypeError("Invalid GEMINI_API_KEY");
			patch.GEMINI_API_KEY = key;
		}
	}
	if ("STW_ASSISTANT_TOKEN" in body) {
		const token = String(body.STW_ASSISTANT_TOKEN ?? "").trim();
		if (token) {
			if (token.length < 32 || /[\r\n]/.test(token)) {
				throw new TypeError("STW_ASSISTANT_TOKEN must contain at least 32 characters");
			}
			patch.STW_ASSISTANT_TOKEN = token;
		}
	}
	return patch;
}

async function ensureAssistantTokenPersisted(patch = {}) {
	const existing = (patch.STW_ASSISTANT_TOKEN || envGet("STW_ASSISTANT_TOKEN") || "").trim();
	if (existing.length >= 32) return existing;
	const generated = randomBytes(32).toString("hex");
	patch.STW_ASSISTANT_TOKEN = generated;
	return generated;
}

async function handleAssistantAdmin(request, session, { fetchImpl = fetch, spawnImpl = spawn } = {}) {
	if (!session?.roles?.includes("root")) {
		return jsonResponse({ error: "Root access required" }, 403);
	}
	try {
		if (request.method === "GET") {
			return jsonResponse(await readAssistantAdminState(fetchImpl));
		}
		if (request.method === "PATCH" || request.method === "PUT") {
			const body = await request.json();
			const patch = validateAssistantConfigPatch(body);
			if (patch.ALLOW_AI === "true") {
				await ensureAssistantTokenPersisted(patch);
			}
			if (Object.keys(patch).length) {
				await STWSecurity.updateConfiguration(patch);
				for (const [key, value] of Object.entries(patch)) {
					envSet(key, value);
				}
				session.setApplicationPlaceholders?.();
			}
			let note = "AI Assistant configuration saved.";
			if (isManagedAssistantAlive()) {
				const endpoint = resolveAssistantEndpoint();
				await stopManagedAssistant();
				if (readBooleanSetting("ALLOW_AI") && endpoint.isLoopback) {
					try {
						await startManagedAssistant({ fetchImpl, spawnImpl });
						note = "AI Assistant configuration saved and service restarted.";
					} catch (error) {
						note = `Configuration saved, but restart failed: ${error instanceof Error ? error.message : String(error)}`;
					}
				} else {
					note = "AI Assistant configuration saved and local service stopped.";
				}
			}
			const state = await readAssistantAdminState(fetchImpl);
			return jsonResponse({ ok: true, message: note, ...state });
		}
		if (request.method === "POST") {
			const body = await request.json().catch(() => ({}));
			const urlAction = new URL(request.url).searchParams.get("action") || "";
			const action = String(body?.action || urlAction).trim().toLowerCase();
			if (action === "test") {
				const state = await readAssistantAdminState(fetchImpl);
				return jsonResponse({
					ok: state.running,
					message: state.running
						? `Connected to AI Assistant (${state.liveProvider || "unknown"}: ${state.liveModel || "default"}) at ${state.endpoint}.`
						: (state.error || "AI Assistant is not running."),
					...state
				});
			}
			if (action === "stop") {
				const result = await stopManagedAssistant();
				const state = await readAssistantAdminState(fetchImpl);
				return jsonResponse({
					ok: true,
					message: result.stopped
						? "AI Assistant service stopped."
						: (state.running
							? "AI Assistant is running externally (not started by Webspinner) and cannot be stopped from here."
							: "AI Assistant is already stopped."),
					...state
				});
			}
			if (action === "start" || action === "restart") {
				const tokenPatch = {};
				await ensureAssistantTokenPersisted(tokenPatch);
				if (Object.keys(tokenPatch).length) {
					await STWSecurity.updateConfiguration(tokenPatch);
					envSet("STW_ASSISTANT_TOKEN", tokenPatch.STW_ASSISTANT_TOKEN);
				}
				if (action === "restart") {
					await stopManagedAssistant();
				}
				await startManagedAssistant({ fetchImpl, spawnImpl });
				const state = await readAssistantAdminState(fetchImpl);
				return jsonResponse({
					ok: true,
					message: `AI Assistant ${action === "restart" ? "restarted" : "started"} (${state.liveProvider}: ${state.liveModel}).`,
					...state
				});
			}
			if (action === "regenerate-token") {
				const token = randomBytes(32).toString("hex");
				await STWSecurity.updateConfiguration({ STW_ASSISTANT_TOKEN: token });
				envSet("STW_ASSISTANT_TOKEN", token);
				let message = "Generated a new STW_ASSISTANT_TOKEN.";
				if (isManagedAssistantAlive()) {
					await stopManagedAssistant();
					await startManagedAssistant({ fetchImpl, spawnImpl });
					message = "Generated a new STW_ASSISTANT_TOKEN and restarted the local AI Assistant.";
				}
				const state = await readAssistantAdminState(fetchImpl);
				return jsonResponse({ ok: true, message, ...state });
			}
			return jsonResponse({ error: `Unsupported assistant admin action: ${action || "(none)"}` }, 400);
		}
		return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET, POST, PUT, PATCH" });
	} catch (error) {
		const status = error instanceof TypeError || error instanceof SyntaxError ? 400 : 502;
		return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, status);
	}
}

/**
 * Handles Studio JSON API routes under `/wbol/assistant/*`.
 *
 * @param {Request} request Incoming HTTP request.
 * @param {object} session Current session.
 * @param {{ fetchImpl?: typeof fetch, collectSchemas?: typeof collectConnectorSchemas, spawnImpl?: typeof spawn, ensureRunning?: typeof ensureAssistantRunning }} [options]
 * @returns {Promise<Response>} JSON response.
 */
async function handleAssistantApi(request, session, { fetchImpl = fetch, collectSchemas = collectConnectorSchemas, spawnImpl = spawn, ensureRunning } = {}) {
	const url = new URL(request.url);
	const sub = url.pathname.replace(/^\/wbol\/assistant\/?/, "");
	if (sub === "admin") {
		return handleAssistantAdmin(request, session, { fetchImpl, spawnImpl });
	}
	if (!session?.roles?.includes("developer")) {
		return jsonResponse({ error: "Developer access required" }, 403);
	}
	const enabled = readBooleanSetting("ALLOW_AI");

	if (request.method === "GET" && sub === "state") {
		if (!enabled) {
			return jsonResponse({
				enabled: false,
				error: "AI assistant is disabled; set ALLOW_AI=true to enable it"
			});
		}
		const state = history(session);
		const webbase = collectWebbaseContext(session);
		const connectors = await getConnectorSchemas(session, { webbase, collectSchemas });
		const peers = await listPeers();
		const { provider, model } = assistantProviderConfig();
		return jsonResponse({
			enabled: true,
			provider,
			model,
			locale: webbase.locale,
			consent: Boolean(state.consent),
			selectedUuid: state.uuid || "",
			messages: state.messages,
			proposal: formatProposal(session.states.get(proposalKey), session),
			scope: summarizeScope(webbase, connectors, peers)
		});
	}

	if (!enabled) {
		return jsonResponse({ error: "AI assistant is disabled; set ALLOW_AI=true to enable it" }, 403);
	}

	if (request.method === "GET" && sub === "schemas") {
		const refresh = url.searchParams.get("refresh") === "true";
		const webbase = collectWebbaseContext(session);
		const connectors = await getConnectorSchemas(session, { refresh, webbase, collectSchemas });
		const peers = await listPeers();
		return jsonResponse({ connectors, scope: summarizeScope(webbase, connectors, peers) });
	}

	if (request.method === "GET" && sub === "schema-search") {
		const refresh = url.searchParams.get("refresh") === "true";
		const connector = (url.searchParams.get("connector") || "").trim();
		const query = (url.searchParams.get("q") || "").trim();
		const limit = Number(url.searchParams.get("limit") || 25);
		const webbase = collectWebbaseContext(session);
		const connectors = await getConnectorSchemas(session, { refresh, webbase, collectSchemas });
		return jsonResponse(await searchConnectorSchemasLive(connectors, { connector, query, limit }));
	}

	if (request.method === "GET" && sub === "peers") {
		const peerId = (url.searchParams.get("peer") || "").trim();
		const path = (url.searchParams.get("path") || "/").trim() || "/";
		const refresh = url.searchParams.get("refresh") === "true";
		if (peerId) {
			const all = await readPeers();
			const target = all.find((entry) => entry.id === peerId);
			if (!target) return jsonResponse({ error: "Peer not found" }, 404);
			try {
				const locale = session.placeholders?.get("@@stwlanguage") || "en";
				const blueprint = await fetchPeerBlueprint(target, path, { locale, fetchImpl });
				return jsonResponse({ peer: { id: target.id, name: target.name, url: target.url }, blueprint });
			} catch (error) {
				return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 502);
			}
		}
		const peers = await getPeerBlueprints(session, { refresh, path, fetchImpl });
		return jsonResponse({ peers });
	}

	if (request.method !== "POST") {
		return jsonResponse({ error: "Method not allowed" }, 405);
	}

	try {
		if (sub === "chat") {
			const body = await request.json();
			const { proposal } = await chat(session, body || {}, fetchImpl, collectSchemas, ensureRunning);
			const state = history(session);
			return jsonResponse({
				ok: true,
				consent: Boolean(state.consent),
				selectedUuid: state.uuid || "",
				messages: state.messages,
				proposal
			});
		}
		if (sub === "apply") {
			await apply(session, fetchImpl);
			const state = history(session);
			const webbase = collectWebbaseContext(session);
			const connectors = await getConnectorSchemas(session, { webbase, collectSchemas });
			const peers = await listPeers();
			return jsonResponse({
				ok: true,
				messages: state.messages,
				proposal: null,
				scope: summarizeScope(webbase, connectors, peers)
			});
		}
		if (sub === "reject") {
			await reject(session, fetchImpl);
			return jsonResponse({ ok: true, proposal: null });
		}
		if (sub === "reset") {
			await reset(session, fetchImpl);
			return jsonResponse({ ok: true, messages: [], proposal: null, selectedUuid: "" });
		}
		if (sub === "cancel") {
			return jsonResponse({ ok: true, cancelled: cancelChat(session) });
		}
		return jsonResponse({ error: "Not found" }, 404);
	} catch (error) {
		if (error instanceof Error && error.message === "Assistant request cancelled") {
			return jsonResponse({ error: error.message, cancelled: true }, 409);
		}
		const status = error instanceof TypeError || error instanceof SyntaxError ? 400 : 409;
		return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, status);
	}
}

export {
	buildChatPayload,
	collectWebbaseContext,
	ensureAssistantRunning,
	executeAssistant,
	handleAssistantApi,
	probeAssistantHealth,
	resolveAssistantEndpoint,
	startManagedAssistant,
	stopManagedAssistant
};
