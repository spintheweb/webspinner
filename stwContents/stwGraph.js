/**
 * @fileoverview Defines the SVG graph content element.
 *
 * Renders directed or undirected graphs (such as Markov processes, state
 * machines, and networks) from connector records using native SVG circles,
 * straight/curved edges, self-loops, arrowheads, and per-record WBLL modal
 * dialogs. When `mode="edit"` is set (defaulting to `view`) alongside
 * `b(';stwupdate')` or `b(';stwinsert')` (and not disabled), nodes can be
 * dragged to save new coordinates and new nodes/edges can be inserted through
 * the record's WBLL form.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwGraph
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";
import { parseSettingBoolean } from "../stwComponents/stwWBLL.js";

const COORD_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))$/;
const VALID_EDGE_STYLES = new Set(["auto", "curved", "straight"]);
const NODE_RADIUS = 28;

function parseCoords(text) {
	if (typeof text !== "string") return null;
	const match = COORD_RE.exec(text.trim());
	if (!match) return null;
	const x = Number(match[1]);
	const y = Number(match[2]);
	return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function parseEdgeConnection(text) {
	const raw = String(text ?? "").trim();
	if (!raw) return null;
	if (raw.includes("<->")) {
		const [from, to] = raw.split("<->").map((s) => s.trim());
		return from && to ? { from, to, directed: true, bidirectional: true } : null;
	}
	if (raw.includes("->")) {
		const [from, to] = raw.split("->").map((s) => s.trim());
		return from && to ? { from, to, directed: true, bidirectional: false } : null;
	}
	if (raw.includes("--")) {
		const [from, to] = raw.split("--").map((s) => s.trim());
		return from && to ? { from, to, directed: false, bidirectional: false } : null;
	}
	if (raw.includes(",")) {
		const parts = raw.split(",").map((s) => s.trim());
		if (parts.length === 2 && parts[0] && parts[1]) {
			return { from: parts[0], to: parts[1], directed: true, bidirectional: false };
		}
	}
	return null;
}

function parseGraphDescriptor(rawValue, rowIndex, fieldName) {
	const errorAt = (reason) => new Error(`Invalid graph descriptor in record ${rowIndex + 1}, field ${fieldName}: ${reason}`);
	if (rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)) {
		const kind = String(rawValue.type ?? "").trim().toLowerCase();
		if (kind === "node") {
			const label = String(rawValue.label ?? rawValue.name ?? rawValue.id ?? "").trim();
			const id = String(rawValue.id ?? label).trim();
			if (!id) throw errorAt("node requires an id or label");
			let pos = null;
			if (rawValue.x !== undefined && rawValue.y !== undefined) {
				const x = Number(rawValue.x);
				const y = Number(rawValue.y);
				if (!Number.isFinite(x) || !Number.isFinite(y)) throw errorAt("invalid node coordinates");
				pos = { x, y };
			} else if (typeof rawValue.position === "string" && rawValue.position.trim()) {
				pos = parseCoords(rawValue.position);
				if (!pos) throw errorAt("invalid node position");
			}
			return {
				kind: "node",
				format: "json",
				id,
				label: label || id,
				x: pos ? pos.x : null,
				y: pos ? pos.y : null,
				color: typeof rawValue.color === "string" ? rawValue.color.trim() : "",
				raw: rawValue
			};
		}
		if (kind === "edge") {
			const from = String(rawValue.from ?? rawValue.source ?? "").trim();
			const to = String(rawValue.to ?? rawValue.target ?? "").trim();
			if (!from || !to) throw errorAt("edge requires from and to node ids");
			const weight = rawValue.weight !== undefined && rawValue.weight !== "" ? Number(rawValue.weight) : null;
			return {
				kind: "edge",
				format: "json",
				from,
				to,
				label: String(rawValue.label ?? rawValue.name ?? "").trim(),
				directed: rawValue.directed !== false,
				bidirectional: Boolean(rawValue.bidirectional),
				color: typeof rawValue.color === "string" ? rawValue.color.trim() : "",
				weight: Number.isFinite(weight) ? weight : null,
				raw: rawValue
			};
		}
		throw errorAt(`unsupported type "${kind}"`);
	}

	if (typeof rawValue !== "string" || !rawValue.trim()) {
		throw errorAt("expected a node or edge descriptor");
	}
	const parts = rawValue.split(";").map((part) => part.trim());
	const kind = parts[0].toLowerCase();

	if (kind === "node") {
		if (parts.length < 2 || (!parts[1] && !parts[2])) {
			throw errorAt("node requires at least an id or label");
		}
		const secondAsCoords = parseCoords(parts[1]);
		if (secondAsCoords) {
			// Shorthand: node; x,y; label[; color]
			const label = parts[2] || "";
			if (!label) throw errorAt("node requires a name/label");
			return {
				kind: "node",
				format: "shorthand",
				id: label,
				label,
				x: secondAsCoords.x,
				y: secondAsCoords.y,
				color: parts[3] || ""
			};
		}
		// Full form: node; id[; x,y][; label][; color]
		const id = parts[1];
		if (!id) throw errorAt("node requires an id");
		let pos = null;
		let label = id;
		let color = "";
		if (parts.length >= 3) {
			const thirdCoords = parseCoords(parts[2]);
			if (thirdCoords) {
				pos = thirdCoords;
				label = parts[3] || id;
				color = parts[4] || "";
			} else if (parts[2] === "") {
				label = parts[3] || id;
				color = parts[4] || "";
			} else {
				label = parts[2];
				color = parts[3] || "";
			}
		}
		return {
			kind: "node",
			format: "full",
			id,
			label,
			x: pos ? pos.x : null,
			y: pos ? pos.y : null,
			color
		};
	}

	if (kind === "edge") {
		const conn = parseEdgeConnection(parts[1]);
		if (!conn) throw errorAt("edge requires 'from->to', 'from<->to', 'from--to', or 'from,to'");
		const weight = parts[4] !== undefined && parts[4] !== "" ? Number(parts[4]) : null;
		return {
			kind: "edge",
			format: "string",
			...conn,
			label: parts[2] ?? "",
			color: parts[3] ?? "",
			weight: Number.isFinite(weight) ? weight : null
		};
	}

	throw errorAt(`unsupported type "${kind}"`);
}

function assignAutoPositions(nodes, radius) {
	const missing = nodes.filter((node) => node.x === null || node.y === null);
	if (!missing.length) return;
	const count = missing.length;
	const ringRadius = count === 1 ? 0 : Math.max(radius * 3.2, (count * radius * 3.4) / (2 * Math.PI));
	const cx = ringRadius + radius * 3;
	const cy = ringRadius + radius * 3;
	missing.forEach((node, index) => {
		const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
		node.x = Math.round(cx + ringRadius * Math.cos(angle));
		node.y = Math.round(cy + ringRadius * Math.sin(angle));
	});
}

class STWGraph extends STWContent {
	icon = "diagram-project";

	async render(_request, session, records, placeholders = session.placeholders) {
		const layout = this.getLayout(session);
		const probePlaceholders = new Map(placeholders);
		probePlaceholders.set("@@stworigin", this.uuid);
		if (records.rows?.length) {
			for (const name of records.fields || []) {
				const value = records.rows[0][name];
				probePlaceholders.set(`@@${name.toLowerCase()}`, value === 0 ? "0" : String(value ?? ""));
			}
		}
		const probe = await layout.render(records.fields || [], probePlaceholders, session, "", this.uuid);
		const settings = probe.settings;

		const rawMode = String(settings.get("mode") ?? "view").trim().toLowerCase();
		if (!["view", "edit"].includes(rawMode)) {
			throw new Error(`Unsupported Graph mode: ${rawMode}`);
		}
		const disabled = (settings.has("disabled") && parseSettingBoolean(settings.get("disabled")))
			|| (settings.has("enabled") && !parseSettingBoolean(settings.get("enabled")));
		const allowEdit = !disabled && rawMode === "edit";

		const edgeStyle = String(settings.get("edges") ?? "auto").trim().toLowerCase();
		if (!VALID_EDGE_STYLES.has(edgeStyle)) {
			throw new Error(`Unsupported Graph edges style: ${edgeStyle}`);
		}
		const radius = NODE_RADIUS;

		const fieldSetting = settings.get("field");
		if (typeof fieldSetting === "string" && fieldSetting.trim().toLowerCase().startsWith("stw")) {
			throw new Error(`Graph descriptor field cannot use the reserved stw prefix: ${fieldSetting.trim()}`);
		}
		const keySetting = settings.get("key");
		const descriptorFieldName = (records.fields || []).find(
			(name) => typeof fieldSetting === "string" && name.toLowerCase() === fieldSetting.toLowerCase()
		);
		if (records.rows?.length) {
			if (typeof fieldSetting !== "string" || !fieldSetting) {
				throw new Error("Graph requires a node/edge descriptor field in the field setting");
			}
			if (!descriptorFieldName) {
				throw new Error(`Graph descriptor field not found: ${fieldSetting}`);
			}
		}

		const nodes = [];
		const edges = [];
		const nodeIds = new Set();
		let canUpdate = false;
		let canDelete = false;
		let canInsert = false;

		const wrapActionHtml = (html) => {
			if (html && html.includes("data-stw-action-token") && !/<form\b/i.test(html)) {
				return `<form id="stwFA${this.uuid}"><input type="hidden" name="stwOrigin" value="${this.uuid}">${html}</form>`;
			}
			return html;
		};

		for (const [index, row] of (records.rows || []).entries()) {
			const parsed = parseGraphDescriptor(row[descriptorFieldName], index, descriptorFieldName);
			const rowPlaceholders = new Map(placeholders);
			rowPlaceholders.set("@@stworigin", this.uuid);
			for (const name of records.fields) {
				const value = row[name];
				rowPlaceholders.set(`@@${name.toLowerCase()}`, value === 0 ? "0" : String(value ?? ""));
			}
			let { HTML } = await layout.render(records.fields, rowPlaceholders, session, "", this.uuid);
			HTML = wrapActionHtml(HTML);
			if (allowEdit && HTML.includes('value="stwupdate"') && HTML.includes("data-stw-action-token")) canUpdate = true;
			if (allowEdit && HTML.includes('value="stwdelete"') && HTML.includes("data-stw-action-token")) canDelete = true;
			if (allowEdit && HTML.includes('value="stwinsert"') && HTML.includes("data-stw-action-token")) canInsert = true;

			if (parsed.kind === "node") {
				if (nodeIds.has(parsed.id)) {
					throw new Error(`Duplicate Graph node id "${parsed.id}" in record ${index + 1}`);
				}
				nodeIds.add(parsed.id);
				nodes.push({ ...parsed, HTML });
			} else {
				edges.push({ ...parsed, index: edges.length, HTML });
			}
		}

		for (const edge of edges) {
			if (!nodeIds.has(edge.from)) {
				throw new Error(`Graph edge references unknown source node: ${edge.from}`);
			}
			if (!nodeIds.has(edge.to)) {
				throw new Error(`Graph edge references unknown target node: ${edge.to}`);
			}
		}

		assignAutoPositions(nodes, radius);

		let insertHTML = "";
		if (allowEdit && probe.HTML.includes('value="stwinsert"') && probe.HTML.includes("data-stw-action-token")) {
			canInsert = true;
		}
		if (canInsert) {
			const blankPlaceholders = new Map(placeholders);
			blankPlaceholders.set("@@stworigin", this.uuid);
			for (const name of records.fields || []) {
				blankPlaceholders.set(`@@${name.toLowerCase()}`, "");
			}
			const renderedInsert = await layout.render(records.fields || [], blankPlaceholders, session, "", this.uuid);
			insertHTML = wrapActionHtml(renderedInsert.HTML);
		}

		const payload = {
			uuid: this.uuid,
			mode: (canInsert || canUpdate || canDelete) ? "edit" : "view",
			field: descriptorFieldName || (typeof fieldSetting === "string" ? fieldSetting : ""),
			key: typeof keySetting === "string" ? keySetting : "",
			edgesStyle: edgeStyle,
			radius,
			editable: {
				update: canUpdate,
				insert: canInsert,
				delete: canDelete
			},
			insertHTML,
			nodes,
			edges
		};
		const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");

		return `<div id="Graph${this.uuid}" class="stwGraph" data-stw-graph="${encoded}">
<div class="stwGraphToolbar"></div>
<svg class="stwGraphCanvas" role="img" aria-label="Graph"></svg>
<dialog class="stwGraphDialog"><header class="stwGraphDialogHeader"><strong class="stwGraphDialogTitle"></strong><button type="button" class="stwGraphDialogClose" aria-label="Close">&times;</button></header><div class="stwGraphDialogBody"></div></dialog>
<script name="STWGraph" onload="fnSTWGraph(this)">
function fnSTWGraph(script) {
	const NS = "http://www.w3.org/2000/svg";
	const root = script.parentElement;
	const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(root.dataset.stwGraph), c => c.charCodeAt(0))));
	const svg = root.querySelector("svg.stwGraphCanvas");
	const toolbar = root.querySelector(".stwGraphToolbar");
	const dialog = root.querySelector("dialog.stwGraphDialog");
	const dialogTitle = dialog.querySelector(".stwGraphDialogTitle");
	const dialogBody = dialog.querySelector(".stwGraphDialogBody");
	const dialogClose = dialog.querySelector(".stwGraphDialogClose");
	const r = data.radius || 28;
	const markerId = "stwGraphArrow-" + data.uuid;
	let connectMode = false;
	let connectFrom = null;

	const svgEl = (tag, attrs = {}, text) => {
		const el = document.createElementNS(NS, tag);
		for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== "") el.setAttribute(k, String(v));
		if (text !== undefined) el.textContent = text;
		return el;
	};

	const extractSingleEmbed = (html) => {
		const trimmed = String(html || "").trim();
		const match = /^<article\\b([^>]*)>\\s*<\\/article>$/i.exec(trimmed);
		if (!match) return null;
		const hrefMatch = /\\bhref="([^"]+)"/i.exec(match[1]);
		if (!hrefMatch) return null;
		return hrefMatch[1].replaceAll("&amp;", "&").replaceAll("&quot;", '"');
	};

	const extractSingleLink = (html) => {
		const trimmed = String(html || "").trim();
		const match = /^<a\\b([^>]*)>([\\s\\S]*?)<\\/a>$/i.exec(trimmed);
		if (!match) return null;
		const attrs = match[1];
		const hrefMatch = /\\bhref="([^"]+)"/i.exec(attrs);
		if (!hrefMatch) return null;
		const targetMatch = /\\btarget="([^"]+)"/i.exec(attrs);
		return {
			href: hrefMatch[1].replaceAll("&amp;", "&").replaceAll("&quot;", '"'),
			target: targetMatch ? targetMatch[1] : "",
			text: match[2]
		};
	};

	const openDialog = async (title, html, prefillDescriptor) => {
		if (!html) return;
		if (!prefillDescriptor) {
			const embedHref = extractSingleEmbed(html);
			if (embedHref && typeof stwWS !== "undefined" && stwWS && stwWS.readyState === 1) {
				stwWS.send(JSON.stringify({
					method: "PATCH",
					resource: embedHref,
					options: { placeholder: "", section: "modal" },
					search: window.location.search
				}));
				return;
			}
			const link = extractSingleLink(html);
			if (link) {
				if (link.target === "_blank") {
					window.open(link.href, "_blank", "noopener");
				} else {
					const anchor = document.createElement("a");
					anchor.href = link.href;
					anchor.hidden = true;
					root.append(anchor);
					anchor.click();
					anchor.remove();
				}
				return;
			}
		}
		dialogTitle.textContent = title || "Details";
		dialogBody.innerHTML = html;
		if (prefillDescriptor && data.field) {
			const input = dialogBody.querySelector(\`[name="\${CSS.escape(data.field)}"]\`);
			if (input) input.value = prefillDescriptor;
		}
		dialog.showModal();
		if (typeof _stwSetupContent === "function") {
			try { await _stwSetupContent(dialogBody); } catch (err) { console.error("Failed to initialize graph dialog:", err); }
		}
	};

	dialogClose.addEventListener("click", () => dialog.close());
	dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });

	const formatUpdatedNode = (node) => {
		const x = Math.round(node.x);
		const y = Math.round(node.y);
		if (node.format === "json") {
			return JSON.stringify({ ...(node.raw || {}), type: "node", id: node.id, label: node.label, x, y });
		}
		if (node.format === "shorthand") {
			return \`node; \${x},\${y}; \${node.label}\${node.color ? "; " + node.color : ""}\`;
		}
		return \`node; \${node.id}; \${x},\${y}; \${node.label}\${node.color ? "; " + node.color : ""}\`;
	};

	const persistNodePosition = (node) => {
		if (!data.editable?.update || !node.HTML) return;
		const holder = document.createElement("div");
		holder.hidden = true;
		holder.innerHTML = node.HTML;
		const form = holder.querySelector("form");
		const updateBtn = holder.querySelector('button[value="stwupdate"][data-stw-action-token]');
		if (!form || !updateBtn) return;
		if (data.field) {
			let fieldInput = form.querySelector(\`[name="\${CSS.escape(data.field)}"]\`);
			if (!fieldInput) {
				fieldInput = document.createElement("input");
				fieldInput.type = "hidden";
				fieldInput.name = data.field;
				form.append(fieldInput);
			}
			fieldInput.value = formatUpdatedNode(node);
		}
		root.append(holder);
		form.requestSubmit(updateBtn);
		setTimeout(() => holder.remove(), 0);
	};

	const nodeMap = new Map(data.nodes.map(n => [n.id, n]));

	const computeViewBox = () => {
		if (!data.nodes.length) return { minX: 0, minY: 0, width: 480, height: 320 };
		const pad = r * 3.4;
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const n of data.nodes) {
			if (n.x < minX) minX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.x > maxX) maxX = n.x;
			if (n.y > maxY) maxY = n.y;
		}
		const width = Math.max(360, (maxX - minX) + pad * 2);
		const height = Math.max(240, (maxY - minY) + pad * 2);
		return { minX: minX - pad, minY: minY - pad, width, height };
	};

	const initialView = computeViewBox();
	const view = { ...initialView };

	const applyViewBox = () => {
		svg.setAttribute("viewBox", \`\${view.minX.toFixed(2)} \${view.minY.toFixed(2)} \${view.width.toFixed(2)} \${view.height.toFixed(2)}\`);
	};

	const zoomBy = (factor, anchorX, anchorY) => {
		const minW = initialView.width * 0.2;
		const maxW = initialView.width * 5;
		const nextW = Math.max(minW, Math.min(maxW, view.width * factor));
		const ratio = nextW / view.width;
		const nextH = view.height * ratio;
		const cx = anchorX !== undefined ? anchorX : view.minX + view.width / 2;
		const cy = anchorY !== undefined ? anchorY : view.minY + view.height / 2;
		view.minX = cx - (cx - view.minX) * ratio;
		view.minY = cy - (cy - view.minY) * ratio;
		view.width = nextW;
		view.height = nextH;
		applyViewBox();
	};

	const resetView = () => {
		Object.assign(view, initialView);
		applyViewBox();
	};

	svg.style.cursor = "grab";
	svg.style.touchAction = "none";
	svg.addEventListener("wheel", event => {
		event.preventDefault();
		const rect = svg.getBoundingClientRect?.();
		let anchorX, anchorY;
		if (rect && rect.width > 0 && rect.height > 0) {
			anchorX = view.minX + ((event.clientX - rect.left) / rect.width) * view.width;
			anchorY = view.minY + ((event.clientY - rect.top) / rect.height) * view.height;
		}
		zoomBy(event.deltaY > 0 ? 1.15 : 1 / 1.15, anchorX, anchorY);
	}, { passive: false });

	svg.addEventListener("pointerdown", downEv => {
		if (downEv.button !== 0) return;
		if (downEv.target?.closest?.(".stwGraphNode, .stwGraphEdge")) return;
		const startX = downEv.clientX, startY = downEv.clientY;
		const origMinX = view.minX, origMinY = view.minY;
		const rect = svg.getBoundingClientRect?.();
		const scaleX = rect && rect.width > 0 ? view.width / rect.width : 1;
		const scaleY = rect && rect.height > 0 ? view.height / rect.height : 1;
		svg.style.cursor = "grabbing";
		const onMove = moveEv => {
			view.minX = origMinX - (moveEv.clientX - startX) * scaleX;
			view.minY = origMinY - (moveEv.clientY - startY) * scaleY;
			applyViewBox();
		};
		const onUp = () => {
			svg.style.cursor = "grab";
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	});

	const renderSvg = () => {
		svg.innerHTML = "";
		applyViewBox();
		svg.setAttribute("width", "100%");

		const defs = svgEl("defs");
		const marker = svgEl("marker", {
			id: markerId, viewBox: "0 0 10 10", refX: "9", refY: "5",
			markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse"
		});
		marker.append(svgEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "context-stroke" }));
		defs.append(marker);
		svg.append(defs);

		const edgeLayer = svgEl("g", { class: "stwGraphEdges" });
		const nodeLayer = svgEl("g", { class: "stwGraphNodes" });
		svg.append(edgeLayer, nodeLayer);

		// Compute centroid so self-loops orient outward.
		const cxAll = data.nodes.length ? data.nodes.reduce((s, n) => s + n.x, 0) / data.nodes.length : 0;
		const cyAll = data.nodes.length ? data.nodes.reduce((s, n) => s + n.y, 0) / data.nodes.length : 0;

		// Group edges by unordered endpoint pair to detect opposing/parallel edges.
		const pairGroups = new Map();
		for (const e of data.edges) {
			const key = e.from === e.to ? \`self:\${e.from}\` : [e.from, e.to].sort().join("\\u0000");
			if (!pairGroups.has(key)) pairGroups.set(key, []);
			pairGroups.get(key).push(e);
		}

		for (const edge of data.edges) {
			const src = nodeMap.get(edge.from);
			const dst = nodeMap.get(edge.to);
			if (!src || !dst) continue;
			const strokeColor = edge.color || "currentColor";
			const strokeWidth = edge.weight && edge.weight > 0 ? Math.max(1.25, Math.min(6, 1.5 + edge.weight * 3)) : 2;
			const g = svgEl("g", {
				class: "stwGraphEdge",
				"data-from": edge.from,
				"data-to": edge.to,
				style: edge.HTML ? "cursor:pointer;" : ""
			});
			if (edge.HTML) {
				g.setAttribute("role", "button");
				g.setAttribute("tabindex", "0");
				g.setAttribute("aria-label", edge.label || \`\${edge.from} to \${edge.to}\`);
			}

			let d = "";
			let labelX = 0;
			let labelY = 0;

			if (edge.from === edge.to) {
				const selfList = pairGroups.get(\`self:\${edge.from}\`) || [edge];
				const selfIdx = selfList.indexOf(edge);
				const baseAngle = (src.x === cxAll && src.y === cyAll) ? -Math.PI / 2 : Math.atan2(src.y - cyAll, src.x - cxAll);
				const angle = baseAngle + selfIdx * 0.7;
				const spread = 0.48;
				const sx = src.x + r * Math.cos(angle - spread);
				const sy = src.y + r * Math.sin(angle - spread);
				const ex = src.x + (r + 3) * Math.cos(angle + spread);
				const ey = src.y + (r + 3) * Math.sin(angle + spread);
				const reach = r * (2.6 + selfIdx * 0.65);
				const c1x = src.x + reach * Math.cos(angle - spread * 1.1);
				const c1y = src.y + reach * Math.sin(angle - spread * 1.1);
				const c2x = src.x + reach * Math.cos(angle + spread * 1.1);
				const c2y = src.y + reach * Math.sin(angle + spread * 1.1);
				d = \`M \${sx.toFixed(1)} \${sy.toFixed(1)} C \${c1x.toFixed(1)} \${c1y.toFixed(1)}, \${c2x.toFixed(1)} \${c2y.toFixed(1)}, \${ex.toFixed(1)} \${ey.toFixed(1)}\`;
				labelX = src.x + (reach * 0.88 + 10) * Math.cos(angle);
				labelY = src.y + (reach * 0.88 + 10) * Math.sin(angle);
			} else {
				const pairKey = [edge.from, edge.to].sort().join("\\u0000");
				const group = pairGroups.get(pairKey) || [edge];
				const dx = dst.x - src.x;
				const dy = dst.y - src.y;
				const dist = Math.hypot(dx, dy) || 1;
				const ux = dx / dist;
				const uy = dy / dist;
				const nx = -uy;
				const ny = ux;
				const hasMultiple = group.length > 1;
				const useCurve = data.edgesStyle === "curved" || (data.edgesStyle === "auto" && hasMultiple);

				if (!useCurve) {
					const sx = src.x + ux * r;
					const sy = src.y + uy * r;
					const ex = dst.x - ux * (r + (edge.directed ? 3 : 0));
					const ey = dst.y - uy * (r + (edge.directed ? 3 : 0));
					d = \`M \${sx.toFixed(1)} \${sy.toFixed(1)} L \${ex.toFixed(1)} \${ey.toFixed(1)}\`;
					labelX = (sx + ex) / 2 + nx * 12;
					labelY = (sy + ey) / 2 + ny * 12;
				} else {
					const sameDir = group.filter(e => e.from === edge.from && e.to === edge.to);
					const sameIdx = sameDir.indexOf(edge);
					const hasOpposite = group.some(e => e.from === edge.to && e.to === edge.from);
					const offset = hasOpposite
						? 34 + sameIdx * 26
						: (sameIdx - (sameDir.length - 1) / 2) * 34 + (sameDir.length === 1 ? 28 : 0);
					const mx = (src.x + dst.x) / 2 + nx * offset;
					const my = (src.y + dst.y) / 2 + ny * offset;
					const sDx = mx - src.x, sDy = my - src.y, sLen = Math.hypot(sDx, sDy) || 1;
					const eDx = dst.x - mx, eDy = dst.y - my, eLen = Math.hypot(eDx, eDy) || 1;
					const sx = src.x + (sDx / sLen) * r;
					const sy = src.y + (sDy / sLen) * r;
					const ex = dst.x - (eDx / eLen) * (r + (edge.directed ? 3 : 0));
					const ey = dst.y - (eDy / eLen) * (r + (edge.directed ? 3 : 0));
					d = \`M \${sx.toFixed(1)} \${sy.toFixed(1)} Q \${mx.toFixed(1)} \${my.toFixed(1)} \${ex.toFixed(1)} \${ey.toFixed(1)}\`;
					labelX = 0.25 * sx + 0.5 * mx + 0.25 * ex;
					labelY = 0.25 * sy + 0.5 * my + 0.25 * ey;
				}
			}

			const pathAttrs = {
				d,
				fill: "none",
				stroke: strokeColor,
				"stroke-width": strokeWidth
			};
			if (edge.directed) pathAttrs["marker-end"] = \`url(#\${markerId})\`;
			if (edge.bidirectional) pathAttrs["marker-start"] = \`url(#\${markerId})\`;
			g.append(svgEl("path", pathAttrs));
			if (edge.HTML) {
				g.append(svgEl("path", { d, fill: "none", stroke: "transparent", "stroke-width": 14 }));
			}
			if (edge.label) {
				g.append(svgEl("text", {
					x: labelX.toFixed(1),
					y: labelY.toFixed(1),
					"text-anchor": "middle",
					"dominant-baseline": "central",
					fill: strokeColor,
					"font-size": "12",
					style: "paint-order:stroke;stroke:var(--background, Canvas);stroke-width:4px;stroke-linejoin:round;user-select:none;"
				}, edge.label));
			}
			g.append(svgEl("title", {}, edge.label ? \`\${edge.from} → \${edge.to}: \${edge.label}\` : \`\${edge.from} → \${edge.to}\`));
			if (edge.HTML) {
				const openEdge = () => openDialog(edge.label || \`\${edge.from} → \${edge.to}\`, edge.HTML);
				g.addEventListener("click", openEdge);
				g.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openEdge(); } });
			}
			edgeLayer.append(g);
		}

		for (const node of data.nodes) {
			const g = svgEl("g", {
				class: "stwGraphNode",
				"data-node-id": node.id,
				transform: \`translate(\${node.x}, \${node.y})\`,
				style: (node.HTML || data.editable?.update || connectMode) ? "cursor:pointer;" : ""
			});
			if (node.HTML || connectMode) {
				g.setAttribute("role", "button");
				g.setAttribute("tabindex", "0");
				g.setAttribute("aria-label", node.label);
			}
			const stroke = connectFrom === node.id ? "AccentColor" : (node.color || "currentColor");
			g.append(svgEl("circle", {
				r,
				fill: "var(--background, Canvas)",
				stroke,
				"stroke-width": connectFrom === node.id ? 3 : 2
			}));
			g.append(svgEl("text", {
				"text-anchor": "middle",
				"dominant-baseline": "central",
				fill: node.color || "currentColor",
				"font-size": "12",
				style: "user-select:none;pointer-events:none;"
			}, node.label));
			g.append(svgEl("title", {}, node.label));

			let moved = false;
			if (data.editable?.update) {
				g.addEventListener("pointerdown", downEv => {
					if (connectMode || downEv.button !== 0) return;
					moved = false;
					const startX = downEv.clientX, startY = downEv.clientY;
					const origX = node.x, origY = node.y;
					const ctm = svg.getScreenCTM?.();
					const scaleX = ctm ? ctm.a : 1;
					const scaleY = ctm ? ctm.d : 1;
					const onMove = moveEv => {
						const dx = moveEv.clientX - startX;
						const dy = moveEv.clientY - startY;
						if (Math.hypot(dx, dy) >= 5) moved = true;
						if (!moved) return;
						node.x = Math.round(origX + dx / scaleX);
						node.y = Math.round(origY + dy / scaleY);
						renderSvg();
					};
					const onUp = () => {
						window.removeEventListener("pointermove", onMove);
						window.removeEventListener("pointerup", onUp);
						if (moved) persistNodePosition(node);
					};
					window.addEventListener("pointermove", onMove);
					window.addEventListener("pointerup", onUp);
				});
			}

			const activateNode = () => {
				if (moved) { moved = false; return; }
				if (connectMode && data.editable?.insert) {
					if (!connectFrom) {
						connectFrom = node.id;
						renderSvg();
					} else {
						const from = connectFrom;
						connectFrom = null;
						connectMode = false;
						updateToolbar();
						renderSvg();
						openDialog(\`Add edge: \${from} → \${node.id}\`, data.insertHTML, \`edge; \${from}->\${node.id}; \`);
					}
					return;
				}
				if (node.HTML) openDialog(node.label, node.HTML);
			};
			g.addEventListener("click", activateNode);
			g.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); activateNode(); } });
			nodeLayer.append(g);
		}
	};

	const updateToolbar = () => {
		toolbar.innerHTML = "";
		const mkBtn = (label, title, onClick) => {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.textContent = label;
			btn.title = title;
			btn.setAttribute("aria-label", title);
			btn.addEventListener("click", onClick);
			return btn;
		};
		toolbar.append(
			mkBtn("+", "Zoom in", () => zoomBy(1 / 1.2)),
			mkBtn("−", "Zoom out", () => zoomBy(1.2)),
			mkBtn("⟲", "Reset view", resetView)
		);
		if (data.editable?.insert) {
			const addNodeBtn = mkBtn("+ Node", "Add node", () => {
				const nx = Math.round(view.minX + view.width / 2);
				const ny = Math.round(view.minY + view.height / 2);
				openDialog("Add node", data.insertHTML, \`node; \${nx},\${ny}; \`);
			});
			const addEdgeBtn = mkBtn(connectMode ? "Cancel edge" : "+ Edge", "Connect two nodes", () => {
				connectMode = !connectMode;
				connectFrom = null;
				updateToolbar();
				renderSvg();
			});
			addEdgeBtn.setAttribute("aria-pressed", String(connectMode));
			toolbar.append(addNodeBtn, addEdgeBtn);
		}
	};

	updateToolbar();
	renderSvg();
}
<\/script>
</div>`;
	}
}

registerElement("Graph", STWGraph);

export {
	STWGraph,
	parseGraphDescriptor
};
