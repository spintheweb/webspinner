/**
 * @fileoverview Routes signed form actions to CRUD, navigation, script, and
 * session-authentication handlers.
 *
 * Form fields prefixed with `stw` are framework metadata and are never passed
 * to connectors or copied into action placeholders. Other submitted fields are
 * made available to action commands as both `@field` and `@@field`.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwActions
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWConnectors } from "./stwConnectors.js";
import { STWSecurity } from "./stwSecurity.js";
import { localizedValue } from "./stwLocalization.js";
import { readSettings } from "./stwWBLL.js";
import { WBPL } from "./stwWBPL.js";

/**
 * @typedef {object} ActionContext
 * @property {string} action Requested action name.
 * @property {FormData} formData Submitted form data.
 * @property {object} session Current mutable session.
 * @property {Request} req Originating HTTP request.
 * @property {string} [url] Redirect URL supplied by the action request.
 * @property {object} [content] Content that originated the action.
 * @property {string[]} [args] Action arguments from the signed action token.
 */

/**
 * @typedef {object} ActionResult
 * @property {boolean} ok Whether the action completed successfully.
 * @property {string} [redirect] Optional redirect target.
 * @property {object|string} [data] Optional action result.
 * @property {{name: string, message: string, stack?: string}} [error] Action failure.
 * @property {boolean} [rotateSession] Whether to replace the current session after the action succeeds.
 * @property {boolean} [preserveIdentity] Whether the verified identity moves to the replacement session.
 */

/**
 * Dispatches named actions registered by the application.
 */
class STWActionRouter {
	handlers;

	/**
	 * Creates a router and registers all built-in action handlers.
	 */
	constructor() {
		this.handlers = new Map();
		this.registerDefaultHandlers();
	}

	/**
	 * Registers or replaces a custom action handler.
	 *
	 * @param {string} action Full action name, such as `stwinsert`.
	 * @param {(context: ActionContext) => Promise<ActionResult>} handler Handler implementation.
	 * @returns {void}
	 */
	register(action, handler) {
		this.handlers.set(action, handler);
	}

	/**
	 * Executes a registered action and converts handler failures into a result.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Action outcome or a structured error.
	 */
	async execute(ctx) {
		const handler = this.handlers.get(ctx.action);
		if (!handler) {
			console.warn(`No handler registered for action: ${ctx.action}`);
			return {
				ok: false,
				error: {
					name: "UnknownAction",
					message: `No handler for action: ${ctx.action}`
				}
			};
		}
		try {
			return await STWConnectors.withContent(ctx.content, () => handler(ctx));
		} catch (error) {
			console.error(`Action ${ctx.action} failed:`, error);
			return {
				ok: false,
				error: {
					name: error?.name ?? "ActionError",
					message: error?.message ?? String(error),
					stack: error?.stack
				}
			};
		}
	}

	/**
	 * Registers the built-in CRUD, navigation, script, and session handlers.
	 *
	 * @returns {void}
	 */
	registerDefaultHandlers() {
		this.register("stwinsert", this.handleInsert.bind(this));
		this.register("stwupdate", this.handleUpdate.bind(this));
		this.register("stwdelete", this.handleDelete.bind(this));
		this.register("stwsearch", this.handleSearch.bind(this));
		this.register("stwfilter", this.handleFilter.bind(this));
		this.register("stwsubmit", this.handleSubmit.bind(this));
		this.register("stwlogon", this.handleLogon.bind(this));
		this.register("stwlogoff", this.handleLogoff.bind(this));
		this.register("stwpwdreset", this.handlePasswordReset.bind(this));
	}

	/**
	 * Inserts a submitted record through the configured content connector.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Insert result.
	 */
	async handleInsert(ctx) {
		return await this.handleCrud(ctx, "insert");
	}

	/**
	 * Updates a submitted record through the configured content connector.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Update result.
	 */
	async handleUpdate(ctx) {
		return await this.handleCrud(ctx, "update");
	}

	/**
	 * Deletes a submitted record through the configured content connector.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Delete result.
	 */
	async handleDelete(ctx) {
		return await this.handleCrud(ctx, "delete");
	}

