/**
 * @fileoverview Manages peer Spin the Web portals configured for the `ai_agent`
 * community learning channel and fetches sanitized `stw.agent.v1` blueprints
 * for the Studio AI Assistant.
 *
 * Peer credentials are stored in the file configured by `AGENT_PEERS` (default
 * `./.data/agent-peers.json`) and redacted before leaving the server. Only
 * `leaddeveloper` or `root` may create, update, or delete peer entries.
 *
 * @author Gemini
 * @module stwAgentPeers
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { dirname } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { envGet } from "./stwConfig.js";
import { isNotFoundError } from "./stwNode.js";
import { isDeployed } from "./stwWebbaselets.js";
import { AGENT_CONTRACT_VERSION } from "./stwAgentContract.js";

const MAX_BLUEPRINT_BYTES = 256 * 1024;
const PEER_FETCH_TIMEOUT_MS = 10000;

function peersFilePath() {
	return envGet("AGENT_PEERS") || "./.data/agent-peers.json";
}

function assertPeerId(id) {
	if (typeof id !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)) {
		throw new TypeError("Peer id must start with a letter and contain only letters, digits, underscores, or hyphens");
	}
}

function normalizePeerUrl(rawUrl) {
	if (typeof rawUrl !== "string" || !rawUrl.trim()) {
		throw new TypeError("Peer url is required");
	}
	let parsed;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new TypeError("Peer url must be a valid URL");
	}
	if (parsed.username || parsed.password) {
		throw new TypeError("Peer url must not contain embedded credentials");
	}
	const isLocal = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
	if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && (!isDeployed() || isLocal))) {
		throw new TypeError("Peer url must use https");
	}
	return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function validatePeer(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw new TypeError("Expected a peer portal object");
	}
	const allowed = new Set(["id", "name", "url", "user", "password", "passwordEnv", "description"]);
	for (const key of Object.keys(input)) {
		if (!allowed.has(key)) throw new TypeError(`Unsupported peer field: ${key}`);
	}
	const id = typeof input.id === "string" ? input.id.trim() : "";
	assertPeerId(id);
	const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : id;
	const url = normalizePeerUrl(input.url);
	const user = typeof input.user === "string" ? input.user.trim() : "";
	if (!user) throw new TypeError("Peer user is required");
	const password = typeof input.password === "string" ? input.password : undefined;
	const passwordEnv = typeof input.passwordEnv === "string" ? input.passwordEnv.trim() : undefined;
	if (Boolean(password) === Boolean(passwordEnv)) {
		throw new TypeError("Peer requires exactly one of password or passwordEnv");
	}
	if (passwordEnv && !/^[A-Z_][A-Z0-9_]*$/.test(passwordEnv)) {
		throw new TypeError("passwordEnv must be an environment variable name");
	}
	const peer = { id, name, url, user };
	if (password) peer.password = password;
	if (passwordEnv) peer.passwordEnv = passwordEnv;
	if (typeof input.description === "string" && input.description.trim()) {
		peer.description = input.description.trim();
	}
	return peer;
}

function redactPeer(peer) {
	const { password, ...safe } = peer;
	return {
		...safe,
		hasPassword: Boolean(password || peer.passwordEnv)
	};
}

function resolvePeerPassword(peer) {
	if (peer.passwordEnv) return envGet(peer.passwordEnv) || "";
	return peer.password || "";
}

async function readPeers() {
	try {
		const content = await readFile(peersFilePath(), "utf8");
		const parsed = JSON.parse(content);
		if (!Array.isArray(parsed)) throw new TypeError("Agent peers file must contain a JSON array");
		return parsed;
	} catch (error) {
		if (isNotFoundError(error)) return [];
		throw error;
	}
}

async function writePeers(peers) {
	const path = peersFilePath();
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, JSON.stringify(peers, null, 2));
}

async function listPeers() {
	return (await readPeers()).map(redactPeer);
}

async function addPeer(input) {
	const peer = validatePeer(input);
	const peers = await readPeers();
	if (peers.some((entry) => entry.id === peer.id)) {
		throw new Error(`Peer "${peer.id}" already exists`);
	}
	peers.push(peer);
	await writePeers(peers);
	return redactPeer(peer);
}

async function updatePeer(id, patch) {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
		throw new TypeError("Expected a JSON object");
	}
	const peers = await readPeers();
	const index = peers.findIndex((entry) => entry.id === id);
	if (index < 0) throw new Error("Peer not found");
	const merged = { ...peers[index], ...patch, id };
	if ("password" in patch && patch.password) delete merged.passwordEnv;
	if ("passwordEnv" in patch && patch.passwordEnv) delete merged.password;
	const updated = validatePeer(merged);
	peers[index] = updated;
	await writePeers(peers);
	return redactPeer(updated);
}

async function deletePeer(id) {
	const peers = await readPeers();
	const index = peers.findIndex((entry) => entry.id === id);
	if (index < 0) throw new Error("Peer not found");
	peers.splice(index, 1);
	await writePeers(peers);
}

function sanitizeGovernance(gov) {
	if (!gov || typeof gov !== "object" || Array.isArray(gov)) return undefined;
	const str = (value, max = 400) => typeof value === "string" ? value.slice(0, max) : "";
	const idx = (key) => (typeof gov[key] === "number" && Number.isInteger(gov[key]) && gov[key] >= 0 && gov[key] <= 5) ? gov[key] : null;
	const policies = Array.isArray(gov.policies)
		? gov.policies.slice(0, 40).map((policy) => {
			if (typeof policy === "string") return str(policy, 120);
			if (policy && typeof policy === "object" && !Array.isArray(policy) && typeof policy.id === "string") {
				const out = { id: str(policy.id, 120) };
				if (typeof policy.category === "string" && policy.category.trim()) out.category = str(policy.category, 60);
				if (typeof policy.summary === "string" && policy.summary.trim()) out.summary = str(policy.summary, 400);
				if (typeof policy.uri === "string" && policy.uri.trim()) out.uri = str(policy.uri, 400);
				return out;
			}
			return null;
		}).filter(Boolean)
		: [];
	const result = {
		privacy: idx("privacy"),
		security: idx("security"),
		availability: idx("availability"),
		policies
	};
	if (typeof gov.purpose === "string" && gov.purpose.trim()) result.purpose = str(gov.purpose, 400);
	if (typeof gov.domain === "string" && gov.domain.trim()) result.domain = str(gov.domain, 120);
	if (Array.isArray(gov.tags)) {
		const tags = gov.tags.slice(0, 30).filter((t) => typeof t === "string" && t.trim()).map((t) => str(t.trim(), 80));
		if (tags.length) result.tags = tags;
	}
	return result;
}

function sanitizeBlueprint(payload) {
	if (!payload || typeof payload !== "object" || payload.contract !== AGENT_CONTRACT_VERSION) {
		throw new Error("Peer did not return a valid stw.agent.v1 contract");
	}
	const str = (value, max = 4000) => typeof value === "string" ? value.slice(0, max) : "";
	const portalGov = sanitizeGovernance(payload.portal?.governance);
	const portal = payload.portal && typeof payload.portal === "object" ? {
		uuid: str(payload.portal.uuid, 128),
		name: str(payload.portal.name, 200),
		locale: str(payload.portal.locale, 32),
		langs: Array.isArray(payload.portal.langs) ? payload.portal.langs.slice(0, 20).map((l) => str(l, 32)) : [],
		metadata: str(payload.portal.metadata, 4000),
		...(portalGov ? { governance: portalGov } : {})
	} : null;
	const sanitizeNode = (node) => {
		const governance = sanitizeGovernance(node?.governance);
		return {
			uuid: str(node?.uuid, 128),
			type: str(node?.type, 40),
			...(node?.subtype ? { subtype: str(node.subtype, 40) } : {}),
			name: str(node?.name, 200),
			slug: str(node?.slug, 200),
			path: str(node?.path, 400),
			metadata: str(node?.metadata, 4000),
			...(governance ? { governance } : {})
		};
	};
	const element = payload.element && typeof payload.element === "object" ? {
		...sanitizeNode(payload.element),
		children: Array.isArray(payload.element.children)
			? payload.element.children.slice(0, 60).map(sanitizeNode)
			: []
	} : null;
	const contents = Array.isArray(payload.contents)
		? payload.contents.slice(0, 40).map((content) => ({
			...sanitizeNode(content),
			...(content?.section ? { section: str(content.section, 64) } : {}),
			...(Number.isFinite(content?.sequence) ? { sequence: content.sequence } : {}),
			...(content?.cssClass ? { cssClass: str(content.cssClass, 120) } : {}),
			scaffolding: content?.scaffolding && typeof content.scaffolding === "object" ? {
				...(content.scaffolding.layout ? { layout: str(content.scaffolding.layout, 4000) } : {}),
				...(content.scaffolding.settings && typeof content.scaffolding.settings === "object" ? { settings: content.scaffolding.settings } : {}),
				...(content.scaffolding.parameters && typeof content.scaffolding.parameters === "object" ? { parameters: content.scaffolding.parameters } : {}),
				...(Array.isArray(content.scaffolding.actions) ? { actions: content.scaffolding.actions.slice(0, 20) } : {}),
				...(Array.isArray(content.scaffolding.options) ? { options: content.scaffolding.options.slice(0, 40) } : {}),
				...(Array.isArray(content.scaffolding.axes) ? { axes: content.scaffolding.axes.slice(0, 12) } : {})
			} : {},
			schema: content?.schema && typeof content.schema === "object" ? {
				fields: Array.isArray(content.schema.fields) ? content.schema.fields.slice(0, 60) : [],
				syntheticExample: content.schema.syntheticExample && typeof content.schema.syntheticExample === "object"
					? content.schema.syntheticExample
					: {}
			} : { fields: [], syntheticExample: {} }
		}))
		: [];
	return { contract: AGENT_CONTRACT_VERSION, portal, element, contents };
}

/**
 * Fetches a single sanitized `stw.agent.v1` blueprint from a peer portal using
 * its configured `ai_agent` credentials.
 *
 * @param {object} peer Full peer configuration (including password or passwordEnv).
 * @param {string} [path="/"] Target portal path.
 * @param {{locale?: string, fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<object>} Sanitized blueprint.
 */
