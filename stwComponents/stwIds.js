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
	return type + out.padStart(22, "0");
}
export {
	newId
};
