/**
 * @fileoverview Builds the structured JSON learning contract for `ai_agent`
 * sessions (`stw.agent.v1`).
 *
 * Exposes only RBV-authorized structure, localized metadata (which may carry
 * Markdown, XML, or JSON), declarative WBLL scaffolding, inferred schemas, and
 * synthetic examples. Never executes connectors and never exposes live data,
 * passwords, connector secrets, or user accounts.
 *
 * @author Giancarlo Trevisan
 * @module stwAgentContract
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { STWContent, optionIsVisible } from "../stwElements/stwContent.js";
import { STWIndex } from "../stwElements/stwIndex.js";
import { STWPage } from "../stwElements/stwPage.js";
import { localizedValue } from "./stwLocalization.js";
import { secureResponse } from "./stwResponse.js";
import { isAiAgentSession } from "./stwSecurity.js";
import { numberFormatSpec } from "./stwWBLL.js";

const AGENT_CONTRACT_VERSION = "stw.agent.v1";
const NON_WBLL_CONTENT_TYPES = new Set(["Text", "Resource", "Shortcut", "API"]);
const SAFE_SETTINGS_KEYS = new Set([
	"caption", "header", "footer", "mode", "key", "rows", "collapsible",
	"disabled", "enabled", "nodata", "rownumber", "field", "closable", "expandable"
]);
const HTML_INPUT_TYPES = new Set([
	"text", "email", "url", "tel", "number", "date", "datetime-local",
	"time", "month", "week", "color", "range", "search"
]);

const WBLL_TOKEN_REGEX = new RegExp(
	[
		/(\\r)/,
		/(\\[aAs])(?:\('([^]*?)'\))/,
		/(\\[nt])(?:\('([^]*?)'\))?/,
		/(j)(?:\('((?:\\'|\\(?!')|[^\\])*?)'\))?/,
		/(?:([aAcefhilLmoOpquwxyz]))(?:\('([^]*?)'\))?/,
		/(?:([bdDnrsStvk]))(?:\('([^]*?)'\))/,
		/\/\/.*$/,
		/\/\*[^]*?\*\//,
		/(<+|>+)/
	].map((r) => r.source).join("|"),
	"gmu"
);

function splitWbllArgs(raw = "") {
	const args = [];
	let quoted = false;
	let current = "";
	for (const ch of raw) {
		if (ch === '"') quoted = !quoted;
		else if (ch === ";" && !quoted) {
			args.push(current.trim());
			current = "";
		} else {
			current += ch;
		}
	}
	args.push(current.trim());
	return args;
}

function classifyFormatKind(format) {
	if (!format) return { kind: "text", format: "" };
	const trimmed = format.trim();
	const lower = trimmed.toLowerCase();
	if (HTML_INPUT_TYPES.has(lower)) return { kind: lower, format: "" };
	if (numberFormatSpec(trimmed)) return { kind: "number", format: trimmed };
	const unquoted = trimmed.replace(/"[^"]*"|'[^']*'/g, "");
	const hasDate = /(?:yyyy|yy|MMMM|MMM|MM|dd)/.test(unquoted);
	const hasDay = /(?:dddd|ddd|dd|\bd\b)/.test(unquoted);
	const hasTime = /(?:HH|hh|mm|ss)/.test(unquoted);
	if (hasDate || hasTime) {
		const kind = hasDate && hasTime ? "datetime-local"
			: hasDate && !hasDay ? "month"
			: hasDate ? "date"
			: "time";
		return { kind, format: trimmed };
	}
	return { kind: "text", format: "" };
}

function extractPlaceholders(text, target) {
	if (!text) return;
	const cleaned = text.replace(/\\@/g, "");
	for (const match of cleaned.matchAll(/(@{1,2})([a-zA-Z0-9_$.]*[a-zA-Z0-9_])/g)) {
		const prefix = match[1];
		const name = match[2].toLowerCase();
		if (prefix === "@@" && name.startsWith("stw")) continue;
		if (prefix === "@") target.request.add(name);
		else target.record.add(name);
	}
}

function parseChoiceDescriptor(raw, tagKind) {
	if (!raw) return { kind: tagKind === "checkbox" ? "boolean" : "choice" };
	const args = splitWbllArgs(raw);
	const name = args[0] || "";
	const source = args[2] || "";
	const descriptor = {
		name,
		kind: "choice",
		control: tagKind
	};
	if (["1", "2", "3"].includes(source)) {
		const arity = Number(source);
		const choices = [];
		for (let i = 3; i < args.length && choices.length < 25; i += arity) {
			const value = args[i] ?? "";
			const label = arity === 1 ? value : (args[i + 1] ?? "");
			const group = arity === 3 ? (args[i + 2] ?? "") : undefined;
			choices.push(group !== undefined ? { value, label, group } : { value, label });
		}
		descriptor.arity = arity;
		descriptor.choices = choices;
	} else if (source) {
		descriptor.choiceSource = "connector";
	}
	return descriptor;
}

function syntheticValueFor(field, index) {
	if (field.choices?.length) {
		return field.choices[0].value || field.choices[0].label || `option_${index + 1}`;
	}
	switch (field.kind) {
		case "number": {
			const spec = field.format ? numberFormatSpec(field.format) : null;
			if (spec && spec.options.maximumFractionDigits > 0) return 123.45;
			return index + 1;
		}
		case "date":
			return "2026-01-15";
		case "datetime-local":
			return "2026-01-15T09:00";
		case "time":
			return "09:00";
		case "month":
			return "2026-01";
		case "week":
			return "2026-W03";
		case "email":
			return "example@domain.test";
		case "url":
			return "https://example.test";
		case "tel":
			return "+1-555-0100";
		case "color":
			return "#336699";
		case "boolean":
			return true;
		case "multiline":
			return "Example line 1\nExample line 2";
		case "image":
			return "/images/example.png";
		case "file":
			return "example.pdf";
		case "password":
			return "********";
		default:
			return `Example ${field.label || field.name || `field_${index + 1}`}`;
	}
}

function toFieldKey(name, label, index) {
	if (name) return name;
	if (label) {
		const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
		if (slug) return slug;
	}
	return `field_${index + 1}`;
}

/**
 * Statically analyzes a WBLL layout string into structural scaffolding,
 * inferred field schemas, WBPL parameter references, actions, and synthetic
 * example data without executing any connector.
 *
 * @param {string} wbll WBLL layout source.
 * @param {string} [extraParams] Optional content `params` string.
 * @returns {{scaffolding: object, schema: {fields: object[], syntheticExample: object}}}
 */
