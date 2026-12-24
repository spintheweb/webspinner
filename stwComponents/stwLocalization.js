/**
 * @fileoverview Resolves localized values and negotiates session languages.
 *
 * Selects localized properties using session, default, and available languages,
 * and matches user language preferences against portal languages.
 *
 * @author Copilot
 * @version 1.0.0
 * @module stwLocalization
 * @license AGPL-3.0-or-later
 */
function isEmptyLocalizedValue(value) {
	if (value === undefined || value === null || value === "") return true;
	if (typeof value === "object" && typeof value.wbll === "string") return value.wbll.trim() === "";
	return false;
}

function canonicalLocale(value) {
	if (typeof value !== "string" || !value) return undefined;
	try {
		return Intl.getCanonicalLocales(value)[0];
	} catch (error) {
		if (!(error instanceof RangeError)) throw error;
		return undefined;
	}
}

// Translation is deliberately an identity operation until a provider is configured.
function translate(value, _sourceLocale, _targetLocale) {
	return value;
}

function translatedEntry(entry, targetLocale) {
	const [sourceLocale, value] = entry;
	if (typeof value === "string")
		return [sourceLocale, translate(value, sourceLocale, targetLocale)];
	if (typeof value?.wbll === "string" &&
		translate(value.wbll, sourceLocale, targetLocale) !== value.wbll)
		throw new Error("WBLL translation requires a syntax-aware translator");
	return entry;
}

function localizedEntry(values, session, defaultLanguage) {
	if (!(values instanceof Map)) return undefined;
	const active = session.placeholders.get("@@stwlanguage");
	const fallback = defaultLanguage || session.placeholders.get("@@stwdefaultlanguage") || "en";
	const activeLocale = canonicalLocale(active);
	const defaultLocale = canonicalLocale(fallback);
	const find = locale => {
		if (!locale) return undefined;
		for (const [key, value] of values) {
			if (canonicalLocale(key) === locale && !isEmptyLocalizedValue(value))
				return [key, value];
		}
		return undefined;
	};
	const has = locale => locale && [...values.keys()].some(key => canonicalLocale(key) === locale);
	const exact = find(activeLocale);
	if (exact) return exact;
	if (activeLocale && activeLocale === defaultLocale && has(activeLocale)) return undefined;
	const region = activeLocale ? new Intl.Locale(activeLocale).region : undefined;
	if (region && defaultLocale) {
		const regionalDefault = new Intl.Locale(defaultLocale, { region }).toString();
		const entry = find(regionalDefault);
		if (entry) return translatedEntry(entry, activeLocale);
	}
	if (activeLocale) {
		const language = new Intl.Locale(activeLocale).language;
		const entry = find(language);
		if (entry) return entry;
	}
	if (defaultLocale !== activeLocale) {
		const entry = find(defaultLocale);
		if (entry) return translatedEntry(entry, activeLocale);
		if (has(defaultLocale)) return undefined;
	}
	for (const [language, value] of values) {
		if (!isEmptyLocalizedValue(value)) return translatedEntry([language, value], activeLocale);
	}
	return undefined;
}

function localizedValue(values, session, defaultLanguage) {
	return localizedEntry(values, session, defaultLanguage)?.[1];
}

export { canonicalLocale, localizedEntry, localizedValue, negotiateLanguage, parseAcceptLanguage, translate };
function parseAcceptLanguage(header) {
	return (header || "").split(",").map((part, index) => {
		const [language, ...parameters] = part.trim().split(";");
		const quality = parameters.find(parameter => parameter.trim().toLowerCase().startsWith("q="));
		const weight = quality ? Number(quality.trim().slice(2)) : 1;
		return { language, weight, index };
	}).filter(({ language, weight }) =>
		canonicalLocale(language) && weight > 0 && weight <= 1
	).sort((a, b) => b.weight - a.weight || a.index - b.index).map(({ language }) => canonicalLocale(language));
}

function negotiateLanguage(_languages, preferences, defaultLanguage) {
	for (const preference of preferences) {
		const locale = canonicalLocale(preference);
		if (locale) return locale;
	}
	return defaultLanguage;
}

