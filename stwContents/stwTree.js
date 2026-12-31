/**
 * @fileoverview Defines the tree content element.
 *
 * Converts hierarchical or path-based connector records into a localized
 * tree rendered through the configured WBLL layout.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwTree
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";

class STWTree extends STWContent {
	icon = "sitemap";
	async render(_request, session, records) {
		if (!records.fields?.length || !records.rows?.length)
			return "";

		const fields = records.fields;
		const layout = this.getLayout(session, "f".repeat(fields.length));
		const initialPlaceholders = new Map(session.placeholders);
		initialPlaceholders.set("@@stworigin", this.uuid);
		for (const [key, value] of Object.entries(records.rows[0]))
			if (value === null || typeof value !== "object")
				initialPlaceholders.set(`@@${key.toLowerCase()}`, String(value ?? ""));
		const { settings } = await layout.render(fields, initialPlaceholders, session, "cell", this.uuid);
		const pathField = String(settings.get("field") || "path");
		if (!this.isHierarchicalData(records.rows) && !fields.includes(pathField))
			throw new Error("In order to construct a tree from flat data, 'field' must be set to a valid field name containing path information — the path separator must be /.");
		const treeData = this.isHierarchicalData(records.rows) ? records.rows[0] : this.buildTreeFromPaths(records.rows, pathField);
		const escapeAttribute = value => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
		const renderNode = async (node, depth = 0, key = "") => {
			const placeholders = new Map(session.placeholders);
			placeholders.set("@@stworigin", this.uuid);
			for (const [key, value] of Object.entries(node))
				if (value === null || typeof value !== "object")
					placeholders.set(`@@${key.toLowerCase()}`, String(value ?? ""));
			const hasChildren = node.children?.length > 0;
			// Branches below the root start collapsed; the client restores previously opened ones
			const toggle = depth ? `<span style="display:inline-block;width:${0.75 * depth}rem"></span>${hasChildren ? `<i class="fa-light fa-angle-right"></i> ` : ""}` : "";
			const html = (await layout.render(fields, placeholders, session, "cell", this.uuid)).HTML;
			let children = "";
			if (hasChildren) {
				const siblings = new Set();
				for (const [index, child] of node.children.entries()) {
					let segment = String(child.uuid ?? child.id ?? child.path ?? child.name ?? index);
					if (siblings.has(segment)) segment += `#${index}`;
					siblings.add(segment);
					children += await renderNode(child, depth + 1, `${key}/${segment}`);
				}
				children = `<ul${depth ? ' style="display:none"' : ""}>${children}</ul>`;
			}
			return `<li data-stw-key="${escapeAttribute(key)}"><div>${toggle} ${html}</div>${children}</li>`;
		};
		let body = "";
		if (treeData)
			body = `<ul>${await renderNode(treeData)}</ul>
<script name="STWTree" onload="fnSTWTree(this)">
 function fnSTWTree(script) {
	const article = script.closest("article");
	if (!article) return;
	const storageKey = "stwTree:" + article.id;
	const toggleOf = li => li.firstElementChild?.querySelector(":scope > i.fa-angle-down, :scope > i.fa-angle-right");
	const expand = (li, open) => {
		const list = li.querySelector(":scope > ul");
		const toggle = toggleOf(li);
		if (!list || !toggle) return;
		list.style.display = open ? "block" : "none";
		toggle.classList.toggle("fa-angle-down", open);
		toggle.classList.toggle("fa-angle-right", !open);
	};
	const scroller = (() => {
		for (let node = script.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement)
			if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
		return null;
	})();
	const save = () => {
		if (!article.isConnected) return;
		const state = {
			open: [...article.querySelectorAll("li[data-stw-key]")].filter(li => toggleOf(li)?.classList.contains("fa-angle-down")).map(li => li.dataset.stwKey),
			selected: article.querySelector("div.stwSelected")?.parentElement?.dataset.stwKey ?? null,
			scroll: scroller?.scrollTop ?? 0
		};
		try { sessionStorage.setItem(storageKey, JSON.stringify(state)); } catch { }
	};
	let state = null;
	try { state = JSON.parse(sessionStorage.getItem(storageKey)); } catch { }
	if (state) {
		const open = new Set(state.open);
		for (const li of article.querySelectorAll("li[data-stw-key]")) {
			if (open.has(li.dataset.stwKey)) expand(li, true);
			if (state.selected !== null && li.dataset.stwKey === state.selected) li.firstElementChild?.classList.add("stwSelected");
		}
		if (scroller) scroller.scrollTop = state.scroll || 0;
	}
	scroller?.addEventListener("scroll", () => {
		clearTimeout(scroller._stwTreeSave);
		scroller._stwTreeSave = setTimeout(save, 100);
	}, { passive: true });
	article.addEventListener("click", event => {
		const li = event.target.closest("li");
		if (!li) return;
		event.stopImmediatePropagation();
		event.currentTarget.querySelector("div.stwSelected")?.classList.remove("stwSelected");
		li.firstElementChild?.classList.add("stwSelected");
		const toggle = toggleOf(li);
		if (toggle && event.target === toggle) {
			event.preventDefault();
			expand(li, toggle.classList.contains("fa-angle-right"));
		}
		save();
	});
 }
<\/script>`;
		return body;
	}

	isHierarchicalData(rows) {
		return rows.length > 0 && "children" in rows[0] && Array.isArray(rows[0].children);
	}

	/**
	 * Build a tree structure from flat data with path indicators /
	 * @param rows - Array of records with path information
	 * @param pathField - Field name containing the path (e.g., "path")
	 */
	buildTreeFromPaths(rows, pathField) {
		const root = { children: [] };
		const nodeMap = new Map();
		const sortedRows = [...rows].sort((a, b) => {
			const pathA = a[pathField] || "";
			const pathB = b[pathField] || "";
			return pathA.localeCompare(pathB);
		});
		for (const row of sortedRows) {
			const path = row[pathField];
			if (!path) continue;
			const parts = path.split("/").filter((part) => part.trim() !== "");
			let currentNode = root;
			let currentPath = "";
			for (let i = 0; i < parts.length; i++) {
				const part = parts[i];
				currentPath += (currentPath ? "/" : "") + part;
				let existingNode = nodeMap.get(currentPath);
				if (!existingNode) {
					existingNode = {
						name: part,
						// Set the node name to the current path part
						path: currentPath,
						children: []
					};
					if (i === parts.length - 1) {
						Object.assign(existingNode, row);
						existingNode.name = part;
						existingNode.path = currentPath;
					}
					nodeMap.set(currentPath, existingNode);
					currentNode.children.push(existingNode);
				}
				currentNode = existingNode;
			}
		}
		return root.children.length === 1 ? root.children[0] : root;
	}
}

registerElement("Tree", STWTree);

export {
	STWTree
};
