/**
 * @fileoverview Manages file-backed users, roles, password credentials, and
 * session authentication.
 *
 * User records are stored in the JSON file configured by USERS (or
 * `.data/users.json`). Passwords are never stored in plaintext: each value has
 * the format `saltHex:hashHex`, where the hash is a 256-bit PBKDF2-SHA-256
 * derivation using 100,000 iterations and a new random 128-bit salt. Roles are
 * declared in the webbase's top-level visibility registry, in addition to the
 * mandatory built-in roles. Registry changes are persisted by saving the webbase.
 *
 * Authentication assigns a session's user, name, roles, and development mode.
 * The ALLOW_DEV and ALLOW_ROOT settings may remove the corresponding roles from
 * an otherwise valid authenticated session.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwSecurity
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { envGet, envPath, readBooleanSetting } from "./stwConfig.js";
import { timingSafeEqual } from "node:crypto";
import { dirname } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { isNotFoundError } from "./stwNode.js";
import { STWElement } from "../stwElements/stwElement.js";
import { STWIndex } from "../stwElements/stwIndex.js";

const mandatoryRoles = ["root", "administrator", "guest", "user", "developer", "leaddeveloper", "seo", "ai_agent"];
const exclusiveRoles = new Set(["guest", "ai_agent"]);
const roleImplications = new Map([
	["root", ["user", "leaddeveloper", "administrator"]],
	["administrator", ["user"]],
	["developer", ["user"]],
	["seo", ["user"]],
	["leaddeveloper", ["developer", "seo"]]
]);
const developmentRoles = new Set(["developer", "leaddeveloper", "seo"]);
const guestLogin = { user: "guest", name: "Guest", id: "-3" };
let configurationUpdate = Promise.resolve();
let usersUpdate = Promise.resolve();

const DEFAULT_AUTH_MAX_FAILURES = 10;
const DEFAULT_AUTH_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_AUTH_LOCKOUT_MS = 15 * 60 * 1000;
const MAX_AUTH_BUCKETS = 10000;
const loginFailures = new Map();

function withUsersLock(operation) {
	const next = usersUpdate.then(operation);
	usersUpdate = next.catch(() => {});
	return next;
}

function readPositiveIntSetting(name, fallback) {
	const raw = envGet(name, "").trim();
	if (/^\d+$/.test(raw)) {
		const value = Number(raw);
		if (Number.isSafeInteger(value) && value > 0) return value;
	}
	return fallback;
}

function loginBucketKey(user) {
	const usersDB = envGet("USERS") || "./.data/users.json";
	return `${usersDB}\0${String(user ?? "").toLowerCase()}`;
}

function isLoginLocked(key, now = Date.now()) {
	const entry = loginFailures.get(key);
	if (!entry) return false;
	if (entry.lockedUntil > now) return true;
	const windowMs = readPositiveIntSetting("AUTH_WINDOW_MS", DEFAULT_AUTH_WINDOW_MS);
	if (entry.lockedUntil > 0 || now - entry.windowStart >= windowMs) {
		loginFailures.delete(key);
	}
	return false;
}

function recordLoginFailure(key, now = Date.now()) {
	const maxFailures = readPositiveIntSetting("AUTH_MAX_FAILURES", DEFAULT_AUTH_MAX_FAILURES);
	const windowMs = readPositiveIntSetting("AUTH_WINDOW_MS", DEFAULT_AUTH_WINDOW_MS);
	const lockoutMs = readPositiveIntSetting("AUTH_LOCKOUT_MS", DEFAULT_AUTH_LOCKOUT_MS);
	let entry = loginFailures.get(key);
	if (!entry || (entry.lockedUntil > 0 && entry.lockedUntil <= now) || now - entry.windowStart >= windowMs) {
		entry = { count: 0, windowStart: now, lockedUntil: 0 };
	}
	entry.count += 1;
	if (entry.count >= maxFailures) {
		entry.lockedUntil = now + lockoutMs;
	}
	loginFailures.delete(key);
	loginFailures.set(key, entry);
	if (loginFailures.size > MAX_AUTH_BUCKETS) {
		for (const [bucketKey, bucket] of loginFailures) {
			const expiredLock = bucket.lockedUntil > 0 && bucket.lockedUntil <= now;
			const expiredWindow = bucket.lockedUntil === 0 && now - bucket.windowStart >= windowMs;
			if (expiredLock || expiredWindow) loginFailures.delete(bucketKey);
		}
		while (loginFailures.size > MAX_AUTH_BUCKETS) {
			const oldest = loginFailures.keys().next().value;
			if (oldest === undefined) break;
			loginFailures.delete(oldest);
		}
	}
}

function clearLoginFailures(key) {
	loginFailures.delete(key);
}

function resetLoginRateLimits() {
	loginFailures.clear();
}

function encodeEnvValue(name, value) {
	for (const encoded of [value, `'${value}'`, `"${value}"`]) {
		const parsed = parseEnv(`${name}=${encoded}`);
		if (Object.keys(parsed).length === 1 && parsed[name] === value) return encoded;
	}
	throw new TypeError(`Value for ${name} cannot be represented in an environment file`);
}

async function updateConfiguration(patch) {
	for (const [name, value] of Object.entries(patch)) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof value !== "string") {
			throw new TypeError("Configuration must contain valid environment names and string values");
		}
	}
	const contents = await STWSecurity.readOptionalFile(envPath) ?? "";
	const previous = parseEnv(contents);
	const remaining = new Set(Object.keys(patch));
	const assignment = /^([ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*)(?:"[^"]*"|'[^']*'|[^#\r\n]*)([ \t]*(?:#[^\r\n]*)?)/gm;
	let updated = contents.replace(assignment, (match, prefix, name, suffix) => {
		if (!Object.hasOwn(patch, name)) return match;
		remaining.delete(name);
		return `${prefix}${encodeEnvValue(name, patch[name])}${suffix}`;
	});
	const newline = contents.includes("\r\n") ? "\r\n" : "\n";
	for (const name of remaining) {
		if (updated && !updated.endsWith("\n")) updated += newline;
		updated += `${name}=${encodeEnvValue(name, patch[name])}${newline}`;
	}
	const expected = { ...previous, ...patch };
	const actual = parseEnv(updated);
	if (Object.keys(actual).length !== Object.keys(expected).length ||
		Object.entries(expected).some(([name, value]) => actual[name] !== value)) {
		throw new TypeError("Configuration file could not be safely updated");
	}
	await writeFile(envPath, updated, { mode: 0o600 });
}

/**
 * Validates that exclusive roles (`guest`, `ai_agent`) are not combined with
 * any other role.
 *
 * @param {string[]} roles Assigned role names.
 * @returns {string[]} Normalized unique role names.
 * @throws {TypeError} If an exclusive role is combined with another role.
 */
