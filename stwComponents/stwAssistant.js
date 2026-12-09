/**
 * @fileoverview Manages Studio assistant conversations, webbase.wbol context,
 * schema-only connector inspection, and change proposals.
 *
 * @author Copilot
 * @module stwAssistant
 * @license Apache-2.0
 */
import { randomUUID } from "node:crypto";
import { envGet, readBooleanSetting } from "./stwConfig.js";
import { handleWbolApi } from "./stwWBOLApi.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWContent } from "../stwElements/stwContent.js";
import {
	applyPersistentChanges,
	applyPersistentCreates,
	captureRevision,
	captureWebbaseRevision,
	isWebbaseElement,
	validateChanges,
	validateCreates
} from "./stwAssistantPersistence.js";
import { canDevelopElement } from "./stwWebbaselets.js";
import { broadcastStudioTreeChange } from "./stwStudioEvents.js";
import { collectConnectorSchemas, searchConnectorSchemas } from "./stwConnectorSchema.js";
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

function elementDisplayName(element, session) {
	const name = localizedValue(element?.name, session);
	return (typeof name === "string" && name.trim()) || element?.uuid || "";
}

function elementLocalizedString(map, locale) {
	if (!map || typeof map.get !== "function") return "";
	const value = map.get(locale);
	if (typeof value === "string") return value;
	if (value && typeof value.wbll === "string") return value.wbll;
	return "";
}

