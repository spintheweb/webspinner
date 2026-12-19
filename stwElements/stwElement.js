/**
 * @fileoverview Defines the base types and abstract element implementation
 * shared by Spin the Web portal elements.
 *
 * Builds element hierarchies through the factory, maintains localized metadata
 * and paths, evaluates role-based visibility, serializes elements, applies
 * updates, and provides the default response behavior for subclasses.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwElement
 * @requires ../stwComponents/stwSession.js
 * @requires ../stwComponents/stwFactory.js
 * @requires ./stwContent.js
 * @requires ./stwIndex.js
 * @requires ../stwComponents/stwResponse.js
 * @requires ../stwComponents/stwIds.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWFactory } from "../stwComponents/stwFactory.js";
import { STWIndex } from "./stwIndex.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { newId } from "../stwComponents/stwIds.js";
import { localizedValue } from "../stwComponents/stwLocalization.js";

class STWElement {
	uuid;
	type;
	icon = "rectangle";
	name;
	slug;
	metadata; // Localized JSON object texts describing the element (purpose, author, dates...)
	verified; // A multilanguage property has changed, alert to verify other languages
	visibility;
	parent;
	children = [];
	modified;
	blocked; // Identifies the user that is editing the element
	extra;

	constructor(element) {
		this.uuid = element.uuid ? element.uuid : newId(element.type === "Portal" ? "w" : element.type[0].toLowerCase());
		this.type = element.type || this.constructor.name.replace("STW", "");
		this.name = new Map(Object.entries(element.name || { "en": `New ${this.type}` }));
		if (this.type !== "Portal") {
			const slugEntries = element.slug ? Object.entries(element.slug) : [];
			if (!slugEntries.length) {
				this.slug = new Map([...this.name.keys()].map((lang) => [
					lang,
					this.defaultSlugForLocale(lang)
				]));
			} else {
				this.slug = new Map();
				for (const [lang, rawSlug] of slugEntries) {
					if (typeof rawSlug === "string" && rawSlug.length > 0) {
						this.slug.set(lang, assertSlugAllowed(rawSlug));
					} else {
						this.slug.set(lang, this.defaultSlugForLocale(lang));
					}
				}
			}
		}
		this.metadata = new Map(Object.entries(element.metadata || {}));
		if (element.verified !== undefined && ![true, false, "true", "false", "1", "0"].includes(element.verified))
			throw new TypeError("verified must be a boolean");
		this.verified = element.verified === undefined || element.verified === true ||
			element.verified === "true" || element.verified === "1";
		this.visibility = new Map(Object.entries(element.visibility || {}));
		this.modified = element.modified || Date.now();
		this.blocked = "";
		this.extra = element.extra;
		for (const child of element.children || []) {
			const constructor = STWFactory[child.subtype || child.type];
			if (constructor) {
				const elementInstance = new constructor(child);
				elementInstance.parent = this;
				this.children.push(elementInstance);
				STWIndex.set(elementInstance.uuid, elementInstance);
			}
		}
	}
	getData(session, key) {
		if (key === "slug" && this.type === "Portal") return "";
		if (["name", "slug"].includes(key))
			return this.localize(session, key);
		if (key === "metadata")
			return localizedValue(this.metadata, session) ?? "";
		return "";
	}
	getExtra() {
		return this.extra;
	}
	setExtra(extra) {
		this.extra = extra;
		this.markModified();
	}
	/**
	 * Records a modification: updates the runtime timestamp and stamps the managed
	 * "modified" metadata field in every metadata language and the portal default language.
	 */
	markModified() {
		this.modified = Date.now();
		this.stampMetadata({ modified: new Date(this.modified).toISOString() });
	}
	/**
	 * Stamps "created", "author" and "modified" metadata fields on this element and its descendants.
	 *
	 * @param author The login of the user that created the elements
	 */
	markCreated(author) {
		const now = Date.now(), iso = new Date(now).toISOString();
		const stamp = (element) => {
			element.modified = now;
			element.stampMetadata({ created: iso, author: author || "", modified: iso });
			element.children.forEach(stamp);
		};
		stamp(this);
	}
	stampMetadata(fields) {
		let root = this;
		while (root.parent) root = root.parent;
		const langs = new Set(this.metadata.keys()).add(root.langs?.[0] || "en");
		for (const lang of langs) {
			let metadata = {};
			if (this.metadata.has(lang)) {
				try {
					metadata = parseMetadata(this.metadata.get(lang));
				} catch {
					continue;
				}
			}
			this.metadata.set(lang, formatMetadata({ ...metadata, ...fields }));
		}
	}
	/**
	 * @param session The session
	 * @returns Return a / separated reverse chain of slugs of this element up to the root element
	 */
	pathname(session) {
		if (this.parent)
			return this.parent.pathname(session) + "/" + this.localize(session, "slug");
		return "";
	}
	defaultSlugForLocale(lang) {
		const fallbackName = this.name.get(lang) || this.name.values().next().value || `New ${this.type}`;
		return normalizeSlug(fallbackName);
	}
	localize(session, name, value = "") {
		if (name === "slug" && this.type === "Portal") return "";
		if (value) {
			value = name === "slug" ? normalizeSlug(value) : value;
			this[name].set(session.placeholders.get("@@stwlanguage"), value);
			return value;
		}
		if (name === "slug") {
			const resolved = localizedValue(this.slug, session);
			if (resolved) return resolved;
			return normalizeSlug(localizedValue(this.name, session) || `New ${this.type}`);
		}
		return localizedValue(this[name], session) ?? "undefined";
	}
	toLocalizedJSON(session) {
		return {
			uuid: this.uuid,
			type: this.type,
			subtype: this.subtype || this.type,
			icon: this.icon,
			name: this.localize(session, "name"),
			...(this.type === "Portal" ? {} : { slug: this.localize(session, "slug") }),
			metadata: localizedValue(this.metadata, session) ?? "",
			visibility: Object.fromEntries(this.visibility),
			modified: this.modified,
			children: this.children.map((child) => child.uuid)
		};
	}
	/**
	 * Determines the Role Based Visibility of the element climbing up the webbase hierarchy if necessary.
	 * By default an element is not visible except for the portal's mainpage. Given the session roles,
	 * apply a logical OR of these roles in element visiblity, if no role applies move to
	 * the element parent.
	 *
	 * @param session The session
	 * @param role A specific role to test
	 * @returns Return a number greater than 0 if element visible
	 */
	isVisible(session, role = undefined, recurse = false) {
		let ac;
		if (session.portal.mainpage === this.uuid) {
			ac = recurse ? 3 : 1;
		}
		if (role && this.visibility.has(role))
			ac |= this.visibility.get(role) ? 1 : 0;
		else
			for (let i = 0; ac != 1 && i < session.roles.length; ++i) {
				if (this.visibility.has(session.roles[i])) {
					ac |= this.visibility.get(session.roles[i]) ? 1 : 0;
				}
			}
			
		if (typeof ac === "undefined") {
			if (this.parent) {
				ac = 2 | this.parent.isVisible(session, role, true);
			} else if (["Portal", "Area", "Page"].indexOf(this.type) === -1) {
				ac = 2;
			}
		}
		return ac || 0;
	}

	update(session, data) {
		this.updateLocalizedField(session, "name", data.name);
		this.updateLocalizedField(session, "slug", data.slug);
		this.updateLocalizedField(session, "metadata", data.metadata);
		this.markModified();
		if (data.visibility) {
			this.visibility.clear();
			for (const [role, visible] of Object.entries(data?.visibility)) {
				if (typeof visible === "undefined" || visible === null) {
					this.visibility.delete(role);
				} else {
					this.visibility.set(role, Boolean(visible));
				}
			}
		}
	}

	updateLocalizedField(session, field, value) {
		if (field === "slug" && this.type === "Portal") return;
		if (typeof value === "string") {
			if (field === "slug") {
				const lang = session.placeholders.get("@@stwlanguage");
				const normalized = normalizeSlug(value);
				this.slug.set(lang, normalized || this.defaultSlugForLocale(lang));
			} else if (field === "name") this.localize(session, field, value);
			else if (field === "metadata") {
				const lang = session.placeholders.get("@@stwlanguage");
				if (value.trim()) this.metadata.set(lang, normalizeMetadata(value));
				else this.metadata.delete(lang);
			}
			else this[field].set(session.placeholders.get("@@stwlanguage"), value);
			return;
		}
		if (typeof value !== "object" || value === null || Array.isArray(value)) return;
		const entries = Object.entries(value);
		if (!entries.every((entry) => typeof entry[1] === "string")) {
			throw new TypeError(`${field} must be a string or a map of language codes to strings`);
		}
		if (field === "slug") {
			const nextSlugs = entries.map(([lang, slug]) => {
				const normalized = normalizeSlug(slug);
				return [lang, normalized || this.defaultSlugForLocale(lang)];
			});
			this.slug.clear();
			for (const [lang, slug] of nextSlugs) this.slug.set(lang, slug);
			return;
		}
		if (field === "metadata") {
			const metadata = entries.filter(([, text]) => text.trim()).map(([lang, text]) => [lang, normalizeMetadata(text)]);
			this.metadata = new Map(metadata);
			return;
		}
		this[field].clear();
		for (const [lang, localizedValue] of entries) {
			this[field].set(lang, localizedValue);
		}
	}

	serve(_req, _session, _ref) {
		return Promise.resolve(secureResponse("Not implemented", { status: 501 }));
	}
}

