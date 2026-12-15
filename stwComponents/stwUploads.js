import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep, posix } from "node:path";
import { envGet } from "./stwConfig.js";

class UploadError extends Error {
	constructor(message, options = {}) {
		super(message, options);
		this.name = "UploadError";
		this.status = options.status ?? 400;
	}
}

function isWithin(root, target) {
	const relativePath = relative(root, target);
	return !isAbsolute(relativePath) &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${sep}`);
}

function validatePathSegment(segment) {
	if (
		segment === ".." ||
		/[\0-\x1f<>:"|?*]/.test(segment) ||
		/[ .]$/.test(segment) ||
		/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)
	) {
		throw new UploadError("Invalid upload destination.");
	}
	return segment;
}

function uploadPath(saveas, fileName, index, count) {
	const configuredPath = String(saveas ?? "").trim();
	let segments;
	if (configuredPath) {
		const normalized = configuredPath.replaceAll("\\", "/");
		if (normalized.startsWith("//") || /^[A-Za-z]:/.test(normalized))
			throw new UploadError("Invalid upload destination.");
		segments = normalized.split("/").filter((segment) => segment && segment !== ".");
		if (segments.some((segment) => segment === ".."))
			throw new UploadError("Invalid upload destination.");
	} else {
		const basename = posix.basename(String(fileName).replaceAll("\\", "/"));
		segments = [basename];
	}
	if (!segments.length)
		throw new UploadError("Invalid upload destination.");
	segments = segments.map(validatePathSegment);
	if (configuredPath && count > 1) {
		const filename = segments.pop();
		const extension = extname(filename);
		const basename = filename.slice(0, filename.length - extension.length);
		segments.push(validatePathSegment(`${basename}_${index + 1}${extension}`));
	}
	return `/${segments.join("/")}`;
}

function uploadLimitBytes() {
	const raw = envGet("MAX_UPLOADSIZE") || "2";
	const megabytes = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : NaN;
	if (!Number.isSafeInteger(megabytes) || megabytes < 1)
		throw new UploadError("MAX_UPLOADSIZE must be a positive number of megabytes.");
	return megabytes * 1024 * 1024;
}

function publicUrlPath(filePath) {
	return `/${filePath.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

async function writeUpload(root, publicPath, file) {
	try {
		const segments = publicPath.split("/").filter(Boolean);
		const target = resolve(root, ...segments);
		if (!isWithin(root, target))
			throw new UploadError("Invalid upload destination.");
		const directory = dirname(target);
		await mkdir(directory, { recursive: true });
		const actualRoot = await realpath(root);
		const actualDirectory = await realpath(directory);
		if (!isWithin(actualRoot, actualDirectory))
			throw new UploadError("Invalid upload destination.");
		try {
			const current = await lstat(target);
			if (!current.isFile() || current.isSymbolicLink())
				throw new UploadError("Upload destination is not a regular file.");
		} catch (error) {
			if (error instanceof UploadError || error.code !== "ENOENT") throw error;
		}
		await writeFile(target, Buffer.from(await file.arrayBuffer()), { mode: 0o644 });
	} catch (error) {
		if (error instanceof UploadError) throw error;
		throw new UploadError("Could not save uploaded file.", { cause: error });
	}
}

export async function processUploads(formData, uploadDefinitions = [], allowUploads = true) {
	const entries = [...formData.entries()];
	const fileEntries = entries.filter(([, value]) => value instanceof File);
	if (fileEntries.some(([, file]) => !file.name && file.size))
		throw new UploadError("Uploaded files must have a filename.");
	const files = fileEntries.filter(([, file]) => file.name);
	if (files.length && !allowUploads)
		throw new UploadError("This action does not accept file uploads.");

	const configs = new Map();
	for (const definition of uploadDefinitions) {
		if (!definition || typeof definition.name !== "string" || !definition.name ||
			typeof definition.saveas !== "string" || typeof definition.multiple !== "boolean" ||
			(definition.name.startsWith("stw") && !/^stwE\d+$/.test(definition.name))) {
			throw new UploadError("Invalid upload configuration.");
		}
		if (configs.has(definition.name) &&
			(configs.get(definition.name).saveas !== definition.saveas ||
				configs.get(definition.name).multiple !== definition.multiple))
			throw new UploadError("A file field has conflicting upload destinations.");
		configs.set(definition.name, definition);
	}

	const groups = new Map();
	const nonFileNames = new Set(entries
		.filter(([, value]) => !(value instanceof File))
		.map(([name]) => name));
	for (const [name, file] of files) {
		if (!allowUploads)
			throw new UploadError("This action does not accept file uploads.");
		if (!configs.has(name))
			throw new UploadError("The submitted file field is not configured for upload.");
		if (nonFileNames.has(name))
			throw new UploadError("A file field conflicts with another submitted field.");
		const config = configs.get(name);
		if (!config.multiple && groups.has(name))
			throw new UploadError(`File field "${name}" does not allow multiple uploads.`);
		if (!groups.has(name)) groups.set(name, []);
		groups.get(name).push(file);
	}

	const resultValues = new Map();
	const writes = new Map();
	if (files.length) {
		const limit = uploadLimitBytes();
		const totalSize = files.reduce((total, [, file]) => total + file.size, 0);
		if (totalSize > limit)
			throw new UploadError("Uploaded files exceed MAX_UPLOADSIZE.", { status: 413 });
		const root = resolve("public");
		for (const [name, selectedFiles] of groups) {
			const config = configs.get(name);
			for (let index = 0; index < selectedFiles.length; index++) {
				const file = selectedFiles[index];
				const targetPath = uploadPath(config.saveas, file.name, index, selectedFiles.length);
				resultValues.set(name, [...(resultValues.get(name) ?? []), targetPath]);
				writes.set(targetPath, file);
			}
		}
		for (const [targetPath, file] of writes)
			await writeUpload(root, targetPath, file);
	}

	const processed = new FormData();
	for (const [name, value] of entries) {
		if (!(value instanceof File))
			processed.append(name, value);
	}
	for (const [name, paths] of resultValues)
		processed.append(
			name,
			paths.length === 1
				? publicUrlPath(paths[0])
				: JSON.stringify(paths.map(publicUrlPath))
		);
	return processed;
}

export {
	UploadError
};