function assertRoleCombinationAllowed(roles) {
	const unique = [...new Set((roles || []).map((role) => String(role).trim()).filter(Boolean))];
	for (const role of exclusiveRoles) {
		if (unique.includes(role) && unique.length > 1) {
			throw new TypeError(`The ${role} role cannot be combined with other roles`);
		}
	}
	return unique;
}

/**
 * Checks whether a session is an exclusive `ai_agent` session.
 *
 * @param {{roles?: string[]}|null|undefined} session Candidate session.
 * @returns {boolean} True only when the session holds solely `ai_agent`.
 */
function isAiAgentSession(session) {
	return Array.isArray(session?.roles) && session.roles.length === 1 && session.roles[0] === "ai_agent";
}

/**
 * Resolves all roles implied by direct role assignments.
 *
 * @param {string[]} roles Directly assigned roles.
 * @returns {string[]} Effective roles.
 */
function resolveRoles(roles) {
	const effectiveRoles = new Set(roles.filter(Boolean));
	if (effectiveRoles.size === 0) effectiveRoles.add("guest");
	if (effectiveRoles.has("ai_agent")) return ["ai_agent"];

	for (const role of effectiveRoles) {
		for (const impliedRole of roleImplications.get(role) ?? []) effectiveRoles.add(impliedRole);
	}

	if (effectiveRoles.size > 1) effectiveRoles.delete("guest");
	return [...effectiveRoles];
}

/**
 * Sets WBPL placeholders describing the session's current login identity.
 *
 * @param {{placeholders: Map<string, string>}} session Current session.
 * @param {{user: string, name: string, id: string|number}} login Login identity.
 * @returns {void}
 */