	/**
	 * Executes an insert, update, or delete action. Connector arguments supplied
	 * by the signed action token override the originating content configuration.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @param {"insert"|"update"|"delete"} operation Requested CRUD operation.
	 * @returns {Promise<ActionResult>} CRUD result or connector error.
	 */
	async handleCrud(ctx, operation) {
		const { content, formData } = ctx;
		const actionName = operation[0].toUpperCase() + operation.slice(1);
		ctx.session.placeholders.set("@@stwkeyvalue", "");
		const fail = (name, message, error) => ({
			ok: false,
			error: { name, message, ...(error?.stack ? { stack: error.stack } : {}) }
		});
		const connector = ctx.args?.[0] || content?.connector;
		const query = ctx.args?.length > 1 ? ctx.args.slice(1).join(";") : content?.query;
		if (!connector || !query) {
			return fail("NoConnector", "Content has no connector");
		}
		try {
			const batch = operation === "update" ? submittedRows(formData) : null;
			const supportsCrud = await STWConnectors.supportsCrud(connector, ctx.session);
			if ((!ctx.args?.[0] || !ctx.args?.slice(1).join(";").trim()) &&
				["mysql", "postgres", "mssql"].includes(await STWConnectors.getType(connector, ctx.session))) {
				throw new TypeError("SQL CUD actions require an explicit connector and command");
			}
			let key;
			if (supportsCrud) {
				key = content?.key;
				if (!key) {
					const wbll = localizedValue(content?.layout, ctx.session,
						content?.getLocalizationDefaultLanguage?.(ctx.session))?.wbll || "";
					const settings = /\\s\('([\s\S]*?)'\)/.exec(wbll)?.[1] || "";
					key = readSettings(WBPL(settings, ctx.session.placeholders)).get("key");
				}
			}
			if (batch) {
				const updated = [];
				let affectedRows = 0;
				let lastKeyValue = "";
				for (const rowFields of batch) {
					const rowSession = actionSessionFromFields(ctx.session, rowFields);
					const rowResult = supportsCrud
						? await STWConnectors.executeCrud(rowSession, { connector, query }, operation, rowFields, key)
						: await STWConnectors.executeAction(rowSession, connector, query, "PATCH", rowFields);
					updated.push(rowResult.fields);
					affectedRows += Number(rowResult.affectedRows ?? 0);
					if (rowResult.keyValue !== undefined) lastKeyValue = rowResult.keyValue;
				}
				ctx.session.placeholders.set("@@stwkeyvalue", lastKeyValue);
				return { ok: true, redirect: ctx.url || ctx.req.url, data: { updated, affectedRows } };
			}
			const fields = submittedFields(formData);
			const session = actionSession(ctx.session, formData);
			let result;
			if (supportsCrud) {
				result = await STWConnectors.executeCrud(session, { connector, query }, operation, fields, key);
			} else {
				const method = operation === "insert" ? "PUT" : operation === "update" ? "PATCH" : "DELETE";
				result = await STWConnectors.executeAction(session, connector, query, method, fields);
			}
			ctx.session.placeholders.set("@@stwkeyvalue", result.keyValue ?? "");
			const data = operation === "insert"
				? { inserted: result.fields, affectedRows: result.affectedRows }
				: operation === "update"
					? { updated: result.fields, affectedRows: result.affectedRows }
					: { deleted: result.keyValue, affectedRows: result.affectedRows };
			return { ok: true, redirect: ctx.url || ctx.req.url, data };
		} catch (error) {
			return fail(`${actionName}Failed`, error instanceof Error ? error.message : String(error), error);
		}
	}

	/**
	 * Replaces the request query string with non-framework form fields.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Redirect to the constructed search URL.
	 */
	async handleSearch(ctx) {
		const { formData } = ctx;
		const url = new URL(ctx.url || ctx.req.url);
		url.search = "";
		for (const [key, value] of formData.entries()) {
			if (!key.startsWith("stw") && value.toString().trim()) {
				url.searchParams.set(key, value.toString());
			}
		}
		return {
			ok: true,
			redirect: url.href
		};
	}

	/**
	 * Merges non-framework form fields into the current query string. Blank
	 * values remove their corresponding parameters.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Redirect to the filtered URL.
	 */
	async handleFilter(ctx) {
		const { formData } = ctx;
		const url = new URL(ctx.url || ctx.req.url);
		for (const [key, value] of formData.entries()) {
			if (!key.startsWith("stw")) {
				if (value.toString().trim()) {
					url.searchParams.set(key, value.toString());
				} else {
					url.searchParams.delete(key);
				}
			}
		}
		return {
			ok: true,
			redirect: url.href
		};
	}

	/**
	 * Executes a connector command.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Connector result.
	 */
	async handleSubmit(ctx) {
		const { session, req, formData } = ctx;
		const connector = ctx.args?.[0];
		if (!connector)
			return { ok: false, error: { name: "NoConnector", message: "stwsubmit requires a connector" } };
		const command = ctx.args.slice(1).join(";");
		const result = await STWConnectors.executeAction(actionSession(session, formData), connector, command, "POST", submittedFields(formData));
		return { ok: true, redirect: ctx.url || req.url, data: result };
	}

	/**
	 * Authenticates a user using form values or action arguments.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Authentication result.
	 */
	async handleLogon(ctx) {
		const { formData, session } = ctx;
		const username = actionValue(ctx.args?.[0], "username", formData, session);
		const password = actionValue(ctx.args?.[1], "password", formData, session);
		if (!username || !password) {
			return {
				ok: false,
				error: { name: "InvalidCredentials", message: "Username and password required" }
			};
		}
		if (!await STWSecurity.authenticate(session, username, password)) {
			return {
				ok: false,
				error: { name: "InvalidCredentials", message: "Invalid username or password" }
			};
		}
		return {
			ok: true,
			redirect: session.dev ? "/stws" : ctx.url || "/",
			data: { user: username },
			rotateSession: true,
			preserveIdentity: true
		};
	}

