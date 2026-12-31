/**
 * @fileoverview Resolves the localized labels of the dialog heading icons.
 *
 * The labels are not JavaScript strings: they live in a Text content of the
 * STW Commons webbaselet (`DIALOG_LABELS_UUID`) whose per-language layout is a
 * JSON object `{"expand": "...", "restore": "...", "close": "..."}`, so they are
 * translated like any other WBOL text. Content rendering emits them as
 * `title`/`aria-label` and `data-stw-label-*` attributes, and the client only
 * swaps between those attributes.
 *
 * @module stwDialogLabels
 * @requires ../stwElements/stwIndex.js
 * @requires ./stwLocalization.js
 * @license AGPL-3.0-or-later
 */
import { STWIndex } from "../stwElements/stwIndex.js";
import { localizedEntry } from "./stwLocalization.js";

const DIALOG_LABELS_UUID = "cDlgLabels0stwCommon000";
const KEYS = ["expand", "restore", "close"];

/**
 * @param session The session, used to pick the language
 * @param owner An element of the portal, used for the default language
 * @returns The labels available for the session language: any of `expand`, `restore`, `close`
 */
function dialogLabels(session, owner) {
	const source = STWIndex.get(DIALOG_LABELS_UUID);
	if (!source?.layout) return {};
	const [, text] = localizedEntry(source.layout, session, owner.getLocalizationDefaultLanguage(session)) || [];
	if (typeof text !== "string") return {};
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		return {};
	}
	const labels = {};
	for (const key of KEYS) {
		const raw = parsed?.[`dialog.${key}`] ?? parsed?.[key];
		if (typeof raw === "string" && raw.trim()) labels[key] = raw.trim();
	}
	return labels;
}

function escapeAttribute(value) {
	return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export { DIALOG_LABELS_UUID, dialogLabels, escapeAttribute };
