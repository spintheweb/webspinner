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
 * @requires ../stwComponents/stwFactory.js
 * @requires ./stwIndex.js
 * @requires ../stwComponents/stwResponse.js
 * @requires ../stwComponents/stwIds.js
 * @requires ../stwComponents/stwLocalization.js
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWFactory } from "../stwComponents/stwFactory.js";
import { STWIndex } from "./stwIndex.js";
import { secureResponse } from "../stwComponents/stwResponse.js";
import { isValidId, newId } from "../stwComponents/stwIds.js";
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
		this.type = element.type || this.constructor.name.replace("STW", "");
		const expectedPrefix = this.type === "Portal" ? "w" : this.type === "Area" ? "a" : this.type === "Page" ? "p" : "c";
		if (element.uuid) {
			this.uuid = element.uuid;
			if (!isValidId(this.uuid, expectedPrefix)) {
				console.warn(`Non-canonical ${this.type} UUID "${this.uuid}" (expected "${expectedPrefix}" + 22 base62 chars)`);
			}
		} else {
			this.uuid = newId(expectedPrefix);
		}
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
						// Stored slugs stay as authored (round-trip safe); they are normalized when routing.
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
			// Report unknown children instead of dropping them silently: saving would lose them.
			if (!constructor) {
				console.warn(`Skipping unknown element type '${child.subtype || child.type}' in ${this.type} '${this.uuid}'`);
				continue;
			}
			const elementInstance = new constructor(child);
			elementInstance.parent = this;
			this.children.push(elementInstance);
			STWIndex.set(elementInstance.uuid, elementInstance);
		}
	}
	/** True for content elements; overridden by STWContent. */
	get isContent() {
		return false;
	}
	/** Text returned by localize() when a field has no value in any language. */
	get missingLocalization() {
		return "undefined";
	}
	getData(session, key) {
		if (key === "slug" && this.type === "Portal") return "";
		if (["name", "slug"].includes(key))
			return this.localize(session, key);
		if (key === "metadata")
			return this.localizeValue(this.metadata, session) ?? "";
		return "";
	}
	getLocalizationDefaultLanguage(session) {
		for (let element = this; element; element = element.parent) {
			const language = element.langs?.[0];
			if (typeof language === "string" && language) return language;
		}
		return session?.placeholders?.get("@@stwdefaultlanguage") || "en";
	}
	localizeValue(values, session) {
		return localizedValue(values, session, this.getLocalizationDefaultLanguage(session));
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
			return this.parent.pathname(session) + "/" + this.pathSegment(session);
		return "";
	}
	pathSegment(session) {
		const siblings = this.parent?.children;
		const slug = normalizeSlug(this.localize(session, "slug"));
		if (!slug) throw new TypeError(`Element ${this.uuid} has an empty route slug`);
		if (!siblings?.includes(this)) return slug;
		const bases = siblings.map((sibling) => normalizeSlug(sibling.localize(session, "slug")));
		const reserved = new Set(bases);
		const used = new Set();
		for (let index = 0; index < siblings.length; index++) {
			const base = bases[index];
			if (!base) throw new TypeError(`Element ${siblings[index].uuid} has an empty route slug`);
			let segment = base;
			if (used.has(segment)) {
				let suffix = 1;
				do {
					segment = `${base}_${suffix++}`;
				} while (used.has(segment) || reserved.has(segment));
			}
			if (siblings[index] === this) return segment;
			used.add(segment);
		}
		return slug;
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
			const resolved = this.localizeValue(this.slug, session);
			if (resolved) return resolved;
			return normalizeSlug(this.localizeValue(this.name, session) || `New ${this.type}`);
		}
		return this.localizeValue(this[name], session) ?? this.missingLocalization;
	}
	toLocalizedJSON(session) {
		return {
			uuid: this.uuid,
			type: this.type,
			subtype: this.subtype || this.type,
			icon: this.icon,
			name: this.localize(session, "name"),
			...(this.type === "Portal" ? {} : { slug: this.localize(session, "slug") }),
			metadata: this.localizeValue(this.metadata, session) ?? "",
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

	/**
	 * Applies a name/slug/metadata/visibility update atomically: when any part is
	 * invalid, every field is restored and the error is rethrown.
	 * Visibility has replace semantics: roles omitted from the payload (or null) are removed.
	 */
	update(session, data) {
		const snapshot = {
			name: new Map(this.name),
			slug: this.slug && new Map(this.slug),
			metadata: new Map(this.metadata),
			visibility: new Map(this.visibility),
			modified: this.modified
		};
		try {
			this.updateLocalizedField(session, "name", data.name);
			this.updateLocalizedField(session, "slug", data.slug);
			this.updateLocalizedField(session, "metadata", data.metadata);
			if (data.visibility) {
				const visibility = new Map();
				for (const [role, visible] of Object.entries(data.visibility)) {
					if (visible !== undefined && visible !== null) visibility.set(role, Boolean(visible));
				}
				this.visibility = visibility;
			}
			this.markModified();
		} catch (error) {
			this.name = snapshot.name;
			if (snapshot.slug) this.slug = snapshot.slug;
			this.metadata = snapshot.metadata;
			this.visibility = snapshot.visibility;
			this.modified = snapshot.modified;
			throw error;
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

const slugCache = new Map();

function normalizeSlug(slug) {
	const cached = slugCache.get(slug);
	if (cached !== undefined) return cached;
	const normalized = slug.normalize("NFC").toLowerCase().normalize("NFC")
		.replace(/[^\p{L}\p{N}\p{M}_.-]/gu, "");
	if (normalized === "." || normalized === "..")
		throw new TypeError("A slug cannot be a dot path segment");
	const allowed = assertSlugAllowed(normalized);
	// pathSegment() normalizes every sibling slug per call; memoize the pure result.
	if (slugCache.size >= 4096) slugCache.clear();
	slugCache.set(slug, allowed);
	return allowed;
}

function decodeSlugSegment(segment) {
	try {
		const decoded = decodeURIComponent(segment).normalize("NFC");
		return decoded.includes("/") || decoded === "." || decoded === ".." ? undefined : decoded;
	} catch (error) {
		if (!(error instanceof URIError)) throw error;
		return undefined;
	}
}

/**
 * Validates a main page reference from an update payload.
 *
 * @param value The submitted uuid, or undefined/null when the payload does not touch it
 * @param allowEmpty Whether an empty string clears the reference (areas) or is ignored (portal)
 * @returns The uuid to store, "" to clear, or undefined to leave the value unchanged
 */
function validateMainpage(value, allowEmpty) {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new TypeError("mainpage must be a page uuid");
	const id = value.trim();
	if (!id) return allowEmpty ? "" : undefined;
	if (STWIndex.get(id)?.type !== "Page") throw new TypeError(`mainpage '${id}' is not an existing page`);
	return id;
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

function serializeSTWElement(element, isContent = element.isContent ?? "contentType" in element, includeChildren = true) {
	const result = {};
	for (const [key, value] of Object.entries(element)) {
		if (key === "parent") continue;
		if (key === "slug" && (element.type === "Portal" || value === undefined)) continue;
		if (key === "children") {
			if (includeChildren) result.children = element.children.map((child) => serializeSTWElement(child));
		} else if (key === "type" && isContent) {
			result.type = "Content";
			result.subtype = value;
		} else {
			result[key] = serializeElementValue(value);
		}
	}
	return result;
}

function snapshotSTWElement(element) {
	const result = serializeSTWElement(element, element.isContent, false);
	delete result.blocked;
	delete result.modified;
	delete result.icon;
	return result;
}

function valuesMatchSnapshot(liveValue, baselineValue) {
	if (liveValue === baselineValue) return true;
	if (liveValue instanceof Map) {
		if (!baselineValue || typeof baselineValue !== "object" || Array.isArray(baselineValue)) return false;
		let liveCount = 0;
		for (const [key, entry] of liveValue) {
			if (entry === undefined) continue;
			if (!Object.hasOwn(baselineValue, key) || !valuesMatchSnapshot(entry, baselineValue[key])) return false;
			liveCount++;
		}
		let baseCount = 0;
		for (const key of Object.keys(baselineValue)) {
			if (baselineValue[key] !== undefined) baseCount++;
		}
		return liveCount === baseCount;
	}
	if (Array.isArray(liveValue)) {
		if (!Array.isArray(baselineValue) || liveValue.length !== baselineValue.length) return false;
		for (let i = 0; i < liveValue.length; i++) {
			if (!valuesMatchSnapshot(liveValue[i], baselineValue[i])) return false;
		}
		return true;
	}
	if (typeof liveValue === "object" && liveValue !== null) {
		if ("wbll" in liveValue && typeof liveValue.wbll === "string") return liveValue.wbll === baselineValue;
		if (!baselineValue || typeof baselineValue !== "object" || Array.isArray(baselineValue)) return false;
		let liveCount = 0;
		for (const [key, entry] of Object.entries(liveValue)) {
			if (entry === undefined) continue;
			if (!Object.hasOwn(baselineValue, key) || !valuesMatchSnapshot(entry, baselineValue[key])) return false;
			liveCount++;
		}
		let baseCount = 0;
		for (const key of Object.keys(baselineValue)) {
			if (baselineValue[key] !== undefined) baseCount++;
		}
		return liveCount === baseCount;
	}
	return false;
}

function elementMatchesBaseline(element, baseline) {
	if (!baseline || typeof baseline !== "object") return false;
	const isContent = element.isContent ?? "contentType" in element;
	let liveCount = 0;
	for (const [key, value] of Object.entries(element)) {
		if (key === "parent" || key === "children" || key === "blocked" || key === "modified" || key === "icon") continue;
		if (key === "slug" && (element.type === "Portal" || value === undefined)) continue;
		if (key === "type" && isContent) {
			if (!Object.hasOwn(baseline, "type") || baseline.type !== "Content") return false;
			liveCount++;
			if (value !== undefined) {
				if (!Object.hasOwn(baseline, "subtype") || !valuesMatchSnapshot(value, baseline.subtype)) return false;
				liveCount++;
			}
		} else if (value !== undefined) {
			if (!Object.hasOwn(baseline, key) || !valuesMatchSnapshot(value, baseline[key])) return false;
			liveCount++;
		}
	}
	let baseCount = 0;
	for (const key of Object.keys(baseline)) {
		if (key === "children" || key === "blocked" || key === "modified" || key === "icon") continue;
		if (baseline[key] !== undefined) baseCount++;
	}
	return liveCount === baseCount;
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
	decodeSlugSegment,
	GOVERNANCE_INDEX_KEYS,
	normalizeSlug,
	normalizeMetadata,
	STWElement,
	validateMainpage,
	serializeSTWElement,
	snapshotSTWElement,
	elementMatchesBaseline,
	validateGovernanceMetadata
};
