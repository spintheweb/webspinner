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
	const changed = portal?.langs?.length > 1 && localizedReviewSnapshot(element) !== previous;
	if (changed)
		element.verified = false;
	return Boolean(changed);
}

export { invalidateLanguageReview, localizedReviewSnapshot };
