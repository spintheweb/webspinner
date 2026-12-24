/**
 * @fileoverview Parses WBOL XML documents into the element tree consumed by
 * STWElement constructors.
 *
 * Accepts WBOL XML text or a file path, validates supported elements, and
 * preserves WBOL attributes, localized names, text, options, and children.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwWBOL
 * @requires @xmldom/xmldom
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { DOMParser } from "@xmldom/xmldom";

const WBOL_SOURCE = Symbol("wbolSource");

function WBOL(source) {
	if (!source.trimStart().startsWith("<")) source = readFileSync(source, "utf8");

	const document = new DOMParser({
		errorHandler: {
			warning: () => {
			},
			error: (message) => {
				throw new Error(message);
			},
			fatalError: (message) => {
				throw new Error(message);
			}
		}
	}).parseFromString(source, "application/xml");
	
	const root = document.documentElement;

	if (!root) throw new Error("WBOL: document has no root element");
	
	let result;
	switch (localName(root)) {
		case "webbase":
		case "webbaselet":
			result = WBOLFragment(root,
				root.getAttribute("langs")?.trim().split(/\s+/).filter(Boolean)[0] || "en");
			Object.defineProperty(result, WBOL_SOURCE, { value: root });
			return result;
		default:
			throw new Error(`WBOL: unsupported root element ${localName(root)}`);
	}
}

function WBOLFragment(element, defaultLanguage) {
	let obj = {};
	const name = localName(element);
	if (!["webbase", "webbaselet", "area", "page", "content", "shortcut"].includes(name))
		throw new Error(`WBOL: unsupported element ${name}`);
	if (name === "webbaselet" && element.parentNode?.nodeType === 1 && element.hasAttribute("src")) {
		return { type: "LinkedWebbaselet", uuid: element.getAttribute("uuid"), src: element.getAttribute("src") };
	}
	obj.type = name.charAt(0).toUpperCase() + name.slice(1);
	for (let i = 0; i < element.attributes.length; i++) {
		const attribute = element.attributes.item(i);
		const attr = attribute.name;
		if (attr.startsWith("xml:") || attr === "xmlns") continue;
		if (attr === "langs")
			obj.langs = attribute.value.trim().split(/\s+/).filter(Boolean);
		else
			obj[attr] = attribute.value;
	}
	if (["webbase", "webbaselet"].includes(name) && !obj.langs?.length)
		obj.langs = [defaultLanguage || "en"];

	if (name === "content") {
		obj.subtype = obj.type.charAt(0).toUpperCase() + obj.type.slice(1);
		obj.type = "Content";
	}

	childElements(element).forEach((child) => {
		switch (localName(child)) {
			case "name":
				obj = Object.assign(parseName(child, name === "webbase", defaultLanguage), obj);
				break;
			case "layout":
			case "metadata":
				obj[localName(child)] = parseText(child, defaultLanguage);
				break;
			case "connectors":
				obj.connectors = {};
				childElements(child).filter((connector) => localName(connector) === "connector").forEach((connector) => {
					const id = connector.getAttribute("id");
					if (id) obj.connectors[id] = connector.getAttribute("connection-string") || innerText(connector);
				});
				break;
			case "query":
				obj.connector = child.getAttribute("connector") ?? void 0;
				obj.params = child.getAttribute("parameters") ?? void 0;
				obj.query = innerText(child);
				break;
			case "options":
				obj.options = parseOptions(child, defaultLanguage);
				break;
			case "roles":
			case "visibilities":
			case "visibility":
				obj.visibility = parseVisibility(child, name === "webbase");
				break;
			case "children":
				obj.children = [];
				childElements(child).forEach(
					(grandchild) => obj.children.push(WBOLFragment(grandchild, defaultLanguage))
				);
				break;
			default:
				throw new Error(`WBOL: unsupported element ${localName(child)}`);
		}
	});

	if (obj.type === "Webbase") {
		obj.type = "Portal";
		obj.visibility ||= {};
		for (const role of Object.keys(obj.visibility)) obj.visibility[role] = role === "root";
		obj.visibility.root = true;
	} else if (obj.type === "Webbaselet")
		obj.type = "Area";
	
	return obj;
}

function parseOptions(wbol, defaultLanguage) {
	const obj = [];

	if (!wbol) return obj;
	childElements(wbol).filter((option) => localName(option) === "option").forEach((option) => {
		obj.push({
			name: parseText(option, defaultLanguage),
			ref: option.getAttribute("ref") ?? void 0,
			parameters: option.getAttribute("parameters") ?? void 0,
			visibility: parseVisibility(childElements(option).find(child => localName(child) === "visibility")),
			options: parseOptions(childElements(option).find((options) => localName(options) === "options") ?? null, defaultLanguage)
		});
	});
	return obj;
}

function parseVisibility(element, webbase = false) {
	const visibility = {};
	if (!element) return visibility;
	childElements(element).filter(role => localName(role) === "role").forEach(role => {
		const value = role.getAttribute("visibility");
		if (webbase) visibility[role.getAttribute("id")] = role.getAttribute("id") === "root";
		else if (value === "true" || value === "false") visibility[role.getAttribute("id")] = value === "true";
	});
	return visibility;
}

function innerText(wbol) {
	return wbol.textContent ?? "";
}

function parseName(wbol, omitSlug = false, defaultLanguage) {
	const obj = omitSlug ? { name: {} } : { name: {}, slug: {} };
	childElements(wbol).filter((child) => localName(child) === "text").forEach((name) => {
		const lang = name.getAttribute("xml:lang") || defaultLanguage;
		if (!omitSlug) obj.slug[lang] = name.getAttribute("slug") ?? void 0;
		obj.name[lang] = name.textContent ?? "";
	});
	return obj;
}

function parseText(wbol, defaultLanguage) {
	const obj = {};
	childElements(wbol).filter((child) => localName(child) === "text").forEach(
		(text) => obj[text.getAttribute("xml:lang") || defaultLanguage] = text.textContent ?? ""
	);
	return obj;
}

function childElements(element) {
	const children = [];
	for (let child = element.firstChild; child; child = child.nextSibling) {
		if (child.nodeType === 1) children.push(child);
	}
	return children;
}

function localName(element) {
	return element.localName || element.tagName.split(":").at(-1);
}

export {
	WBOL, WBOL_SOURCE
};