function assertSlugAllowed(slug) {
	if (typeof slug === "string" && slug.replace(/[^a-z0-9_]/gi, "").toLowerCase() === "wbol") {
		throw new TypeError("The slug 'wbol' is reserved");
	}
	return slug;
}

function normalizeSlug(slug) {
	return assertSlugAllowed(slug.replace(/[^a-z0-9_.-]/gi, "").toLowerCase());
}

const GOVERNANCE_INDEX_KEYS = ["privacy", "security", "availability"];

function validateGovernanceMetadata(metadata) {
	for (const key of GOVERNANCE_INDEX_KEYS) {
		if (!Object.hasOwn(metadata, key) || metadata[key] === undefined) continue;
		const value = metadata[key];
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 5) {
			throw new TypeError(`metadata.${key} must be an integer from 0 to 5`);
		}
	}
	if (Object.hasOwn(metadata, "policies") && metadata.policies !== undefined) {
		if (!Array.isArray(metadata.policies)) {
			throw new TypeError("metadata.policies must be an array");
		}
		for (const policy of metadata.policies) {
			if (typeof policy === "string") {
				if (!policy.trim()) throw new TypeError("metadata.policies entries must not be empty");
				continue;
			}
			if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
				throw new TypeError("metadata.policies entries must be strings or policy objects");
			}
			if (typeof policy.id !== "string" || !policy.id.trim()) {
				throw new TypeError("metadata.policies object entries require a non-empty id");
			}
			for (const field of ["category", "summary", "uri"]) {
				if (policy[field] !== undefined && typeof policy[field] !== "string") {
					throw new TypeError(`metadata.policies.${field} must be a string`);
				}
			}
		}
	}
	if (Object.hasOwn(metadata, "tags") && metadata.tags !== undefined) {
		if (!Array.isArray(metadata.tags) || !metadata.tags.every((tag) => typeof tag === "string" && tag.trim().length > 0)) {
			throw new TypeError("metadata.tags must be an array of non-empty strings");
		}
	}
	return metadata;
}

