/**
 * @fileoverview Provides Node.js filesystem, process, cookie, and static-file utilities.
 *
 * Implements safe static file serving within the public root, cookie parsing
 * and serialization, and child-process command execution with timeouts.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwNode
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, extname } from "node:path";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";

function isNotFoundError(error) {
	return error?.code === "ENOENT";
}

function runCommand(command, args, options = {}) {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(command, args, {
			cwd: options.cwd,
			env: options.env,
			stdio: ["pipe", "pipe", "pipe"]
		});
		child.stdin?.on("error", (error) => {
			if (error.code !== "EPIPE") reject(error);
		});
		child.stdin?.end(options.input);
		const stdout = [];
		const stderr = [];
		child.stdout?.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
		child.stderr?.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
		const timer = options.timeoutMs ? setTimeout(() => {
			child.kill("SIGTERM");
			reject(new Error(`Command timed out after ${options.timeoutMs}ms`));
		}, options.timeoutMs) : void 0;
		child.on("error", (error) => {
			if (timer) clearTimeout(timer);
			reject(error);
		});
		child.on("close", (code) => {
			if (timer) clearTimeout(timer);
			resolvePromise({
				code,
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8")
			});
		});
	});
}

function getCookies(headers) {
	const cookies = {};
	for (const cookie of headers.get("cookie")?.split(";") ?? []) {
		const separator = cookie.indexOf("=");
		if (separator < 0) continue;
		const name = cookie.slice(0, separator).trim();
		const value = cookie.slice(separator + 1).trim();
		try {
			cookies[name] = decodeURIComponent(value);
		} catch {
			cookies[name] = value;
		}
	}
	return cookies;
}

function setCookie(headers, cookie) {
	const value = [
		`${cookie.name}=${encodeURIComponent(cookie.value)}`,
		"Path=/",
		cookie.httpOnly ? "HttpOnly" : "",
		cookie.secure ? "Secure" : "",
		cookie.sameSite ? `SameSite=${cookie.sameSite}` : ""
	].filter(Boolean).join("; ");
	headers.append("Set-Cookie", value);
}

function toRequest(incoming, secure, trustProxy = false) {
	const headers = new Headers();
	for (const [name, value] of Object.entries(incoming.headers)) {
		if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
		else if (value !== void 0) headers.set(name, value);
	}
	const forwarded = trustProxy ? headers.get("x-forwarded-proto") : null;
	if (forwarded && forwarded !== "http" && forwarded !== "https")
		throw new TypeError("Invalid X-Forwarded-Proto header");
	const protocol = forwarded || (secure ? "https" : "http");
	const url = new URL(incoming.url || "/", `${protocol}://${headers.get("host") || "localhost"}`);
	const method = incoming.method || "GET";
	const body = method === "GET" || method === "HEAD" ? void 0 : Readable.toWeb(incoming);
	return new Request(url, { method, headers, body, ...body ? { duplex: "half" } : {} });
}

async function serveFile(_request, requestedPath) {
	const root = resolve("public");
	let filePath;
	try {
		filePath = resolve(decodeURIComponent(requestedPath));
	} catch {
		return new Response("Bad Request", { status: 400 });
	}
	if (!isWithin(root, filePath)) {
		return new Response("Forbidden", { status: 403 });
	}
	try {
		const actualRoot = await realpath(root);
		const actualPath = await realpath(filePath);
		if (!isWithin(actualRoot, actualPath)) return new Response("Forbidden", { status: 403 });
		const body = await readFile(actualPath);
		return new Response(body, {
			headers: { "Content-Type": contentType(filePath) }
		});
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") {
			return new Response("Not Found", { status: 404 });
		}
		throw error;
	}
}

function isWithin(root, path) {
	const relativePath = relative(root, path);
	return !isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`);
}

function contentType(filePath) {
	switch (extname(filePath).toLowerCase()) {
		case ".html": return "text/html; charset=utf-8";
		case ".htm": return "text/html; charset=utf-8";
		case ".css": return "text/css; charset=utf-8";
		case ".js": return "application/javascript; charset=utf-8";
		case ".mjs": return "application/javascript; charset=utf-8";
		case ".txt": return "text/plain; charset=utf-8";
		case ".csv": return "text/csv; charset=utf-8";
		case ".tsv": return "text/tab-separated-values; charset=utf-8";
		case ".md": return "text/markdown; charset=utf-8";
		case ".ics": return "text/calendar; charset=utf-8";
		case ".json": return "application/json; charset=utf-8";
		case ".xml": return "application/xml; charset=utf-8";
		case ".yaml": case ".yml": return "application/yaml; charset=utf-8";
		case ".xsd": return "application/xml; charset=utf-8";
		case ".svg": return "image/svg+xml";
		case ".png": return "image/png";
		case ".jpg": case ".jpeg": return "image/jpeg";
		case ".gif": return "image/gif";
		case ".ico": return "image/x-icon";
		case ".avif": return "image/avif";
		case ".bmp": return "image/bmp";
		case ".webp": return "image/webp";
		case ".tif": case ".tiff": return "image/tiff";
		default: return "application/octet-stream";
	}
}

export {
	getCookies,
	isNotFoundError,
	runCommand,
	serveFile,
	setCookie,
	toRequest
};
