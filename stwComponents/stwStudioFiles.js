/**
 * Studio access to editable files under the public directory.
 *
 * @module stwStudioFiles
 * @license Apache-2.0
 */
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { secureResponse } from "./stwResponse.js";

const editableExtensions = new Set([".css", ".js", ".html", ".htm", ".txt"]);
const maxBodySize = 2 * 1024 * 1024;
const pendingWrites = new Map();
const revision = contents => createHash("sha256").update(contents).digest("hex");

function json(body, status = 200, headers = {}) {
	return secureResponse(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers }
	});
}

async function handleStudioFiles(request, session) {
	if (!session.roles.includes("developer")) return json({ error: "Forbidden" }, 403);
	if (!["GET", "PUT"].includes(request.method))
		return json({ error: "Method not allowed" }, 405, { Allow: "GET, PUT" });
	const file = new URL(request.url).searchParams.get("file");
	if (!file || file.includes("\\") || file.split("/").some(part => !part || part.startsWith(".")) ||
		!editableExtensions.has(extname(file).toLowerCase()))
		return json({ error: "Invalid file" }, 400);
	try {
		const root = await realpath(resolve("public"));
		const target = await realpath(resolve(root, file));
		const path = relative(root, target);
		if (!path || isAbsolute(path) || path.split(sep).some(part => part.startsWith(".")) ||
			!editableExtensions.has(extname(path).toLowerCase()))
			return json({ error: "Forbidden" }, 403);
		if (request.method === "GET") {
			const current = await readFile(target);
			return json({ contents: current.toString("utf8"), revision: revision(current) });
		}
		if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
			return json({ error: "Content-Type must be application/json" }, 415);
		const origin = request.headers.get("origin");
		if (origin && origin !== new URL(request.url).origin) return json({ error: "Forbidden" }, 403);
		if (Number(request.headers.get("content-length") || 0) > maxBodySize)
			return json({ error: "Request body is too large" }, 413);
		const text = await request.text();
		if (Buffer.byteLength(text) > maxBodySize) return json({ error: "Request body is too large" }, 413);
		const body = JSON.parse(text);
		if (!body || typeof body.contents !== "string" || typeof body.revision !== "string")
			return json({ error: "Invalid file contents or revision" }, 400);
		const previous = pendingWrites.get(target);
		let release;
		const pending = new Promise(resolve => { release = resolve; });
		pendingWrites.set(target, pending);
		try {
			if (previous) await previous;
			const current = await readFile(target);
			if (body.revision !== revision(current))
				return json({ error: "File changed on disk; reopen it before saving" }, 409);
			await writeFile(target, body.contents, "utf8");
			return json({ revision: revision(body.contents) });
		} finally {
			if (pendingWrites.get(target) === pending) pendingWrites.delete(target);
			release();
		}
	} catch (error) {
		if (error instanceof SyntaxError) return json({ error: "Invalid JSON" }, 400);
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return json({ error: "File not found" }, 404);
		if (error.code === "EISDIR") return json({ error: "Not a file" }, 400);
		console.error("Studio file operation failed:", error);
		return json({ error: "File operation failed" }, 500);
	}
}

export { handleStudioFiles };
