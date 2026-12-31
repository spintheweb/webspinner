/**
 * @fileoverview Replaces WBPL placeholders in text with values from a map.
 *
 * Supports escaped, quoted, unquoted, and repeated placeholders, including
 * comma-separated value lists (`...`) and optional `[...]` / `{...}` clauses.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwWBPL
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
function formatStwNow(date = new Date()) {
	const pad = (n) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

class PlaceholderMap extends Map {
	set(name, value) {
		return super.set(name.toLowerCase(), value);
	}
	get(name) {
		const key = name.toLowerCase();
		if (super.has(key)) return super.get(key);
		if (key === "@@stwnow") return formatStwNow();
		return undefined;
	}
	has(name) {
		const key = name.toLowerCase();
		return key === "@@stwnow" || super.has(key);
	}
	delete(name) {
		return super.delete(name.toLowerCase());
	}
}

function cleanBrackets(input, EMPTY, VALUED) {
	let result = input;
	const bracketRe = /\[([^\[\]]*)\]/g;
	const rightOperatorRe = new RegExp(`^[\\s${EMPTY}]*(?:,|\\w+(?=[\\s${EMPTY}{\\[(]|$))[ \\t]?`);
	const leftOperatorRe = new RegExp(`([ \\t]?)(?:,|(?<=^|[\\s${EMPTY}{\\[(])\\w+)[\\s${EMPTY}]*$`);

	let match;
	while ((match = bracketRe.exec(result)) !== null) {
		const inner = match[1];
		if (!inner.includes(VALUED) && !inner.includes(EMPTY))
			continue;
		const start = match.index;
		const end = start + match[0].length;
		if (inner.includes(VALUED)) {
			result = result.slice(0, start) + inner + result.slice(end);
			bracketRe.lastIndex = 0;
			continue;
		}
		let before = result.slice(0, start);
		let after = result.slice(end);
		const rightMatch = rightOperatorRe.exec(after);
		if (rightMatch) {
			after = after.slice(rightMatch[0].length);
		} else {
			const leftMatch = leftOperatorRe.exec(before);
			if (leftMatch) {
				before = before.slice(0, before.length - leftMatch[0].length);
			}
		}
		result = before + EMPTY + after;
		bracketRe.lastIndex = 0;
	}
	return result;
}

function escapeQuotedValue(value, quote, escapeMode) {
	if (escapeMode !== "backslash") {
		return value.replace(new RegExp(quote, "gm"), quote + quote);
	}
	return value
		.replace(/\\/g, "\\\\")
		.replace(new RegExp(quote, "g"), `\\${quote}`)
		.replace(/\u0008/g, "\\b")
		.replace(/\f/g, "\\f")
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r")
		.replace(/\t/g, "\\t")
		.replace(/[\u0000-\u001f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

function WBPL(text, placeholders, options = {}) {
	if (!text || text.indexOf("@") === -1) return text ?? "";
	const escapeMode = options?.escape === "backslash" ? "backslash" : "double";
	const ESCAPED_AT = "\u0001", EMPTY = "\u0002", VALUED = "\u0003";
	let cachedNow;
	const resolvePlaceholder = (ph) => {
		const key = ph.toLowerCase();
		if (key === "@@stwnow") {
			const hasExplicit = placeholders instanceof PlaceholderMap
				? Map.prototype.has.call(placeholders, key)
				: placeholders.has(key);
			if (hasExplicit) return placeholders.get(key)?.toString() ?? "";
			if (cachedNow === undefined) cachedNow = formatStwNow();
			return cachedNow;
		}
		return placeholders.get(key)?.toString() ?? "";
	};
	let result = text.replace(/\\@/gm, ESCAPED_AT);
	result = result.replace(
		/(['"])(@{1,2}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])\1\.\.\./gm,
		(_, quote, ph) => {
			const val = resolvePlaceholder(ph);
			if (!val) return quote + EMPTY + quote;
			return VALUED + val.split(",").map((v) => quote + escapeQuotedValue(v, quote, escapeMode) + quote).join(",");
		}
	);
	result = result.replace(
		/(@{1,2}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])\.\.\./gm,
		(_, ph) => {
			const val = resolvePlaceholder(ph);
			const items = val.split(",").map((v) => v.trim()).filter(Boolean);
			if (!items.length) return EMPTY;
			return VALUED + items.join(",");
		}
	);
	result = result.replace(
		/(['"])(@{1,2}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])\1/gm,
		(_, quote, ph) => {
			const val = resolvePlaceholder(ph);
			if (!val) return quote + EMPTY + quote;
			return VALUED + quote + escapeQuotedValue(val, quote, escapeMode) + quote;
		}
	);
	result = result.replace(
		/(@{1,2}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])/gm,
		(ph) => {
			const val = resolvePlaceholder(ph);
			return val ? VALUED + val : EMPTY;
		}
	);
	result = cleanBrackets(result, EMPTY, VALUED);
	let previous;
	do {
		previous = result;
		result = result.replace(/\{([^{}]*)\}/gm, (match, inner) => {
			if (!inner.includes(VALUED) && !inner.includes(EMPTY))
				return match;
			return inner.includes(VALUED) ? inner : EMPTY;
		});
	} while (result !== previous);
	result = result.replaceAll(VALUED, "").replaceAll(EMPTY, "").replaceAll(ESCAPED_AT, "@");
	return result;
}
export {
	PlaceholderMap,
	WBPL
};
