import { canonicalLocale, localizedEntry } from "./stwLocalization.js";

function localizedReviewSnapshot(element) {
	const map = (values, metadata = false) => {
		if (!(values instanceof Map)) return [];
		return [...values].map(([lang, value]) => {
			if (metadata && typeof value === "string") {
				try {
					const parsed = JSON.parse(value);
					if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
						delete parsed.modified;
						value = Object.keys(parsed).length ? JSON.stringify(parsed) : "";
					}
				} catch (error) {
					if (!(error instanceof SyntaxError)) throw error;
					// Keep malformed legacy metadata comparable; editing validates it separately.
				}
			} else if (value && typeof value === "object" && typeof value.wbll === "string") {
				value = value.wbll;
			}
			return [lang, value];
		}).filter(([, value]) => value !== undefined && (!metadata || value !== ""))
			.sort(([a], [b]) => a.localeCompare(b));
	};
	const options = (items) => (items || []).map((option) => [
		map(option.name instanceof Map ? option.name : new Map(Object.entries(option.name || {}))),
		options(option.options)
	]).filter(([name, children]) => name.length || children.length);
	return JSON.stringify([
		map(element.name), map(element.slug), map(element.metadata, true),
		map(element.layout), options(element.options)
	]);
}

function invalidateLanguageReview(element, portal, previous) {
	const portalDefault = portal?.langs?.[0] || "en";
	const defaultLanguage = canonicalLocale(element.getLocalizationDefaultLanguage?.({
		placeholders: new Map([["@@stwdefaultlanguage", portalDefault]])
	}) || portalDefault);
	if (!defaultLanguage) return false;
	const before = JSON.parse(previous);
	const after = JSON.parse(localizedReviewSnapshot(element));
	const defaultBase = new Intl.Locale(defaultLanguage).language;
	const needsReview = (oldEntries = [], newEntries = []) => {
		const oldMap = new Map(oldEntries);
		const newMap = new Map(newEntries);
		const source = (values, target) => {
			const candidates = new Map([...values].filter(([locale]) =>
				canonicalLocale(locale) && new Intl.Locale(locale).language === defaultBase));
			if (!candidates.size) {
				for (const [locale, value] of values)
					if (canonicalLocale(locale) !== canonicalLocale(target)) candidates.set(locale, value);
			}
			return localizedEntry(candidates, {
				placeholders: new Map([["@@stwlanguage", target], ["@@stwdefaultlanguage", defaultLanguage]])
			}, defaultLanguage);
		};
		for (const [locale, value] of oldMap) {
			const normalized = canonicalLocale(locale);
			if (!normalized || new Intl.Locale(normalized).language === defaultBase ||
				!newMap.has(locale) || newMap.get(locale) !== value) continue;
			if (JSON.stringify(source(oldMap, locale)) !== JSON.stringify(source(newMap, locale)))
				return true;
		}
		return false;
	};
	const checkOptions = (oldOptions = [], newOptions = []) =>
		oldOptions.some(([name, children], index) =>
			needsReview(name, newOptions[index]?.[0]) || checkOptions(children, newOptions[index]?.[1]));
	const changed = before.slice(0, 4).some((entries, index) => needsReview(entries, after[index])) ||
		checkOptions(before[4], after[4]);
	if (changed)
		element.verified = false;
	return Boolean(changed);
}

export { invalidateLanguageReview, localizedReviewSnapshot };