async function fetchPeerBlueprint(peer, path = "/", { locale = "", fetchImpl = fetch } = {}) {
	const safePath = typeof path === "string" && path.startsWith("/") ? path : `/${path || ""}`;
	const base = new URL(peer.url);
	const target = new URL(safePath, base.origin);
	if (target.origin !== base.origin) {
		throw new Error("Peer path must remain on the configured peer origin");
	}
	const password = resolvePeerPassword(peer);
	if (!password) throw new Error(`Peer "${peer.id}" has no configured password`);
	const auth = Buffer.from(`${peer.user}:${password}`, "utf8").toString("base64");
	const headers = {
		Authorization: `Basic ${auth}`,
		Accept: "application/json"
	};
	if (locale) headers["Accept-Language"] = locale;
	const response = await fetchImpl(target.href, {
		method: "GET",
		headers,
		redirect: "error",
		signal: AbortSignal.timeout(PEER_FETCH_TIMEOUT_MS)
	});
	if (!response.ok) {
		throw new Error(`Peer "${peer.id}" responded with HTTP ${response.status}`);
	}
	const text = await response.text();
	if (Buffer.byteLength(text, "utf8") > MAX_BLUEPRINT_BYTES) {
		throw new Error(`Peer "${peer.id}" blueprint exceeded ${MAX_BLUEPRINT_BYTES} bytes`);
	}
	return sanitizeBlueprint(JSON.parse(text));
}

