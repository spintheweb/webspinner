/**
 * @fileoverview Handles incoming HTTP requests for the Webspinner runtime.
 *
 * Routes WBOL API requests, static files, portal elements, and signed server
 * actions, enforcing session state and RBV visibility rules.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwHttpHandler
 * @note Copilot-assisted
 * @license Apache-2.0
 */
import { getCookies, serveFile, setCookie } from "./stwNode.js";
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWContent } from "../stwElements/stwContent.js";
import { resolveAPIContent } from "../stwContents/stwAPI.js";
import { secureResponse } from "./stwResponse.js";
import { envGet } from "./stwConfig.js";
import { actionRouter } from "./stwActions.js";
import { handleWbolApi } from "./stwWBOLApi.js";
import { handleStudioFiles } from "./stwStudioFiles.js";
import { handleAssistantApi } from "./stwAssistant.js";
import { verifyAction } from "./stwActionToken.js";
import { STWSecurity, isAiAgentSession } from "./stwSecurity.js";
import { handleOidcRequest } from "./stwOidc.js";
import { serveAiAgentContract } from "./stwAgentContract.js";
import { PlaceholderMap } from "./stwWBPL.js";
import { negotiateLanguage, parseAcceptLanguage } from "./stwLocalization.js";

function elementBelongsToPortal(element, portal) {
	let current = element;
	while (current) {
		if (current === portal) return true;
		current = current.parent;
	}
	return false;
}

function resolveAgentElement(portal, session, pathname) {
	const clean = pathname.replace(/\/+$/, "") || "/";
	if (clean === "/") return portal;
	const uuidMatch = clean.match(/^\/([xwapc][0-9a-zA-Z]{21,22})$/i);
	if (uuidMatch) {
		const found = STWIndex.get(uuidMatch[1]);
		return found && elementBelongsToPortal(found, portal) ? found : null;
	}
	const slugs = clean.split("/");
	const walk = (children, index = 1) => {
		for (const child of children || []) {
			if (child.localize(session, "slug") === slugs[index]) {
				if (index + 1 === slugs.length) return child;
				const nested = walk(child.children, index + 1);
				if (nested) return nested;
			}
		}
		return null;
	};
	return walk(portal.children);
}

async function authenticateBasicAiAgent(request, session) {
	const header = request.headers.get("authorization");
	if (!header || !header.startsWith("Basic ")) return { session, stateless: false };
	const unauthorized = () => secureResponse(JSON.stringify({ error: "Unauthorized" }), {
		status: 401,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"WWW-Authenticate": 'Basic realm="Spin the Web AI Agent"',
			"Cache-Control": "no-store"
		}
	});
	let decoded;
	try {
		decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
	} catch {
		return { error: unauthorized() };
	}
	const colon = decoded.indexOf(":");
	if (colon <= 0) return { error: unauthorized() };
	const user = decoded.slice(0, colon);
	const password = decoded.slice(colon + 1);
	const identity = await STWSecurity.authenticateAiAgent(user, password);
	if (!identity) return { error: unauthorized() };

	const portal = session?.portal || STWPortal.instance;
	const langs = Array.isArray(portal.langs) && portal.langs.length ? portal.langs : ["en"];
	const defaultLang = langs[0];
	const preferred = parseAcceptLanguage(request.headers.get("accept-language"));
	const lang = negotiateLanguage(langs, preferred, defaultLang);
	const placeholders = new PlaceholderMap();
	placeholders.set("@@stwlanguage", lang);
	placeholders.set("@@stwdefaultlanguage", defaultLang);
	placeholders.set("@@stwlogin", identity.user);
	placeholders.set("@@stwloginname", identity.name);
	placeholders.set("@@stwloginid", identity.id);
	return {
		stateless: true,
		session: {
			sessionId: "",
			user: identity.user,
			name: identity.name,
			loginId: identity.id,
			roles: ["ai_agent"],
			dev: false,
			portal,
			placeholders,
			sockets: new Map(),
			states: new Map()
		}
	};
}