function setLoginPlaceholders(session, login) {
	session.loginId = login.id;
	session.placeholders.set("@@stwlogin", login.user);
	session.placeholders.set("@@stwloginname", login.name);
	session.placeholders.set("@@stwloginid", login.id.toString());
	session.placeholders.set("@@stwroles", Array.isArray(session.roles) ? session.roles.join(",") : "");
}

/**
 * Applies a verified user record's identity and gated RBV roles onto a session.
 *
 * @param {object} session Mutable session.
 * @param {object} person Verified user record.
 * @param {boolean} allowDev Whether development roles are enabled.
 * @param {boolean} allowRoot Whether the `root` role is enabled.
 * @returns {void}
 */
function applyAuthenticatedPerson(session, person, allowDev, allowRoot) {
	session.user = person.user;
	session.name = person.name || person.user;
	session.roles = resolveRoles(person.roles?.split(",").map((role) => role.trim()) ?? [])
		.filter((role) => allowDev || !developmentRoles.has(role))
		.filter((role) => allowRoot || role !== "root");
	session.dev = session.roles.includes("developer");
	setLoginPlaceholders(session, {
		user: person.user,
		name: person.name || person.user,
		id: person.id ?? ""
	});
}

/**
 * Resets a session to the unauthenticated `guest` identity.
 *
 * @param {object} session Mutable session.
 * @returns {void}
 */
function resetGuestSession(session) {
	session.user = "guest";
	session.roles = ["guest"];
	session.name = guestLogin.name;
	session.dev = false;
	setLoginPlaceholders(session, guestLogin);
}

/**
 * Encodes an ArrayBuffer or typed-array view as lowercase hexadecimal.
 *
 * @param {ArrayBuffer|ArrayBufferView} buffer Binary data to encode.
 * @returns {string} Hexadecimal representation.
 */
const toHex = (buffer) => {
	const view = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer);
	return [...view].map((b) => b.toString(16).padStart(2, "0")).join("");
};

/**
 * Decodes a hexadecimal string into bytes.
 *
 * @param {string} hex Hexadecimal text.
 * @returns {Uint8Array} Decoded bytes.
 */
const fromHex = (hex) => {
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < hex.length; i += 2) {
		bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
	}
	return bytes;
};
const pbkdf2Params = { name: "PBKDF2", iterations: 1e5, hash: "SHA-256" };

/**
 * Compares derived PBKDF2 bits against a stored hex hash in constant time.
 *
 * @param {ArrayBuffer} derivedBits Derived key bits.
 * @param {string} hashHex Stored hexadecimal hash.
 * @returns {boolean} Whether both digests match.
 */