function parseMetadata(text) {
	let metadata;
	try {
		metadata = JSON.parse(text);
	} catch (error) {
		throw new TypeError(`metadata must be a JSON object: ${error.message}`);
	}
	if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata))
		throw new TypeError("metadata must be a JSON object");
	return validateGovernanceMetadata(metadata);
}

function formatMetadata(metadata) {
	return JSON.stringify(metadata, null, "\t");
}

function normalizeMetadata(text) {
	return formatMetadata(parseMetadata(text));
}

function serializeSTWElement(element) {
	const result = {};
	for (const [key, value] of Object.entries(element)) {
		if (key === "parent") continue;
		if (key === "slug" && (element.type === "Portal" || value === undefined)) continue;
		if (key === "children") {
			result.children = element.children.map(serializeSTWElement);
		} else if (key === "type" && "contentType" in element) {
			result.type = "Content";
			result.subtype = value;
		} else {
			result[key] = serializeElementValue(value);
		}
	}
	return result;
}

function snapshotSTWElement(element) {
	const result = serializeSTWElement({ ...element, children: [] });
	delete result.children;
	delete result.blocked;
	delete result.modified;
	delete result.icon;
	return result;
}

function serializeElementValue(value) {
	if (value instanceof Map) {
		return Object.fromEntries([...value].map(([key, entry]) => [key, serializeElementValue(entry)]));
	}
	if (Array.isArray(value)) return value.map(serializeElementValue);
	if (typeof value === "object" && value !== null) {
		if ("wbll" in value && typeof value.wbll === "string") return value.wbll;
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, serializeElementValue(entry)]));
	}
	return value;
}

export {
	assertSlugAllowed,
	GOVERNANCE_INDEX_KEYS,
	normalizeSlug,
	normalizeMetadata,
	STWElement,
	serializeSTWElement,
	snapshotSTWElement,
	validateGovernanceMetadata
};