function serializeWebbaseElement(element, session, path, parentUuid) {
	const locale = session.placeholders?.get("@@stwlanguage") || "en";
	const name = elementDisplayName(element, session);
	const slug = elementLocalizedString(element.slug, locale);
	const item = {
		uuid: element.uuid,
		type: element instanceof STWContent ? "Content" : element.type,
		name,
		path
	};
	if (element instanceof STWContent && element.type) item.subtype = element.type;
	if (slug) item.slug = slug;
	if (parentUuid) item.parentUuid = parentUuid;
	const metadata = elementLocalizedString(element.metadata, locale);
	if (metadata) item.metadata = metadata;
	if (element instanceof STWContent) {
		if (element.section) item.section = element.section;
		if (element.sequence) item.sequence = element.sequence;
		if (element.cssClass) item.cssClass = element.cssClass;
		if (element.connector) item.connector = element.connector;
		if (element.params) item.params = element.params;
		if (element.query) item.query = element.query;
		const layout = elementLocalizedString(element.layout, locale);
		if (layout) item.layout = layout;
		if (Array.isArray(element.options) && element.options.length) {
			item.options = element.options.map((opt) => ({
				ref: opt.ref || "",
				name: localizedValue(opt.name, session) || "",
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
		const slug = elementLocalizedString(node.slug, locale);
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
		elementType: proposal.elementType || (element ? (element instanceof STWContent ? element.type : element.type) : ""),
		locale: proposal.locale,
		changes: Object.entries(proposal.changes || {}).map(([field, proposed]) => ({
			field,
			current: String(proposal.current?.[field] ?? ""),
			proposed: String(proposed)
		}))
	};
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
		const port = Number(envGet("STW_ASSISTANT_PORT") || 11435);
		await fetchImpl(`http://127.0.0.1:${port}/feedback`, {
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

async function chat(session, fields, fetchImpl, collectSchemas = collectConnectorSchemas) {
	const consented = fields.consent === "yes" || fields.consent === true;
	if (!consented) throw new TypeError("Confirm local context sharing first");
	const uuid = String(fields.uuid ?? "").trim();
	const message = String(fields.message ?? "").trim();
	if (uuid.length > 128 || !message || message.length > 12000) throw new TypeError("Invalid assistant request");
	const token = envGet("STW_ASSISTANT_TOKEN");
	if (!token || token.length < 32) throw new Error("STW_ASSISTANT_TOKEN is not configured");
	const port = Number(envGet("STW_ASSISTANT_PORT") || 11435);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid assistant port");

	const { provider } = assistantProviderConfig();
	if (provider === "gemini") {
		const cloudFlag = (envGet("STW_ASSISTANT_CLOUD_OK") || "").trim().toLowerCase();
		if (cloudFlag === "false" || cloudFlag === "0" || cloudFlag === "no") {
			throw new Error("Cloud AI assistant is disabled; set STW_ASSISTANT_CLOUD_OK=true or use STW_ASSISTANT_PROVIDER=ollama");
		}
	}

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

	// A new exchange supersedes any pending, never-applied proposal.
	await sendFeedback(session.states.get(proposalKey), "rejected", fetchImpl);
	session.states.delete(proposalKey);

	const modelHistory = state.messages.map(({ role, content }) => ({ role, content }));
	const pending = [...modelHistory, { role: "user", content: message }].slice(-19);
	const maxBytes = configuredMaxChatBytes(provider);
	const response = await fetchImpl(`http://127.0.0.1:${port}/chat`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
		body: buildChatPayload({
			messages: pending,
			element: safeContext,
			webbase,
			connectors,
			peers,
			...(provider === "gemini" ? { schemaCatalog: connectors } : {})
		}, maxBytes),
		signal: AbortSignal.timeout(185000)
	});
	if (!response.ok) throw new Error(`Assistant service error: ${(await response.text()).slice(0, 1000)}`);
	const result = await response.json();
	if (!result || typeof result.answer !== "string" || !result.changes || typeof result.changes !== "object" || Array.isArray(result.changes)) {
		throw new Error("Assistant service returned an invalid response");
	}
	if (result.creates !== undefined && !Array.isArray(result.creates)) {
		throw new Error("Assistant service returned invalid creates");
	}
	let answer = result.answer;
	let proposal = null;
	const hasChanges = Object.keys(result.changes).length > 0;
	const hasCreates = Array.isArray(result.creates) && result.creates.length > 0;
	const locale = session.placeholders.get("@@stwlanguage");
	if (hasChanges || hasCreates) {
		let targetElement = null;
		let targetContext = null;
		let revision = null;
		let webbaseRevision = null;
		let sourceError = "";
		if (hasChanges) {
			const targetId = (typeof result.targetUuid === "string" && result.targetUuid.trim()) || uuid;
			targetElement = element;
			targetContext = context;
			if (targetId && (!targetElement || targetElement.uuid !== targetId)) {
				({ element: targetElement, context: targetContext } = await readElementContext(session, targetId));
			}
			if (!targetElement) throw new TypeError("Proposal requires an element");
			validateChanges(targetElement, locale, result.changes);
			try {
				revision = captureRevision(targetElement, { webbaseOnly: true });
			} catch (error) {
				sourceError = error.message;
			}
		}
		if (hasCreates) {
			validateCreates(session.portal, locale, result.creates);
			try {
				webbaseRevision = captureWebbaseRevision();
			} catch (error) {
				sourceError = sourceError || error.message;
			}
		}
		if ((!hasChanges || revision) && (!hasCreates || webbaseRevision)) {
			proposal = {
				id: randomUUID(),
				proposalId: typeof result.proposalId === "string" ? result.proposalId : "",
				uuid: targetElement?.uuid || "",
				elementName: targetElement ? elementDisplayName(targetElement, session) : "",
				elementType: targetElement ? targetElement.type : "",
				locale,
				changes: hasChanges ? result.changes : {},
				current: targetContext,
				revision,
				creates: hasCreates ? result.creates : [],
				webbaseRevision,
				expires: Date.now() + 600000
			};
			session.states.set(proposalKey, proposal);
		} else {
			answer += `\n(Cannot save this proposal: ${sourceError})`;
		}
	}
	state.uuid = uuid;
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
	const hasChanges = proposal.changes && Object.keys(proposal.changes).length > 0;
	const hasCreates = Array.isArray(proposal.creates) && proposal.creates.length > 0;
	const summaryParts = [];
	if (hasChanges) {
		const element = webbaseElement(session, proposal.uuid);
		applyPersistentChanges(element, proposal.locale, proposal.changes, proposal.revision, { webbaseOnly: true });
		summaryParts.push(`Applied changes to ${proposal.elementName || proposal.uuid}`);
	}
	if (hasCreates) {
		const createRevision = hasChanges ? captureWebbaseRevision() : proposal.webbaseRevision;
		const created = applyPersistentCreates(session.portal, proposal.locale, proposal.creates, createRevision);
		summaryParts.push(`Created ${created.length} element${created.length === 1 ? "" : "s"}`);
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
	await reject(session, fetchImpl);
	const state = history(session);
	state.messages = [];
	state.uuid = "";
}

/**
 * Serves the reserved `assistant` connector. Resources: GET /state, GET /history, GET /proposal,
 * POST /chat (uuid, message, consent) and POST /apply. State lives in the session.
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

function jsonResponse(body, status = 200) {
	return secureResponse(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "private, no-store"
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

/**
 * Handles Studio JSON API routes under `/wbol/assistant/*`.
 *
 * @param {Request} request Incoming HTTP request.
 * @param {object} session Current session.
 * @param {{ fetchImpl?: typeof fetch, collectSchemas?: typeof collectConnectorSchemas }} [options]
 * @returns {Promise<Response>} JSON response.
 */
async function handleAssistantApi(request, session, { fetchImpl = fetch, collectSchemas = collectConnectorSchemas } = {}) {
	if (!session?.roles?.includes("developer")) {
		return jsonResponse({ error: "Developer access required" }, 403);
	}
	const url = new URL(request.url);
	const sub = url.pathname.replace(/^\/wbol\/assistant\/?/, "");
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
		return jsonResponse(searchConnectorSchemas(connectors, { connector, query, limit }));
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
			const { proposal } = await chat(session, body || {}, fetchImpl, collectSchemas);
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
		return jsonResponse({ error: "Not found" }, 404);
	} catch (error) {
		const status = error instanceof TypeError || error instanceof SyntaxError ? 400 : 409;
		return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, status);
	}
}

export { buildChatPayload, collectWebbaseContext, executeAssistant, handleAssistantApi };
