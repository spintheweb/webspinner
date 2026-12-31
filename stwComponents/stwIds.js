/**
 * @fileoverview Provides identifier utilities for Spin the Web components.
 *
 * Generates identifiers from cryptographically random UUID values, using a
 * type prefix followed by 22 zero-padded base62 digits.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwIds
 * @requires crypto.randomUUID
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const ID_BODY_LENGTH = 22;
const ID_BODY_PATTERN = /^[0-9A-Za-z]{22}$/;
const ID_PATTERN = /^[xwapc][0-9A-Za-z]{22}$/;
const FALLBACK_ID_PATTERN = /^[xwapc][0-9A-Za-z]{20,}$/;

function isValidId(value, prefix) {
	if (typeof value !== "string" || value.length !== ID_BODY_LENGTH + 1) return false;
	if (prefix !== undefined) {
		return value[0] === prefix && ID_BODY_PATTERN.test(value.slice(1));
	}
	return ID_PATTERN.test(value);
}

function isResolvableId(value, index) {
	if (typeof value !== "string") return false;
	if (ID_PATTERN.test(value)) return true;
	return Boolean(index && FALLBACK_ID_PATTERN.test(value) && index.has(value));
}

function newId(type = "x") {
	if (typeof type !== "string" || !/^[a-z]$/i.test(type))
		throw new TypeError("Identifier type must be a single letter");
	const hex = crypto.randomUUID().replace(/-/g, "");
	let n = BigInt("0x" + hex);
	let out = "";
	const base = BigInt(ALPHABET.length);
	while (n > 0n) {
		const rem = Number(n % base);
		out = ALPHABET[rem] + out;
		n = n / base;
	}
	return type + out.padStart(ID_BODY_LENGTH, "0");
}
export {
	ID_BODY_LENGTH,
	ID_PATTERN,
	isResolvableId,
	isValidId,
	newId
};
