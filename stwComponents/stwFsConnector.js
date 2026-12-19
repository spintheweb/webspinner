/**
 * @fileoverview Executes read-only, root-jailed filesystem queries (`list`, `stat`, `read`)
 * and provides unforgeable stream handles for `STWAPI` file serving.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwFsConnector
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { WBPL } from "./stwWBPL.js";

const FS_STREAM_SOURCE = Symbol("stw.fs.streamSource");
const MAX_LIST_LIMIT = 1000;
const DEFAULT_LIST_LIMIT = 200;
const MAX_RECURSIVE_DEPTH = 10;

const MIME_BY_EXT = new Map([
	[".pdf", "application/pdf"],
	[".dwg", "image/vnd.dwg"],
	[".dxf", "image/vnd.dxf"],
	[".step", "model/step"],
	[".stp", "model/step"],
	[".iges", "model/iges"],
	[".igs", "model/iges"],
	[".stl", "model/stl"],
	[".obj", "model/obj"],
	[".gltf", "model/gltf+json"],
	[".glb", "model/gltf-binary"],
	[".doc", "application/msword"],
	[".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
	[".xls", "application/vnd.ms-excel"],
	[".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
	[".ppt", "application/vnd.ms-powerpoint"],
	[".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
	[".zip", "application/zip"],
	[".7z", "application/x-7z-compressed"],
	[".gz", "application/gzip"],
	[".tar", "application/x-tar"],
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".gif", "image/gif"],
	[".webp", "image/webp"],
	[".bmp", "image/bmp"],
	[".tif", "image/tiff"],
	[".tiff", "image/tiff"],
	[".avif", "image/avif"],
	[".svg", "image/svg+xml"],
	[".ico", "image/x-icon"],
	[".txt", "text/plain; charset=utf-8"],
	[".csv", "text/csv; charset=utf-8"],
	[".tsv", "text/tab-separated-values; charset=utf-8"],
	[".json", "application/json; charset=utf-8"],
	[".xml", "application/xml; charset=utf-8"],
	[".yaml", "application/yaml; charset=utf-8"],
	[".yml", "application/yaml; charset=utf-8"],
	[".md", "text/markdown; charset=utf-8"],
	[".html", "text/html; charset=utf-8"],
	[".htm", "text/html; charset=utf-8"],
	[".css", "text/css; charset=utf-8"],
	[".js", "text/javascript; charset=utf-8"]
]);

class FsConnectorError extends Error {
	constructor(status, message, options = {}) {
		super(message, options);
		this.name = "FsConnectorError";
		this.status = status;
	}
}

function mimeForPath(filePath) {
	return MIME_BY_EXT.get(extname(String(filePath ?? "")).toLowerCase()) || "application/octet-stream";
}

function isWithin(root, target) {
	const rel = relative(root, target);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function normalizeRelativePath(rawPath) {
	const value = String(rawPath ?? "").trim();
	if (!value) return [];
	if (/[\u0000-\u001f\u007f]/.test(value)) {
		throw new FsConnectorError(403, "Invalid filesystem path");
	}
	if (/^[A-Za-z]:/.test(value) || /^(?:\\\\|\/\/)/.test(value) || value.startsWith("/") || value.startsWith("\\")) {
		throw new FsConnectorError(403, "Invalid filesystem path");
	}
	const segments = value.split(/[/\\]+/).filter((segment) => segment && segment !== ".");
	if (segments.some((segment) => segment === "..")) {
		throw new FsConnectorError(403, "Invalid filesystem path");
	}
	return segments;
}

async function resolveJailedPath(rootDir, rawPath) {
	if (typeof rootDir !== "string" || !rootDir.trim()) {
		throw new Error("Filesystem connector root is unavailable");
	}
	let actualRoot;
	try {
		actualRoot = await realpath(rootDir);
		const rootStat = await stat(actualRoot);
		if (!rootStat.isDirectory()) {
			throw new Error("Filesystem connector root is not a directory");
		}
	} catch (error) {
		throw new Error("Filesystem connector root is unavailable", { cause: error });
	}

	const segments = normalizeRelativePath(rawPath);
	const candidate = resolve(actualRoot, ...segments);
	if (!isWithin(actualRoot, candidate)) {
		throw new FsConnectorError(403, "Path is outside connector root");
	}

	let actualTarget;
	try {
		actualTarget = await realpath(candidate);
	} catch (error) {
		if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
			throw new FsConnectorError(404, "File or directory not found", { cause: error });
		}
		if (error?.code === "EACCES" || error?.code === "EPERM") {
			throw new FsConnectorError(403, "Access denied", { cause: error });
		}
		throw error;
	}

	if (!isWithin(actualRoot, actualTarget)) {
		throw new FsConnectorError(403, "Path is outside connector root");
	}

	const relativePath = relative(actualRoot, actualTarget).split(sep).filter(Boolean).join("/");
	return { actualRoot, actualTarget, relativePath };
}

function isExtensionAllowed(filePath, allowedExtensions) {
	if (!Array.isArray(allowedExtensions) || !allowedExtensions.length) return true;
	const ext = extname(filePath).toLowerCase();
	return Boolean(ext && allowedExtensions.includes(ext));
}

function parseFsCommand(query, placeholders = new Map()) {
	let command;
	try {
		command = JSON.parse(query);
	} catch (error) {
		throw new FsConnectorError(400, "Filesystem query must be a JSON object", { cause: error });
	}
	if (!command || typeof command !== "object" || Array.isArray(command)) {
		throw new FsConnectorError(400, "Filesystem query must be a JSON object");
	}

	const expanded = {};
	for (const [key, value] of Object.entries(command)) {
		expanded[key] = typeof value === "string" ? WBPL(value, placeholders) : value;
	}

	if (expanded.action === "list") {
		const path = expanded.path === undefined ? "" : expanded.path;
		if (typeof path !== "string") {
			throw new FsConnectorError(400, "Filesystem list path must be a string");
		}
		const recursive = expanded.recursive === undefined ? false : expanded.recursive;
		if (typeof recursive !== "boolean") {
			throw new FsConnectorError(400, "Filesystem list recursive flag must be a boolean");
		}
		const limit = expanded.limit === undefined ? DEFAULT_LIST_LIMIT : expanded.limit;
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
			throw new FsConnectorError(400, `Filesystem list limit must be an integer from 1 to ${MAX_LIST_LIMIT}`);
		}
		return { action: "list", path, recursive, limit };
	}

	if (expanded.action === "stat") {
		if (typeof expanded.path !== "string" || !expanded.path.trim()) {
			throw new FsConnectorError(400, "Filesystem stat requires a non-empty path");
		}
		return { action: "stat", path: expanded.path };
	}

	if (expanded.action === "read") {
		if (typeof expanded.path !== "string" || !expanded.path.trim()) {
			throw new FsConnectorError(400, "Filesystem read requires a non-empty path");
		}
		const disposition = expanded.disposition === undefined ? "attachment" : expanded.disposition;
		if (disposition !== "inline" && disposition !== "attachment") {
			throw new FsConnectorError(400, "Filesystem read disposition must be inline or attachment");
		}
		let filename;
		if (expanded.filename !== undefined) {
			if (typeof expanded.filename !== "string") {
				throw new FsConnectorError(400, "Filesystem read filename must be a string");
			}
			filename = expanded.filename;
		}
		return { action: "read", path: expanded.path, disposition, filename };
	}

	throw new FsConnectorError(400, "Filesystem query action must be list, stat, or read");
}

function buildEntryRow(name, relPath, isDirectory, fileStat) {
	const ext = isDirectory ? "" : extname(name).toLowerCase();
	return {
		name,
		path: relPath,
		type: isDirectory ? "directory" : "file",
		ext,
		size: isDirectory ? 0 : fileStat.size,
		mtime: fileStat.mtime.toISOString(),
		mime: isDirectory ? "" : mimeForPath(name)
	};
}

async function listDirectory(actualRoot, startDir, { recursive, limit, allowedExtensions }) {
	const rows = [];
	const visitedDirs = new Set([startDir]);

	const walk = async (dirPath, depth) => {
		const entries = await readdir(dirPath, { withFileTypes: true });
		for (const entry of entries) {
			const candidate = resolve(dirPath, entry.name);
			let realEntry;
			let entryStat;
			try {
				realEntry = await realpath(candidate);
				if (!isWithin(actualRoot, realEntry)) continue;
				entryStat = await stat(realEntry);
			} catch {
				continue;
			}
			const isDir = entryStat.isDirectory();
			const isFile = entryStat.isFile();
			if (!isDir && !isFile) continue;
			if (isFile && !isExtensionAllowed(realEntry, allowedExtensions)) continue;

			const relPath = relative(actualRoot, realEntry).split(sep).filter(Boolean).join("/");
			rows.push(buildEntryRow(entry.name, relPath, isDir, entryStat));

			if (recursive && isDir && depth < MAX_RECURSIVE_DEPTH && !visitedDirs.has(realEntry)) {
				visitedDirs.add(realEntry);
				await walk(realEntry, depth + 1);
			}
		}
	};

	await walk(startDir, 0);
	rows.sort((a, b) => {
		if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
		return a.path.localeCompare(b.path);
	});
	const sliced = rows.slice(0, limit);
	return {
		affectedRows: sliced.length,
		fields: ["name", "path", "type", "ext", "size", "mtime", "mime"],
		rows: sliced
	};
}

async function executeFsQuery(session, configuration, query) {
	const command = parseFsCommand(query, session?.placeholders);
	const { actualRoot, actualTarget, relativePath } = await resolveJailedPath(configuration.root, command.path);

	if (command.action === "list") {
		const targetStat = await stat(actualTarget);
		if (!targetStat.isDirectory()) {
			throw new FsConnectorError(400, "Path is not a directory");
		}
		return await listDirectory(actualRoot, actualTarget, {
			recursive: command.recursive,
			limit: command.limit,
			allowedExtensions: configuration.extensions
		});
	}

	const targetStat = await stat(actualTarget);
	const isDir = targetStat.isDirectory();
	const isFile = targetStat.isFile();
	if (!isDir && !isFile) {
		throw new FsConnectorError(403, "Unsupported filesystem entry");
	}
	if (isFile && !isExtensionAllowed(actualTarget, configuration.extensions)) {
		throw new FsConnectorError(403, "File extension is not allowed");
	}

	if (command.action === "stat") {
		const entryName = basename(actualTarget) || relativePath;
		const row = buildEntryRow(entryName, relativePath, isDir, targetStat);
		return {
			affectedRows: 1,
			fields: ["name", "path", "type", "ext", "size", "mtime", "mime"],
			rows: [row]
		};
	}

	if (isDir) {
		throw new FsConnectorError(400, "Path is not a file");
	}

	const mime = mimeForPath(actualTarget);
	const effectiveFilename = command.filename?.trim() || basename(actualTarget);
	const row = {
		mime,
		filename: effectiveFilename,
		disposition: command.disposition,
		size: targetStat.size,
		mtime: targetStat.mtime.toISOString(),
		encoding: "stream",
		[FS_STREAM_SOURCE]: {
			openStream: (range) => range
				? createReadStream(actualTarget, { start: range.start, end: range.end })
				: createReadStream(actualTarget),
			size: targetStat.size,
			mtimeMs: targetStat.mtimeMs
		}
	};
	return {
		affectedRows: 1,
		fields: ["mime", "filename", "disposition", "size", "mtime", "encoding"],
		rows: [row]
	};
}

export {
	FS_STREAM_SOURCE,
	FsConnectorError,
	executeFsQuery,
	isWithin,
	mimeForPath
};
