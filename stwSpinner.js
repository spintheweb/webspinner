/**
 * @fileoverview Starts the Spin the Web HTTP/WebSocket server.
 *
 * Boots the application runtime by loading registered content and element
 * modules, initializing the shared portal and session environment, and serving
 * requests while maintaining per-client session state.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwSpinner
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { getCookies, setCookie, toRequest } from "./stwComponents/stwNode.js";
import { STWSession } from "./stwComponents/stwSession.js";
import { cancelSessionCleanup, readSessionTimeout, startSessionCleanup, touchSession } from "./stwComponents/stwSessionLifecycle.js";
import { STWPortal } from "./stwElements/stwPortal.js";
import { handleHttp } from "./stwComponents/stwHttpHandler.js";
import { handleWebSocket } from "./stwComponents/stwWebSocket.js";
import { registerRestartHandler, releaseSessionBlocks } from "./stwComponents/stwWBOLApi.js";
import { stopManagedAssistant } from "./stwComponents/stwAssistant.js";
import { loadLinkedWebbaselets } from "./stwComponents/stwLinkedWebbaselets.js";
import { getWBOLExportSources } from "./stwComponents/stwWBOLExport.js";

import { appVersion, debugLog, envGet, envSet, isDocker, readBooleanSetting } from "./stwComponents/stwConfig.js";
import { newId } from "./stwComponents/stwIds.js";
import { negotiateLanguage, parseAcceptLanguage } from "./stwComponents/stwLocalization.js";
const moduleRoot = dirname(fileURLToPath(import.meta.url));

try {
	const portalUrl = envGet("PORTAL_URL");
	if (portalUrl && /^https?:\/\//i.test(portalUrl)) {
		const webbasePath = envGet("WEBBASE") || "./.data/webbase.wbol";
		debugLog(`${(new Date()).toISOString()}: Fetching portal webbase from ${portalUrl} ...`);
		const res = await fetch(portalUrl);
		if (!res.ok) throw new Error(`Failed to download portal webbase: ${res.status} ${res.statusText}`);
		const json = await res.text();
		const dir = webbasePath.replace(/\\/g, "/").split("/").slice(0, -1).join("/") || ".";
		mkdirSync(dir, { recursive: true });
		writeFileSync(webbasePath, json);
		debugLog(`${(new Date()).toISOString()}: Portal webbase saved to ${webbasePath}.`);
		envSet("WEBBASE", webbasePath);
	}
} catch (error) {
	console.error(`PORTAL_URL setup error: ${error.message}`);
}

async function loadSTWModules(dir, priority = []) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isFile() && entry.name.endsWith(".js")) files.push(entry.name);
	}
	const ordered = [
		...priority.filter((p) => files.includes(p)),
		...files.filter((f) => !priority.includes(f)).sort()
	];
	for (const f of ordered) {
		await import(pathToFileURL(resolve(dir, f)).href);
	}
}

await loadSTWModules(resolve(moduleRoot, "stwElements"), [
	"stwIndex.js",
	"stwElement.js",
	"stwArea.js",
	"stwPortal.js",
	"stwPage.js",
	"stwContent.js"
]);
await loadSTWModules(resolve(moduleRoot, "stwContents"));

const webbase = envGet("WEBBASE") || "./.data/webbase.wbol";
const portal = STWPortal.instance;
await portal.readyWebbaselets();
const sources = getWBOLExportSources(portal);
await loadLinkedWebbaselets(portal, sources.definition, webbase, sources.external);

const hostname = isDocker ? "0.0.0.0" : envGet("HOST") || "127.0.0.1";
const port = Number.parseInt(envGet("PORT") || (envGet("CERTFILE") && envGet("KEYFILE") ? "443" : "8000"), 10);
const secure = Boolean(envGet("CERTFILE") && envGet("KEYFILE"));
const trustProxy = readBooleanSetting("TRUST_PROXY");
const server = secure ? createHttpsServer({
	cert: readFileSync(envGet("CERTFILE")),
	key: readFileSync(envGet("KEYFILE"))
}) : createHttpServer();
const websocketServer = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
const upgradeCookies = new WeakMap();
const stwSessions = new Map();
const sessionTimeoutMs = readSessionTimeout();
startSessionCleanup(stwSessions, sessionTimeoutMs);

let restarting = false;
registerRestartHandler(async () => {
	if (restarting) return;
	restarting = true;
	const forceExit = setTimeout(() => process.exit(42), 2000);
	forceExit.unref?.();
	try {
		await stopManagedAssistant();
	} catch {
	}
	for (const client of websocketServer.clients) {
		try {
			client.close(1012, "Server restarting");
		} catch {
		}
	}
	await Promise.all([
		new Promise((resolveClose) => websocketServer.close(() => resolveClose())),
		new Promise((resolveClose) => server.close(() => resolveClose()))
	]);
	clearTimeout(forceExit);
	process.exit(42);
});

websocketServer.on("headers", (headers, incoming) => {
	const cookie = upgradeCookies.get(incoming);
	if (cookie) headers.push(`Set-Cookie: ${cookie}`);
});

server.on("request", async (incoming, outgoing) => {
	try {
		await dispatchHttp(incoming, outgoing);
	} catch (error) {
		console.error("Unhandled request error:", error);
		if (!outgoing.headersSent) outgoing.writeHead(500);
		outgoing.end("Internal Server Error");
	}
});

server.on("upgrade", async (incoming, socket, head) => {
	try {
		const request = toRequest(incoming, secure, trustProxy);
		const session = getSession(request, incoming);
		session.setPlaceholders(request);
		if (getCookies(request.headers).sessionId !== session.sessionId) {
			const headers = new Headers();
			setCookie(headers, {
				name: "sessionId", value: session.sessionId, httpOnly: true,
				secure: new URL(request.url).protocol === "https:", sameSite: "Lax"
			});
			upgradeCookies.set(incoming, headers.get("set-cookie"));
		}
		websocketServer.handleUpgrade(incoming, socket, head, (webSocket) => {
			upgradeCookies.delete(incoming);
			handleWebSocket(request, webSocket, session, stwSessions, Math.min(30_000, sessionTimeoutMs / 3), sessionTimeoutMs);
		});
	} catch (error) {
		console.error("WebSocket upgrade failed:", error);
		socket.destroy();
	}
});

server.listen(port, hostname, () => {
	console.log(
		`${(new Date()).toISOString()}: Spin the Web v${appVersion} listening on ${secure ? "https" : "http"}://${envGet("HOST") || "localhost"}:${port}`
	);
});

async function dispatchHttp(incoming, outgoing) {
	const request = toRequest(incoming, secure, trustProxy);
	const session = getSession(request, incoming);
	session.setPlaceholders(request);
	const response = await handleHttp(request, session, session.sessionId, rotateSession);
	outgoing.writeHead(response.status, response.statusText, responseHeaders(response));
	if (request.method === "HEAD" || !response.body) {
		outgoing.end();
		return;
	}
	const bodyStream = Readable.fromWeb(response.body);
	const destroyStream = () => {
		if (!bodyStream.destroyed) bodyStream.destroy();
	};
	outgoing.on("close", () => {
		if (!outgoing.writableEnded) destroyStream();
	});
	bodyStream.on("error", (error) => {
		console.error("Response stream error:", error);
		if (!outgoing.destroyed) outgoing.destroy(error);
	});
	bodyStream.pipe(outgoing);
}

function getSession(request, incoming, sessionId = getCookies(request.headers).sessionId) {
	const remoteAddr = {
		hostname: incoming.socket.remoteAddress || "",
		port: incoming.socket.remotePort || 0
	};
	let session = sessionId ? stwSessions.get(sessionId) : void 0;
	if (session && session.remoteAddr.hostname === remoteAddr.hostname &&
		!touchSession(session, stwSessions, sessionTimeoutMs)) session = undefined;
	if (!session || session.remoteAddr.hostname !== remoteAddr.hostname) {
		if (session) {
			debugLog(
				`${(new Date()).toISOString()}: IP address changed for session [${sessionId}]. A new session will be created.`
			);
			releaseSessionBlocks(session);
		}
		const freshId = newId();
		session = new STWSession(freshId, remoteAddr, STWPortal.instance);
		const preferred = parseAcceptLanguage(request.headers.get("accept-language"));
		if (preferred.length) session.langs = preferred;
		session.setLanguage(negotiateLanguage(session.portal.langs, preferred, session.placeholders.get("@@stwdefaultlanguage")), false);
		stwSessions.set(freshId, session);
	}
	return session;
}

function rotateSession(session, preserveIdentity = false) {
	cancelSessionCleanup(session);
	releaseSessionBlocks(session);
	const replacement = new STWSession(newId(), session.remoteAddr, session.portal);
	replacement.baseurl = session.baseurl;
	replacement.setLanguage(session.placeholders.get("@@stwlanguage"));
	replacement.languageExplicit = session.languageExplicit || false;
	replacement.langs = [...session.langs];
	replacement.tz = session.tz;
	if (preserveIdentity) {
		replacement.user = session.user;
		replacement.name = session.name;
		replacement.loginId = session.loginId;
		replacement.roles = [...session.roles];
		replacement.dev = session.dev;
		replacement.setLoginPlaceholders();
	}

	stwSessions.delete(session.sessionId);
	for (const socket of session.sockets.values()) {
		try {
			socket.close(1000, "Session rotated");
		} catch {
		}
	}
	session.sockets.clear();
	stwSessions.set(replacement.sessionId, replacement);
	return replacement;
}

function responseHeaders(response) {
	const headers = {};
	response.headers.forEach((value, name) => {
		if (name.toLowerCase() !== "set-cookie") headers[name] = value;
	});
	const cookies = response.headers.getSetCookie();
	if (cookies.length) headers["set-cookie"] = cookies;
	return headers;
}
