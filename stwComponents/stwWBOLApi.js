/**
 * @fileoverview HTTP API for reading and modifying the in-memory WBOL webbase.
 *
 * Webbase element routes require the `developer` role and Developer-role RBV,
 * except SEO users may read metadata and edit names and slugs on SEO-visible
 * elements, and AI agents may read (GET only) names, slugs and metadata of
 * AI-agent-visible elements:
 *   - GET /wbol returns the portal tree with effective visibility for `?roles=`;
 *     GET /wbol/:uuid returns one locale-specific element, with `?fallback=false`
 *     suppressing fallback values for missing localized metadata.
 *   - POST/DELETE /wbol/:uuid/block reserves/releases one editor per session.
 *   - POST /wbol/:uuid/verify confirms language review at a supplied modified timestamp.
 *   - GET /wbol/content-types lists registered content subtypes for developers.
 *   - POST/PUT /wbol creates a child from `{ parentId, element }`.
 *   - POST /wbol/save saves the local webbase for root or LeadDeveloper.
 *   - GET /wbol/:uuid/export exports a complete WBOL subtree; POST
 *     /wbol/:uuid/import imports a webbaselet and POST /wbol/:uuid/copy copies
 *     a subtree to a supplied parent. These routes require root or LeadDeveloper.
 *   - POST /wbol/:uuid/move moves an element to Portal, Area, Page, or a
 *     content option; content-option moves retain the source in the webbase.
 *   - PATCH/PUT /wbol/:uuid updates an element and can move it among structural
 *     parents with `parentId` and optional `position`. Localized string values
 *     update `?locale=` (default: the element root's authoring language);
 *     localized maps accept any valid BCP 47 locale.
 *     DELETE /wbol/:uuid removes the element and its descendants.
 *   - GET /wbol/:uuid/visibility reads explicit RBV settings; only
 *     `leaddeveloper` may change them, and may not assign `root` or
 *     `administrator`.
 *   - GET /wbol/:uuid/options reads content options with transient option IDs;
 *     PUT replaces the tree, retaining IDs to preserve visibility permissions.
 *     Only root or LeadDeveloper may change option visibility. PATCH updates an
 *     option name by index path in the selected locale.
 *   - GET/PUT /wbol/:portalUuid/connectors reads or replaces portal connector
 *     values for `root` or `leaddeveloper`.
 *
 * User administration under /wbol/users (GET, POST, PUT, PATCH, DELETE) requires
 * `root` or `administrator` (LeadDeveloper may create `ai_agent` accounts).
 * Custom role administration under /wbol/roles (GET, POST, PUT, PATCH, DELETE)
 * requires `root` or `leaddeveloper`; GET /wbol/roles/visibility lists all roles
 * for developers. LeadDeveloper users may manage `developer`, `seo` and `ai_agent`
 * assignments through /wbol/users/:user/developer, /wbol/users/:user/seo and
 * /wbol/users/:user/ai_agent. Connector configuration under /wbol/connectors
 * (GET, POST, PUT, PATCH, DELETE) requires `root` or `leaddeveloper`, except Node
 * and Filesystem connectors require `root` to create, change or remove. Developers
 * can list names via GET /wbol/connectors/names.
 * GET/PUT/PATCH /wbol/configuration reads or updates the active environment file
 * and requires the `root` role. Changes take effect after restart.
 * Request bodies are limited to 2 MiB.
 *
 * Developer routes enforce effective Developer-role visibility; SEO metadata
 * routes enforce effective SEO-role visibility. LeadDeveloper users can manage RBV
 * independently of Developer visibility. The portal grants RBV only to `root`;
 * LeadDeveloper and root can read and edit the portal through this API.
 *
 * @author Gemini
 * @module stwWBOLAPI
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWFactory } from "./stwFactory.js";
import { secureResponse } from "./stwResponse.js";
import { STWContent } from "../stwElements/stwContent.js";
import { normalizeMetadata, normalizeSlug, serializeSTWElement, STWElement } from "../stwElements/stwElement.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWPage } from "../stwElements/stwPage.js";
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWConnectors, assertConnectorId, normalizeConnectorLanguage, parseConnectorConnection } from "./stwConnectors.js";
import { STWSecurity, assertRoleCombinationAllowed, isAiAgentSession } from "./stwSecurity.js";
import { addPeer, deletePeer, listPeers, updatePeer } from "./stwAgentPeers.js";
import { envGet, readBooleanSetting } from "./stwConfig.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { canDevelopElement, isDeployed, isProtectedWebbaselet, webbaseletKind } from "./stwWebbaselets.js";
import {
	LinkedWebbaseletConflictError,
	WebbaseletApprovalConflict,
	approveLinkedWebbaselet,
	attachLinkedWebbaselet,
	linkedRoot,
	unlinkLinkedWebbaselet
} from "./stwLinkedWebbaselets.js";
import { randomUUID } from "node:crypto";
import { XMLSerializer } from "@xmldom/xmldom";
import { broadcastElementBlock, broadcastElementDeletion, broadcastStudioTreeChange, sendStudioMessage } from "./stwStudioEvents.js";
import { humanizeLayoutUuids, normalizeLayoutSlugPaths } from "./stwWBLL.js";
import { canonicalLocale, localizedValue as resolveLocalizedValue } from "./stwLocalization.js";
import { saveWebbase, WebbaseSaveConflict } from "./stwWBOLSave.js";
import { isWBOLModified, exportWBOL, getWBOLFragmentSizes, getWBOLElementFragmentSize, registerWBOLExportSource, getWBOLOrigin } from "./stwWBOLExport.js";
import { WBOL, WBOL_SOURCE } from "./stwWBOL.js";
import { isValidId, newId } from "./stwIds.js";
import { handleStudioFileTree } from "./stwStudioFiles.js";
import { handleAuthenticationAdminApi } from "./stwOidc.js";
import { handleAssistantApi } from "./stwAssistant.js";
import { handleQueryBuilderRun, handleQueryBuilderSchema } from "./stwStudioQueryBuilder.js";
import { invalidateLanguageReview, localizedReviewSnapshot } from "./stwLanguageReview.js";

const MAX_BODY_SIZE = 2 * 1024 * 1024;
const MAX_SEARCH_QUERY_LENGTH = 1000;
const RAW_LAYOUT_TYPES = new Set(["Text", "Resource", "Shortcut"]);
const VALID_SECTIONS = new Set(["header", "leftPanel", "main", "rightPanel", "footer", "modal", "modeless", "message"]);
const elementBlocks = new Map();
const editorReservations = new Map();
const optionIds = new WeakMap();

function withLocale(session, locale) {
	const placeholders = new Map(session.placeholders);
	placeholders.set("@@stwlanguage", locale);
	return { ...session, placeholders };
}

async function handleWbolApi(request, session) {
	const url = new URL(request.url);
	const segments = url.pathname.split("/").filter(Boolean);
	if (segments.length === 3 && segments[2] === "approve-development") {
		if (!session.roles.includes("leaddeveloper") && !session.roles.includes("root"))
			return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method !== "POST") return methodNotAllowed("POST");
		if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
			return jsonResponse({ error: "Content-Type must be application/json" }, 415);
		const origin = request.headers.get("origin");
		if (origin && origin !== url.origin) return jsonResponse({ error: "Forbidden" }, 403);
		const element = STWIndex.get(segments[1]);
		const link = element && linkedRoot(element);
		if (!link || link.element !== element || !canEditElement(session, element))
			return jsonResponse({ error: "Linked webbaselet not found" }, 404);
		try {
			approveLinkedWebbaselet(session.portal, link);
			broadcastStudioTreeChange();
			return secureResponse(null, { status: 204 });
		} catch (error) {
			if (error instanceof WebbaseletApprovalConflict) return jsonResponse({ error: error.message }, 409);
			console.error("Webbaselet development approval failed:", error);
			return jsonResponse({ error: "Could not persist webbaselet development approval" }, 500);
		}
	}
	if (segments.length === 3 && ["export", "import", "copy", "link"].includes(segments[2])) {
		if (!session.roles.includes("leaddeveloper") && !session.roles.includes("root"))
			return jsonResponse({ error: "Forbidden" }, 403);
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
		if (!canEditElement(session, element)) return jsonResponse({ error: "Forbidden" }, 403);
		try {
			if (segments[2] === "export") {
				if (request.method !== "GET") return methodNotAllowed("GET");
				const wbol = exportWBOL(session.portal, element, element instanceof STWPortal);
				return jsonResponse({ wbol, name: element.localize(session, "name"), type: element.type }, 200, { "Cache-Control": "private, no-store" });
			}
			if (request.method !== "POST") return methodNotAllowed("POST");
			if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
				return jsonResponse({ error: "Content-Type must be application/json" }, 415);
			const origin = request.headers.get("origin");
			if (origin && origin !== url.origin) return jsonResponse({ error: "Forbidden" }, 403);
			const body = await readJson(request);
			if (!isRecord(body)) throw new TypeError("Expected a JSON object");
			if (segments[2] === "link") {
				if (!(element instanceof STWPortal))
					throw new TypeError("Linked webbaselets can only be attached at the portal root");
				if (blockedByOther(element, session))
					return jsonResponse({ error: "Element is blocked by another session" }, 409);
				if (typeof body.src !== "string" || !body.src.trim())
					throw new TypeError("Expected an HTTPS webbaselet URL");
				let entry;
				try {
					entry = await attachLinkedWebbaselet(element, body.src.trim());
				} catch (error) {
					if (error instanceof LinkedWebbaseletConflictError || /Duplicate .* UUID/i.test(error?.message || ""))
						return jsonResponse({ error: error.message }, 409);
					if (error instanceof SyntaxError || error instanceof TypeError)
						return jsonResponse({ error: error.message }, 400);
					return jsonResponse({ error: error instanceof Error ? error.message : "Could not link webbaselet" }, 502);
				}
				const slugConflicts = findImportedSlugConflicts(element, element, [entry.element]);
				let connector = "";
				const metaText = resolveLocalizedValue(entry.element.metadata, session,
					entry.element.getLocalizationDefaultLanguage(session));
				if (metaText) {
					try {
						const parsedMeta = JSON.parse(metaText);
						connector = String(parsedMeta?.database?.connector || parsedMeta?.connector || "").trim();
					} catch {
						// Ignore non-JSON metadata when inspecting optional connector hint.
					}
				}
				element.markModified();
				broadcastStudioTreeChange();
				return jsonResponse({
					uuid: entry.element.uuid,
					name: entry.element.localize(session, "name"),
					src: entry.source,
					connector,
					slugConflicts
				}, 201);
			}
			if (segments[2] === "import") {
				if (typeof body.wbol !== "string" || !body.wbol.trimStart().startsWith("<"))
					throw new TypeError("Expected WBOL XML");
				return await importWebbaselet(session, element, body.wbol);
			}
			if (typeof body.parentId !== "string") throw new TypeError("Expected parentId");
			if (element instanceof STWPortal) throw new TypeError("The portal cannot be copied");
			const parent = STWIndex.get(body.parentId);
			if (!(parent instanceof STWElement) || !canEditElement(session, parent))
				return jsonResponse({ error: "Destination is unavailable" }, 403);
			if (parent instanceof STWPage && !(element instanceof STWContent))
				throw new TypeError("A page can only contain Content elements");
			const source = WBOL(exportWBOL(session.portal, element));
			const ids = collectDefinitionIds(source);
			const replacements = new Map(ids.map(id => [id, newId(id[0].toLowerCase())]));
			const remap = text => {
				for (const [oldId, newIdValue] of replacements)
					text = text.replace(new RegExp(`(?<![A-Za-z0-9])${oldId}(?![A-Za-z0-9])`, "g"), newIdValue);
				return text;
			};
			const rewrite = (node, code = false) => {
				if (node.nodeType === 1) {
					code ||= ["layout", "query"].includes(node.localName || node.tagName);
					for (const name of ["uuid", "origin", "mainpage", "ref", "parameters"]) {
						if (node.hasAttribute(name)) node.setAttribute(name, remap(node.getAttribute(name)));
					}
				} else if (code && (node.nodeType === 3 || node.nodeType === 4)) {
					node.data = remap(node.data);
				}
				for (const child of Array.from(node.childNodes || [])) rewrite(child, code);
			};
			rewrite(source[WBOL_SOURCE]);
			const xml = new XMLSerializer().serializeToString(source[WBOL_SOURCE].ownerDocument);
			return await importWebbaselet(session, parent, xml, element instanceof STWArea ? "area" : "children");
		} catch (error) {
			return apiErrorResponse(error, "WBOL transfer failed:");
		}
	}
	if (segments.length === 2 && segments[1] === "save") {
		if (!session.roles.includes("root") && !session.roles.includes("leaddeveloper"))
			return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method !== "POST") return methodNotAllowed("POST");
		if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
			return jsonResponse({ error: "Content-Type must be application/json" }, 415);
		const origin = request.headers.get("origin");
		if (origin && origin !== url.origin) return jsonResponse({ error: "Forbidden" }, 403);
		try {
			saveWebbase(session.portal);
			broadcastStudioTreeChange();
			return secureResponse(null, { status: 204 });
		} catch (error) {
			if (error instanceof WebbaseSaveConflict) return jsonResponse({ error: error.message }, 409);
			console.error("Webbase save failed:", error);
			return jsonResponse({ error: error instanceof Error ? error.message : "Webbase save failed" }, 500);
		}
	}
	if (segments.length === 2 && segments[1] === "session") {
		if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
		return jsonResponse({ roles: session.roles }, 200, { "Cache-Control": "private, no-store" });
	}
	if (segments.length === 2 && segments[1] === "search") {
		if (!session.roles.some(role => role === "developer" || role === "seo"))
			return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
		const query = url.searchParams.get("q") || "";
		if (query.length > MAX_SEARCH_QUERY_LENGTH)
			return jsonResponse({ error: "Search query is too long" }, 400);
		const roles = url.searchParams.getAll("roles").flatMap((value) => value.trim().split(/\s+/).filter(Boolean));
		let locale, matcher;
		try {
			locale = resolveEditingLocale(url, session);
			if (!query && !roles.length) return jsonResponse([]);
			if (query) {
				matcher = buildSearchMatcher(
					query,
					url.searchParams.get("regex") === "true",
					url.searchParams.get("case") === "true",
					url.searchParams.get("word") === "true"
				);
			}
		} catch (error) {
			if (error instanceof SyntaxError)
				return jsonResponse({ error: `Invalid regular expression: ${error.message}` }, 400);
			if (error instanceof TypeError)
				return jsonResponse({ error: error.message }, 400);
			throw error;
		}
		const portal = session.portal instanceof STWPortal ? session.portal : STWPortal.instance;
		const localizedSession = withLocale(session, locale);
		const visibilitySession = roles.length ? { portal, roles } : null;
		const hasSeoRole = session.roles.includes("seo");
		const results = [];
		const visit = (element, root = false) => {
			if (isDeployed() && webbaseletKind(element) === "studio") return;
			const developerVisible = canEditElement(session, element);
			const seoVisible = hasSeoRole && Boolean(element.isVisible(session, "seo") & 1);
			if (!root && !developerVisible && !seoVisible) return;
			const roleVisible = !visibilitySession || Boolean(element.isVisible(visibilitySession) & 1);
			if ((developerVisible || seoVisible) && roleVisible && (!matcher || elementMatchesSearch(element, matcher, locale, localizedSession, developerVisible))) {
				results.push({
					name: localizedValue(element, "name", localizedSession) || element.uuid,
					uuid: element.uuid,
					type: element instanceof STWContent ? "Content" : element.type,
					subtype: element.subtype || element.type,
					icon: element.icon,
					pathname: element.pathname(localizedSession) || "/"
				});
			}
			for (const child of element.children) visit(child, false);
		};
		visit(portal, true);
		return jsonResponse(results, 200, { "Cache-Control": "private, no-store" });
	}
	if (segments.length === 2 && segments[1] === "search-results") {
		if (!session.roles.some(role => role === "developer" || role === "seo"))
			return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
		const encoded = url.searchParams.get("ids") || "";
		if (!encoded) return jsonResponse([]);
		if (!/^[A-Za-z0-9_-]+$/.test(encoded))
			return jsonResponse({ error: "Invalid search results" }, 400);
		let ids, locale;
		try {
			ids = JSON.parse(decodeURIComponent(Buffer.from(encoded, "base64url").toString("utf8")));
			locale = resolveEditingLocale(url, session);
		} catch (error) {
			if (error instanceof SyntaxError || error instanceof URIError || error instanceof TypeError)
				return jsonResponse({ error: "Invalid search results or locale" }, 400);
			throw error;
		}
		if (!Array.isArray(ids) || ids.some(id => typeof id !== "string"))
			return jsonResponse({ error: "Invalid search results" }, 400);
		const localizedSession = withLocale(session, locale);
		const results = [];
		for (const id of ids) {
			const element = STWIndex.get(id);
			if (!(element instanceof STWElement)) continue;
			if (isDeployed() && webbaseletKind(element) === "studio") continue;
			const developerVisible = canEditElement(session, element);
			const seoVisible = session.roles.includes("seo") && Boolean(element.isVisible(session, "seo") & 1);
			if (!developerVisible && !seoVisible) continue;
			results.push({
				name: localizedValue(element, "name", localizedSession) || id,
				uuid: id,
				type: element instanceof STWContent ? "Content" : element.type,
				subtype: element.subtype || element.type,
				icon: element.icon,
				pathname: element.pathname(localizedSession) || "/"
			});
		}
		return jsonResponse(results);
	}
	if (segments.length === 2 && segments[1] === "content-types") {
		if (!session.roles.includes("developer")) return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
		const types = Object.entries(STWFactory)
			.filter(([, constructor]) => constructor.prototype instanceof STWContent)
			.map(([value]) => ({ value }))
			.sort((a, b) => a.value.localeCompare(b.value));
		return jsonResponse(types);
	}
	if (segments.length === 2 && segments[1] === "authentication") {
		return await handleAuthenticationAdminApi(request, session);
	}
	if (segments.length >= 2 && segments[1] === "assistant") {
		return await handleAssistantApi(request, session);
	}
	if (segments.length === 3 && segments[1] === "studio-files" && segments[2] === "tree") {
		return await handleStudioFileTree(request, session);
	}
	if (segments.length === 3 && segments[1] === "query-builder" && segments[2] === "schema") {
		return await handleQueryBuilderSchema(request, session);
	}
	if (segments.length === 3 && segments[1] === "query-builder" && segments[2] === "run") {
		return await handleQueryBuilderRun(request, session);
	}
	if (segments.length > 1) {
		const adminResponse = await handleWbolAdminApi(request, session, segments.slice(1));
		if (adminResponse) return adminResponse;
	}
	if (segments.length === 3 && segments[2] === "block") {
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
		if (typeof session.user !== "string" || !session.user || session.user === "guest")
			return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method === "POST") {
			const canEdit = canEditElement(session, element) ||
				(session.roles.includes("seo") && Boolean(element.isVisible(session, "seo") & 1));
			if (!canEdit) return jsonResponse({ error: "Forbidden" }, 403);
			if (typeof session.sessionId !== "string" || !session.sessionId)
				return jsonResponse({ error: "Session identifier required" }, 500);
			const reclaim = url.searchParams.get("reclaim");
			const reservations = editorReservations.get(element.uuid) || new Map();
			const existing = reservations.get(session.sessionId);
			if (existing) {
				if (reclaim && existing.user === session.user && reclaim === existing.focusId) {
					reservations.delete(session.sessionId);
				} else {
					return jsonResponse({
						error: "This element editor is already open in this session",
						...(existing.user === session.user ? { focusId: existing.focusId } : {})
					}, 409);
				}
			}
			const token = randomUUID();
			const focusId = randomUUID();
			const readonly = isProtectedWebbaselet(element) || blockedByOther(element, session);
			reservations.set(session.sessionId, { token, focusId, user: session.user });
			editorReservations.set(element.uuid, reservations);
			if (!readonly) {
				elementBlocks.set(element.uuid, { sessionId: session.sessionId, user: session.user, token });
				element.blocked = session.user;
				broadcastElementBlock(element, session.sessionId);
			}
			return jsonResponse({ blocked: element.blocked, token, focusId, readonly });
		}
		if (request.method === "DELETE") {
			const token = url.searchParams.get("token");
			const reservations = editorReservations.get(element.uuid);
			const reservation = reservations?.get(session.sessionId);
			if (!token || !reservation || reservation.token !== token || reservation.user !== session.user)
				return jsonResponse({ error: "Editor reservation not found" }, 404);
			reservations.delete(session.sessionId);
			if (!reservations.size) editorReservations.delete(element.uuid);
			if (ownsBlock(element, session) && elementBlocks.get(element.uuid).token === token) {
				elementBlocks.delete(element.uuid);
				element.blocked = "";
				broadcastElementBlock(element);
			}
			return secureResponse(null, { status: 204 });
		}
		return methodNotAllowed("POST, DELETE");
	}
	if (segments.length === 3 && segments[2] === "visibility") {
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
		if (request.method !== "GET" && isProtectedWebbaselet(element))
			return jsonResponse({ error: "Webbaselet is read-only" }, 403);
		return handleVisibilityRoute(request, element, session);
	}
	if (segments.length === 3 && segments[2] === "connectors") {
		if (!session.roles.includes("root") && !session.roles.includes("leaddeveloper")) {
			return jsonResponse({ error: "Forbidden" }, 403);
		}
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWPortal)) return jsonResponse({ error: "Portal not found" }, 404);
		return handlePortalConnectorsRoute(request, element, session);
	}
	if (segments.length === 3 && (segments[2] === "requirements" || segments[2] === "bind-connector")) {
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
		const portal = session.portal instanceof STWPortal ? session.portal : STWPortal.instance;
		if (segments[2] === "requirements") {
			return handleElementRequirementsRoute(request, element, portal, session, url);
		}
		if (!session.roles.includes("root") && !session.roles.includes("leaddeveloper")) {
			return jsonResponse({ error: "Forbidden" }, 403);
		}
		return handleElementBindConnectorRoute(request, element, portal, session);
	}
	if (segments.length === 3 && segments[2] === "roles") {
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWPortal)) return jsonResponse({ error: "Portal not found" }, 404);
		const canManage = session.roles.includes("root") || session.roles.includes("leaddeveloper");
		if (!canManage && (request.method !== "GET" || !session.roles.includes("developer") ||
			!(element.isVisible(session, "developer") & 1))) {
			return jsonResponse({ error: "Forbidden" }, 403);
		}
		return handlePortalRolesRoute(request, element, session);
	}
	const hasDeveloperRole = session.roles.includes("developer");
	const hasSeoRole = session.roles.includes("seo");
	if (segments.length === 3) {
		if (!hasDeveloperRole) return jsonResponse({ error: "Forbidden" }, 403);
		const element = STWIndex.get(segments[1]);
		if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
		if (!(segments[2] === "verify" ? canEditElement(session, element) : canDevelopElement(session, element)))
			return jsonResponse({ error: "Forbidden" }, 403);
		if (request.method !== "GET" && segments[2] !== "move" && isProtectedWebbaselet(element))
			return jsonResponse({ error: "Webbaselet is read-only" }, 403);
		if (segments[2] === "move") return handleMoveRoute(request, element, session);
		if (segments[2] === "options") return handleOptionsRoute(request, element, session);
		if (segments[2] === "verify") {
			if (request.method !== "POST") return methodNotAllowed("POST");
			if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
				return jsonResponse({ error: "Content-Type must be application/json" }, 415);
			const origin = request.headers.get("origin");
			if (origin && origin !== url.origin) return jsonResponse({ error: "Forbidden" }, 403);
			try {
				const body = await readJson(request);
				if (!isRecord(body) || !Number.isSafeInteger(body.modified) ||
					Object.keys(body).some(key => key !== "modified"))
					return jsonResponse({ error: "Expected the element's modified timestamp" }, 400);
				if (blockedByOther(element, session))
					return jsonResponse({ error: "Element is blocked by another session" }, 409);
				if (element.modified !== body.modified)
					return jsonResponse({ error: "Element changed; review it again before confirming" }, 409);
				if (!element.verified) {
					element.verified = true;
					element.markModified();
					broadcastStudioTreeChange();
				}
				return jsonResponse({ verified: element.verified, modified: element.modified });
			} catch (error) {
				return apiErrorResponse(error, "WBOL language verification failed:");
			}
		}
		return jsonResponse({ error: "Not found" }, 404);
	}
	if (segments.length > 2) return jsonResponse({ error: "Not found" }, 404);
	const id = segments[1];
	const method = request.method.toUpperCase();
	if (!hasDeveloperRole && !hasSeoRole && (method !== "GET" || !isAiAgentSession(session)))
		return jsonResponse({ error: "Forbidden" }, 403);
	try {
		if (method === "GET") {
			if (!id && url.searchParams.has("uuid")) {
				return jsonResponse({ error: "Use /wbol/:uuid to read an element" }, 400);
			}
			const portal = session.portal instanceof STWPortal ? session.portal : STWPortal.instance;
			const element = id ? STWIndex.get(id) : portal;
			if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
			const developerVisible = canEditElement(session, element);
			const seoVisible = hasSeoRole && Boolean(element.isVisible(session, "seo") & 1);
			const agentVisible = isAiAgentVisible(session, element);
			if (id && !developerVisible && !seoVisible && !agentVisible) return jsonResponse({ error: "Forbidden" }, 403);
			const view = (url.searchParams.get("view") || "").trim().toLowerCase();
			if (id) {
				if (view === "size") {
					const size = getWBOLElementFragmentSize(portal, element);
					return jsonResponse({ uuid: element.uuid, ...(Number.isSafeInteger(size) ? { size } : {}) });
				}
				const locale = resolveEditingLocale(url, session);
				const localizedSession = withLocale(session, locale);
				const result = developerVisible
					? serializeLocalizedElement(element, localizedSession)
					: seoVisible
						? serializeSeoElement(element, localizedSession)
						: serializeAiAgentElement(element, localizedSession);
				if (url.searchParams.get("size") !== "false") {
					const size = getWBOLElementFragmentSize(portal, element);
					if (Number.isSafeInteger(size)) result.size = size;
				}
				if (url.searchParams.get("fallback") === "false") {
					for (const field of ["name", "slug", "metadata"])
						if (field in result && element[field]) result[field] = element[field].get(locale) || "";
					if (developerVisible && element instanceof STWContent && "layout" in result) {
						const layout = element.layout?.get(locale);
						result.layout = typeof layout === "string" ? layout : layout?.wbll || "";
					}
				}
				if (developerVisible && url.searchParams.get("layoutRefs") === "slugs" &&
					element instanceof STWContent && !RAW_LAYOUT_TYPES.has(element.type) && typeof result.layout === "string") {
					result.layout = humanizeLayoutUuids(result.layout, portal, localizedSession);
				}
				return jsonResponse(result);
			}
			const roles = url.searchParams.getAll("roles").flatMap((value) => value.trim().split(/\s+/).filter(Boolean));
			const visibilitySession = { portal, roles: roles.length ? roles : session.roles };
			if (view === "visibility") {
				return jsonResponse(filterVisibilityTree(element, session, visibilitySession, true));
			}
			if (view === "tree") {
				return jsonResponse(filterAccessibleTree(element, session, visibilitySession, true, portal, null, "tree"));
			}
			const fragmentSizes = getWBOLFragmentSizes(portal);
			return jsonResponse(filterAccessibleTree(element, session, visibilitySession, true, portal, fragmentSizes));
		}
		if ((method === "POST" || method === "PUT") && !id) {
			if (!hasDeveloperRole) return jsonResponse({ error: "Forbidden" }, 403);
			const body = await readJson(request);
			if (typeof body.parentId !== "string" || !isRecord(body.element)) {
				return jsonResponse({ error: "Expected parentId and element object" }, 400);
			}
			const parent = STWIndex.get(body.parentId);
			if (!(parent instanceof STWElement) || parent instanceof STWContent) {
				return jsonResponse({ error: "Parent element not found or cannot contain children" }, 400);
			}
			if ((parent instanceof STWArea || parent instanceof STWPage) && parent.ref) {
				return jsonResponse({ error: "Shortcut elements cannot contain children" }, 400);
			}
			if (isProtectedWebbaselet(parent)) return jsonResponse({ error: "Webbaselet is read-only" }, 403);
			if (!canEditElement(session, parent)) return jsonResponse({ error: "Forbidden" }, 403);
			if (blockedByOther(parent, session)) return jsonResponse({ error: "Element is blocked by another session" }, 409);
			validateDefinitionTree(body.element);
			validateElementShortcutRef(body.element.type, body.element.ref, null, parent);
			const definitionIds = collectDefinitionIds(body.element);
			if (new Set(definitionIds).size !== definitionIds.length || definitionIds.some((elementId) => STWIndex.has(elementId))) {
				return jsonResponse({ error: "Element UUID already exists" }, 409);
			}
			const element = createElement(body.element);
			if (element instanceof STWPortal) return jsonResponse({ error: "Cannot add a portal as a child" }, 400);
			if (parent instanceof STWPortal && !canDevelopElement(session, parent)) {
				element.visibility.set("developer", true);
			}
			const index = parent.children.length;
			parent.children.splice(index, 0, element);
			element.parent = parent;
			indexElementTree(element);
			element.markCreated(session.user);
			broadcastStudioTreeChange();
			const created = serializeSTWElement(element);
			const size = getWBOLElementFragmentSize(session.portal, element);
			if (Number.isSafeInteger(size)) created.size = size;
			return jsonResponse(created, 201);
		}
		if ((method === "PATCH" || method === "PUT") && id) {
			let element = STWIndex.get(id);
			if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
			if (isProtectedWebbaselet(element)) return jsonResponse({ error: "Webbaselet is read-only" }, 403);
			const canDevelop = canEditElement(session, element);
			const canEditSeo = hasSeoRole && Boolean(element.isVisible(session, "seo") & 1);
			if (!canDevelop && !canEditSeo) return jsonResponse({ error: "Forbidden" }, 403);
			const patch = await readJson(request);
			if (!isRecord(patch)) return jsonResponse({ error: "Expected a JSON object" }, 400);
			if (blockedByOther(element, session))
				return jsonResponse({ error: "Element is blocked by another session" }, 409);
			if ("visibility" in patch) {
				return jsonResponse({ error: "Use the visibility route to change role visibility" }, 403);
			}
			if (element instanceof STWPortal && "slug" in patch) {
				return jsonResponse({ error: "Portal does not have a slug" }, 400);
			}
			const seoOnly = !canDevelop;
			if (seoOnly && Object.keys(patch).some((field) => !["name", "slug"].includes(field))) {
				return jsonResponse({ error: "SEO role may update only name and slug" }, 403);
			}
			const hasLocalizedStrings = ["name", "slug", "metadata"]
				.some((field) => typeof patch[field] === "string");
			const locale = seoOnly && !hasLocalizedStrings
				? null
				: resolveEditingLocale(url, session, element.getLocalizationDefaultLanguage(session));
			const localizedUpdates = prepareLocalizedUpdates(patch, locale, element);
			const parentId = patch.parentId;
			const position = patch.position;
			if ((parentId !== void 0 || position !== void 0) &&
				(blockedByOther(element.parent, session) || blockedByOther(STWIndex.get(parentId), session)))
				return jsonResponse({ error: "Element is blocked by another session" }, 409);
			const updates = { ...patch };
			delete updates.parentId;
			delete updates.position;
			for (const field of ["name", "slug", "metadata"]) delete updates[field];
			for (const field of ["uuid", "subtype", "icon", "children", "parent", "modified", "blocked", "verified"]) {
				if (field in updates) return jsonResponse({ error: `${field} cannot be changed through PATCH` }, 400);
			}
			if ("section" in updates) {
				if (!(element instanceof STWContent)) {
					return jsonResponse({ error: "Only content elements have a section" }, 400);
				}
				if (typeof updates.section !== "string" || (updates.section !== "" && !VALID_SECTIONS.has(updates.section))) {
					return jsonResponse({ error: "Section must be empty or one of: header, leftPanel, main, rightPanel, footer, modal, modeless, message" }, 400);
				}
			}
			const localizedSession = withLocale(session, locale);
			let layoutWarnings = [];
			if (url.searchParams.get("layoutRefs") === "slugs" && element instanceof STWContent && typeof updates.layout === "string") {
				const effectiveType = typeof updates.type === "string" ? updates.type : element.type;
				if (!RAW_LAYOUT_TYPES.has(effectiveType)) {
					const portal = session.portal instanceof STWPortal ? session.portal : STWPortal.instance;
					const normalized = normalizeLayoutSlugPaths(updates.layout, portal, localizedSession,
						element.getLocalizationDefaultLanguage(localizedSession));
					updates.layout = normalized.layout;
					layoutWarnings = normalized.warnings;
				}
			}
			let replacement;
			if ("type" in updates) {
				if (!(element instanceof STWContent) || typeof updates.type !== "string") {
					return jsonResponse({ error: "type can only be changed on content" }, 400);
				}
				if (updates.type !== element.type) {
					const constructor = STWFactory[updates.type];
					if (!constructor || !(constructor.prototype instanceof STWContent)) {
						return jsonResponse({ error: `Unknown content type: ${updates.type}` }, 400);
					}
					if (!element.parent?.children.includes(element)) {
						return jsonResponse({ error: "Element is detached from the webbase" }, 409);
					}
					const definition = serializeSTWElement(element);
					if (typeof updates.layout === "string") {
						definition.layout = { ...definition.layout, [locale]: updates.layout };
					}
					replacement = new constructor({ ...definition, subtype: updates.type, class: element.cssClass });
					replacement.parent = element.parent;
				}
				delete updates.type;
			}
			let moveTo;
			let movePosition;
			if (parentId !== void 0) {
				if (element instanceof STWPortal) return jsonResponse({ error: "The portal cannot be moved" }, 400);
				if (typeof parentId !== "string") return jsonResponse({ error: "parentId must be a string" }, 400);
				const newParent = STWIndex.get(parentId);
				if (!(newParent instanceof STWPortal || newParent instanceof STWArea || newParent instanceof STWPage)) {
					return jsonResponse({ error: "Parent element not found or cannot contain children" }, 400);
				}
				if ((newParent instanceof STWArea || newParent instanceof STWPage) && newParent.ref) {
					return jsonResponse({ error: "Shortcut elements cannot contain children" }, 400);
				}
				if (element instanceof STWArea && newParent instanceof STWPage) {
					return jsonResponse({ error: "An area cannot be a child of a page" }, 400);
				}
				if (isProtectedWebbaselet(newParent)) return jsonResponse({ error: "Webbaselet is read-only" }, 403);
				if (!canEditElement(session, newParent)) return jsonResponse({ error: "Forbidden" }, 403);
				if (newParent === element || isDescendantOf(newParent, element)) {
					return jsonResponse({ error: "An element cannot be moved into itself or its descendants" }, 400);
				}
				const maxPosition = newParent === element.parent ? newParent.children.length - 1 : newParent.children.length;
				if (position !== void 0 && (typeof position !== "number" || !Number.isInteger(position) || position < 0 || position > maxPosition)) {
					return jsonResponse({ error: "position must be a valid child index" }, 400);
				}
				moveTo = newParent;
				movePosition = typeof position === "number" ? position : void 0;
			} else if (position !== void 0) {
				if (element instanceof STWPortal) return jsonResponse({ error: "The portal cannot be moved" }, 400);
				if (typeof position !== "number" || !Number.isInteger(position) || !element.parent || position < 0 || position >= element.parent.children.length) {
					return jsonResponse({ error: "position must be a valid child index" }, 400);
				}
				moveTo = element.parent;
				movePosition = position;
			}
			const link = linkedRoot(element);
			if (moveTo && link?.element === element && !(moveTo instanceof STWPortal))
				return jsonResponse({ error: "Linked webbaselets must remain at the portal root" }, 409);
			if (moveTo && link?.element !== element && link !== linkedRoot(moveTo))
				return jsonResponse({ error: "Elements cannot move across linked webbaselet boundaries" }, 409);
			if (moveTo && (treeBlockedByOther(element, session) || blockedByOther(moveTo, session) || blockedByOther(element.parent, session)))
				return jsonResponse({ error: "Element is blocked by another session" }, 409);
			if ((element instanceof STWArea || element instanceof STWPage) && "ref" in updates) {
				if (typeof updates.ref !== "string") return jsonResponse({ error: "ref must be a string" }, 400);
				const nextRef = updates.ref.trim();
				if (nextRef && element.children.length)
					return jsonResponse({ error: "Elements with children cannot become shortcuts" }, 400);
				validateElementShortcutRef(element.type, nextRef, element, moveTo || element.parent);
			} else if (moveTo && element instanceof STWArea && element.ref) {
				validateElementShortcutRef(element.type, element.ref, element, moveTo);
			}
			if (replacement) replacement.blocked = element.blocked;
			const previousLocalized = localizedReviewSnapshot(element);
			(replacement || element).update(localizedSession, updates);
			if (replacement) {
				const parent = element.parent;
				parent.children[parent.children.indexOf(element)] = replacement;
				STWIndex.set(id, replacement);
				element = replacement;
			}
			applyLocalizedUpdates(element, localizedUpdates);
			invalidateLanguageReview(element, session.portal, previousLocalized);
			if (localizedUpdates.length) element.markModified();
			if (moveTo) {
				moveElement(element, moveTo, movePosition);
			}
			broadcastStudioTreeChange();
			const updated = seoOnly ? serializeSeoElement(element, localizedSession) : serializeLocalizedElement(element, localizedSession);
			const size = getWBOLElementFragmentSize(session.portal, element);
			if (Number.isSafeInteger(size)) updated.size = size;
			if (layoutWarnings.length) {
				updated.layoutWarnings = layoutWarnings;
				sendStudioMessage(session, layoutWarnings.join("\n"), "warning");
			}
			return jsonResponse(updated);
		}
		if (method === "DELETE" && id) {
			const element = STWIndex.get(id);
			if (!(element instanceof STWElement)) return jsonResponse({ error: "Element not found" }, 404);
			const link = linkedRoot(element);
			if (link?.element === element ? isProtectedWebbaselet(element.parent) : isProtectedWebbaselet(element))
				return jsonResponse({ error: "Webbaselet is read-only" }, 403);
			if (!canDevelopElement(session, element)) return jsonResponse({ error: "Forbidden" }, 403);
			if (treeBlockedByOther(element, session) || blockedByOther(element.parent, session))
				return jsonResponse({ error: "Element is blocked by another session" }, 409);
			if (element instanceof STWPortal) return jsonResponse({ error: "Cannot delete the portal" }, 405);
			const parent = element.parent;
			const index = parent?.children.indexOf(element) ?? -1;
			if (!parent || index < 0) return jsonResponse({ error: "Element is detached from the webbase" }, 409);
			parent.children.splice(index, 1);
			if (link?.element === element) unlinkLinkedWebbaselet(session.portal, element);
			removeElementTree(element);
			broadcastElementDeletion(element);
			return secureResponse(null, { status: 204 });
		}
		return jsonResponse(
			{ error: "Method not allowed" },
			405,
			{ Allow: "GET, POST, PUT, PATCH, DELETE" }
		);
	} catch (error) {
		if (error instanceof AdminApiError) return jsonResponse({ error: error.message }, error.status);
		if (error instanceof SyntaxError || error instanceof TypeError) {
			return jsonResponse({ error: error.message }, 400);
		}
		console.error("WBOL API request failed:", error);
		return jsonResponse({ error: "Internal server error" }, 500);
	}
}

function buildSearchMatcher(query, regex, matchCase, wholeWord) {
	const pattern = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const source = wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])` : pattern;
	return new RegExp(source, matchCase ? "u" : "iu");
}

function elementMatchesSearch(element, matcher, locale, localizedSession, developerVisible) {
	const testText = (value) => value !== null && value !== undefined && matcher.test(String(value));
	if (testText(element.name?.get(locale)) || testText(element.slug?.get(locale)) || testText(element.metadata?.get(locale)))
		return true;
	if (!developerVisible) return false;
	if (element instanceof STWContent) {
		const layout = resolveLocalizedValue(element.layout, localizedSession,
			element.getLocalizationDefaultLanguage(localizedSession));
		const layoutText = typeof layout === "string" ? layout : layout?.wbll || "";
		if (testText(layoutText)) return true;
	}
	for (const value of [
		element.subtype || (element instanceof STWContent ? element.type : undefined),
		element.section, element.sequence, element.cssClass, element.connector,
		element.query, element.params, element.contentType, element.ref,
		element.template, element.mainpage, element.version, element.inheritContents
	]) {
		if (testText(value)) return true;
	}
	if (Array.isArray(element.langs) && element.langs.some(testText)) return true;
	if (element.visibility instanceof Map) {
		for (const [role, visible] of element.visibility) {
			if (testText(role) || testText(visible)) return true;
		}
	}
	if (element.connectors instanceof Map) {
		for (const [id, value] of element.connectors) {
			if (testText(id) || testText(value)) return true;
		}
	}
	const matchesNested = (value, key) => {
		if (value === null || value === undefined) return false;
		if (typeof value !== "object") return testText(value);
		if (value instanceof Map) {
			if (key === "name") return testText(value.get(locale));
			for (const [k, v] of value) {
				if ((key === "visibility" || key === "connectors") && testText(k)) return true;
				if (matchesNested(v, k)) return true;
			}
			return false;
		}
		if (Array.isArray(value)) return value.some((item) => matchesNested(item));
		if (key === "name") return testText(value[locale]);
		for (const [k, v] of Object.entries(value)) {
			if ((key === "visibility" || key === "connectors") && testText(k)) return true;
			if (matchesNested(v, k)) return true;
		}
		return false;
	};
	if (element.options && matchesNested(element.options, "options")) return true;
	if (element.extra !== undefined && matchesNested(element.extra, "extra")) return true;
	return false;
}

function canEditElement(session, element) {
	return canDevelopElement(session, element) ||
		(element instanceof STWPortal && session.roles.includes("developer") &&
			(session.roles.includes("leaddeveloper") || session.roles.includes("root")));
}

async function importWebbaselet(session, parent, xml, mode = "import") {
	if (!(parent instanceof STWPortal || parent instanceof STWArea || parent instanceof STWPage))
		throw new TypeError("Destination cannot contain children");
	if ((parent instanceof STWArea || parent instanceof STWPage) && parent.ref)
		throw new TypeError("Shortcut elements cannot contain children");
	if (isProtectedWebbaselet(parent)) throw new AdminApiError(403, "Webbaselet is read-only");
	if (blockedByOther(parent, session)) throw new AdminApiError(409, "Destination is blocked by another session");
	let definition;
	try {
		definition = WBOL(xml);
	} catch (error) {
		throw new TypeError(`Invalid WBOL: ${error.message}`);
	}
	const source = definition[WBOL_SOURCE];
	if ((source.localName || source.tagName) !== "webbaselet")
		throw new TypeError("Only a webbaselet can be imported");
	const validateSource = node => {
		const seen = new Set();
		for (const child of Array.from(node.childNodes)) {
			if (child.nodeType !== 1) continue;
			const tag = child.localName || child.tagName;
			if (["name", "children", "visibility", "layout", "query", "metadata", "options"].includes(tag)) {
				if (seen.has(tag)) throw new TypeError(`Duplicate ${tag} in WBOL element`);
				seen.add(tag);
			}
			if (tag === "children") {
				for (const item of Array.from(child.childNodes))
					if (item.nodeType === 1) validateSource(item);
			}
		}
	};
	validateSource(source);
	const ids = collectDefinitionIds(definition);
	const checkIds = () => {
		if (new Set(ids).size !== ids.length || ids.some(id => STWIndex.has(id)))
			throw new AdminApiError(409, `Element UUID already exists: ${ids.filter((id, index) => ids.indexOf(id) !== index || STWIndex.has(id)).join(", ")}`);
	};
	checkIds();
	const validate = async node => {
		const prefix = node.type === "Area" ? "a" : node.type === "Page" ? "p" : node.type === "Content" ? "c" : "";
		if (!prefix || !isValidId(node.uuid, prefix))
			throw new TypeError(`Invalid element UUID: ${node.uuid || "(missing)"}`);
		const kind = node.subtype || node.type;
		if (!STWFactory[kind] || kind === "Portal") throw new TypeError(`Unknown element type: ${kind}`);
		if (node.type === "Content" && !(STWFactory[kind].prototype instanceof STWContent))
			throw new TypeError(`Invalid content type: ${kind}`);
		if (!node.name || !Object.keys(node.name).length) throw new TypeError(`Missing name for ${node.uuid}`);
		for (const role of Object.keys(node.visibility || {})) {
			if (role === "root" || role === "administrator") throw new AdminApiError(403, `Cannot import ${role} visibility`);
			if (!await STWSecurity.isKnownRole(role)) throw new TypeError(`Unknown role: ${role}`);
		}
		const validateOptions = async options => {
			for (const option of options || []) {
				for (const role of Object.keys(option.visibility || {})) {
					if (role === "root" || role === "administrator") throw new AdminApiError(403, `Cannot import ${role} visibility`);
					if (!await STWSecurity.isKnownRole(role)) throw new TypeError(`Unknown role: ${role}`);
				}
				await validateOptions(option.options);
			}
		};
		await validateOptions(node.options);
		for (const child of node.children || []) {
			if ((node.type === "Area" || node.type === "Page") && node.ref)
				throw new TypeError("Shortcut elements cannot contain children");
			if (node.type === "Content" || node.type === "Page" && child.type !== "Content")
				throw new TypeError(`Invalid child of ${node.type}`);
			await validate(child);
		}
	};
	await validate(definition);
	if (STWIndex.get(parent.uuid) !== parent || !canEditElement(session, parent))
		throw new AdminApiError(409, "Destination is no longer available");
	if (isProtectedWebbaselet(parent)) throw new AdminApiError(403, "Webbaselet is read-only");
	if (blockedByOther(parent, session)) throw new AdminApiError(409, "Destination is blocked by another session");
	checkIds();
	const unpack = mode === "children" || parent instanceof STWPage;
	const definitions = unpack ? definition.children || [] : [definition];
	if (!definitions.length) throw new TypeError("The webbaselet has no contents to import");
	if (parent instanceof STWPage && definitions.some(item => item.type !== "Content"))
		throw new TypeError("A page can only contain Content elements");
	const container = Array.from(source.childNodes).find(node => node.nodeType === 1 && (node.localName || node.tagName) === "children");
	const sourceChildren = container ? Array.from(container.childNodes).filter(node => node.nodeType === 1) : [];
	const sourceNodes = new Map(sourceChildren.map(node => [node.getAttribute("uuid"), node]));
	if (unpack) {
		const origin = getWBOLOrigin(session.portal, parent);
		const replaceOrigin = node => {
			if (node.nodeType !== 1) return;
			if (node.getAttribute("origin") === definition.uuid) node.setAttribute("origin", origin);
			for (const child of Array.from(node.childNodes)) replaceOrigin(child);
		};
		sourceChildren.forEach(replaceOrigin);
	}
	const created = [];
	try {
		for (const item of definitions) {
			const element = createElement(item);
			created.push(element);
			registerWBOLExportSource(session.portal, element, definition, unpack ? sourceNodes.get(item.uuid) : source);
		}
	} catch (error) {
		for (const id of ids) STWIndex.delete(id);
		throw error;
	}
	for (const element of created) {
		element.parent = parent;
		parent.children.push(element);
		indexElementTree(element);
	}
	const slugConflicts = findImportedSlugConflicts(session.portal, parent, created);
	parent.markModified();
	broadcastStudioTreeChange();
	return jsonResponse({ ids: created.map(element => element.uuid), slugConflicts }, 201);
}

function findImportedSlugConflicts(portal, parent, created) {
	const conflicts = new Map();
	const compare = (siblings, additions) => {
		const languages = new Set([...(portal.langs || []), ...siblings.flatMap(item => [...item.slug.keys()])]);
		for (const language of languages) {
			const localizedSession = { placeholders: new Map([
				["@@stwlanguage", language],
				["@@stwdefaultlanguage", portal.langs?.[0] || "en"]
			]) };
			for (const element of additions) {
				const slug = resolveLocalizedValue(element.slug, localizedSession,
					element.getLocalizationDefaultLanguage(localizedSession));
				if (slug && siblings.some(other => other !== element &&
					resolveLocalizedValue(other.slug, localizedSession,
						other.getLocalizationDefaultLanguage(localizedSession)) === slug))
					conflicts.set(`${language}\0${slug}`, { language, slug });
			}
		}
		for (const element of additions) compare(element.children, element.children);
	};
	compare(parent.children, created);
	return [...conflicts.values()];
}

function ownsBlock(element, session) {
	const block = element && elementBlocks.get(element.uuid);
	return Boolean(element?.blocked && block && session.sessionId &&
		block.sessionId === session.sessionId && block.user === session.user);
}

function blockedByOther(element, session) {
	return Boolean(element && !ownsBlock(element, session) &&
		(element.blocked || editorReservations.get(element.uuid)?.has(session.sessionId)));
}

function releaseSessionBlocks(session) {
	if (!session.sessionId) return;
	for (const [id, reservations] of editorReservations) {
		reservations.delete(session.sessionId);
		if (!reservations.size) editorReservations.delete(id);
	}
	for (const [id, block] of elementBlocks) {
		if (block.sessionId !== session.sessionId) continue;
		elementBlocks.delete(id);
		const element = STWIndex.get(id);
		if (!element) continue;
		element.blocked = "";
		broadcastElementBlock(element);
	}
}

function treeBlockedByOther(element, session) {
	return blockedByOther(element, session) || element.children.some((child) => treeBlockedByOther(child, session));
}

function serializeTreeNode(element) {
	const isContent = element.isContent ?? "contentType" in element;
	const result = {
		uuid: element.uuid,
		type: isContent ? "Content" : element.type,
		...(isContent ? { subtype: element.subtype || element.type } : {}),
		name: element.name instanceof Map ? Object.fromEntries(element.name) : element.name,
		...(element.type !== "Portal" && element.slug instanceof Map ? { slug: Object.fromEntries(element.slug) } : {}),
		...(Array.isArray(element.langs) ? { langs: element.langs } : {}),
		...(element.ref ? { ref: element.ref } : {}),
		...(isContent ? { section: element.section, sequence: element.sequence } : {}),
		...(element.options ? { options: true } : {}),
		verified: element.verified,
		modified: element.modified
	};
	return result;
}

function filterVisibilityTree(element, session, visibilitySession, root = false) {
	if (isDeployed() && webbaseletKind(element) === "studio") return null;
	const developerVisible = canDevelopElement(session, element);
	const seoVisible = session.roles.includes("seo") && Boolean(element.isVisible(session, "seo") & 1);
	const agentVisible = isAiAgentVisible(session, element);
	if (!root && !developerVisible && !seoVisible && !agentVisible) return null;
	const result = {
		uuid: element.uuid,
		visibility: element.isVisible(visibilitySession),
		children: element.children
			.map((child) => filterVisibilityTree(child, session, visibilitySession, false))
			.filter(Boolean)
	};
	return result;
}

function filterAccessibleTree(element, session, visibilitySession, root = false, portal = session.portal, fragmentSizes, view = "") {
	if (isDeployed() && webbaseletKind(element) === "studio") return null;
	const developerVisible = canDevelopElement(session, element);
	const seoVisible = session.roles.includes("seo") && Boolean(element.isVisible(session, "seo") & 1);
	const agentVisible = isAiAgentVisible(session, element);
	if (!root && !developerVisible && !seoVisible && !agentVisible) return null;
	let result;
	if (developerVisible || root && session.roles.includes("developer")) {
		result = view === "tree" ? serializeTreeNode(element) : serializeSTWElement(element, undefined, false);
	} else if (seoVisible) {
		result = serializeSeoElement(element, session);
	} else if (agentVisible) {
		result = serializeAiAgentElement(element, session);
	} else {
		result = { uuid: element.uuid, type: element.type, subtype: element.subtype || element.type };
	}
	if (fragmentSizes) result.size = requireFragmentSize(fragmentSizes, element);
	result.icon = element.icon;
	if (element instanceof STWPortal) result.pathname = "/";
	else if (element instanceof STWArea || element instanceof STWPage) result.pathname = element.pathname(session);
	if (element instanceof STWContent) result.section = element.section;
	// AI agents get a read-only structural view without Studio editing state.
	if (session.roles.includes("developer") || session.roles.includes("seo")) {
		result.blocked = element.blocked;
		result.blockOwned = ownsBlock(element, session);
		result.unsaved = isWBOLModified(portal, element);
		const link = linkedRoot(element);
		result.readonly = isProtectedWebbaselet(element);
		result.linkedRoot = link?.element === element;
		result.developmentApproved = Boolean(link?.approved);
		result.referenceWritable = result.linkedRoot && !isProtectedWebbaselet(element.parent);
		result.visibility = element.isVisible(visibilitySession);
	}
	result.children = element.children
		.map((child) => filterAccessibleTree(child, session, visibilitySession, false, portal, fragmentSizes, view))
		.filter(Boolean);
	return result;
}

function requireFragmentSize(fragmentSizes, element) {
	const size = fragmentSizes?.get(element.uuid);
	if (!Number.isSafeInteger(size))
		throw new Error(`Could not calculate WBOL fragment size for element ${element.uuid}`);
	return size;
}

function isAiAgentVisible(session, element) {
	return isAiAgentSession(session) && Boolean(element.isVisible(session, "ai_agent") & 1);
}

function serializeAiAgentElement(element, session) {
	return {
		uuid: element.uuid,
		type: element.type,
		subtype: element.subtype || element.type,
		icon: element.icon,
		name: localizedValue(element, "name", session),
		...(element instanceof STWPortal ? {} : { slug: localizedValue(element, "slug", session) }),
		metadata: localizedValue(element, "metadata", session),
		metadataReadonly: true
	};
}

function serializeSeoElement(element, session) {
	return {
		uuid: element.uuid,
		type: element.type,
		subtype: element.subtype || element.type,
		icon: element.icon,
		blocked: element.blocked,
		blockOwned: ownsBlock(element, session),
		locked: isProtectedWebbaselet(element) || !ownsBlock(element, session),
		...(isProtectedWebbaselet(element) ? { readonly: "true" } : {}),
		name: localizedValue(element, "name", session),
		...(element instanceof STWPortal ? {} : { slug: localizedValue(element, "slug", session) }),
		metadata: localizedValue(element, "metadata", session),
		verified: element.verified,
		metadataReadonly: true
	};
}

function serializeLocalizedElement(element, session) {
	const result = serializeSTWElement(element);
	result.blockOwned = ownsBlock(element, session);
	result.locked = isProtectedWebbaselet(element) || !result.blockOwned;
	if (isProtectedWebbaselet(element)) result.readonly = "true";
	for (const field of element instanceof STWPortal ? ["name", "metadata"] : ["name", "slug", "metadata"]) {
		result[field] = localizedValue(element, field, session);
	}
	if (element instanceof STWContent) {
		result.type = element.type;
		result.subtype = element.subtype || element.type;
		const layout = resolveLocalizedValue(element.layout, session, element.getLocalizationDefaultLanguage(session));
		result.layout = typeof layout === "string" ? layout : layout?.wbll || "";
	}
	result.hasConnectorRequirements = Object.keys(readConnectorRequirements(element, session)).length > 0;
	return result;
}

function localizedValue(element, field, session) {
	if (field === "slug" && element.type === "Portal") return "";
	const defaultLanguage = element.getLocalizationDefaultLanguage(session);
	const resolved = resolveLocalizedValue(element[field], session, defaultLanguage);
	if (field === "slug") {
		return resolved || normalizeSlug(resolveLocalizedValue(element.name, session, defaultLanguage) || `New ${element.type}`);
	}
	return resolved ?? "";
}

function resolveEditingLocale(url, session, defaultLanguage) {
	const requested = url.searchParams.has("locale")
		? url.searchParams.get("locale")
		: defaultLanguage || session.placeholders.get("@@stwlanguage");
	const locale = canonicalLocale(requested);
	if (locale) return locale;
	if (url.searchParams.has("locale"))
		throw new TypeError(`Unsupported editing locale: ${requested || ""}`);
	const portal = session.portal instanceof STWPortal ? session.portal : STWPortal.instance;
	return canonicalLocale(portal.langs?.[0]) || "en";
}

function prepareLocalizedUpdates(patch, defaultLocale, element) {
	const updates = [];
	const patchedNames = new Map();
	const defaultSlugFor = (locale) => {
		if (!element || element.type === "Portal") return "";
		const fallbackName = patchedNames.get(locale) ||
			element.name.get(locale) ||
			patchedNames.values().next().value ||
			element.name.values().next().value ||
			`New ${element.type}`;
		return normalizeSlug(fallbackName);
	};
	for (const field of ["name", "slug", "metadata"]) {
		if (!(field in patch)) continue;
		const value = patch[field];
		if (typeof value === "string") {
			let normalized = normalizeLocalizedValue(field, value);
			if (field === "name") patchedNames.set(defaultLocale, normalized);
			else if (field === "slug" && !normalized) normalized = defaultSlugFor(defaultLocale);
			updates.push({ field, locale: defaultLocale, value: normalized });
			continue;
		}
		if (!isRecord(value)) {
			throw new TypeError(`${field} must be a string or locale-to-string object`);
		}
		for (const [locale, localizedValue] of Object.entries(value)) {
			if (typeof localizedValue !== "string") {
				throw new TypeError(`${field} values must be strings`);
			}
			const normalizedLocale = canonicalLocale(locale);
			if (!normalizedLocale) {
				throw new TypeError(`Unsupported editing locale: ${locale}`);
			}
			let normalized = normalizeLocalizedValue(field, localizedValue);
			if (field === "name") patchedNames.set(normalizedLocale, normalized);
			else if (field === "slug" && !normalized) normalized = defaultSlugFor(normalizedLocale);
			updates.push({
				field,
				locale: normalizedLocale,
				value: normalized
			});
		}
	}
	return updates;
}

function normalizeLocalizedValue(field, value) {
	if (field === "metadata") return value.trim() ? normalizeMetadata(value) : "";
	if (field !== "slug") return value;
	return normalizeSlug(value);
}

function applyLocalizedUpdates(element, updates) {
	for (const { field, locale, value } of updates) {
		if (field === "metadata" && !value) element.metadata.delete(locale);
		else element[field].set(locale, value);
	}
}

async function handleMoveRoute(request, element, session) {
	if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
	try {
		const body = await readJson(request);
		if (!isRecord(body) || typeof body.parentId !== "string" ||
			Object.keys(body).some((key) => !["parentId", "position", "beforeId", "afterId"].includes(key)) ||
			["position", "beforeId", "afterId"].filter(key => key in body).length > 1 ||
			("beforeId" in body && typeof body.beforeId !== "string") ||
			("afterId" in body && typeof body.afterId !== "string")) {
			throw new TypeError("Expected parentId and at most one of position, beforeId, or afterId");
		}
		if (element instanceof STWPortal) {
			throw new TypeError("The portal cannot be moved");
		}
		const destination = STWIndex.get(body.parentId);
		if (!(destination instanceof STWElement)) {
			return jsonResponse({ error: "Destination element not found" }, 404);
		}
		if (isProtectedWebbaselet(destination)) {
			return jsonResponse({ error: "Webbaselet is read-only" }, 403);
		}
		if (!canEditElement(session, destination)) return jsonResponse({ error: "Forbidden" }, 403);
		if (blockedByOther(element, session) || blockedByOther(destination, session) || blockedByOther(element.parent, session))
			return jsonResponse({ error: "Element is blocked by another session" }, 409);
		const sourceParent = element.parent;
		if (!sourceParent || !sourceParent.children.includes(element)) {
			return jsonResponse({ error: "Element is detached from the webbase" }, 409);
		}

		if (destination instanceof STWContent) {
			if ("beforeId" in body || "afterId" in body)
				return jsonResponse({ error: "Sibling placement is not supported for content options" }, 400);
			if (!Array.isArray(destination.options)) {
				return jsonResponse({ error: "Destination content does not support options" }, 400);
			}
			if (wouldCreateOptionCycle(element, destination, session)) {
				return jsonResponse({ error: "Moving this element would create a content option recursion" }, 400);
			}
			if (destination.options.some((option) => resolveOptionReference(option.ref, session) === element)) {
				return jsonResponse({ error: "Element is already an option of the destination" }, 409);
			}
			const position = body.position === void 0 ? destination.options.length : body.position;
			if (!Number.isInteger(position) || position < 0 || position > destination.options.length) {
				return jsonResponse({ error: "position must be a valid option index" }, 400);
			}
			destination.options.splice(position, 0, {
				name: new Map(),
				ref: element.uuid,
				parameters: ""
			});
			destination.markModified();
			broadcastStudioTreeChange();
			return jsonResponse({
				uuid: element.uuid,
				parentId: destination.uuid,
				position,
				option: true
			});
		}

		const sourceLink = linkedRoot(element);
		if ((sourceLink?.element === element ? isProtectedWebbaselet(sourceParent) : isProtectedWebbaselet(element)))
			return jsonResponse({ error: "Webbaselet is read-only" }, 403);
		if (!(destination instanceof STWPortal || destination instanceof STWArea || destination instanceof STWPage)) {
			return jsonResponse({ error: "Destination must be a Portal, Area, Page, or option-capable Content" }, 400);
		}
		if ((destination instanceof STWArea || destination instanceof STWPage) && destination.ref) {
			return jsonResponse({ error: "Shortcut elements cannot contain children" }, 400);
		}
		if (element instanceof STWArea && destination instanceof STWPage) {
			return jsonResponse({ error: "An area cannot be a child of a page" }, 400);
		}
		if (destination === element || isDescendantOf(destination, element)) {
			return jsonResponse({ error: "An element cannot be moved into itself or its descendants" }, 400);
		}
		if (element instanceof STWArea && element.ref) {
			validateElementShortcutRef(element.type, element.ref, element, destination);
		}
		const link = linkedRoot(element);
		if (link?.element === element && !(destination instanceof STWPortal))
			return jsonResponse({ error: "Linked webbaselets must remain at the portal root" }, 409);
		if (link?.element !== element && link !== linkedRoot(destination))
			return jsonResponse({ error: "Elements cannot move across linked webbaselet boundaries" }, 409);
		if (treeBlockedByOther(element, session))
			return jsonResponse({ error: "Element or descendant is blocked by another session" }, 409);
		const maxPosition = destination === sourceParent ? sourceParent.children.length - 1 : destination.children.length;
		let position = body.position === void 0 ? maxPosition : body.position;
		if ("beforeId" in body || "afterId" in body) {
			const sibling = STWIndex.get(body.beforeId ?? body.afterId);
			if (!sibling || sibling === element || sibling.parent !== destination ||
				!destination.children.includes(sibling) || !canDevelopElement(session, sibling)) {
				return jsonResponse({ error: "Destination sibling is unavailable" }, 409);
			}
			const siblings = destination.children.filter(child => child !== element);
			position = siblings.indexOf(sibling) + ("afterId" in body ? 1 : 0);
		}
		if (!Number.isInteger(position) || position < 0 || position > maxPosition) {
			return jsonResponse({ error: "position must be a valid child index" }, 400);
		}
		moveElement(element, destination, position);
		destination.markModified();
		broadcastStudioTreeChange();
		return jsonResponse({
			uuid: element.uuid,
			parentId: destination.uuid,
			position,
			option: false
		});
	} catch (error) {
		return apiErrorResponse(error, "WBOL element move failed:");
	}
}

async function handleVisibilityRoute(request, element, session) {
	const method = request.method.toUpperCase();
	const isLeadDeveloper = session.roles.includes("leaddeveloper") || session.roles.includes("root");
	if (method === "GET") {
		if (!isLeadDeveloper && !canDevelopElement(session, element)) {
			return jsonResponse({ error: "Forbidden" }, 403);
		}
		return jsonResponse(Object.fromEntries(element.visibility));
	}
	if (method !== "PUT" && method !== "PATCH") return methodNotAllowed("GET, PUT, PATCH");
	if (!isLeadDeveloper) return jsonResponse({ error: "Forbidden" }, 403);
	try {
		const body = await readJson(request);
		if (!isRecord(body)) throw new TypeError("Expected a role-to-visibility object");
		for (const [role, visible] of Object.entries(body)) {
			if (!role || visible !== null && typeof visible !== "boolean") {
				throw new TypeError("Visibility values must be true, false, or null");
			}
			if (role === "root" || role === "administrator") {
				throw new AdminApiError(403, `LeadDeveloper cannot assign the ${role} role`);
			}
			if (visible !== null && !await STWSecurity.isKnownRole(role)) {
				throw new TypeError(`Unknown role: ${role}`);
			}
			if (element instanceof STWPortal && visible === true) {
				throw new AdminApiError(403, "The portal can only grant visibility to the root role");
			}
		}
		if (blockedByOther(element, session)) return jsonResponse({ error: "Element is blocked by another session" }, 409);
		if (method === "PUT") {
			for (const role of element.visibility.keys()) {
				if (role !== "root" && role !== "administrator") element.visibility.delete(role);
			}
		}
		for (const [role, visible] of Object.entries(body)) {
			if (visible === null) element.visibility.delete(role);
			else element.visibility.set(role, visible);
		}
		if (element instanceof STWPortal) element.visibility.set("root", true);
		element.markModified();
		broadcastStudioTreeChange();
		return jsonResponse(Object.fromEntries(element.visibility));
	} catch (error) {
		return apiErrorResponse(error, "WBOL visibility update failed:");
	}
}

async function handleOptionsRoute(request, element, session) {
	if (!(element instanceof STWContent) || !Array.isArray(element.options)) {
		return jsonResponse({ error: "Options are not supported for this element" }, 404);
	}
	const method = request.method.toUpperCase();
	if (method === "GET") return jsonResponse(serializeOptions(element.options));
	if (method !== "PUT" && method !== "PATCH") return methodNotAllowed("GET, PUT, PATCH");
	try {
		if (method === "PATCH") {
			const locale = resolveEditingLocale(new URL(request.url), session,
				element.getLocalizationDefaultLanguage(session));
			const patch = await readJson(request);
			if (!isRecord(patch) || !Array.isArray(patch.path) || !patch.path.length ||
				!patch.path.every((index) => Number.isInteger(index) && index >= 0) ||
				typeof patch.name !== "string" ||
				Object.keys(patch).some((key) => !["path", "name"].includes(key))) {
				throw new TypeError("Expected { path: number[], name: string }");
			}
			let options = element.options;
			let option;
			for (let depth = 0; depth < patch.path.length; depth++) {
				option = options[patch.path[depth]];
				if (!option) return jsonResponse({ error: "Option path not found" }, 404);
				if (blockedByOther(element, session)) return jsonResponse({ error: "Element is blocked by another session" }, 409);
				if (depth < patch.path.length - 1) {
					if (!Array.isArray(option.options)) return jsonResponse({ error: "Option path not found" }, 404);
					options = option.options;
				}
			}
			if (!option) return jsonResponse({ error: "Option path not found" }, 404);
			const previousLocalized = localizedReviewSnapshot(element);
			if (!(option.name instanceof Map)) option.name = new Map(Object.entries(option.name || {}));
			option.name.set(locale, patch.name);
			invalidateLanguageReview(element, session.portal, previousLocalized);
			element.markModified();
			broadcastStudioTreeChange();
			return jsonResponse(serializeOptions(element.options));
		}
		const input = await readJson(request);
		const previous = element.options;
		const existing = new Map();
		const collect = options => {
			for (const option of options) {
				existing.set(optionId(option), option);
				if (Array.isArray(option.options)) collect(option.options);
			}
		};
		collect(previous);
		const previousSnapshot = JSON.stringify(serializeOptions(previous));
		const options = normalizeOptions(input);
		const used = new Set();
		const privileged = session.roles.includes("leaddeveloper") || session.roles.includes("root");
		const validate = async (inputOptions, normalized) => {
			for (let i = 0; i < inputOptions.length; i++) {
				const inputOption = inputOptions[i];
				const option = normalized[i];
				const id = inputOption.id;
				if (id !== undefined && (typeof id !== "string" || !existing.has(id) || used.has(id)))
					throw new TypeError("Invalid or duplicate option id");
				const old = id === undefined ? {} : existing.get(id).visibility || {};
				if (id !== undefined) {
					used.add(id);
					optionIds.set(option, id);
				}
				const roles = new Set([...Object.keys(old), ...Object.keys(option.visibility)]);
				for (const role of roles) {
					const changed = old[role] !== option.visibility[role];
					if (!changed) continue;
					if (!privileged || role === "root" || role === "administrator")
						throw new AdminApiError(403, `Cannot change ${role} option visibility`);
					if (Object.hasOwn(option.visibility, role) && !await STWSecurity.isKnownRole(role))
						throw new TypeError(`Unknown role: ${role}`);
				}
				if (inputOption.options !== undefined) await validate(inputOption.options, option.options);
			}
		};
		await validate(input, options);
		if (element.options !== previous || JSON.stringify(serializeOptions(previous)) !== previousSnapshot)
			return jsonResponse({ error: "Options changed during update" }, 409);
		if (blockedByOther(element, session)) return jsonResponse({ error: "Element is blocked by another session" }, 409);
		const previousLocalized = localizedReviewSnapshot(element);
		element.options = options;
		invalidateLanguageReview(element, session.portal, previousLocalized);
		element.markModified();
		broadcastStudioTreeChange();
		return jsonResponse(serializeOptions(element.options));
	} catch (error) {
		return apiErrorResponse(error, "WBOL options update failed:");
	}
}

async function handlePortalConnectorsRoute(request, portal, session) {
	const method = request.method.toUpperCase();
	if (method === "GET") return jsonResponse(Object.fromEntries(portal.connectors));
	if (method !== "PUT") return methodNotAllowed("GET, PUT");
	try {
		const connectors = await readJson(request);
		if (!isRecord(connectors) || !Object.values(connectors).every((value) => typeof value === "string")) {
			throw new TypeError("Expected a connector name-to-value object");
		}
		if (blockedByOther(portal, session)) return jsonResponse({ error: "Element is blocked by another session" }, 409);
		portal.connectors = new Map(Object.entries(connectors));
		portal.markModified();
		broadcastStudioTreeChange();
		return jsonResponse(Object.fromEntries(portal.connectors));
	} catch (error) {
		return apiErrorResponse(error, "WBOL portal connector update failed:");
	}
}

function readConnectorRequirements(element, session) {
	if (!(element instanceof STWArea)) return {};
	const spec = STWConnectors.areaRequirement(element, session);
	if (isRecord(spec) && typeof spec.name === "string" && spec.name.trim())
		return { [spec.name]: spec };
	return {};
}

async function handleElementRequirementsRoute(request, element, portal, session, url) {
	if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
	const canConfigure = session.roles.includes("root") || session.roles.includes("leaddeveloper");
	const canInspect = canConfigure ||
		session.roles.includes("developer") ||
		Boolean(element.isVisible(session) & 1);
	if (!canInspect) return jsonResponse({ error: "Forbidden" }, 403);

	try {
		await STWConnectors.initialize();
		const requirements = readConnectorRequirements(element, session);
		const requestedSlot = url.searchParams.get("slot") || "";
		const previewConnector = url.searchParams.get("connector") || "";
		const sqlConnectors = canConfigure
			? (await STWConnectors.listSqlConnectors()).filter((connector) => connector.type === "postgres")
			: [];
		if (url.searchParams.get("format") === "options") {
			return jsonResponse(canConfigure
				? sqlConnectors.map((c) => ({
					value: c.id,
					label: `${c.name} (${c.type}${c.connected ? "" : " - offline"})`
				}))
				: []);
		}
		const slots = [];
		const missingSlots = [];

		for (const [slot, spec] of Object.entries(requirements)) {
			if (!isRecord(spec)) continue;
			const kind = typeof spec.kind === "string" ? spec.kind.toLowerCase() : "sql";
			const boundDirect = false;
			const boundTo = portal?.connectors instanceof Map ? (portal.connectors.get(element.uuid) || "") : "";
			const boundType = STWConnectors.connectorConfigs.get(boundTo)?.type || STWConnectors.connectors.get(boundTo)?.type;
			const isBound = Boolean(boundTo && boundType === "postgres");
			if (!isBound) missingSlots.push(slot);

			if (!canConfigure) {
				slots.push({ slot, kind, bound: isBound });
				continue;
			}

			const target = (requestedSlot && requestedSlot !== slot)
				? boundTo
				: (previewConnector || boundTo);
			const dialect = target ? await STWConnectors.withContent(undefined, () => STWConnectors.getType(target, session)) : null;
			const declaredTables = [...(Array.isArray(spec.tables) ? spec.tables : []),
				...(Array.isArray(spec.views) ? spec.views : [])].map((t) => String(t).trim()).filter(Boolean);
			const ddl = dialect === "postgres" && typeof spec.ddl === "string" ? spec.ddl : "";
			let existingTables = [];
			let missingTables = [...declaredTables];
			let connectionError = "";
			if (target && dialect !== "postgres") {
				connectionError = `Connector "${target}" must use PostgreSQL`;
			} else if (target && kind === "sql") {
				try {
					const found = new Set(await STWConnectors.withContent(undefined, () => STWConnectors.listTables(target, session)));
					existingTables = declaredTables.filter((t) => found.has(t.toLowerCase()));
					missingTables = declaredTables.filter((t) => !found.has(t.toLowerCase()));
				} catch (error) {
					connectionError = error instanceof Error ? error.message : String(error);
				}
			}
			const ready = Boolean(isBound && !connectionError && missingTables.length === 0);
			slots.push({
				slot,
				kind,
				description: typeof spec.description === "string" ? spec.description : "",
				bound: isBound,
				boundDirect,
				boundTo,
				target,
				dialect,
				tables: declaredTables,
				existingTables,
				missingTables,
				ready,
				ddl,
				dialects: ["postgres"],
				...(connectionError ? { connectionError } : {})
			});
		}

		const allBound = slots.length > 0 && missingSlots.length === 0;
		const allReady = canConfigure ? (slots.length > 0 && slots.every((s) => s.ready)) : allBound;
		return jsonResponse({
			elementUuid: element.uuid,
			portalUuid: portal.uuid,
			canConfigure,
			allBound,
			allReady,
			missingSlots,
			slots,
			...(canConfigure ? { availableConnectors: sqlConnectors } : {})
		});
	} catch (error) {
		return apiErrorResponse(error, "WBOL element requirements check failed:");
	}
}

async function handleElementBindConnectorRoute(request, element, portal, session) {
	const method = request.method.toUpperCase();
	if (method !== "POST" && method !== "PUT") return methodNotAllowed("POST, PUT");
	try {
		const url = new URL(request.url);
		const body = await readJson(request);
		if (!isRecord(body)) throw new TypeError("Expected a JSON object");
		const slot = requireNonEmptyString(body.slot ?? url.searchParams.get("slot") ?? "", "slot");
		const connector = requireNonEmptyString(body.connector, "connector");
		const rawExecuteDdl = body.executeDdl ?? url.searchParams.get("executeDdl");
		const executeDdl = rawExecuteDdl !== false && rawExecuteDdl !== "false";
		const rawSave = body.save ?? url.searchParams.get("save");
		const shouldSave = rawSave !== false && rawSave !== "false";

		const requirements = readConnectorRequirements(element, session);
		const spec = requirements[slot];
		if (!isRecord(spec)) {
			return jsonResponse({ error: `Element does not declare connector requirement "${slot}"` }, 400);
		}
		const kind = typeof spec.kind === "string" ? spec.kind.toLowerCase() : "sql";

		await STWConnectors.initialize();
		const dialect = await STWConnectors.withContent(undefined, () => STWConnectors.getType(connector, session));
		if (!dialect) {
			return jsonResponse({ error: `Connector "${connector}" is not configured` }, 400);
		}
		if (kind !== "sql" || dialect !== "postgres") {
			return jsonResponse({ error: `Area integration requires a PostgreSQL connector` }, 400);
		}

		let executedStatements = 0;
		if (executeDdl) {
			const ddl = spec.ddl;
			if (!ddl) {
				return jsonResponse({ error: `No DDL defined for dialect "${dialect}" on slot "${slot}"` }, 400);
			}
			const result = await STWConnectors.withContent(undefined, () => STWConnectors.executeDdl(connector, ddl, session));
			executedStatements = result.executedStatements;
		}

		const declaredTables = [...(Array.isArray(spec.tables) ? spec.tables : []),
			...(Array.isArray(spec.views) ? spec.views : [])].map((t) => String(t).trim()).filter(Boolean);
		let existingTables = [];
		let missingTables = [...declaredTables];
		if (kind === "sql" && declaredTables.length) {
			try {
				const found = new Set(await STWConnectors.withContent(undefined, () => STWConnectors.listTables(connector, session)));
				existingTables = declaredTables.filter((t) => found.has(t.toLowerCase()));
				missingTables = declaredTables.filter((t) => !found.has(t.toLowerCase()));
			} catch (error) {
				throw new Error("Could not verify connector tables", { cause: error });
			}
		}

		if (missingTables.length)
			return jsonResponse({ error: `Missing required tables: ${missingTables.join(", ")}` }, 400);
		const previousBinding = portal.connectors.get(element.uuid);
		portal.connectors.set(element.uuid, connector);
		portal.markModified();
		let saved = false;
		if (shouldSave) {
			try {
				saveWebbase(portal);
				saved = true;
			} catch (error) {
				if (previousBinding === undefined) portal.connectors.delete(element.uuid);
				else portal.connectors.set(element.uuid, previousBinding);
				throw new Error(`Could not save connector binding${executedStatements ? "; database DDL was already executed" : ""}: ${error.message}`, { cause: error });
			}
		}
		broadcastStudioTreeChange();
		return jsonResponse({
			ok: true,
			slot,
			connector,
			dialect,
			executedStatements,
			existingTables,
			missingTables,
			ready: missingTables.length === 0,
			saved
		});
	} catch (error) {
		return apiErrorResponse(error, "WBOL connector binding failed:");
	}
}

async function handlePortalRolesRoute(request, portal, session) {
	const method = request.method.toUpperCase();
	if (!["GET", "POST", "PUT"].includes(method)) return methodNotAllowed("GET, POST, PUT");
	try {
		if (method === "GET") return jsonResponse(await STWSecurity.listRoles());
		const body = await readJson(request);
		if (!isRecord(body)) throw new TypeError("Expected a role object");
		const role = requireNonEmptyString(body.role, "role");
		if (blockedByOther(portal, session)) return jsonResponse({ error: "Element is blocked by another session" }, 409);
		await STWSecurity.createRole(role, portal);
		broadcastStudioTreeChange();
		return jsonResponse({ role }, 201);
	} catch (error) {
		return apiErrorResponse(error, "WBOL portal role creation failed:");
	}
}

function normalizeOptions(value) {
	if (!Array.isArray(value)) throw new TypeError("Options must be an array");
	return value.map((option) => {
		if (!isRecord(option)) throw new TypeError("Each option must be an object");
		for (const key of Object.keys(option)) {
			if (!["id", "name", "ref", "parameters", "visibility", "options"].includes(key)) {
				throw new TypeError(`Unsupported option field: ${key}`);
			}
		}
		const name = option.name ?? {};
		if (!isRecord(name) || !Object.values(name).every((text) => typeof text === "string")) {
			throw new TypeError("Option name must be a language-to-string object");
		}
		const ref = option.ref ?? "";
		const parameters = option.parameters ?? "";
		if (typeof ref !== "string" || typeof parameters !== "string") {
			throw new TypeError("Option ref and parameters must be strings");
		}
		const visibility = option.visibility ?? {};
		if (!isRecord(visibility) || !Object.entries(visibility).every(([role, visible]) => role && typeof visible === "boolean"))
			throw new TypeError("Option visibility must map roles to true or false");
		const result = { name: new Map(Object.entries(name)), ref, parameters, visibility: { ...visibility } };
		if (option.options !== void 0) result.options = normalizeOptions(option.options);
		return result;
	});
}

function serializeOptions(options) {
	return options.map((option) => ({
		...option,
		id: optionId(option),
		name: option.name instanceof Map ? Object.fromEntries(option.name) : option.name,
		visibility: { ...option.visibility },
		...(Array.isArray(option.options) ? { options: serializeOptions(option.options) } : {})
	}));
}

function optionId(option) {
	if (!optionIds.has(option)) optionIds.set(option, randomUUID());
	return optionIds.get(option);
}

function apiErrorResponse(error, context) {
	if (error instanceof SyntaxError || error instanceof TypeError || error instanceof AdminApiError) {
		return jsonResponse({ error: error.message }, error.status ?? 400);
	}
	if (error instanceof Error && /already exists/i.test(error.message)) {
		return jsonResponse({ error: error.message }, 409);
	}
	console.error(context, error);
	return jsonResponse({ error: "Internal server error" }, 500);
}

function createElement(definition) {
	const kind = typeof definition.subtype === "string" ? definition.subtype : definition.type;
	if (typeof kind !== "string" || !kind) throw new TypeError("element must specify a registered type");
	if (kind === "Portal") throw new TypeError("Cannot add a portal as a child");
	const constructor = STWFactory[kind];
	if (!constructor) throw new TypeError(`Unknown element type: ${kind}`);
	const previousIds = new Set(STWIndex.keys());
	try {
		return new constructor(definition);
	} catch (error) {
		for (const registeredId of STWIndex.keys()) {
			if (!previousIds.has(registeredId)) STWIndex.delete(registeredId);
		}
		throw error;
	}
}
async function readJson(request) {
	const contentLength = Number(request.headers.get("content-length") || 0);
	if (contentLength > MAX_BODY_SIZE) throw new TypeError("Request body is too large");
	const text = await request.text();
	if (new TextEncoder().encode(text).byteLength > MAX_BODY_SIZE) throw new TypeError("Request body is too large");
	return JSON.parse(text);
}
function moveElement(element, parent, position) {
	const previousParent = element.parent;
	const previousIndex = previousParent?.children.indexOf(element) ?? -1;
	if (!previousParent || previousIndex < 0) throw new TypeError("Element is detached from the webbase");
	previousParent.children.splice(previousIndex, 1);
	const targetPosition = Math.min(position ?? parent.children.length, parent.children.length);
	parent.children.splice(targetPosition, 0, element);
	element.parent = parent;
}
function wouldCreateOptionCycle(source, destination, session) {
	if (!(source instanceof STWContent)) return false;
	const visited = new Set();
	function reachesDestination(content) {
		if (content === destination) return true;
		if (visited.has(content)) return false;
		visited.add(content);
		function visitOptions(options) {
			for (const option of options || []) {
				const referenced = resolveOptionReference(option.ref, session);
				if (referenced instanceof STWContent && reachesDestination(referenced)) return true;
				if (visitOptions(option.options)) return true;
			}
			return false;
		}
		return visitOptions(content.options);
	}
	return reachesDestination(source);
}
function resolveOptionReference(ref, session) {
	if (typeof ref !== "string") return null;
	const target = ref.split(/[?#]/, 1)[0];
	const indexed = STWIndex.get(target);
	if (indexed instanceof STWElement) return indexed;
	return session.portal?.find(session, target) || null;
}
function isDescendantOf(element, ancestor) {
	for (let parent = element.parent; parent; parent = parent.parent) {
		if (parent === ancestor) return true;
	}
	return false;
}
function collectDefinitionIds(definition) {
	const ids = typeof definition.uuid === "string" ? [definition.uuid] : [];
	if (Array.isArray(definition.children)) {
		for (const child of definition.children) {
			if (isRecord(child)) ids.push(...collectDefinitionIds(child));
		}
	}
	return ids;
}
function validateElementShortcutRef(elementType, ref, selfElement = null, destinationParent = null) {
	if (!ref || (elementType !== "Area" && elementType !== "Page")) return;
	const targetId = typeof ref === "string" ? ref.trim() : "";
	if (!targetId) return;
	const target = STWIndex.get(targetId);
	if (!target) throw new TypeError("Shortcut target not found");
	if (elementType === "Area") {
		if (!(target instanceof STWArea)) throw new TypeError("Area shortcut target must be an Area");
		if (target.ref) throw new TypeError("Shortcut target cannot be another shortcut");
		if (selfElement && (target === selfElement || isDescendantOf(selfElement, target)))
			throw new TypeError("Area shortcut cannot reference itself or an ancestor");
		if (destinationParent && (target === destinationParent || isDescendantOf(destinationParent, target)))
			throw new TypeError("Area shortcut cannot reference an ancestor");
	} else if (elementType === "Page") {
		if (!(target instanceof STWPage)) throw new TypeError("Page shortcut target must be a Page");
		if (target.ref) throw new TypeError("Shortcut target cannot be another shortcut");
		if (selfElement && target === selfElement)
			throw new TypeError("Page shortcut cannot reference itself");
	}
}
function validateDefinitionTree(definition) {
	if ("visibility" in definition) {
		throw new AdminApiError(403, "Use the visibility route to change role visibility");
	}
	const validateOptionDefinitions = options => {
		if (!Array.isArray(options)) throw new TypeError("Options must be an array");
		for (const option of options) {
			if (!isRecord(option)) throw new TypeError("Each option must be an object");
			if ("visibility" in option) throw new AdminApiError(403, "Set option visibility through the options route");
			if (option.options !== undefined) validateOptionDefinitions(option.options);
		}
	};
	if (definition.options !== undefined) validateOptionDefinitions(definition.options);
	if ("icon" in definition) throw new TypeError("icon is determined by the element type");
	const kind = typeof definition.subtype === "string" ? definition.subtype : definition.type;
	if (typeof kind !== "string" || !STWFactory[kind] || kind === "Portal") {
		throw new TypeError(`Unknown or unsupported element type: ${String(kind || "")}`);
	}
	if (definition.section !== undefined) {
		if (!(STWFactory[kind]?.prototype instanceof STWContent)) {
			throw new TypeError("Only content elements have a section");
		}
		if (typeof definition.section !== "string" || (definition.section !== "" && !VALID_SECTIONS.has(definition.section))) {
			throw new TypeError("Section must be empty or one of: header, leftPanel, main, rightPanel, footer, modal, modeless, message");
		}
	}
	if ((definition.type === "Area" || definition.type === "Page") && definition.ref &&
		Array.isArray(definition.children) && definition.children.length > 0) {
		throw new TypeError("Shortcut elements cannot contain children");
	}
	if (definition.children === void 0) return;
	if (!Array.isArray(definition.children)) throw new TypeError("element.children must be an array");
	for (const child of definition.children) {
		if (!isRecord(child)) throw new TypeError("Each child element must be an object");
		validateDefinitionTree(child);
	}
}
function indexElementTree(element) {
	STWIndex.set(element.uuid, element);
	for (const child of element.children) indexElementTree(child);
}
function removeElementTree(element) {
	for (const child of element.children) removeElementTree(child);
	elementBlocks.delete(element.uuid);
	editorReservations.delete(element.uuid);
	STWIndex.delete(element.uuid);
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function jsonResponse(body, status = 200, headers) {
	return secureResponse(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", ...Object.fromEntries(new Headers(headers)) }
	});
}
let restartHandler = null;
function registerRestartHandler(handler) {
	restartHandler = typeof handler === "function" ? handler : null;
}

const leadAssignableRoles = ["developer", "seo", "ai_agent"];
const unassignableRoles = ["guest", "user", "root"];
async function handleWbolAdminApi(request, session, segments) {
	const [resource, rawId, action] = segments;
	if (!["users", "roles", "connectors", "configuration", "agent-peers", "server"].includes(resource || "")) return null;
	const isRoot = session.roles.includes("root");
	const isAdmin = session.roles.includes("administrator");
	const isLeadDeveloper = session.roles.includes("leaddeveloper");
	const isDeveloper = session.roles.includes("developer");
	const isLeadRoleRoute = resource === "users" && segments.length === 3 &&
		leadAssignableRoles.includes(action) && request.method.toUpperCase() !== "DELETE";
	const isUserRoleDelete = resource === "users" && segments.length === 3 &&
		request.method.toUpperCase() === "DELETE";
	const isLeadUserCreate = resource === "users" && rawId === void 0 && ["POST", "PUT"].includes(request.method.toUpperCase());
	const connectorNames = resource === "connectors" && rawId === "names" && action === void 0 && request.method === "GET";
	const visibilityRoles = resource === "roles" && rawId === "visibility" && action === void 0 && request.method === "GET";
	const agentPeersRead = resource === "agent-peers" && rawId === void 0 && request.method.toUpperCase() === "GET";
	const authorized = resource === "configuration" || resource === "server"
		? isRoot
		: visibilityRoles
			? isRoot || isAdmin || isLeadDeveloper || isDeveloper
		: connectorNames || agentPeersRead
			? isRoot || isLeadDeveloper || isDeveloper
		: resource === "connectors" || resource === "roles" || resource === "agent-peers"
			? isRoot || isLeadDeveloper
		: isUserRoleDelete
			? isRoot || isAdmin
		: isLeadRoleRoute
			? isRoot || isLeadDeveloper
		: isLeadUserCreate
			? isRoot || isAdmin || isLeadDeveloper
			: isRoot || isAdmin;
	if (!authorized) {
		return jsonResponse({ error: "Forbidden" }, 403);
	}
	let id;
	try {
		id = rawId === void 0 ? void 0 : decodeURIComponent(rawId);
	} catch {
		return jsonResponse({ error: "Invalid resource identifier" }, 400);
	}
	const method = request.method.toUpperCase();
	try {
		if (resource === "configuration") {
			if (segments.length !== 1) return jsonResponse({ error: "Not found" }, 404);
			return await configurationRoute(request, method);
		}
		if (resource === "server") {
			if (action !== void 0) return jsonResponse({ error: "Not found" }, 404);
			return await serverRoute(request, method, id);
		}
		if (resource === "agent-peers") {
			if (action !== void 0) return jsonResponse({ error: "Not found" }, 404);
			return await agentPeersRoute(request, method, id);
		}
		if (resource === "users" && segments.length === 3 && (method === "DELETE" || leadAssignableRoles.includes(action))) {
			let roleName;
			try {
				roleName = decodeURIComponent(action);
			} catch {
				return jsonResponse({ error: "Invalid resource identifier" }, 400);
			}
			return await userRoleRoute(request, method, id, roleName, session);
		}
		if (resource === "users" && action !== void 0) return jsonResponse({ error: "Not found" }, 404);
		if (resource === "users") return await usersRoute(request, method, id, session);
		if (resource === "roles") {
			if (action !== void 0) return jsonResponse({ error: "Not found" }, 404);
			if (visibilityRoles) {
				const assignableOnly = new URL(request.url).searchParams.get("assignable") === "true";
				const roles = await STWSecurity.listRoles();
				return jsonResponse(assignableOnly ? roles.filter((role) => !unassignableRoles.includes(role)) : roles);
			}
			return await rolesRoute(request, method, id, session);
		}
		if (resource === "connectors" && rawId === "reconnect" && action === void 0) {
			return await reconnectConnectorsRoute(method);
		}
		if (connectorNames) {
			const configurations = await STWConnectors.getConfigurations();
			const choices = [
				{ id: "json", name: "json", language: "json" },
				{ id: "node", name: "node", language: "javascript" },
				{ id: "wbol", name: "wbol", language: "jsonata" },
				...configurations.map(({ id, name, language }) => ({ id, name, language }))
			];
			if (readBooleanSetting("ALLOW_AI")) {
				choices.push({ id: "assistant", name: "assistant", language: "jsonata" });
			}
			return jsonResponse(choices);
		}
		if (action !== void 0) return jsonResponse({ error: "Not found" }, 404);
		return await connectorsRoute(request, method, id, isRoot);
	} catch (error) {
		if (error instanceof AdminApiError) return jsonResponse({ error: error.message }, error.status);
		if (error instanceof SyntaxError || error instanceof TypeError) {
			return jsonResponse({ error: error.message }, 400);
		}
		if (error instanceof Error && /(?:already exists|already assigned)/i.test(error.message)) {
			return jsonResponse({ error: error.message }, 409);
		}
		if (error instanceof Error && /not found/i.test(error.message)) {
			return jsonResponse({ error: error.message }, 404);
		}
		if (error instanceof Error && /mandatory roles cannot/i.test(error.message)) {
			return jsonResponse({ error: error.message }, 409);
		}
		console.error(`WBOL ${resource} API request failed:`, error);
		return jsonResponse({ error: "Internal server error" }, 500);
	}
}
async function configurationRoute(request, method) {
	if (method === "GET") {
		const configuration = await STWSecurity.readConfiguration();
		const fields = new URL(request.url).searchParams.get("fields");
		if (fields !== null) {
			const names = fields.split(",");
			if (names.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
				throw new TypeError("Invalid configuration field name");
			}
			const selected = Object.fromEntries(names.map((name) => [
				name, Object.hasOwn(configuration, name) ? configuration[name] : ""
			]));
			return jsonResponse(selected, 200, { "Cache-Control": "no-store" });
		}
		return jsonResponse(configuration, 200, { "Cache-Control": "no-store" });
	}
	if (method === "PATCH" || method === "PUT") {
		const body = await readAdminJson(request);
		if (!isRecord(body) || !Object.keys(body).length) throw new TypeError("Expected configuration settings");
		await STWSecurity.updateConfiguration(body);
		return jsonResponse({ updated: true }, 200, { "Cache-Control": "no-store" });
	}
	return methodNotAllowed("GET, PUT, PATCH");
}
function getServerState() {
	const dataDir = "./.data";
	const sampleDir = existsSync("./.data/.sample/webbase.wbol")
		? "./.data/.sample"
		: existsSync("./.sample/webbase.wbol")
			? "./.sample"
			: null;
	const webbase = envGet("WEBBASE") || "./.data/webbase.wbol";
	const connectors = envGet("CONNECTORS") || "./.data/connectors.json";
	const users = envGet("USERS") || "./.data/users.json";
	const resolvedWebbase = resolve(webbase);
	const active = resolvedWebbase === resolve(dataDir, "webbase.wbol")
		? "data"
		: sampleDir && resolvedWebbase === resolve(sampleDir, "webbase.wbol")
			? "sample"
			: "custom";
	return {
		active,
		dataDir,
		sampleDir,
		webbase,
		connectors,
		users
	};
}
function scheduleRestart() {
	if (!restartHandler) {
		return jsonResponse({ error: "Restart is not available in this runtime" }, 503, { "Cache-Control": "no-store" });
	}
	setTimeout(() => {
		Promise.resolve(restartHandler()).catch((error) => {
			console.error("Restart failed:", error);
			process.exit(42);
		});
	}, 150);
	return null;
}
async function serverRoute(request, method, id) {
	if (!id) {
		if (method === "GET") {
			return jsonResponse(getServerState(), 200, { "Cache-Control": "no-store" });
		}
		if (method === "PATCH" || method === "PUT") {
			const body = await readAdminJson(request);
			const target = typeof body?.webbase === "string" ? body.webbase.trim() : "";
			const state = getServerState();
			if (target !== "data" && target !== "sample") {
				throw new AdminApiError(400, "Webbase must be data or sample");
			}
			if (target === "sample" && !state.sampleDir) {
				throw new AdminApiError(400, "Sample webbase (.sample) is not available");
			}
			if (target === state.active) {
				throw new AdminApiError(400, "Selected webbase is already active");
			}
			if (!restartHandler) {
				return jsonResponse({ error: "Restart is not available in this runtime" }, 503, { "Cache-Control": "no-store" });
			}
			const targetDir = target === "sample" ? state.sampleDir : state.dataDir;
			await STWSecurity.updateConfiguration({
				WEBBASE: `${targetDir}/webbase.wbol`,
				CONNECTORS: `${targetDir}/connectors.json`,
				USERS: `${targetDir}/users.json`
			});
			const unavailable = scheduleRestart();
			if (unavailable) return unavailable;
			return jsonResponse({ active: target, restarting: true }, 202, { "Cache-Control": "no-store" });
		}
		return methodNotAllowed("GET, PUT, PATCH");
	}
	if (id === "webbases") {
		if (method !== "GET") return methodNotAllowed("GET");
		const state = getServerState();
		const options = [{ id: "data", name: "Portal (.data)" }];
		if (state.sampleDir) options.push({ id: "sample", name: "AdventureWorksLT (.sample)" });
		if (state.active === "custom") options.push({ id: "custom", name: "Custom" });
		return jsonResponse(options, 200, { "Cache-Control": "no-store" });
	}
	if (id === "restart") {
		if (method !== "POST") return methodNotAllowed("POST");
		const unavailable = scheduleRestart();
		if (unavailable) return unavailable;
		return jsonResponse({ restarting: true }, 202, { "Cache-Control": "no-store" });
	}
	return jsonResponse({ error: "Not found" }, 404);
}
async function usersRoute(request, method, id, session) {
	if (method === "GET" && !id) return jsonResponse(await STWSecurity.listUsers());
	if (method === "GET" && id) {
		const user = (await STWSecurity.listUsers()).find((entry) => entry.user === id);
		if (!user) throw new AdminApiError(404, "User not found");
		return jsonResponse(user);
	}
	if ((method === "POST" || method === "PUT") && !id) {
		const body = await readAdminJson(request);
		if (!isRecord(body)) {
			throw new AdminApiError(400, "Expected user object");
		}
		const externalId = optionalString(body.externalId, "externalId")?.trim() ?? "";
		const hasPassword = typeof body.password === "string" && body.password.trim().length > 0;
		if (!hasPassword && !externalId) {
			throw new AdminApiError(400, "Expected user and password");
		}
		const user = requireNonEmptyString(body.user, "user");
		const password = hasPassword ? body.password : "";
		const name = optionalString(body.name, "name") ?? user;
		const email = optionalString(body.email, "email") ?? "";
		const roles = await validateRoles(body.roles ?? ["user"]);
		const isRoot = session.roles.includes("root");
		const isAdmin = session.roles.includes("administrator");
		const isLeadDeveloper = session.roles.includes("leaddeveloper");
		if (!isRoot && !isAdmin && !(isLeadDeveloper && roles.length === 1 && roles[0] === "ai_agent")) {
			throw new AdminApiError(403, "LeadDeveloper may create only dedicated ai_agent accounts");
		}
		if (!isRoot && roles.some((role) => ["root", "leaddeveloper"].includes(role))) {
			throw new AdminApiError(403, "Only root can assign root or leaddeveloper");
		}
		if (!isRoot && !isLeadDeveloper && roles.some((role) => leadAssignableRoles.includes(role))) {
			throw new AdminApiError(403, "Only LeadDeveloper or root can assign developer, SEO and AI agent roles");
		}
		await STWSecurity.createUser(user, name, password, roles, email, externalId);
		return jsonResponse({ user, name, roles: roles.join(","), email, ...(externalId ? { externalId } : {}) }, 201);
	}
	if ((method === "PATCH" || method === "PUT") && id) {
		const body = await readAdminJson(request);
		if (!isRecord(body)) throw new AdminApiError(400, "Expected a JSON object");
		for (const key of Object.keys(body)) {
			if (!["name", "email", "password", "roles", "role", "externalId"].includes(key)) {
				throw new AdminApiError(400, `Unsupported user field: ${key}`);
			}
		}
		if ("roles" in body && "role" in body) {
			throw new AdminApiError(400, "Specify either roles or role, not both");
		}
		const patch = {};
		if ("name" in body) patch.name = requireString(body.name, "name");
		if ("email" in body) patch.email = requireString(body.email, "email");
		if ("password" in body) patch.password = requireNonEmptyString(body.password, "password");
		if ("externalId" in body) patch.externalId = requireString(body.externalId, "externalId").trim();
		if ("roles" in body) {
			patch.roles = await validateRoles(body.roles);
			await assertProtectedRoleChangesAllowed(id, patch.roles, session);
		} else if ("role" in body) {
			const existingUser = (await STWSecurity.listUsers()).find((entry) => entry.user === id);
			if (!existingUser) throw new AdminApiError(404, "User not found");
			const requestedRole = requireNonEmptyString(body.role, "role").trim();
			if (unassignableRoles.includes(requestedRole)) {
				throw new AdminApiError(400, `Role "${requestedRole}" cannot be assigned to a user`);
			}
			const [addedRole] = await validateRoles([requestedRole]);
			const currentRoles = existingUser.roles.split(",").map((entry) => entry.trim()).filter(Boolean);
			patch.roles = currentRoles.includes(addedRole) ? currentRoles : [...currentRoles, addedRole];
			await assertProtectedRoleChangesAllowed(id, patch.roles, session);
		}
		await assertPrivilegedUserManageable(id, session);
		await assertAdminWillRemain(id, patch.roles);
		await STWSecurity.updateUser(id, patch);
		return jsonResponse((await STWSecurity.listUsers()).find((user) => user.user === id));
	}
	if (method === "DELETE" && id) {
		await assertPrivilegedUserManageable(id, session);
		await assertAdminWillRemain(id, []);
		await STWSecurity.deleteUser(id);
		return secureResponse(null, { status: 204 });
	}
	return methodNotAllowed(id ? "GET, PUT, PATCH, DELETE" : "GET, POST, PUT");
}
async function userRoleRoute(request, method, id, role, session) {
	if (!id) return jsonResponse({ error: "User not found" }, 404);
	const user = (await STWSecurity.listUsers()).find((entry) => entry.user === id);
	if (!user) throw new AdminApiError(404, "User not found");
	const roles = new Set(user.roles.split(",").map((entry) => entry.trim()).filter(Boolean));
	if (method === "DELETE") {
		if (unassignableRoles.includes(role)) {
			throw new AdminApiError(400, `Role "${role}" cannot be modified on a user`);
		}
		if (!roles.has(role)) throw new AdminApiError(404, "Role not assigned to user");
		roles.delete(role);
		const nextRoles = [...roles];
		await assertProtectedRoleChangesAllowed(id, nextRoles, session);
		await assertPrivilegedUserManageable(id, session);
		await assertAdminWillRemain(id, nextRoles);
		await STWSecurity.updateUser(id, { roles: nextRoles });
		return secureResponse(null, { status: 204 });
	}
	if (method === "GET") return jsonResponse({ user: id, role, enabled: roles.has(role) });
	if (method !== "PATCH" && method !== "PUT") return methodNotAllowed("GET, PUT, PATCH, DELETE");
	const body = await readAdminJson(request);
	if (!isRecord(body) || Object.keys(body).length !== 1 || typeof body.enabled !== "boolean") {
		throw new AdminApiError(400, "Expected { enabled: boolean }");
	}
	if (body.enabled) roles.add(role);
	else roles.delete(role);
	await STWSecurity.updateUser(id, { roles: [...roles] });
	return jsonResponse({ user: id, role, enabled: body.enabled });
}
async function rolesRoute(request, method, id, session) {
	const portal = session.portal instanceof STWPortal ? session.portal : STWPortal.instance;
	if (method === "GET" && !id) {
		return jsonResponse(await STWSecurity.listCustomRoles(portal));
	}
	if (method === "GET" && id) {
		const roles = await STWSecurity.listCustomRoles(portal);
		if (!roles.includes(id)) throw new AdminApiError(404, "Role not found");
		return jsonResponse({ role: id });
	}
	if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && blockedByOther(portal, session))
		throw new AdminApiError(409, "Webbase is blocked by another session");
	if ((method === "POST" || method === "PUT") && !id) {
		const body = await readAdminJson(request);
		if (!isRecord(body)) throw new AdminApiError(400, "Expected a JSON object");
		const role = requireNonEmptyString(body.role, "role");
		await STWSecurity.createRole(role, portal);
		broadcastStudioTreeChange();
		return jsonResponse({ role }, 201);
	}
	if ((method === "PATCH" || method === "PUT") && id) {
		const body = await readAdminJson(request);
		if (!isRecord(body)) throw new AdminApiError(400, "Expected a JSON object");
		const customRoles = await STWSecurity.listCustomRoles(portal);
		if (method === "PUT" && !customRoles.includes(id)) {
			if (body.role !== void 0 && body.role !== id) {
				throw new AdminApiError(400, "Role ID in body must match the resource path");
			}
			const role = requireNonEmptyString(body.role ?? id, "role");
			await STWSecurity.createRole(role, portal);
			broadcastStudioTreeChange();
			return jsonResponse({ role }, 201);
		}
		const newRole = requireNonEmptyString(body.role, "role");
		assertRoleNotUsedByProtectedWebbaselet(id);
		await STWSecurity.renameRole(id, newRole, portal);
		renameVisibilityRole(id, newRole);
		broadcastStudioTreeChange();
		return jsonResponse({ role: newRole });
	}
	if (method === "DELETE" && id) {
		assertRoleNotUsedByProtectedWebbaselet(id);
		await STWSecurity.deleteRole(id, portal);
		for (const element of STWIndex.values()) {
			if (!(element instanceof STWElement)) continue;
			element.visibility.delete(id);
			visitOptionVisibility(element.options, visibility => { delete visibility[id]; });
		}
		broadcastStudioTreeChange();
		return secureResponse(null, { status: 204 });
	}
	return methodNotAllowed(id ? "GET, PUT, PATCH, DELETE" : "GET, POST, PUT");
}
function assertRoleNotUsedByProtectedWebbaselet(role) {
	for (const element of STWIndex.values()) {
		if (!(element instanceof STWElement) || !isProtectedWebbaselet(element)) continue;
		let used = element.visibility.has(role);
		visitOptionVisibility(element.options, visibility => { used ||= Object.hasOwn(visibility, role); });
		if (used) {
			throw new AdminApiError(403, "Role is used by a read-only webbaselet");
		}
	}
}
async function saveConnectorConfigurations(configurations, options) {
	try {
		await STWConnectors.saveConfigurations(configurations, options);
	} catch (error) {
		if (error?.code === "STW_CONNECTOR_RELOAD_FAILED") {
			console.error("WBOL connectors reload failed:", error);
			throw new AdminApiError(503, error.message);
		}
		throw error;
	}
}
async function connectorsRoute(request, method, id, isRoot) {
	if (method === "GET" && !id) {
		return jsonResponse((await STWConnectors.getConfigurations()).map(redactConnector));
	}
	if (method === "GET" && id) {
		const found = (await STWConnectors.getConfigurations()).find((item) => item.id === id);
		if (!found) throw new AdminApiError(404, "Connector not found");
		return jsonResponse(redactConnector(found));
	}
	if ((method === "POST" || method === "PUT") && !id) {
		const body = await readAdminJson(request);
		if (!isRecord(body)) throw new AdminApiError(400, "Expected a connector object");
		validateConnectorFields(body);
		if (!isRoot && /^node:\/\//i.test(String(body.connection ?? "").trim()))
			throw new AdminApiError(403, "Only root can configure Node connectors");
		if (!isRoot && /^file:\/\//i.test(String(body.connection ?? "").trim()))
			throw new AdminApiError(403, "Only root can configure Filesystem connectors");
		const connector = validateConnector({
			...body, name: body.name === void 0 || body.name === "" ? body.id : body.name
		}, { explicitPassword: typeof body.password === "string" && body.password.length > 0 });
		const configurations = await STWConnectors.getConfigurations();
		if (configurations.some((item) => item.id === connector.id)) {
			throw new AdminApiError(409, "Connector ID already exists");
		}
		configurations.push(connector);
		await saveConnectorConfigurations(configurations, { targetId: connector.id });
		broadcastStudioTreeChange();
		return jsonResponse(redactConnector(connector), 201);
	}
	if ((method === "PATCH" || method === "PUT") && id) {
		const body = await readAdminJson(request);
		if (!isRecord(body)) throw new AdminApiError(400, "Expected a JSON object");
		validateConnectorFields(body);
		if (body.id !== void 0 && body.id !== id) {
			throw new AdminApiError(400, `Connector ID cannot be changed through ${method}`);
		}
		const configurations = await STWConnectors.getConfigurations();
		const index = configurations.findIndex((item) => item.id === id);
		if (index < 0) {
			if (method !== "PUT") throw new AdminApiError(404, "Connector not found");
			if (!isRoot && /^node:\/\//i.test(String(body.connection ?? "").trim()))
				throw new AdminApiError(403, "Only root can configure Node connectors");
			if (!isRoot && /^file:\/\//i.test(String(body.connection ?? "").trim()))
				throw new AdminApiError(403, "Only root can configure Filesystem connectors");
			const connector = validateConnector({
				...body, id, name: body.name === void 0 || body.name === "" ? id : body.name
			}, { explicitPassword: typeof body.password === "string" && body.password.length > 0 });
			configurations.push(connector);
			await saveConnectorConfigurations(configurations, { targetId: id });
			broadcastStudioTreeChange();
			return jsonResponse(redactConnector(connector), 201);
		}
		const old = configurations[index];
		const oldIsNode = /^node:\/\//i.test(String(old.connection ?? "").trim());
		const newIsNode = body.connection !== void 0 && /^node:\/\//i.test(String(body.connection).trim());
		if (!isRoot && (oldIsNode || newIsNode))
			throw new AdminApiError(403, "Only root can configure Node connectors");
		const oldIsFs = /^file:\/\//i.test(String(old.connection ?? "").trim());
		const newIsFs = body.connection !== void 0 && /^file:\/\//i.test(String(body.connection).trim());
		if (!isRoot && (oldIsFs || newIsFs))
			throw new AdminApiError(403, "Only root can configure Filesystem connectors");
		const explicitPassword = typeof body.password === "string" && body.password.length > 0;
		const merged = { ...old, ...body, id };
		if (body.password === "") {
			if (old.password !== void 0) merged.password = old.password;
			else delete merged.password;
		}
		if (body.passwordEnv === "") {
			delete merged.passwordEnv;
		}
		if (explicitPassword && body.passwordEnv === void 0) {
			delete merged.passwordEnv;
		}
		if (typeof body.passwordEnv === "string" && body.passwordEnv.trim() !== "" && !explicitPassword) {
			delete merged.password;
		}
		const updated = validateConnector(merged, { explicitPassword });
		configurations[index] = updated;
		await saveConnectorConfigurations(configurations, { targetId: id });
		broadcastStudioTreeChange();
		return jsonResponse(redactConnector(updated));
	}
	if (method === "DELETE" && id) {
		const configurations = await STWConnectors.getConfigurations();
		const index = configurations.findIndex((item) => item.id === id);
		if (index < 0) throw new AdminApiError(404, "Connector not found");
		if (/^node:\/\//i.test(String(configurations[index].connection ?? "").trim()) && !isRoot)
			throw new AdminApiError(403, "Only root can configure Node connectors");
		if (/^file:\/\//i.test(String(configurations[index].connection ?? "").trim()) && !isRoot)
			throw new AdminApiError(403, "Only root can configure Filesystem connectors");
		if (isConnectorReferenced(id)) {
			throw new AdminApiError(409, "Connector is used by one or more content elements");
		}
		configurations.splice(index, 1);
		await saveConnectorConfigurations(configurations, { targetId: id });
		broadcastStudioTreeChange();
		return secureResponse(null, { status: 204 });
	}
	return methodNotAllowed(id ? "GET, PUT, PATCH, DELETE" : "GET, POST, PUT");
}

async function reconnectConnectorsRoute(method) {
	if (method !== "POST") return methodNotAllowed("POST");
	try {
		return jsonResponse(await STWConnectors.reconnectAll());
	} catch (error) {
		console.error("Failed to reconnect all connectors:", error);
		const errors = error instanceof AggregateError
			? error.errors.map((item) => item instanceof Error ? item.message : String(item))
			: [error instanceof Error ? error.message : String(error)];
		return jsonResponse({
			reconnected: false,
			errors
		}, 503);
	}
}

async function agentPeersRoute(request, method, id) {
	if (method === "GET" && !id) return jsonResponse(await listPeers(), 200, { "Cache-Control": "no-store" });
	if (method === "GET" && id) {
		const peer = (await listPeers()).find((entry) => entry.id === id);
		if (!peer) throw new AdminApiError(404, "Peer not found");
		return jsonResponse(peer, 200, { "Cache-Control": "no-store" });
	}
	if ((method === "POST" || method === "PUT") && !id) {
		const body = await readAdminJson(request);
		return jsonResponse(await addPeer(body), 201, { "Cache-Control": "no-store" });
	}
	if ((method === "PATCH" || method === "PUT") && id) {
		const body = await readAdminJson(request);
		return jsonResponse(await updatePeer(id, body), 200, { "Cache-Control": "no-store" });
	}
	if (method === "DELETE" && id) {
		await deletePeer(id);
		return secureResponse(null, { status: 204 });
	}
	return methodNotAllowed(id ? "GET, PUT, PATCH, DELETE" : "GET, POST, PUT");
}

async function validateRoles(value) {
	const normalized = typeof value === "string"
		? value.split(",").map((role) => role.trim()).filter(Boolean)
		: value;
	if (!Array.isArray(normalized) || !normalized.every((role) => typeof role === "string" && role.length > 0)) {
		throw new AdminApiError(400, "roles must be an array or comma-separated list of role names");
	}
	const roles = assertRoleCombinationAllowed(normalized);
	for (const role of roles) {
		if (!await STWSecurity.isKnownRole(role)) throw new AdminApiError(400, `Unknown role: ${role}`);
	}
	return roles;
}
async function assertPrivilegedUserManageable(userId, session) {
	if (session.roles.includes("root")) return;
	const users = await STWSecurity.listUsers();
	const user = users.find((entry) => entry.user === userId);
	if (!user) throw new AdminApiError(404, "User not found");
	const roles = user.roles.split(",").map((role) => role.trim()).filter(Boolean);
	if (roles.some((role) => ["root", "leaddeveloper", ...leadAssignableRoles].includes(role))) {
		throw new AdminApiError(403, "Only root can modify or delete privileged accounts");
	}
}
async function assertProtectedRoleChangesAllowed(userId, replacementRoles, session) {
	if (session.roles.includes("root")) return;
	const users = await STWSecurity.listUsers();
	const user = users.find((entry) => entry.user === userId);
	if (!user) throw new AdminApiError(404, "User not found");
	const previousRoles = new Set(user.roles.split(",").map((role) => role.trim()));
	const nextRoles = new Set(replacementRoles);
	for (const role of ["root", "leaddeveloper", ...leadAssignableRoles]) {
		if (previousRoles.has(role) !== nextRoles.has(role)) {
			throw new AdminApiError(403, `Only root or LeadDeveloper can change the ${role} role`);
		}
	}
}
async function assertAdminWillRemain(userId, replacementRoles) {
	const users = await STWSecurity.listUsers();
	const target = users.find((user) => user.user === userId);
	if (!target) throw new AdminApiError(404, "User not found");
	const isAdmin = (roles) => roles.split(",").some((role) => role === "root" || role === "administrator");
	if (replacementRoles === void 0 || !isAdmin(target.roles) || replacementRoles.some((role) => role === "root" || role === "administrator")) return;
	if (users.filter((user) => user.user !== userId && isAdmin(user.roles)).length === 0) {
		throw new AdminApiError(409, "Cannot remove the last root or administrator account");
	}
}
function renameVisibilityRole(oldRole, newRole) {
	for (const element of STWIndex.values()) {
		if (!(element instanceof STWElement)) continue;
		if (element.visibility.has(oldRole)) {
			const allowed = element.visibility.get(oldRole);
			element.visibility.delete(oldRole);
			element.visibility.set(newRole, allowed);
		}
		visitOptionVisibility(element.options, visibility => {
			if (!Object.hasOwn(visibility, oldRole)) return;
			visibility[newRole] = visibility[oldRole];
			delete visibility[oldRole];
		});
	}
}
function visitOptionVisibility(options, visit) {
	for (const option of options || []) {
		if (option.visibility) visit(option.visibility);
		visitOptionVisibility(option.options, visit);
	}
}
function isConnectorReferenced(name) {
	for (const element of STWIndex.values()) {
		if (element instanceof STWContent && element.connector === name) return true;
	}
	return false;
}
function validateConnector(value, { explicitPassword = false } = {}) {
	const id = requireNonEmptyString(value.id, "id");
	assertConnectorId(id);
	const name = requireNonEmptyString(value.name, "name");
	let language;
	try {
		language = normalizeConnectorLanguage(value.language === void 0 ? void 0 : requireString(value.language, "language"));
	} catch (error) {
		throw new AdminApiError(400, error instanceof Error ? error.message : String(error));
	}
	if (value.connection === void 0) {
		throw new AdminApiError(400, "Connector requires connection");
	}
	const rawConnection = requireString(value.connection, "connection");
	let parsed;
	try {
		parsed = parseConnectorConnection(rawConnection);
	} catch (error) {
		throw new AdminApiError(400, error instanceof Error ? error.message : String(error));
	}
	if (parsed.type === "node" && !parsed.host && isDeployed()) {
		throw new AdminApiError(400, "node connector requires an absolute launcher path in connection");
	}
	const result = { id, name, language, connection: parsed.connection };
	if (value.description !== void 0) {
		const description = requireString(value.description, "description").trim();
		if (description.length > 500) {
			throw new AdminApiError(400, "description must be 500 characters or fewer");
		}
		if (description) result.description = description;
	}
	const oauth = validateConnectorOAuth(value, parsed.type, parsed.host);
	if (oauth) result.oauth = oauth;
	const etagField = value.etagField === void 0 ? "" : requireString(value.etagField, "etagField").trim();
	if (etagField && parsed.type !== "api") {
		throw new AdminApiError(400, "etagField is only supported for API connectors");
	}
	if (etagField) result.etagField = etagField;
	const password = value.password === void 0 ? "" : requireString(value.password, "password");
	const passwordEnv = value.passwordEnv === void 0 ? "" : requireString(value.passwordEnv, "passwordEnv").trim();
	if (passwordEnv && !/^[A-Z_][A-Z0-9_]*$/.test(passwordEnv)) {
		throw new AdminApiError(400, "passwordEnv must be an environment variable name");
	}
	if (password && passwordEnv) {
		throw new AdminApiError(400, "Specify either password or passwordEnv, not both");
	}
	if (parsed.embeddedPassword !== undefined && !explicitPassword && !passwordEnv) {
		result.password = parsed.embeddedPassword;
	} else if (password) {
		result.password = password;
	} else if (passwordEnv) {
		result.passwordEnv = passwordEnv;
	}
	if (["imap", "smtp"].includes(parsed.type) && !result.password && !result.passwordEnv) {
		throw new AdminApiError(400, `${parsed.type} connector requires exactly one of password or passwordEnv`);
	}
	return result;
}
function validateConnectorOAuth(value, connectorType, connectorHost) {
	const oauthFields = new Map([
		["oauthTokenUrl", "tokenUrl"],
		["oauthClientId", "clientId"],
		["oauthClientSecretEnv", "clientSecretEnv"],
		["oauthClientAuthMethod", "clientAuthMethod"],
		["oauthScope", "scope"],
		["oauthResource", "resource"],
		["oauthCsrfTokenUrl", "csrfTokenUrl"]
	]);
	const hasFormFields = [...oauthFields.keys()].some((field) => field in value);
	if (value.oauth !== void 0 && !isRecord(value.oauth)) {
		throw new AdminApiError(400, "OAuth configuration must be an object");
	}
	const input = { ...(value.oauth || {}) };
	if (value.oauth) {
		const allowed = new Set(["type", ...oauthFields.values()]);
		for (const key of Object.keys(value.oauth)) {
			if (!allowed.has(key)) throw new AdminApiError(400, `Unsupported OAuth field: ${key}`);
			if (typeof value.oauth[key] !== "string") {
				throw new AdminApiError(400, `OAuth ${key} must be a string`);
			}
		}
	}
	if (hasFormFields) {
		for (const [field, property] of oauthFields) {
			if (field in value) {
				input[property] = requireString(value[field], field).trim();
			}
		}
		input.type = [...oauthFields.values()].some((property) => input[property])
			? "client_credentials"
			: "";
		const hasOAuthValues = ["tokenUrl", "clientId", "clientSecretEnv", "scope", "resource", "csrfTokenUrl"]
			.some((property) => input[property]);
		if (!hasOAuthValues) return undefined;
	}
	const configured = Object.values(input).some((item) => typeof item === "string" && item.trim());
	if (!configured) return undefined;
	if (connectorType !== "api") {
		throw new AdminApiError(400, "OAuth is only supported for API connectors");
	}
	if (input.type !== "client_credentials") {
		throw new AdminApiError(400, "OAuth type must be client_credentials");
	}
	const tokenUrl = requireNonEmptyString(input.tokenUrl, "OAuth tokenUrl");
	let parsedTokenUrl;
	try {
		parsedTokenUrl = new URL(tokenUrl);
	} catch {
		throw new AdminApiError(400, "OAuth tokenUrl must be a valid HTTPS URL");
	}
	if (parsedTokenUrl.protocol !== "https:" || parsedTokenUrl.username || parsedTokenUrl.password || parsedTokenUrl.hash) {
		throw new AdminApiError(400, "OAuth tokenUrl must be an HTTPS URL without credentials or a fragment");
	}
	const clientId = requireNonEmptyString(input.clientId, "OAuth clientId");
	const clientSecretEnv = requireNonEmptyString(input.clientSecretEnv, "OAuth clientSecretEnv");
	if (!/^[A-Z_][A-Z0-9_]*$/.test(clientSecretEnv)) {
		throw new AdminApiError(400, "OAuth clientSecretEnv must be an environment variable name");
	}
	const scope = typeof input.scope === "string" ? input.scope.trim() : "";
	const resource = typeof input.resource === "string" ? input.resource.trim() : "";
	if (scope && resource) {
		throw new AdminApiError(400, "OAuth scope and resource cannot both be configured");
	}
	const clientAuthMethod = input.clientAuthMethod || "client_secret_post";
	if (!["client_secret_post", "client_secret_basic"].includes(clientAuthMethod)) {
		throw new AdminApiError(400, "OAuth clientAuthMethod must be client_secret_post or client_secret_basic");
	}
	const csrfTokenUrl = typeof input.csrfTokenUrl === "string" ? input.csrfTokenUrl.trim() : "";
	let parsedCsrfTokenUrl;
	if (csrfTokenUrl) {
		try {
			parsedCsrfTokenUrl = new URL(csrfTokenUrl);
		} catch {
			throw new AdminApiError(400, "OAuth csrfTokenUrl must be a valid HTTPS URL");
		}
		if (parsedCsrfTokenUrl.protocol !== "https:" || parsedCsrfTokenUrl.origin !== new URL(connectorHost).origin ||
			parsedCsrfTokenUrl.username || parsedCsrfTokenUrl.password || parsedCsrfTokenUrl.hash) {
			throw new AdminApiError(400, "OAuth csrfTokenUrl must be an HTTPS URL on the configured API origin");
		}
	}
	return {
		type: "client_credentials",
		tokenUrl: parsedTokenUrl.href,
		clientId,
		clientSecretEnv,
		clientAuthMethod,
		...(scope ? { scope } : {}),
		...(resource ? { resource } : {}),
		...(csrfTokenUrl ? { csrfTokenUrl: parsedCsrfTokenUrl.href } : {})
	};
}
function validateConnectorFields(value) {
	const allowed = new Set([
		"id", "name", "description", "language", "connection", "password", "passwordEnv", "oauth",
		"oauthTokenUrl", "oauthClientId", "oauthClientSecretEnv", "oauthClientAuthMethod",
		"oauthScope", "oauthResource", "oauthCsrfTokenUrl", "etagField"
	]);
	for (const key of Object.keys(value)) {
		if (!allowed.has(key)) throw new AdminApiError(400, `Unsupported connector field: ${key}`);
	}
}
function redactConnector(configuration) {
	const { password, oauth: rawOAuth, ...safe } = configuration;
	const safeOAuthFields = [
		"type", "tokenUrl", "clientId", "clientSecretEnv", "clientAuthMethod",
		"scope", "resource", "csrfTokenUrl"
	];
	const oauth = isRecord(rawOAuth)
		? Object.fromEntries(safeOAuthFields.filter((field) => typeof rawOAuth[field] === "string")
			.map((field) => [field, rawOAuth[field]]))
		: undefined;
	const hasOAuthConfiguration = Boolean(oauth && Object.keys(oauth).length);
	return {
		...safe,
		...(hasOAuthConfiguration ? { oauth } : {}),
		language: configuration.language || "text",
		hasPassword: (typeof password === "string" && password.length > 0) || (typeof configuration.passwordEnv === "string" && configuration.passwordEnv.length > 0),
		...(hasOAuthConfiguration ? { hasOAuthClientSecret: Boolean(oauth.clientSecretEnv) } : {})
	};
}
async function readAdminJson(request) {
	const text = await request.text();
	if (new TextEncoder().encode(text).byteLength > MAX_BODY_SIZE) {
		throw new AdminApiError(413, "Request body is too large");
	}
	return JSON.parse(text);
}
function requireString(value, name) {
	if (typeof value !== "string") throw new AdminApiError(400, `${name} must be a string`);
	return value;
}
function requireNonEmptyString(value, name) {
	const result = requireString(value, name).trim();
	if (!result) throw new AdminApiError(400, `${name} must not be empty`);
	return result;
}
function optionalString(value, name) {
	return value === void 0 ? void 0 : requireString(value, name);
}
function methodNotAllowed(allow) {
	return jsonResponse({ error: "Method not allowed" }, 405, { Allow: allow });
}
class AdminApiError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}
export {
	handleWbolApi,
	registerRestartHandler,
	releaseSessionBlocks
};