function hashesEqual(derivedBits, hashHex) {
	if (typeof hashHex !== "string" || hashHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hashHex)) {
		return false;
	}
	const expected = Buffer.from(hashHex, "hex");
	const actual = Buffer.from(derivedBits);
	return expected.length === actual.length && timingSafeEqual(actual, expected);
}
const STWSecurity = new class {
	/**
	 * Reads the active environment file, not the current process environment.
	 *
	 * @returns {Promise<Record<string, string>>} Persisted settings.
	 */
	async readConfiguration() {
		await configurationUpdate;
		return parseEnv(await this.readOptionalFile(envPath) ?? "");
	}

	/**
	 * Persists environment settings without changing the running process.
	 *
	 * @param {Record<string, string>} patch Settings to update.
	 * @returns {Promise<void>}
	 */
	async updateConfiguration(patch) {
		const update = configurationUpdate.then(() => updateConfiguration(patch));
		// Keep later updates available while returning this failure to its caller.
		configurationUpdate = update.catch(() => {});
		return update;
	}

	/**
	 * Lists users without their password verifiers.
	 *
	 * @returns {Promise<Array<{user: string, name: string, roles: string, email: string, externalId: string}>>}
	 * Public user records.
	 */
	async listUsers() {
		return (await this.readUsers())
			.filter(({ user }) => user !== "guest" && user !== "root")
			.map(({ user, name, roles, email, externalId, disabled }) => ({
				user,
				name,
				roles,
				email,
				externalId: externalId || "",
				disabled: Boolean(disabled)
			}));
	}

	/**
	 * Creates a user and stores a salted password verifier (optional when
	 * `externalId` is provided for SSO-only accounts).
	 *
	 * @param {string} user Login name.
	 * @param {string} name Display name.
	 * @param {string} password Initial plaintext password, or empty for SSO-only users.
	 * @param {string[]} roles Assigned role names.
	 * @param {string} email Email address.
	 * @param {string} [externalId] External enterprise identity identifier (`iss|sub` or `sub`).
	 * @returns {Promise<void>}
	 * @throws {Error} If the login name or external ID already exists.
	 */
	async createUser(user, name, password, roles, email, externalId = "") {
		const normalizedRoles = assertRoleCombinationAllowed(roles);
		const normalizedExternalId = typeof externalId === "string" ? externalId.trim() : "";
		if (!normalizedExternalId && (typeof password !== "string" || !password.trim())) {
			throw new Error("Password is required unless externalId is specified");
		}
		const passwordHash = typeof password === "string" && password.trim() ? await this.hashPassword(password) : undefined;
		await withUsersLock(async () => {
			const users = await this.readUsers();
			if (users.some((person) => person.user === user)) throw new Error("User already exists");
			if (normalizedExternalId && users.some((person) => person.externalId === normalizedExternalId)) {
				throw new Error("External ID is already assigned");
			}
			users.push({
				user,
				name,
				...(passwordHash !== undefined ? { password: passwordHash } : {}),
				roles: normalizedRoles.join(","),
				email,
				...(normalizedExternalId ? { externalId: normalizedExternalId } : {})
			});
			await this.writeUsers(users);
		});
	}

	/**
	 * Updates the supplied fields of an existing user. A supplied password is
	 * replaced with a newly salted PBKDF2 verifier.
	 *
	 * @param {string} user Login name.
	 * @param {{name?: string, email?: string, password?: string, roles?: string[], externalId?: string}} patch
	 * User fields to update.
	 * @returns {Promise<void>}
	 * @throws {Error} If the user does not exist or `externalId` conflicts.
	 */
	async updateUser(user, patch) {
		const normalizedRoles = patch.roles !== void 0 ? assertRoleCombinationAllowed(patch.roles) : void 0;
		const passwordHash = patch.password !== void 0 ? await this.hashPassword(patch.password) : undefined;
		await withUsersLock(async () => {
			const users = await this.readUsers();
			const person = users.find((entry) => entry.user === user);
			if (!person) throw new Error("User not found");
			if (patch.externalId !== void 0) {
				const nextExternalId = String(patch.externalId).trim();
				if (nextExternalId && users.some((entry) => entry.user !== user && entry.externalId === nextExternalId)) {
					throw new Error("External ID is already assigned");
				}
				if (nextExternalId) person.externalId = nextExternalId;
				else delete person.externalId;
			}
			if (patch.name !== void 0) person.name = patch.name;
			if (patch.email !== void 0) person.email = patch.email;
			if (passwordHash !== undefined) person.password = passwordHash;
			if (normalizedRoles !== void 0) person.roles = normalizedRoles.join(",");
			await this.writeUsers(users);
		});
	}

	/**
	 * Replaces an authenticated user's password after verifying the current one.
	 *
	 * @param {string} user Login name.
	 * @param {string} oldPassword Current plaintext password.
	 * @param {string} newPassword Replacement plaintext password.
	 * @returns {Promise<void>}
	 * @throws {Error} If the user is not authenticated, the account is invalid,
	 * or the current password does not match.
	 */
	async changePassword(user, oldPassword, newPassword) {
		if (!user || user === "guest") throw new Error("You must be logged in to change your password");
		await withUsersLock(async () => {
			const users = await this.readUsers();
			const person = users.find((entry) => entry.user === user);
			if (!person?.password) throw new Error("User not found");
			const [saltHex, hashHex] = person.password.split(":");
			if (!saltHex || !hashHex) throw new Error("Stored password is invalid");
			const salt = fromHex(saltHex);
			const keyMaterial = await crypto.subtle.importKey(
				"raw",
				new TextEncoder().encode(oldPassword),
				{ name: "PBKDF2" },
				false,
				["deriveBits"]
			);
			const derivedBits = await crypto.subtle.deriveBits(
				{ ...pbkdf2Params, salt: salt.buffer },
				keyMaterial,
				256
			);
			if (!hashesEqual(derivedBits, hashHex)) throw new Error("Current password is incorrect");
			person.password = await this.hashPassword(newPassword);
			await this.writeUsers(users);
		});
	}

	/**
	 * Removes a user record.
	 *
	 * @param {string} user Login name.
	 * @returns {Promise<void>}
	 * @throws {Error} If the user does not exist.
	 */
	async deleteUser(user) {
		await withUsersLock(async () => {
			const users = await this.readUsers();
			const index = users.findIndex((person) => person.user === user);
			if (index < 0) throw new Error("User not found");
			users.splice(index, 1);
			await this.writeUsers(users);
		});
	}

	/**
	 * Lists mandatory, portal-registered, assigned, and element/option-visibility roles.
	 *
	 * @returns {Promise<string[]>} Sorted unique role names.
	 */
	async listRoles(portal = null) {
		const roles = new Set(mandatoryRoles);
		if (portal?.visibility) {
			for (const role of portal.visibility.keys()) roles.add(role);
		}
		for (const user of await this.readUsers()) {
			for (const role of user.roles.split(",").map((entry) => entry.trim()).filter(Boolean)) roles.add(role);
		}
		const collectOptionRoles = (options) => {
			for (const option of options || []) {
				if (option?.visibility && typeof option.visibility === "object") {
					for (const role of Object.keys(option.visibility)) roles.add(role);
				}
				collectOptionRoles(option?.options);
			}
		};
		for (const element of STWIndex.values()) {
			if (element instanceof STWElement) {
				for (const role of element.visibility.keys()) roles.add(role);
				collectOptionRoles(element.options);
			}
		}
		return [...roles].sort();
	}

	/**
	 * Lists roles that can be managed, excluding mandatory roles.
	 *
	 * @returns {Promise<string[]>} Sorted custom role names.
	 */
	async listCustomRoles(portal) {
		return (await this.listRoles(portal)).filter((role) => !mandatoryRoles.includes(role));
	}

	/**
	 * Adds a custom role to the webbase registry without granting portal access.
	 *
	 * @param {string} role Role name beginning with a letter and containing only
	 * letters, digits, underscores, or hyphens.
	 * @returns {Promise<void>}
	 */
	async createRole(role, portal) {
		this.validateRole(role);
		const existing = await this.listCustomRoles(portal);
		if (mandatoryRoles.includes(role) || existing.includes(role)) throw new Error("Role already exists");
		portal.visibility.set(role, false);
		portal.markModified();
	}

	/**
	 * Renames a custom role after updating user assignments.
	 *
	 * @param {string} role Existing role name.
	 * @param {string} newRole Replacement role name.
	 * @returns {Promise<void>}
	 */
	async renameRole(role, newRole, portal) {
		this.validateRole(newRole);
		if (mandatoryRoles.includes(role)) throw new Error("Mandatory roles cannot be renamed");
		const existing = await this.listCustomRoles(portal);
		if (!existing.includes(role)) throw new Error("Role not found");
		if (mandatoryRoles.includes(newRole) || existing.includes(newRole)) throw new Error("Role already exists");
		const users = await this.readUsers();
		for (const user of users) {
			user.roles = user.roles.split(",").map((entry) => entry.trim() === role ? newRole : entry.trim()).filter(
				Boolean
			).join(",");
		}
		await this.writeUsers(users);
		const visible = portal.visibility.has(role) ? portal.visibility.get(role) : false;
		portal.visibility.delete(role);
		portal.visibility.set(newRole, visible);
		portal.markModified();
	}

	/**
	 * Deletes a custom role after removing its user assignments.
	 *
	 * @param {string} role Role name.
	 * @returns {Promise<void>}
	 */
	async deleteRole(role, portal) {
		if (mandatoryRoles.includes(role)) throw new Error("Mandatory roles cannot be deleted");
		const existing = await this.listCustomRoles(portal);
		if (!existing.includes(role)) throw new Error("Role not found");
		const users = await this.readUsers();
		for (const user of users) {
			user.roles = user.roles.split(",").map((entry) => entry.trim()).filter((entry) => entry && entry !== role).join(",");
		}
		await this.writeUsers(users);
		portal.visibility.delete(role);
		portal.markModified();
	}

	/**
	 * Determines whether a role is known from any configured source.
	 *
	 * @param {string} role Role name.
	 * @returns {Promise<boolean>} Whether the role exists.
	 */
	async isKnownRole(role) {
		return (await this.listRoles()).includes(role);
	}

	/**
	 * Reads the user database. A missing database is treated as an empty one.
	 *
	 * @returns {Promise<Array<object>>} User records, including password
	 * verifiers.
	 */
	async readUsers() {
		const path = envGet("USERS") || "./.data/users.json";
		try {
			const users = JSON.parse(await readFile(path, "utf8"));
			if (!Array.isArray(users)) throw new TypeError("Users file must contain a JSON array");
			return users;
		} catch (error) {
			if (isNotFoundError(error)) return [];
			throw error;
		}
	}

	/**
	 * Persists user records to the configured user database.
	 *
	 * @param {Array<object>} users User records to write.
	 * @returns {Promise<void>}
	 */
	async writeUsers(users) {
		const path = envGet("USERS") || "./.data/users.json";
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, JSON.stringify(users, null, 2), { mode: 0o600 });
	}

	async readOptionalFile(path) {
		try {
			return await readFile(path, "utf8");
		} catch (error) {
			if (isNotFoundError(error)) return null;
			throw error;
		}
	}

	/**
	 * Validates the portable role-name syntax used in persisted role data.
	 *
	 * @param {string} role Role name.
	 * @returns {void}
	 * @throws {TypeError} If the role name is invalid.
	 */
	validateRole(role) {
		if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(role)) throw new TypeError("Invalid role name");
	}

	/**
	 * Creates a fresh password verifier in the persisted `saltHex:hashHex`
	 * format.
	 *
	 * @param {string} password Plaintext password to derive.
	 * @returns {Promise<string>} Salt and PBKDF2-SHA-256 verifier.
	 */
	async hashPassword(password) {
		const salt = crypto.getRandomValues(new Uint8Array(16));
		const keyMaterial = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(password),
			{ name: "PBKDF2" },
			false,
			["deriveBits"]
		);
		const derivedBits = await crypto.subtle.deriveBits(
			{ ...pbkdf2Params, salt: salt.buffer },
			keyMaterial,
			256
		);
		return `${toHex(salt.buffer)}:${toHex(derivedBits)}`;
	}
	/**
	 * Authenticates a user and updates the supplied session. The `guest` user is
	 * always accepted without a password. Failed authentication resets the
	 * session to guest and removes authentication placeholders.
	 *
	 * @param {object} session Mutable session with user, name, roles, dev, and
	 * placeholders properties.
	 * @param {string} user Submitted login name.
	 * @param {string} password Submitted plaintext password.
	 * @returns {Promise<boolean>} Whether authentication succeeded.
	 */
	async authenticate(session, user, password) {
		const allowDev = readBooleanSetting("ALLOW_DEV");
		const allowRoot = readBooleanSetting("ALLOW_ROOT");
		const authLocal = envGet("AUTH_LOCAL", "true").trim().toLowerCase() !== "false";
		if (user === "guest") {
			resetGuestSession(session);
			return true;
		}
		if (!authLocal && !(user === "root" && allowRoot)) {
			resetGuestSession(session);
			return false;
		}
		const bucketKey = loginBucketKey(user);
		if (isLoginLocked(bucketKey)) {
			resetGuestSession(session);
			return false;
		}
		const users = await this.readUsers();
		const person = users.find((person2) => person2.user === user);
		if (person?.password && !person.disabled) {
			const [saltHex, hashHex] = person.password.split(":");
			if (saltHex && hashHex) {
				const salt = fromHex(saltHex);
				const keyMaterial = await crypto.subtle.importKey(
					"raw",
					new TextEncoder().encode(password),
					{ name: "PBKDF2" },
					false,
					["deriveBits"]
				);
				const derivedBits = await crypto.subtle.deriveBits(
					{ ...pbkdf2Params, salt: salt.buffer },
					keyMaterial,
					256
				);
				if (hashesEqual(derivedBits, hashHex)) {
					clearLoginFailures(bucketKey);
					applyAuthenticatedPerson(session, person, allowDev, allowRoot);
					return true;
				}
			}
		}
		recordLoginFailure(bucketKey);
		resetGuestSession(session);
		return false;
	}

	/**
	 * Authenticates an enterprise SSO user by verified external identity (`iss|sub`
	 * or `sub`), optionally linking on first login by verified email when a single
	 * unlinked local user matches. Authorization and RBV roles always come from the
	 * local Spin the Web user record (`root` and `ai_agent` are never accepted via SSO).
	 *
	 * @param {object} session Mutable session.
	 * @param {{issuer: string, sub: string, email?: string, emailVerified?: boolean}} identity
	 * Verified OIDC claims.
	 * @returns {Promise<boolean>} Whether a matching, enabled local user was authenticated.
	 */
	async authenticateExternal(session, { issuer, sub, email = "", emailVerified = false } = {}) {
		if (!issuer || typeof issuer !== "string" || !sub || typeof sub !== "string") return false;
		const allowDev = readBooleanSetting("ALLOW_DEV");
		const allowRoot = readBooleanSetting("ALLOW_ROOT");
		const canonicalId = `${issuer}|${sub}`;
		const users = await this.readUsers();
		let person = users.find((entry) => entry.externalId === canonicalId || entry.externalId === sub);

		if (!person && envGet("OIDC_LINK_BY_EMAIL", "true").trim().toLowerCase() !== "false" &&
			emailVerified === true && typeof email === "string" && email.trim()) {
			const normalizedEmail = email.trim().toLowerCase();
			person = await withUsersLock(async () => {
				const freshUsers = await this.readUsers();
				const existing = freshUsers.find((entry) => entry.externalId === canonicalId || entry.externalId === sub);
				if (existing) return existing;
				const matches = freshUsers.filter((entry) =>
					typeof entry.email === "string" &&
					entry.email.trim().toLowerCase() === normalizedEmail &&
					!entry.externalId &&
					entry.user !== "root" &&
					entry.user !== "guest"
				);
				if (matches.length !== 1) return undefined;
				const candidate = matches[0];
				const candidateRoles = (candidate.roles ?? "").split(",").map((role) => role.trim()).filter(Boolean);
				if (candidate.disabled || candidateRoles.includes("root") || candidateRoles.includes("ai_agent")) {
					return undefined;
				}
				candidate.externalId = canonicalId;
				await this.writeUsers(freshUsers);
				return candidate;
			});
		}

		if (!person || person.disabled || person.user === "root" || person.user === "guest") return false;
		const assigned = (person.roles ?? "").split(",").map((role) => role.trim()).filter(Boolean);
		if (assigned.includes("root") || assigned.includes("ai_agent")) return false;

		applyAuthenticatedPerson(session, person, allowDev, allowRoot);
		return true;
	}

	/**
	 * Verifies credentials exclusively for an `ai_agent`-only account (used by
	 * stateless peer AI Assistant requests). Never accepts human, admin, or
	 * developer accounts.
	 *
	 * @param {string} user Login name.
	 * @param {string} password Submitted plaintext password.
	 * @returns {Promise<{user: string, name: string, id: string}|null>} Verified agent identity or null.
	 */
	async authenticateAiAgent(user, password) {
		if (!user || user === "guest" || !password) return null;
		const bucketKey = loginBucketKey(user);
		if (isLoginLocked(bucketKey)) return null;
		const users = await this.readUsers();
		const person = users.find((entry) => entry.user === user);
		if (!person?.password || person.disabled) {
			recordLoginFailure(bucketKey);
			return null;
		}
		const assigned = (person.roles ?? "").split(",").map((role) => role.trim()).filter(Boolean);
		if (assigned.length !== 1 || assigned[0] !== "ai_agent") {
			recordLoginFailure(bucketKey);
			return null;
		}
		const [saltHex, hashHex] = person.password.split(":");
		if (!saltHex || !hashHex) {
			recordLoginFailure(bucketKey);
			return null;
		}
		const salt = fromHex(saltHex);
		const keyMaterial = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(password),
			{ name: "PBKDF2" },
			false,
			["deriveBits"]
		);
		const derivedBits = await crypto.subtle.deriveBits(
			{ ...pbkdf2Params, salt: salt.buffer },
			keyMaterial,
			256
		);
		if (!hashesEqual(derivedBits, hashHex)) {
			recordLoginFailure(bucketKey);
			return null;
		}
		clearLoginFailures(bucketKey);
		return {
			user: person.user,
			name: person.name || person.user,
			id: person.id != null ? String(person.id) : ""
		};
	}

	resetLoginRateLimits() {
		resetLoginRateLimits();
	}

}();

export {
	STWSecurity,
	assertRoleCombinationAllowed,
	isAiAgentSession,
	resolveRoles,
	resetLoginRateLimits
};
