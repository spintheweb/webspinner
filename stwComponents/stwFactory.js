/**
 * @fileoverview Registry factory for WBOL element and content constructors.
 *
 * Registers element/content classes by name and resolves them during WBOL
 * parsing and portal instantiation.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwFactory
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
const STWFactory = {};
function registerElement(name, ctor) {
	STWFactory[name] = ctor;
}
export {
	STWFactory,
	registerElement
};