async function handleHttp(request, session, sessionId, rotateSession) {
	const pathname = new URL(request.url).pathname;
	const basicAuth = await authenticateBasicAiAgent(request, session);
	if (basicAuth.error) return basicAuth.error;
	const activeSession = basicAuth.session;

	const languageMatch = pathname.match(/^\/stw\/language\/([A-Za-z0-9_-]+)$/);
	if (languageMatch) {
		const language = languageMatch[1];
		const supported = STWPortal.instance.langs.includes(language);
		const defaultLanguage = activeSession.placeholders.get("@@stwdefaultlanguage") || "en";
		const referer = request.headers.get("referer");
		let destination = "/";
		let url, page;
		if (referer && URL.canParse(referer)) {
			url = new URL(referer);
			if (url.origin === new URL(request.url).origin) {
				destination = url.href;
				if (url.pathname !== "/") page = STWPortal.instance.resolve(activeSession, url.pathname);
			}
		}
		activeSession.setLanguage?.(supported ? language : defaultLanguage, true);
		if (page && ["Page", "Area"].includes(page.element?.type)) {
			url.pathname = page.pathname(activeSession);
			destination = url.href;
		}
		return secureResponse(null, {
			status: 303,
			headers: { Location: destination }
		});
	}

	if (pathname.startsWith("/stw/auth/oidc/")) {
		const oidcResponse = await handleOidcRequest(request, activeSession, sessionId, rotateSession);
		if (oidcResponse) return oidcResponse;
	}

	if (pathname === "/wbol/studio-files") return await handleStudioFiles(request, activeSession);
	if (pathname === "/wbol/assistant" || pathname.startsWith("/wbol/assistant/")) {
		return await handleAssistantApi(request, activeSession);
	}
	if (pathname === "/wbol" || pathname.startsWith("/wbol/")) {
		return await handleWbolApi(request, activeSession);
	}
	if (isAiAgentSession(activeSession)) {
		if (request.method !== "GET" || new URL(request.url).searchParams.has("stwActionToken")) {
			return secureResponse(JSON.stringify({ error: "AI agent access is read-only" }), {
				status: 403,
				headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
			});
		}
		const portal = activeSession.portal || STWPortal.instance;
		const target = resolveAgentElement(portal, activeSession, pathname);
		return serveAiAgentContract(portal, target, activeSession);
	}
	const resolved = STWPortal.instance.resolve(activeSession, pathname);
	const element = resolved?.element || null;
	const api = resolveAPIContent(element);
	if (api && request.method !== "GET")
		return secureResponse("Method not allowed", { status: 405, headers: { Allow: "GET" } });
	let response = secureResponse(null, { status: 204 });
	if (request.method === "GET" && (api || !new URL(request.url).searchParams.has("stwActionToken"))) {
		if (!element && !pathname.includes("/."))
			response = await serveFile(request, `./public${pathname}`);
		else if (element?.type === "Page" || element?.type === "Area" || element?.type === "Portal")
			response = await resolved.node.serve(request, session, resolved);
		else if (!api && typeof element?.serveResource === "function")
			response = await element.serveResource(request, session);
		else if (api) {
			try {
				response = await api.serveResource(request, session, element === api ? undefined : element);
			} catch (error) {
				console.error(`API content ${api.uuid} failed:`, error);
				response = secureResponse("API content failed", { status: 500 });
			}
		} else if (element?.type && session.sockets.size > 0) {
			const contentSession = Object.assign(Object.create(Object.getPrototypeOf(session)), session);
			contentSession.mountTrail = resolved?.trail || null;
			if (resolved && !resolved.isVisible(contentSession)) {
				response = secureResponse(null, { status: 204 });
			} else {
				let res;
				try {
					res = await element.serve(request, contentSession);
				} catch (error) {
					res = await element.errorResponse(error, contentSession);
				}
				if (res.status === 200) {
					const text = await res.text();
					for (const ws of session.sockets.values()) {
						try {
							ws.send(text);
						} catch (_e) {
						}
					}
				}
			}
		}
		if (getCookies(request.headers).sessionId !== sessionId) {
			const headers = new Headers(response.headers);
			const isSecure = new URL(request.url).protocol === "https:";
			setCookie(headers, { name: "sessionId", value: sessionId, httpOnly: true, secure: isSecure, sameSite: "Lax" });
			headers.set("contents", response.headers.get("contents") || "");
			return secureResponse(response.body, { headers, status: response.status });
		}
		return response;
	} else if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) || request.method === "GET" && new URL(request.url).searchParams.has("stwActionToken")) {
		try {
			const maxupload = parseInt(envGet("MAX_UPLOADSIZE") || "2") * 1024 * 1024;
			const formData = request.method === "GET"
				? new FormData()
				: await request.formData();
			if (request.method === "GET") {
				new URL(request.url).searchParams.forEach((value, key) => formData.append(key, value));
			}
			const fieldMap = {};
			for (const [key, value] of formData.entries()) {
				if (!fieldMap[key]) fieldMap[key] = [];
				if (value instanceof File) {
					fieldMap[key].push({
						name: value.name,
						type: value.type,
						size: value.size,
						content: value.size < maxupload ? await value.text() : null
					});
				} else {
					fieldMap[key].push(value);
				}
			}
			const numRows = Math.max(...Object.values(fieldMap).map((arr) => arr.length), 1);
			const rows = [];
			for (let i = 0; i < numRows; i++) {
				const row = {};
				for (const key in fieldMap) {
					row[key] = fieldMap[key].length === 1 ? fieldMap[key][0] : fieldMap[key][i] ?? fieldMap[key][fieldMap[key].length - 1];
				}
				rows.push(row);
			}
			if (rows.length > 1) rows.shift();
			const fields = Object.keys(fieldMap).filter((name) => !name.startsWith("stw")).map((name) => ({ name }));
			const stwOrigin = rows[0]?.stwOrigin;
			const stwAction = rows[0]?.stwAction;
			for (const row of rows)
				for (const name of Object.keys(row))
					if (name.startsWith("stw")) delete row[name];
			const records = {
				fields,
				rows,
				affectedRows: rows.length,
				stwOrigin,
				stwAction
			};
			if (formData.has("stwAction")) {
				const actionValue = formData.get("stwAction").toString();
				const token = formData.get("stwActionToken")?.toString();
				const payload = verifyAction(token, sessionId);
				if (!payload || payload.action !== actionValue || !Array.isArray(payload.args)) {
					return secureResponse("Invalid action token", { status: 400 });
				}
				const method = payload.action === "stwsearch" || payload.action === "stwfilter" ? "GET" :
					payload.action === "stwinsert" ? "PUT" :
						payload.action === "stwupdate" ? "PATCH" :
							payload.action === "stwdelete" ? "DELETE" : "POST";
				if (method !== request.method) {
					return secureResponse("Action method does not match the button", { status: 405 });
				}
				const originId = payload?.origin || records.stwOrigin || "";
				if (payload?.origin && formData.get("stwOrigin")?.toString() !== payload.origin) {
					return secureResponse("Action origin does not match the button", { status: 400 });
				}
				const actionContent = STWIndex.get(originId);
				if (!(actionContent instanceof STWContent) || !(actionContent.isVisible(session) & 1)) {
					return secureResponse("Action content is unavailable", { status: 403 });
				}
				const redirect = new URL(
					formData.get("stwRedirect")?.toString() || payload?.redirect || request.url,
					request.url
				);
				if (redirect.origin !== new URL(request.url).origin) {
					return secureResponse("Redirect must remain on this site", { status: 400 });
				}
				const ctx = {
					req: request,
					session,
					content: actionContent,
					formData,
					action: payload?.action || actionValue,
					args: payload?.args || [],
					url: redirect.href
				};
				const result = await actionRouter.execute(ctx);
				if (!result.ok && result.error) {
					session.placeholders.set("error", result.error.message);
					if (["stwinsert", "stwupdate", "stwdelete", "stwsubmit", "stwpwdreset"].includes(ctx.action)) {
						console.error(`Action ${ctx.action} failed:`, result.error.message);
						return secureResponse(result.error.message, { status: 400 });
					}
				}
				if (result.data) {
					session.placeholders.set("result", JSON.stringify(result.data));
				}
				let replacementSession;
				if (result.rotateSession) {
					if (typeof rotateSession !== "function") throw new TypeError("Session rotation is unavailable");
					replacementSession = rotateSession(session, result.preserveIdentity);
				}
				if (result.redirect || payload) {
					const destination = new URL(result.redirect || redirect.href, request.url);
					if (destination.origin !== new URL(request.url).origin) {
						return secureResponse("Redirect must remain on this site", { status: 400 });
					}
					const headers = new Headers({ Location: destination.href });
					if (replacementSession) {
						const isSecure = new URL(request.url).protocol === "https:";
						setCookie(headers, {
							name: "sessionId",
							value: replacementSession.sessionId,
							httpOnly: true,
							secure: isSecure,
							sameSite: "Lax"
						});
					}
					return new Response(null, { status: 303, headers });
				}
			}
			return secureResponse(null, { status: 204 });
		} catch (error) {
			console.error("Error processing form action:", error);
			return secureResponse("Error processing form data", { status: 400 });
		}
	}
	return response;
}
export {
	handleHttp
};
