/**
 * @fileoverview Defines the breadcrumbs content element.
 *
 * Builds a localized navigation trail from the current request path and
 * renders it through the configured content layout.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwBreadcrumbs
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";

class STWBreadcrumbs extends STWContent {
	icon = "chevrons-right";
	async render(request, session, records, placeholders = session.placeholders, _ref, settings) {
		settings ??= (await this.getLayout(session).render(records.fields, placeholders, session, "", this.uuid)).settings;
		const crumbs = [];
		const pathname = new URL(request.url).pathname;
		const resolved = session.portal.resolve?.(session, pathname);
		if (resolved?.trail) {
			let href = "";
			for (const entry of resolved.trail) {
				const slug = entry.node.pathSegment(session);
				href += `/${slug}`;
				const visible = (entry.node.isVisible(session) & 1) && (entry.target.isVisible(session) & 1);
				const isArea = entry.node.type === "Area" || entry.target.type === "Area";
				const hasMainpage = Boolean(entry.node.mainpage || entry.target.mainpage);
				if (visible && slug && (!isArea || hasMainpage))
					crumbs.push({ href, name: entry.node.localize(session, "name") });
			}
		} else {
			for (let element = session.portal.find(session, pathname); element; element = element.parent)
				if ((element.isVisible(session) & 1) && element.pathname(session) && (element.type !== "Area" || element.mainpage))
					crumbs.unshift({ href: element.pathname(session), name: element.localize(session, "name") });
		}
		const body = crumbs.map(({ href, name }, index) => index === crumbs.length - 1
			? `/<span aria-current="page">${name}</span>`
			: `/<a href="${href}">${name}</a>`).join("");
		const trail = `<span>${body}</span>`;
		if (settings.get("mode") === "none")
			return `<nav class="stwBreadcrumbsNav">${trail}</nav>`;
		return `<nav class="stwBreadcrumbsNav"><button type="button" class="fa-light fa-sidebar" aria-label="Toggle left panel" aria-controls="leftPanel" onclick="toggleSidebar(event)"></button>${trail}<button type="button" class="fa-light fa-sidebar-flip" aria-label="Toggle right panel" aria-controls="rightPanel" onclick="toggleSidebar(event)"></button></nav>`;
	}
}

registerElement("Breadcrumbs", STWBreadcrumbs);

export {
	STWBreadcrumbs
};
