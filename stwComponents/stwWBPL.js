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
 * @license Apache-2.0
 */
class PlaceholderMap extends Map {
	set(name, value) {
		return super.set(name.toLowerCase(), value);
	}
	get(name) {
		return super.get(name.toLowerCase());
	}
	has(name) {
		return super.has(name.toLowerCase());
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

function WBPL(text, placeholders) {
	if (!text || text.indexOf("@") === -1) return text ?? "";
	const ESCAPED_AT = "\u0001", EMPTY = "\u0002", VALUED = "\u0003";
	let result = text.replace(/\\@/gm, ESCAPED_AT);
	result = result.replace(
		/(['"])(@{1,3}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])\1\.\.\./gm,
		(_, quote, ph) => {
			const val = placeholders.get(ph.toLowerCase())?.toString() ?? "";
			if (!val) return quote + EMPTY + quote;
			return VALUED + val.split(",").map((v) => quote + v.replace(new RegExp(quote, "gm"), quote + quote) + quote).join(",");
		}
	);
	result = result.replace(
		/(@{1,3}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])\.\.\./gm,
		(_, ph) => {
			const val = placeholders.get(ph.toLowerCase())?.toString() ?? "";
			const items = val.split(",").map((v) => v.trim()).filter(Boolean);
			if (!items.length) return EMPTY;
			return VALUED + items.join(",");
		}
	);
	result = result.replace(
		/(['"])(@{1,3}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])\1/gm,
		(_, quote, ph) => {
			const val = placeholders.get(ph.toLowerCase())?.toString() ?? "";
			if (!val) return quote + EMPTY + quote;
			return VALUED + quote + val.replace(new RegExp(quote, "gm"), quote + quote) + quote;
		}
	);
	result = result.replace(
		/(@{1,3}[a-zA-Z0-9_$.]*[a-zA-Z0-9_])/gm,
		(ph) => {
			const val = placeholders.get(ph.toLowerCase())?.toString() ?? "";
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
