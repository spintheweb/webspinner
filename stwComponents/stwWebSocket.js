/**
 * @fileoverview Handles Spin the Web WebSocket connections.
 *
 * Upgrades requests, tracks one socket per session tab, processes page and
 * content refresh messages, sends serialized content updates, and removes
 * sessions after their final socket closes and the grace period expires.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwWebSocket
 * @requires ../stwElements/stwPortal.js
 * @requires ../stwElements/stwPage.js
 * @requires ../stwElements/stwContent.js
 * @requires ./stwSession.js
 * @requires ./stwIds.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWPortal } from "../stwElements/stwPortal.js";
import { STWArea } from "../stwElements/stwArea.js";
import { STWPage } from "../stwElements/stwPage.js";
import { resolveAPIContent } from "../stwContents/stwAPI.js";
import { newId } from "./stwIds.js";
import { PlaceholderMap } from "./stwWBPL.js";
import { WebSocket } from "ws";
import { registerStudioConnection } from "./stwStudioEvents.js";
import { DEFAULT_SESSION_TIMEOUT_MS, cancelSessionCleanup, scheduleSessionCleanup, touchSession } from "./stwSessionLifecycle.js";
import { negotiateLanguage } from "./stwLocalization.js";

const WS_HEARTBEAT_INTERVAL_MS = 3e4;

function handleWebSocket(request, socket, session, stwSessions, heartbeatIntervalMs = WS_HEARTBEAT_INTERVAL_MS, timeoutMs = DEFAULT_SESSION_TIMEOUT_MS) {
	const url = new URL(request.url);
	const tabId = url.searchParams.get("tab") || newId();
	const prev = session.sockets.get(tabId);
	cancelSessionCleanup(session);
	session.sockets.set(tabId, socket);
	const unregisterStudioConnection = registerStudioConnection(socket, session);
	const socketOrderBy = new Map();

	let heartbeat;
	if (typeof socket.ping === "function" && typeof socket.terminate === "function") {
		let isAlive = true;
		socket.on("pong", () => {
			if (!touchSession(session, stwSessions, timeoutMs)) return;
			isAlive = true;
		});
		heartbeat = setInterval(() => {
			if (!isAlive) {
				socket.terminate();
				return;
			}
			isAlive = false;
			try {
				socket.ping();
			} catch {
				socket.terminate();
			}
		}, heartbeatIntervalMs);
		heartbeat.unref?.();
	}

	if (prev && prev !== socket && prev.readyState === WebSocket.OPEN) {
		try {
			prev.close(1e3, "superseded");
		} catch {
		}
	}

	socket.on("message", async (message) => {
		try {
			if (!touchSession(session, stwSessions, timeoutMs)) return;
			const data = JSON.parse(message.toString());
			if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.resource !== "string") {
				return;
			}
			const options = data.options && typeof data.options === "object" && !Array.isArray(data.options)
				? data.options
				: {};
			const url2 = new URL(data.resource, request.url);
			for (const [key, value] of new URLSearchParams(data.search ?? "")) {
				url2.searchParams.set(key, value);
			}
			const syntheticRequest = new Request(url2, { headers: request.headers });
			const requestSession = Object.assign(Object.create(Object.getPrototypeOf(session)), session);
			requestSession.orderByOverrides = socketOrderBy;
			requestSession.placeholders = new PlaceholderMap(session.placeholders);
			requestSession.setPlaceholders(syntheticRequest);
			if (data.method === "HEAD") {
				const preferred = Array.isArray(options.langs) && options.langs.length
					? options.langs
					: options.lang ? [options.lang] : [];
				session.langs = preferred.length ? preferred : ["en"];
				if (!session.languageExplicit) {
					const language = negotiateLanguage(session.portal.langs, preferred, session.placeholders.get("@@stwdefaultlanguage"));
					session.setLanguage(language, false);
				}
				session.tz = options.tz || "UTC";
				requestSession.setLanguage(session.placeholders.get("@@stwlanguage"), session.languageExplicit);
				requestSession.langs = session.langs;
				requestSession.tz = session.tz;
			}
			let resourcesToProcess = [];
			let resolved = STWPortal.instance.resolve(requestSession, data.resource);
			let element = resolved?.element || null;
			if (data.method === "PATCH" && typeof options.orderby === "string") {
				const targetUuid = resolved?.node?.uuid || data.resource;
				socketOrderBy.set(targetUuid, options.orderby.trim());
			}
			let studioActivated = false, studioPreviewUrl;
			if (data.method === "HEAD" && options.activateStudio === true &&
				url2.origin === url.origin && /^\/stws(?:\/|$)/.test(url2.pathname) &&
				session.roles.some(role => ["leaddeveloper", "developer", "seo"].includes(role)) &&
				(element instanceof STWPage || element instanceof STWArea) && resolved.isVisible(requestSession)) {
				let preview, previewPage;
				if (typeof options.studioPreviewUrl === "string" && URL.canParse(options.studioPreviewUrl, request.url)) {
					preview = new URL(options.studioPreviewUrl, request.url);
					if (preview.origin === url.origin && !/^\/stws(?:\/|$)/.test(preview.pathname))
						previewPage = STWPortal.instance.resolve(requestSession, preview.pathname);
				}
				session.setLanguage(session.placeholders.get("@@stwdefaultlanguage"), true);
				requestSession.setLanguage(session.placeholders.get("@@stwlanguage"), true);
				if (previewPage && ["Page", "Area"].includes(previewPage.element?.type)) {
					preview.pathname = previewPage.pathname(requestSession);
					studioPreviewUrl = preview.href;
				}
				studioActivated = true;
				resolved = STWPortal.instance.resolve(requestSession, data.resource);
				element = resolved?.element || null;
			}
			if (resolved && element instanceof STWArea) {
				if (!resolved.isVisible(requestSession)) {
					socket.send(JSON.stringify({ method: "REDIRECT", url: "/" }));
					return;
				}
				resolved = resolved.resolveMainpage(requestSession);
				element = resolved?.element || null;
			}
			if (resolved && element instanceof STWPage && !resolved.isVisible(requestSession)) {
				socket.send(JSON.stringify({ method: "REDIRECT", url: "/" }));
				return;
			}
			const mountTrail = resolved?.trail || null;
			const contentSession = Object.assign(Object.create(Object.getPrototypeOf(requestSession)), requestSession, { mountTrail });
			if (data.method === "PATCH") {
				if (element instanceof STWPage) {
					resourcesToProcess = element.contents(contentSession, typeof options.recurse == "undefined" ? true : options.recurse, mountTrail) || [];
				} else if (element) {
					const hiddenShortcut = mountTrail?.some((entry) => entry.node !== entry.target && !(entry.node.isVisible(contentSession) & 1));
					if (hiddenShortcut) return;
					resourcesToProcess = [data.resource];
				}
			} else if (data.method === "HEAD") {
				const canStudio = session.roles.some((role) => ["leaddeveloper", "developer", "seo"].includes(role));
				const pageResources = element instanceof STWPage ? element.resources(contentSession, mountTrail) : null;
				socket.send(JSON.stringify({
					method: "AUTH",
					canStudio,
					...(studioActivated ? { studioActivated, ...(studioPreviewUrl ? { studioPreviewUrl } : {}) } : {}),
					...(pageResources ? { resources: pageResources } : {}),
					...(element instanceof STWPage ? {
						pageName: element.localize(requestSession, "name"),
						portalName: STWPortal.instance.localize(requestSession, "name"),
						...(canStudio ? { pageId: resolved.node.uuid } : {})
					} : {})
				}));
				resourcesToProcess = element instanceof STWPage ? element.contents(contentSession, true, mountTrail) : [];
			}
			if (resourcesToProcess.length === 0) {
				if (typeof options.studioBlockToken === "string")
					socket.send(JSON.stringify({ method: "STW_EDITOR_ERROR", studioBlockToken: options.studioBlockToken }));
				return;
			}
			const finalData = [];
			for (const resource of resourcesToProcess) {
				const found = STWPortal.instance.find(contentSession, resource);
				if (!found) {
					finalData.push({ method: "DELETE", id: resource });
				} else {
					const content = found;
					if (resolveAPIContent(content) && !content.section) {
						finalData.push({ method: "DELETE", id: content.uuid });
						continue;
					}
					try {
						const modalSection = ["modal", "modeless", "message"].includes(options.section) ? options.section : "";
						const refOverride = modalSection
							? {
								uuid: content.uuid,
								section: modalSection,
								sequence: content.sequence,
								cssClass: content.cssClass,
								isVisible: (s) => content.isVisible(s)
							}
							: data.method === "PATCH" && options.sections?.includes(content.section) ? content : void 0;
						const response = await content.serve(
							syntheticRequest,
							contentSession,
							refOverride
						);
						if (response.status === 200) {
							const result = await response.json();
							const menu = content.type === "Menus" ||
								content.type === "Shortcut" && STWPortal.index.get(content.ref)?.type === "Menus";
							if (menu && !result.error && result.section === "modal") {
								result.modalMenu = true;
								if (options.menuPosition !== undefined) result.menuPosition = options.menuPosition;
							}
							finalData.push(result);
						} else {
							finalData.push({
								method: "DELETE", id: content.uuid,
								...(response.status === 204 && typeof options.studioBlockToken === "string"
									? { visibilitySuppressed: true } : {})
							});
						}
					} catch (error) {
						const result = await (await content.errorResponse(error, contentSession)).json();
						finalData.push(result);
					}
				}
			}
			send(finalData, options);
			function send(payload, opts) {
				const sectionOrder = new Map();
				for (const item of payload) {
					const section = item.section ?? "";
					if (!sectionOrder.has(section)) sectionOrder.set(section, sectionOrder.size);
				}
				payload.sort((a, b) => {
					const sectionDiff = sectionOrder.get(a.section ?? "") - sectionOrder.get(b.section ?? "");
					if (sectionDiff !== 0) return sectionDiff;
					const seqA = Number(a.sequence);
					const seqB = Number(b.sequence);
					return (Number.isFinite(seqA) ? seqA : 0) - (Number.isFinite(seqB) ? seqB : 0);
				});
				payload.forEach((content) => {
					content.placeholder = opts.placeholder;
					if (content.method === "PUT")
						content.search = url2.search;
					if (typeof opts.studioBlockToken === "string")
						content.studioBlockToken = opts.studioBlockToken;
					socket.send(JSON.stringify(content));
				});
			}
		} catch (error) {
			console.error("WebSocket message handling failed:", error);
		}
	});
	socket.on("error", (error) => {
		console.error(error);
	});
	socket.on("close", () => {
		if (heartbeat) clearInterval(heartbeat);
		unregisterStudioConnection();
		if (session.sockets.get(tabId) === socket) {
			session.sockets.delete(tabId);
			if (session.sockets.size === 0) scheduleSessionCleanup(session, stwSessions);
		}
	});
}
export {
	handleWebSocket
};
