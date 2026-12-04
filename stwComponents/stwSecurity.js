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
 * @license Apache-2.0
 */
import { envGet, envPath } from "./stwConfig.js";
import { dirname } from "node:path";
import { readFileSync } from "node:fs";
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
 * Reads a strictly formatted boolean environment setting.
 *
 * @param {string} name Environment-setting name.
 * @returns {boolean} Whether the setting is enabled.
 * @throws {TypeError} If the setting is not `true` or `false`.
 */
function readBooleanSetting(name) {
	const value = envGet(name, "false").trim().toLowerCase();
	if (value !== "true" && value !== "false") {
		throw new TypeError(`${name} must be "true" or "false"`);
	}
	return value === "true";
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
	 * @returns {Promise<Array<{user: string, name: string, roles: string, email: string}>>}
	 * Public user records.
	 */
	async listUsers() {
		return (await this.readUsers())
			.filter(({ user }) => user !== "guest" && user !== "root")
			.map(({ user, name, roles, email }) => ({ user, name, roles, email }));
	}

	/**
	 * Creates a user and stores a salted password verifier.
	 *
	 * @param {string} user Login name.
	 * @param {string} name Display name.
	 * @param {string} password Initial plaintext password.
	 * @param {string[]} roles Assigned role names.
	 * @param {string} email Email address.
	 * @returns {Promise<void>}
	 * @throws {Error} If the login name already exists.
	 */
	async createUser(user, name, password, roles, email) {
		const normalizedRoles = assertRoleCombinationAllowed(roles);
		const users = await this.readUsers();
		if (users.some((person) => person.user === user)) throw new Error("User already exists");
		users.push({ user, name, password: await this.hashPassword(password), roles: normalizedRoles.join(","), email });
		await this.writeUsers(users);
	}

	/**
	 * Updates the supplied fields of an existing user. A supplied password is
	 * replaced with a newly salted PBKDF2 verifier.
	 *
	 * @param {string} user Login name.
	 * @param {{name?: string, email?: string, password?: string, roles?: string[]}} patch
	 * User fields to update.
	 * @returns {Promise<void>}
	 * @throws {Error} If the user does not exist.
	 */
	async updateUser(user, patch) {
		const normalizedRoles = patch.roles !== void 0 ? assertRoleCombinationAllowed(patch.roles) : void 0;
		const users = await this.readUsers();
		const person = users.find((entry) => entry.user === user);
		if (!person) throw new Error("User not found");
		if (patch.name !== void 0) person.name = patch.name;
		if (patch.email !== void 0) person.email = patch.email;
		if (patch.password !== void 0) person.password = await this.hashPassword(patch.password);
		if (normalizedRoles !== void 0) person.roles = normalizedRoles.join(",");
		await this.writeUsers(users);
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
		if (toHex(derivedBits) !== hashHex) throw new Error("Current password is incorrect");
		person.password = await this.hashPassword(newPassword);
		await this.writeUsers(users);
	}

	/**
	 * Removes a user record.
	 *
	 * @param {string} user Login name.
	 * @returns {Promise<void>}
	 * @throws {Error} If the user does not exist.
	 */
	async deleteUser(user) {
		const users = await this.readUsers();
		const index = users.findIndex((person) => person.user === user);
		if (index < 0) throw new Error("User not found");
		users.splice(index, 1);
		await this.writeUsers(users);
	}

	/**
	 * Lists mandatory, assigned, and element-visibility roles.
	 *
	 * @returns {Promise<string[]>} Sorted unique role names.
	 */
	async listRoles() {
		const roles = new Set(mandatoryRoles);
		for (const user of await this.readUsers()) {
			for (const role of user.roles.split(",").map((entry) => entry.trim()).filter(Boolean)) roles.add(role);
		}
		for (const element of STWIndex.values()) {
			if (element instanceof STWElement) {
				for (const role of element.visibility.keys()) roles.add(role);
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
		return [...portal.visibility.keys()].filter((role) => !mandatoryRoles.includes(role)).sort();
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
		if (mandatoryRoles.includes(role) || portal.visibility.has(role)) throw new Error("Role already exists");
		portal.visibility.set(role, false);
		portal.markModified();
	}

	/**
	 * Renames a registered custom role after updating user assignments.
	 *
	 * @param {string} role Existing role name.
	 * @param {string} newRole Replacement role name.
	 * @returns {Promise<void>}
	 */
	async renameRole(role, newRole, portal) {
		this.validateRole(newRole);
		if (mandatoryRoles.includes(role)) throw new Error("Mandatory roles cannot be renamed");
		if (!portal.visibility.has(role)) throw new Error("Role not found");
		if (mandatoryRoles.includes(newRole) || portal.visibility.has(newRole)) throw new Error("Role already exists");
		const users = await this.readUsers();
		for (const user of users) {
			user.roles = user.roles.split(",").map((entry) => entry.trim() === role ? newRole : entry.trim()).filter(
				Boolean
			).join(",");
		}
		await this.writeUsers(users);
		const visible = portal.visibility.get(role);
		portal.visibility.delete(role);
		portal.visibility.set(newRole, visible);
		portal.markModified();
	}

	/**
	 * Deletes a registered custom role after removing its user assignments.
	 *
	 * @param {string} role Role name.
	 * @returns {Promise<void>}
	 */
	async deleteRole(role, portal) {
		if (mandatoryRoles.includes(role)) throw new Error("Mandatory roles cannot be deleted");
		if (!portal.visibility.has(role)) throw new Error("Role not found");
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
		await writeFile(path, JSON.stringify(users, null, 2));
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
		if (user === "guest") {
			session.user = "guest";
			session.roles = ["guest"];
			session.name = guestLogin.name;
			session.dev = false;
			setLoginPlaceholders(session, guestLogin);
			return true;
		}
		const usersDB = envGet("USERS") || "./.data/users.json";
		const users = JSON.parse(readFileSync(usersDB, "utf8"));
		const person = users.find((person2) => person2.user === user);
		if (person?.password) {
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
				if (toHex(derivedBits) === hashHex) {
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
					return true;
				}
			}
		}
		session.user = "guest";
		session.roles = ["guest"];
		session.name = guestLogin.name;
		session.dev = false;
		setLoginPlaceholders(session, guestLogin);
		return false;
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
		const users = await this.readUsers();
		const person = users.find((entry) => entry.user === user);
		if (!person?.password) return null;
		const assigned = (person.roles ?? "").split(",").map((role) => role.trim()).filter(Boolean);
		if (assigned.length !== 1 || assigned[0] !== "ai_agent") return null;
		const [saltHex, hashHex] = person.password.split(":");
		if (!saltHex || !hashHex) return null;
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
		if (toHex(derivedBits) !== hashHex) return null;
		return {
			user: person.user,
			name: person.name || person.user,
			id: person.id != null ? String(person.id) : ""
		};
	}

}();

export {
	STWSecurity,
	assertRoleCombinationAllowed,
	isAiAgentSession,
	resolveRoles
};