function analyzeWBLLScaffolding(wbll = "", extraParams = "") {
	const settings = {};
	const fields = [];
	const actions = [];
	const axes = [];
	const parameters = { request: new Set(), record: new Set() };
	extractPlaceholders(wbll, parameters);
	extractPlaceholders(extraParams, parameters);

	let pendingLabel = "";
	for (const match of wbll.matchAll(WBLL_TOKEN_REGEX)) {
		const parts = match.filter((v, idx) => v !== undefined && idx > 0);
		const sym = parts[0];
		const rawArg = parts[1] ?? "";
		if (!sym) continue;

		if (sym === "\\s") {
			for (const [, key, dq, sq, bare] of rawArg.matchAll(/(?:^|\s+)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
				if (SAFE_SETTINGS_KEYS.has(key)) {
					settings[key] = dq ?? sq ?? bare ?? true;
				}
			}
		} else if (sym === "l" || sym === "L") {
			const args = splitWbllArgs(rawArg);
			pendingLabel = args[0] || "";
		} else if (sym === "e") {
			const args = splitWbllArgs(rawArg);
			const { kind, format } = classifyFormatKind(args[0]);
			const field = {
				name: toFieldKey(args[1], pendingLabel, fields.length),
				...(pendingLabel ? { label: pendingLabel } : {}),
				kind,
				...(format ? { format } : {})
			};
			if (args[3] === "1" && args.length > 4) {
				field.suggestions = args.slice(4, 29);
			} else if (args[3] && args[3] !== "1") {
				field.suggestionSource = "connector";
			}
			fields.push(field);
			pendingLabel = "";
		} else if (sym === "m") {
			const args = splitWbllArgs(rawArg);
			fields.push({
				name: toFieldKey(args[1], pendingLabel, fields.length),
				...(pendingLabel ? { label: pendingLabel } : {}),
				kind: "multiline",
				editor: args[0] || "textarea"
			});
			pendingLabel = "";
		} else if (sym === "w" || sym === "h" || sym === "u") {
			const args = splitWbllArgs(rawArg);
			const kind = sym === "w" ? "password" : sym === "h" ? "hidden" : "file";
			fields.push({
				name: toFieldKey(args[0], pendingLabel, fields.length),
				...(pendingLabel ? { label: pendingLabel } : {}),
				kind
			});
			pendingLabel = "";
		} else if (["d", "D", "s", "S", "c", "r"].includes(sym)) {
			const control = sym === "c" ? "checkbox" : sym === "r" ? "radio" : (sym === "s" || sym === "S") ? "multiselect" : "select";
			const desc = parseChoiceDescriptor(rawArg, control);
			fields.push({
				...desc,
				name: toFieldKey(desc.name, pendingLabel, fields.length),
				...(pendingLabel ? { label: pendingLabel } : {}),
				...(sym === "d" || sym === "s" ? { allowBlank: true } : {}),
				...(sym === "s" || sym === "S" || (sym === "c" && desc.kind === "choice") ? { multiple: true } : {})
			});
			pendingLabel = "";
		} else if (sym === "f") {
			const { kind, format } = classifyFormatKind(rawArg);
			fields.push({
				name: toFieldKey("", pendingLabel, fields.length),
				...(pendingLabel ? { label: pendingLabel } : {}),
				kind,
				...(format ? { format } : {})
			});
			pendingLabel = "";
		} else if (sym === "n" || sym === "i") {
			const args = splitWbllArgs(rawArg);
			const field = {
				name: toFieldKey("", pendingLabel, fields.length),
				...(pendingLabel ? { label: pendingLabel } : {}),
				kind: sym === "i" ? "image" : "mapped"
			};
			if (rawArg.includes(";")) {
				const source = args[0] === "" ? args[1] : args[0];
				if (source && !["1", "2"].includes(source)) field.choiceSource = "connector";
			}
			fields.push(field);
			pendingLabel = "";
		} else if (sym === "b") {
			const args = splitWbllArgs(rawArg);
			actions.push({
				action: (args[1] || "stwsubmit").toLowerCase(),
				target: args[0] || "."
			});
		} else if (sym === "x" || sym === "y" || sym === "z") {
			const args = splitWbllArgs(rawArg);
			axes.push({
				axis: sym,
				...(args[0] ? { format: args[0] } : {}),
				...(args[1] ? { label: args[1] } : {}),
				...(args[2] ? { unit: args[2] } : {})
			});
		}
	}

	const syntheticExample = {};
	fields.forEach((field, index) => {
		if (!Object.hasOwn(syntheticExample, field.name)) {
			syntheticExample[field.name] = syntheticValueFor(field, index);
		}
	});

	return {
		scaffolding: {
			...(wbll ? { layout: wbll } : {}),
			...(Object.keys(settings).length ? { settings } : {}),
			parameters: {
				request: [...parameters.request].sort(),
				record: [...parameters.record].sort()
			},
			actions,
			...(axes.length ? { axes } : {})
		},
		schema: {
			fields,
			syntheticExample
		}
	};
}

function localizedText(map, session, element) {
	const value = localizedValue(map, session, element?.getLocalizationDefaultLanguage?.(session));
	if (typeof value === "string") return value;
	if (value && typeof value.wbll === "string") return value.wbll;
	return "";
}

function normalizePolicyEntry(policy) {
	if (typeof policy === "string") {
		const id = policy.trim();
		return id ? { key: id.toLowerCase(), value: id, rich: false } : null;
	}
	if (policy && typeof policy === "object" && !Array.isArray(policy) && typeof policy.id === "string" && policy.id.trim()) {
		const id = policy.id.trim();
		const cleaned = { id };
		if (typeof policy.category === "string" && policy.category.trim()) cleaned.category = policy.category.trim();
		if (typeof policy.summary === "string" && policy.summary.trim()) cleaned.summary = policy.summary.trim();
		if (typeof policy.uri === "string" && policy.uri.trim()) cleaned.uri = policy.uri.trim();
		return { key: id.toLowerCase(), value: cleaned, rich: true };
	}
	return null;
}

function parseGovernance(metadataText) {
	const empty = { privacy: null, security: null, availability: null, policies: [] };
	if (!metadataText || typeof metadataText !== "string") return empty;
	let parsed;
	try {
		parsed = JSON.parse(metadataText);
	} catch {
		return empty;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
	const readIndex = (key) => (typeof parsed[key] === "number" && Number.isInteger(parsed[key]) && parsed[key] >= 0 && parsed[key] <= 5)
		? parsed[key]
		: null;
	const policies = [];
	const seen = new Map();
	if (Array.isArray(parsed.policies)) {
		for (const raw of parsed.policies) {
			const entry = normalizePolicyEntry(raw);
			if (!entry) continue;
			const prev = seen.get(entry.key);
			if (!prev || (!prev.rich && entry.rich)) seen.set(entry.key, entry);
		}
		for (const entry of seen.values()) policies.push(entry.value);
	}
	const result = {
		privacy: readIndex("privacy"),
		security: readIndex("security"),
		availability: readIndex("availability"),
		policies
	};
	if (typeof parsed.purpose === "string" && parsed.purpose.trim()) result.purpose = parsed.purpose.trim();
	if (typeof parsed.domain === "string" && parsed.domain.trim()) result.domain = parsed.domain.trim();
	if (Array.isArray(parsed.tags)) {
		const tags = parsed.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim());
		if (tags.length) result.tags = [...new Set(tags)];
	}
	return result;
}

function mergeGovernance(items, own = null) {
	const result = {
		privacy: own?.privacy ?? null,
		security: own?.security ?? null,
		availability: own?.availability ?? null,
		policies: []
	};
	if (own?.purpose) result.purpose = own.purpose;
	if (own?.domain) result.domain = own.domain;
	if (own?.tags?.length) result.tags = [...own.tags];

	const policyMap = new Map();
	const addPolicies = (list) => {
		for (const raw of list || []) {
			const entry = normalizePolicyEntry(raw);
			if (!entry) continue;
			const prev = policyMap.get(entry.key);
			if (!prev || (!prev.rich && entry.rich)) policyMap.set(entry.key, entry);
		}
	};
	addPolicies(own?.policies);
	for (const item of items || []) {
		if (!item) continue;
		for (const key of ["privacy", "security", "availability"]) {
			if (typeof item[key] === "number" && (result[key] === null || item[key] > result[key])) {
				result[key] = item[key];
			}
		}
		addPolicies(item.policies);
	}
	result.policies = [...policyMap.values()].map((entry) => entry.value);
	return result;
}

function rollupSubtreeGovernance(node, session) {
	const own = isElementVisibleToAgent(node, session)
		? parseGovernance(localizedText(node.metadata, session, node))
		: null;
	const childGovs = (node.children || []).map((child) => rollupSubtreeGovernance(child, session));
	return mergeGovernance(childGovs, own);
}

function serializeAgentOptions(options, session, element) {
	if (!Array.isArray(options) || !options.length) return [];
	const result = [];
	for (const option of options) {
		if (!optionIsVisible(option, session, true)) continue;
		const entry = {
			name: localizedValue(option.name, session, element?.getLocalizationDefaultLanguage?.(session)) || "",
			ref: option.ref || "",
			...(option.parameters ? { parameters: option.parameters } : {})
		};
		if (Array.isArray(option.options) && option.options.length) {
			const nested = serializeAgentOptions(option.options, session, element);
			if (nested.length) entry.options = nested;
		}
		result.push(entry);
	}
	return result;
}

function isElementVisibleToAgent(element, session) {
	return Boolean(element && (element.isVisible(session, "ai_agent") & 1));
}

function serializeAgentContent(content, session) {
	const isWbll = !NON_WBLL_CONTENT_TYPES.has(content.type);
	const wbll = isWbll ? localizedText(content.layout, session, content) : "";
	const analysis = analyzeWBLLScaffolding(wbll, content.params || "");
	const options = serializeAgentOptions(content.options, session, content);
	if (options.length) analysis.scaffolding.options = options;
	const metadata = localizedText(content.metadata, session, content);

	return {
		uuid: content.uuid,
		type: "Content",
		subtype: content.type,
		name: localizedText(content.name, session, content),
		slug: localizedText(content.slug, session, content),
		path: content.pathname(session),
		...(content.section ? { section: content.section } : {}),
		...(content.sequence ? { sequence: content.sequence } : {}),
		...(content.cssClass ? { cssClass: content.cssClass } : {}),
		...(content.type === "API" && content.contentType ? { contentType: content.contentType } : {}),
		metadata,
		governance: parseGovernance(metadata),
		scaffolding: analysis.scaffolding,
		schema: analysis.schema
	};
}

function summarizeChild(child, session) {
	return {
		uuid: child.uuid,
		type: child instanceof STWContent ? "Content" : child.type,
		...(child instanceof STWContent ? { subtype: child.type } : {}),
		name: localizedText(child.name, session, child),
		slug: localizedText(child.slug, session, child),
		path: child.pathname(session),
		metadata: localizedText(child.metadata, session, child),
		governance: rollupSubtreeGovernance(child, session)
	};
}

function collectVisibleNavigationChildren(node, session) {
	const result = [];
	for (const child of node.children || []) {
		if (isElementVisibleToAgent(child, session)) {
			result.push(summarizeChild(child, session));
		} else {
			// If an intermediate container is not explicitly visible, still surface visible descendants.
			result.push(...collectVisibleNavigationChildren(child, session));
		}
	}
	return result;
}

/**
 * Builds the `stw.agent.v1` JSON contract for a portal, area, page, or content
 * element requested by an `ai_agent` session.
 *
 * @param {object} portal Active STWPortal instance.
 * @param {object} element Target STWElement (Portal, Area, Page, or Content).
 * @param {object} session Active `ai_agent` session.
 * @returns {object|null} Structured JSON contract or null if nothing is visible.
 */
function buildAiAgentContract(portal, element, session) {
	if (!isAiAgentSession(session) || !portal || !element) return null;
	const locale = session.placeholders?.get("@@stwlanguage") || portal.langs?.[0] || "en";
	const portalInfo = {
		uuid: portal.uuid,
		name: localizedText(portal.name, session, portal),
		locale,
		langs: Array.isArray(portal.langs) ? [...portal.langs] : [locale],
		metadata: isElementVisibleToAgent(portal, session) ? localizedText(portal.metadata, session, portal) : "",
		governance: rollupSubtreeGovernance(portal, session)
	};

	if (element === portal) {
		const children = collectVisibleNavigationChildren(portal, session);
		if (!isElementVisibleToAgent(portal, session) && !children.length) return null;
		const directContents = (portal.children || [])
			.filter((child) => child instanceof STWContent && isElementVisibleToAgent(child, session))
			.map((child) => serializeAgentContent(child, session));
		return {
			contract: AGENT_CONTRACT_VERSION,
			portal: portalInfo,
			element: {
				uuid: portal.uuid,
				type: "Portal",
				name: portalInfo.name,
				path: "/",
				metadata: portalInfo.metadata,
				governance: portalInfo.governance,
				children: children.filter((child) => child.type !== "Content")
			},
			contents: directContents
		};
	}

	if (!isElementVisibleToAgent(element, session)) return null;

	if (element instanceof STWContent) {
		const serialized = serializeAgentContent(element, session);
		return {
			contract: AGENT_CONTRACT_VERSION,
			portal: portalInfo,
			element: summarizeChild(element, session),
			contents: [serialized]
		};
	}

	const contents = [];
	if (element instanceof STWPage) {
		for (const contentId of element.contents(session)) {
			const content = STWIndex.get(contentId);
			if (content instanceof STWContent && isElementVisibleToAgent(content, session)) {
				contents.push(serializeAgentContent(content, session));
			}
		}
	} else {
		for (const child of element.children || []) {
			if (child instanceof STWContent && isElementVisibleToAgent(child, session)) {
				contents.push(serializeAgentContent(child, session));
			}
		}
	}

	const navChildren = (element.children || [])
		.filter((child) => !(child instanceof STWContent) && isElementVisibleToAgent(child, session))
		.map((child) => summarizeChild(child, session));
	const ownGov = parseGovernance(localizedText(element.metadata, session, element));
	const elementGovernance = mergeGovernance([
		...contents.map((c) => c.governance),
		...navChildren.map((c) => c.governance)
	], ownGov);

	return {
		contract: AGENT_CONTRACT_VERSION,
		portal: portalInfo,
		element: {
			uuid: element.uuid,
			type: element.type,
			name: localizedText(element.name, session, element),
			slug: localizedText(element.slug, session, element),
			path: element.pathname(session),
			metadata: localizedText(element.metadata, session, element),
			governance: elementGovernance,
			children: navChildren
		},
		contents
	};
}

function serveAiAgentContract(portal, element, session) {
	const contract = buildAiAgentContract(portal, element, session);
	if (!contract) {
		return secureResponse(JSON.stringify({ error: "Not found" }), {
			status: 404,
			headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" }
		});
	}
	return secureResponse(JSON.stringify(contract), {
		status: 200,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "private, no-store",
			"X-STW-Agent-Contract": AGENT_CONTRACT_VERSION
		}
	});
}

export {
	AGENT_CONTRACT_VERSION,
	analyzeWBLLScaffolding,
	buildAiAgentContract,
	mergeGovernance,
	parseGovernance,
	serveAiAgentContract
};