	/**
	 * Restores the session to its canonical guest identity.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Redirect after logoff.
	 */
	async handleLogoff(ctx) {
		const { session } = ctx;
		session.placeholders.set("@@stwlogin", "guest");
		session.placeholders.set("@@stwloginname", "Guest");
		session.placeholders.set("@@stwloginid", "-3");
		session.placeholders.set("@@stwroles", "guest");
		session.user = "guest";
		session.name = "Guest";
		session.loginId = "-3";
		session.roles = ["guest"];
		session.dev = false;
		return {
			ok: true,
			redirect: ctx.url || "/",
			rotateSession: true
		};
	}

	/**
	 * Replaces the authenticated user's password after confirmation.
	 *
	 * @param {ActionContext} ctx Action request context.
	 * @returns {Promise<ActionResult>} Password-change result.
	 */
	async handlePasswordReset(ctx) {
		const { formData, session } = ctx;
		const oldPassword = actionValue(ctx.args?.[0], "old", formData, session);
		const newPassword = actionValue(ctx.args?.[1], "new1", formData, session);
		const confirmation = actionValue(ctx.args?.[2], "new2", formData, session);
		if (!oldPassword || !newPassword || !confirmation) {
			return {
				ok: false,
				error: { name: "InvalidPassword", message: "Current password and both new password fields are required" }
			};
		}
		if (newPassword !== confirmation) {
			return { ok: false, error: { name: "PasswordMismatch", message: "New passwords do not match" } };
		}
		await STWSecurity.changePassword(session.user, oldPassword, newPassword);
		return {
			ok: true,
			rotateSession: true,
			preserveIdentity: true,
			redirect: ctx.url || ctx.req.url,
			data: { message: "Password changed" }
		};
	}
}

const actionRouter = new STWActionRouter();
export {
	STWActionRouter,
	actionRouter
};

/**
 * Returns submitted data fields, excluding framework metadata.
 *
 * @param {FormData} formData Submitted form data.
 * @returns {Record<string, string>} User-submitted field values.
 */
function submittedFields(formData) {
	const fields = {};
	for (const [name, value] of formData.entries()) {
		if (!name.startsWith("stw")) fields[name] = value.toString();
	}
	return fields;
}

/**
 * Parses bulk-submitted table rows from the `stwRows` metadata field.
 *
 * @param {FormData} formData Submitted form data.
 * @returns {Record<string, string>[]|null} Sanitized row objects, or null for single-row submissions.
 */
function submittedRows(formData) {
	if (!formData.has("stwRows")) return null;
	const parsed = JSON.parse(String(formData.get("stwRows")));
	if (!Array.isArray(parsed)) {
		throw new TypeError("Invalid stwRows payload");
	}
	return parsed.map((row) => {
		if (!row || typeof row !== "object" || Array.isArray(row)) {
			throw new TypeError("Invalid stwRows entry");
		}
		const fields = {};
		for (const [name, value] of Object.entries(row)) {
			if (!name.startsWith("stw")) fields[name] = value == null ? "" : String(value);
		}
		return fields;
	});
}

/**
 * Produces a connector session with submitted fields exposed as WBPL values.
 *
 * @param {object} session Current session.
 * @param {FormData} formData Submitted form data.
 * @returns {object} Session copy containing action-specific placeholders.
 */
function actionSession(session, formData) {
	const placeholders = new Map(session.placeholders);
	for (const [name, value] of formData.entries()) {
		if (!name.toLowerCase().startsWith("stw") && typeof value === "string") {
			placeholders.set(`@@${name.toLowerCase()}`, value);
			placeholders.set(`@${name.toLowerCase()}`, value);
		}
	}
	return { ...session, placeholders };
}

/**
 * Produces a connector session with a row's submitted fields exposed as WBPL values.
 *
 * @param {object} session Current session.
 * @param {Record<string, string>} fields Submitted field values for one row.
 * @returns {object} Session copy containing row-specific placeholders.
 */
function actionSessionFromFields(session, fields) {
	const placeholders = new Map(session.placeholders);
	for (const [name, value] of Object.entries(fields)) {
		if (!name.toLowerCase().startsWith("stw") && typeof value === "string") {
			placeholders.set(`@@${name.toLowerCase()}`, value);
			placeholders.set(`@${name.toLowerCase()}`, value);
		}
	}
	return { ...session, placeholders };
}

/**
 * Resolves an action value from a literal argument, form field, or session
 * placeholder, in that order.
 *
 * @param {string|undefined} argument Signed action argument.
 * @param {string} fallbackName Form-field name used when no argument exists.
 * @param {FormData} formData Submitted form data.
 * @param {object} session Current session.
 * @returns {string} Resolved action value.
 */
function actionValue(argument, fallbackName, formData, session) {
	const value = argument || `@@${fallbackName}`;
	const match = /^@@?(.+)$/.exec(value);
	if (match) {
		const field = [...formData.entries()].find(([name]) => name.toLowerCase() === match[1].toLowerCase());
		return field?.[1].toString() ?? session.placeholders.get(value.toLowerCase())?.toString() ?? "";
	}
	return value;
}