/**
 * Collects sanitized blueprints from configured peer portals (optionally
 * filtered by peer IDs). Failures for individual peers are captured per peer
 * without breaking other peers.
 *
 * @param {{peerIds?: string[], path?: string, locale?: string, fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<Array<{id: string, name: string, url: string, blueprint?: object, error?: string}>>}
 */
async function collectPeerBlueprints({ peerIds, path = "/", locale = "", fetchImpl = fetch } = {}) {
	const allPeers = await readPeers();
	const selected = Array.isArray(peerIds) && peerIds.length
		? allPeers.filter((peer) => peerIds.includes(peer.id))
		: allPeers;
	const results = [];
	for (const peer of selected) {
		try {
			const blueprint = await fetchPeerBlueprint(peer, path, { locale, fetchImpl });
			results.push({ id: peer.id, name: peer.name, url: peer.url, blueprint });
		} catch (error) {
			results.push({
				id: peer.id,
				name: peer.name,
				url: peer.url,
				error: error instanceof Error ? error.message : String(error)
			});
		}
	}
	return results;
}

export {
	addPeer,
	collectPeerBlueprints,
	deletePeer,
	fetchPeerBlueprint,
	listPeers,
	readPeers,
	redactPeer,
	sanitizeBlueprint,
	updatePeer
};
