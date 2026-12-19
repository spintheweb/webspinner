/**
 * @fileoverview Defines the interactive pivot table content element.
 *
 * Transforms connector recordsets into an interactive pivot builder and matrix
 * supporting multi-level row/column grouping, multiple value aggregations,
 * per-field value filtering, sorting, totals, heatmap shading, cell drill-down,
 * and CSV export.
 *
 * @author Gemini Neon
 * @version 1.0.0
 * @module stwPivot
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";

const NUMERIC_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const VALID_MODES = new Set(["interactive", "compact", "view"]);
const VALID_HEATMAPS = new Set(["none", "all", "row", "col"]);
const VALID_SORTS = new Set(["label-asc", "label-desc", "value-asc", "value-desc"]);
const VALID_AGGREGATORS = new Set([
	"sum",
	"count",
	"countUnique",
	"avg",
	"min",
	"max",
	"first",
	"last",
	"pctRow",
	"pctCol",
	"pctTotal"
]);

function normalizeAggregator(raw, fallback) {
	if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
	const value = String(raw).trim();
	const lower = value.toLowerCase();
	const aliases = {
		sum: "sum",
		count: "count",
		countunique: "countUnique",
		distinct: "countUnique",
		avg: "avg",
		average: "avg",
		mean: "avg",
		min: "min",
		max: "max",
		first: "first",
		last: "last",
		pctrow: "pctRow",
		"%row": "pctRow",
		pctcol: "pctCol",
		"%col": "pctCol",
		pcttotal: "pctTotal",
		"%total": "pctTotal"
	};
	const resolved = aliases[lower] || (VALID_AGGREGATORS.has(value) ? value : null);
	if (!resolved) throw new Error(`Unsupported pivot aggregator: ${value}`);
	return resolved;
}

function parseFieldList(raw, fieldLookup) {
	if (raw === undefined || raw === null || String(raw).trim() === "") return [];
	const seen = new Set();
	const result = [];
	for (const part of String(raw).split(",")) {
		const name = part.trim();
		if (!name) continue;
		const canonical = fieldLookup.get(name.toLowerCase());
		if (!canonical) throw new Error(`Pivot field not found: ${name}`);
		if (!seen.has(canonical)) {
			seen.add(canonical);
			result.push(canonical);
		}
	}
	return result;
}

function parseValuesList(raw, fieldLookup, fieldTypes, defaultAggregator) {
	if (raw === undefined || raw === null || String(raw).trim() === "") return [];
	const result = [];
	for (const part of String(raw).split(",")) {
		const entry = part.trim();
		if (!entry) continue;
		const colon = entry.lastIndexOf(":");
		const fieldPart = colon > 0 ? entry.slice(0, colon).trim() : entry;
		const aggPart = colon > 0 ? entry.slice(colon + 1).trim() : "";
		const canonical = fieldLookup.get(fieldPart.toLowerCase());
		if (!canonical) throw new Error(`Pivot field not found: ${fieldPart}`);
		const fallbackAgg = defaultAggregator || (fieldTypes[canonical] === "number" ? "sum" : "count");
		const agg = normalizeAggregator(aggPart, fallbackAgg);
		result.push({ field: canonical, agg });
	}
	return result;
}

function detectFieldTypes(fields, rows) {
	const types = {};
	for (const field of fields) {
		let hasValue = false;
		let allNumeric = true;
		for (const row of rows) {
			const value = row?.[field];
			if (value === null || value === undefined || value === "") continue;
			hasValue = true;
			if (typeof value === "number") {
				if (!Number.isFinite(value)) {
					allNumeric = false;
					break;
				}
			} else if (typeof value === "string") {
				const trimmed = value.trim();
				if (!trimmed) continue;
				if (!NUMERIC_PATTERN.test(trimmed) || !Number.isFinite(Number(trimmed))) {
					allNumeric = false;
					break;
				}
			} else {
				allNumeric = false;
				break;
			}
		}
		types[field] = hasValue && allNumeric ? "number" : "string";
	}
	return types;
}

function normalizeCellValue(value) {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
	if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
	return JSON.stringify(value);
}

class STWPivot extends STWContent {
	icon = "table-cells";

	async render(_request, session, records, placeholders = session.placeholders) {
		const fields = Array.isArray(records?.fields) ? records.fields : [];
		const rows = Array.isArray(records?.rows) ? records.rows : [];
		const layout = this.getLayout(session);
		const layoutPlaceholders = new Map(placeholders);
		layoutPlaceholders.set("@@stworigin", this.uuid);
		const { settings } = await layout.render(fields, layoutPlaceholders, session, "cell", this.uuid);

		const mode = String(settings.get("mode") ?? "interactive").trim().toLowerCase();
		if (!VALID_MODES.has(mode)) throw new Error(`Unsupported pivot mode: ${mode}`);

		const heatmap = String(settings.get("heatmap") ?? "none").trim().toLowerCase();
		if (!VALID_HEATMAPS.has(heatmap)) throw new Error(`Unsupported pivot heatmap mode: ${heatmap}`);

		const sortRows = String(settings.get("sortrows") ?? settings.get("sortRows") ?? "label-asc").trim().toLowerCase();
		if (!VALID_SORTS.has(sortRows)) throw new Error(`Unsupported pivot row sort: ${sortRows}`);

		const sortCols = String(settings.get("sortcols") ?? settings.get("sortCols") ?? "label-asc").trim().toLowerCase();
		if (!VALID_SORTS.has(sortCols)) throw new Error(`Unsupported pivot column sort: ${sortCols}`);

		const rawTotals = settings.get("totals");
		const totals = rawTotals === undefined ? true : String(rawTotals).trim().toLowerCase() !== "false";

		const rawDefaultAgg = settings.get("aggregator") ?? settings.get("agg");
		const defaultAggregator = rawDefaultAgg !== undefined && String(rawDefaultAgg).trim() !== ""
			? normalizeAggregator(rawDefaultAgg, "sum")
			: null;

		if (!fields.length || !rows.length) return "";

		const fieldLookup = new Map(fields.map(field => [field.toLowerCase(), field]));
		const fieldTypes = detectFieldTypes(fields, rows);
		const rawRows = settings.get("rows");
		const initialRows = parseFieldList(typeof rawRows === "string" ? rawRows : "", fieldLookup);
		const initialCols = parseFieldList(settings.get("cols") ?? settings.get("columns"), fieldLookup);
		const initialFilters = parseFieldList(settings.get("filters"), fieldLookup);
		const initialValues = parseValuesList(
			settings.get("values") ?? settings.get("vals"),
			fieldLookup,
			fieldTypes,
			defaultAggregator
		);

		const locale = session.placeholders.get("@@stwlanguage") || "en";
		const compactRows = rows.map(row => fields.map(field => normalizeCellValue(row?.[field])));
		const payload = {
			id: this.uuid,
			locale,
			fields,
			fieldTypes,
			rows: compactRows,
			config: {
				mode,
				rows: initialRows,
				cols: initialCols,
				values: initialValues,
				filters: initialFilters,
				totals,
				heatmap,
				sortRows,
				sortCols,
				defaultAggregator: defaultAggregator || "sum"
			}
		};

		const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
		return `<div class="stwPivotHost" data-stw-pivot="${encoded}">
<script name="STWPivot" onload="fnSTWPivot(this)">
function fnSTWPivot(script) {
	const host = script.parentElement;
	if (!host || !host.dataset.stwPivot) return;
	const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(host.dataset.stwPivot), ch => ch.charCodeAt(0))));
	const fieldIndex = new Map(data.fields.map((field, index) => [field, index]));
	const locale = data.locale || "en";
	const stateKey = "stwPivot:" + data.id;
	const isViewOnly = data.config.mode === "view";

	const AGGS = [
		{ id: "sum", label: "Sum" },
		{ id: "count", label: "Count" },
		{ id: "countUnique", label: "Distinct" },
		{ id: "avg", label: "Avg" },
		{ id: "min", label: "Min" },
		{ id: "max", label: "Max" },
		{ id: "first", label: "First" },
		{ id: "last", label: "Last" },
		{ id: "pctRow", label: "% of Row" },
		{ id: "pctCol", label: "% of Col" },
		{ id: "pctTotal", label: "% of Total" }
	];
	const AGG_LABELS = new Map(AGGS.map(item => [item.id, item.label]));
	const NUMERIC_RE = /^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$/;

	const intFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
	const numFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
	const pctFmt = new Intl.NumberFormat(locale, { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });

	function defaultState() {
		return {
			rows: [...data.config.rows],
			cols: [...data.config.cols],
			values: data.config.values.map(item => ({ field: item.field, agg: item.agg })),
			filters: [...data.config.filters],
			exclusions: {},
			totals: Boolean(data.config.totals),
			heatmap: data.config.heatmap || "none",
			sortRows: data.config.sortRows || "label-asc",
			sortCols: data.config.sortCols || "label-asc",
			collapsed: data.config.mode !== "interactive"
		};
	}

	function loadState() {
		const base = defaultState();
		if (isViewOnly) return base;
		try {
			const raw = sessionStorage.getItem(stateKey);
			if (!raw) return base;
			const saved = JSON.parse(raw);
			if (!saved || typeof saved !== "object") return base;
			const validField = field => fieldIndex.has(field);
			const dedupe = list => Array.isArray(list) ? [...new Set(list.filter(validField))] : null;
			const rows = dedupe(saved.rows);
			const cols = dedupe(saved.cols);
			const filters = dedupe(saved.filters);
			const values = Array.isArray(saved.values)
				? saved.values.filter(item => item && validField(item.field) && AGG_LABELS.has(item.agg))
					.map(item => ({ field: item.field, agg: item.agg }))
				: null;
			const exclusions = {};
			if (saved.exclusions && typeof saved.exclusions === "object") {
				for (const [field, vals] of Object.entries(saved.exclusions)) {
					if (validField(field) && Array.isArray(vals) && vals.length)
						exclusions[field] = [...new Set(vals.map(String))];
				}
			}
			return {
				rows: rows ?? base.rows,
				cols: cols ?? base.cols,
				values: values ?? base.values,
				filters: filters ?? base.filters,
				exclusions,
				totals: typeof saved.totals === "boolean" ? saved.totals : base.totals,
				heatmap: ["none", "all", "row", "col"].includes(saved.heatmap) ? saved.heatmap : base.heatmap,
				sortRows: ["label-asc", "label-desc", "value-asc", "value-desc"].includes(saved.sortRows) ? saved.sortRows : base.sortRows,
				sortCols: ["label-asc", "label-desc", "value-asc", "value-desc"].includes(saved.sortCols) ? saved.sortCols : base.sortCols,
				collapsed: typeof saved.collapsed === "boolean" ? saved.collapsed : base.collapsed
			};
		} catch {
			return base;
		}
	}

	function saveState() {
		if (isViewOnly) return;
		try {
			sessionStorage.setItem(stateKey, JSON.stringify(state));
		} catch {}
	}

	let state = loadState();
	let activePopover = null;
	let activeDrill = null;
	let dragPayload = null;
	let lastMatrix = null;

	function cellLabel(value) {
		if (value === null || value === undefined || value === "") return "(empty)";
		return String(value);
	}

	function toNumber(value) {
		if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (!trimmed || !NUMERIC_RE.test(trimmed)) return NaN;
			const parsed = Number(trimmed);
			return Number.isFinite(parsed) ? parsed : NaN;
		}
		return NaN;
	}

	function cmpNatural(a, b) {
		if (a === b) return 0;
		if (a === "(empty)") return 1;
		if (b === "(empty)") return -1;
		const na = toNumber(a);
		const nb = toNumber(b);
		if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
		return String(a).localeCompare(String(b), locale, { numeric: true, sensitivity: "base" });
	}

	function distinctValues(field) {
		const idx = fieldIndex.get(field);
		const counts = new Map();
		for (const row of data.rows) {
			const key = cellLabel(row[idx]);
			counts.set(key, (counts.get(key) || 0) + 1);
		}
		return [...counts.entries()].sort((a, b) => cmpNatural(a[0], b[0]));
	}

	function filterRowIndices() {
		const activeFilters = Object.entries(state.exclusions)
			.filter(([field, excluded]) => fieldIndex.has(field) && excluded.length > 0)
			.map(([field, excluded]) => [fieldIndex.get(field), new Set(excluded)]);
		const indices = [];
		for (let i = 0; i < data.rows.length; i++) {
			const row = data.rows[i];
			let keep = true;
			for (const [idx, excludedSet] of activeFilters) {
				if (excludedSet.has(cellLabel(row[idx]))) {
					keep = false;
					break;
				}
			}
			if (keep) indices.push(i);
		}
		return indices;
	}

	function baseMetric(indices, fieldIdx, isNumeric) {
		if (!indices || !indices.length) return null;
		if (fieldIdx < 0) return indices.length;
		if (!isNumeric) {
			let c = 0;
			for (const rowIdx of indices) {
				const v = data.rows[rowIdx][fieldIdx];
				if (v !== null && v !== undefined && v !== "") c++;
			}
			return c;
		}
		let sum = 0;
		let count = 0;
		for (const rowIdx of indices) {
			const n = toNumber(data.rows[rowIdx][fieldIdx]);
			if (!Number.isNaN(n)) {
				sum += n;
				count++;
			}
		}
		return count ? sum : null;
	}

	function computeAgg(indices, measure, rowTotalIndices, colTotalIndices, allIndices) {
		if (!indices || !indices.length) return null;
		const fieldIdx = measure.field ? fieldIndex.get(measure.field) : -1;
		const isNumeric = measure.field ? data.fieldTypes[measure.field] === "number" : true;
		const agg = measure.agg;

		if (agg === "count") {
			if (fieldIdx < 0) return indices.length;
			let count = 0;
			for (const rowIdx of indices) {
				const v = data.rows[rowIdx][fieldIdx];
				if (v !== null && v !== undefined && v !== "") count++;
			}
			return count;
		}
		if (agg === "countUnique") {
			if (fieldIdx < 0) return indices.length;
			const set = new Set();
			for (const rowIdx of indices) {
				const v = data.rows[rowIdx][fieldIdx];
				if (v !== null && v !== undefined && v !== "") set.add(String(v));
			}
			return set.size;
		}
		if (agg === "sum" || agg === "avg") {
			let sum = 0;
			let count = 0;
			for (const rowIdx of indices) {
				const n = toNumber(data.rows[rowIdx][fieldIdx]);
				if (!Number.isNaN(n)) {
					sum += n;
					count++;
				}
			}
			if (!count) return null;
			return agg === "sum" ? sum : sum / count;
		}
		if (agg === "min" || agg === "max") {
			if (isNumeric) {
				let best = null;
				for (const rowIdx of indices) {
					const n = toNumber(data.rows[rowIdx][fieldIdx]);
					if (Number.isNaN(n)) continue;
					if (best === null || (agg === "min" ? n < best : n > best)) best = n;
				}
				return best;
			}
			let best = null;
			for (const rowIdx of indices) {
				const v = data.rows[rowIdx][fieldIdx];
				if (v === null || v === undefined || v === "") continue;
				const s = String(v);
				if (best === null || (agg === "min" ? cmpNatural(s, best) < 0 : cmpNatural(s, best) > 0)) best = s;
			}
			return best;
		}
		if (agg === "first") {
			for (const rowIdx of indices) {
				const v = data.rows[rowIdx][fieldIdx];
				if (v !== null && v !== undefined && v !== "") return v;
			}
			return null;
		}
		if (agg === "last") {
			for (let i = indices.length - 1; i >= 0; i--) {
				const v = data.rows[indices[i]][fieldIdx];
				if (v !== null && v !== undefined && v !== "") return v;
			}
			return null;
		}
		if (agg === "pctRow" || agg === "pctCol" || agg === "pctTotal") {
			const numerator = baseMetric(indices, fieldIdx, isNumeric);
			if (numerator === null) return null;
			const denomIndices = agg === "pctRow" ? rowTotalIndices : agg === "pctCol" ? colTotalIndices : allIndices;
			const denominator = baseMetric(denomIndices, fieldIdx, isNumeric);
			if (!denominator) return null;
			return numerator / denominator;
		}
		return null;
	}

	function formatValue(value, agg) {
		if (value === null || value === undefined) return "";
		if (agg === "pctRow" || agg === "pctCol" || agg === "pctTotal")
			return typeof value === "number" && Number.isFinite(value) ? pctFmt.format(value) : "";
		if (agg === "count" || agg === "countUnique")
			return typeof value === "number" && Number.isFinite(value) ? intFmt.format(value) : String(value);
		if (typeof value === "number")
			return Number.isFinite(value) ? numFmt.format(value) : "";
		return String(value);
	}

	function measureTitle(measure) {
		if (!measure.field) return "Count";
		return (AGG_LABELS.get(measure.agg) || measure.agg) + "(" + measure.field + ")";
	}

	function computePivot() {
		const filtered = filterRowIndices();
		const rowFieldIndices = state.rows.map(f => fieldIndex.get(f));
		const colFieldIndices = state.cols.map(f => fieldIndex.get(f));
		const measures = state.values.length ? state.values : [{ field: "", agg: "count" }];

		const rowKeyMap = new Map();
		const colKeyMap = new Map();
		const cellBuckets = new Map();
		const rowBuckets = new Map();
		const colBuckets = new Map();

		for (const rowIdx of filtered) {
			const row = data.rows[rowIdx];
			const rTuple = rowFieldIndices.map(idx => cellLabel(row[idx]));
			const cTuple = colFieldIndices.map(idx => cellLabel(row[idx]));
			const rKey = rTuple.join("\\x1f");
			const cKey = cTuple.join("\\x1f");
			const cellKey = rKey + "\\x1e" + cKey;

			if (!rowKeyMap.has(rKey)) rowKeyMap.set(rKey, rTuple);
			if (!colKeyMap.has(cKey)) colKeyMap.set(cKey, cTuple);

			let bucket = cellBuckets.get(cellKey);
			if (!bucket) { bucket = []; cellBuckets.set(cellKey, bucket); }
			bucket.push(rowIdx);

			let rBucket = rowBuckets.get(rKey);
			if (!rBucket) { rBucket = []; rowBuckets.set(rKey, rBucket); }
			rBucket.push(rowIdx);

			let cBucket = colBuckets.get(cKey);
			if (!cBucket) { cBucket = []; colBuckets.set(cKey, cBucket); }
			cBucket.push(rowIdx);
		}

		let rowEntries = [...rowKeyMap.entries()];
		let colEntries = [...colKeyMap.entries()];
		if (!rowEntries.length && !state.rows.length) rowEntries = [["", []]];
		if (!colEntries.length && !state.cols.length) colEntries = [["", []]];

		const cmpTuples = (a, b, desc) => {
			const len = Math.max(a.length, b.length);
			for (let i = 0; i < len; i++) {
				const d = cmpNatural(a[i] ?? "", b[i] ?? "");
				if (d !== 0) return desc ? -d : d;
			}
			return 0;
		};

		const primaryMeasure = measures[0];
		const sortEntries = (entries, mode, buckets, isRow) => {
			if (mode === "label-asc" || mode === "label-desc") {
				const desc = mode === "label-desc";
				entries.sort((a, b) => cmpTuples(a[1], b[1], desc));
				return;
			}
			const desc = mode === "value-desc";
			const totalsCache = new Map();
			for (const [key] of entries) {
				const b = buckets.get(key) || [];
				const v = computeAgg(b, primaryMeasure, isRow ? b : filtered, isRow ? filtered : b, filtered);
				totalsCache.set(key, typeof v === "number" && Number.isFinite(v) ? v : null);
			}
			entries.sort((a, b) => {
				const va = totalsCache.get(a[0]);
				const vb = totalsCache.get(b[0]);
				if (va === null && vb === null) return cmpTuples(a[1], b[1], false);
				if (va === null) return 1;
				if (vb === null) return -1;
				if (va !== vb) return desc ? vb - va : va - vb;
				return cmpTuples(a[1], b[1], false);
			});
		};

		sortEntries(rowEntries, state.sortRows, rowBuckets, true);
		sortEntries(colEntries, state.sortCols, colBuckets, false);

		const matrix = rowEntries.map(([rKey]) => {
			const rBucket = rowBuckets.get(rKey) || [];
			return colEntries.map(([cKey]) => {
				const cBucket = colBuckets.get(cKey) || [];
				const bucket = cellBuckets.get(rKey + "\\x1e" + cKey) || [];
				return {
					indices: bucket,
					values: measures.map(m => computeAgg(bucket, m, rBucket, cBucket, filtered))
				};
			});
		});

		const rowTotals = rowEntries.map(([rKey]) => {
			const rBucket = rowBuckets.get(rKey) || [];
			return {
				indices: rBucket,
				values: measures.map(m => computeAgg(rBucket, m, rBucket, filtered, filtered))
			};
		});

		const colTotals = colEntries.map(([cKey]) => {
			const cBucket = colBuckets.get(cKey) || [];
			return {
				indices: cBucket,
				values: measures.map(m => computeAgg(cBucket, m, filtered, cBucket, filtered))
			};
		});

		const grandTotal = {
			indices: filtered,
			values: measures.map(m => computeAgg(filtered, m, filtered, filtered, filtered))
		};

		return { filtered, measures, rowEntries, colEntries, matrix, rowTotals, colTotals, grandTotal };
	}

	function computeHeatmapBounds(pivot) {
		if (state.heatmap === "none") return null;
		const mCount = pivot.measures.length;
		const rCount = pivot.rowEntries.length;
		const cCount = pivot.colEntries.length;

		if (state.heatmap === "all") {
			const bounds = Array.from({ length: mCount }, () => ({ min: Infinity, max: -Infinity }));
			for (let r = 0; r < rCount; r++) {
				for (let c = 0; c < cCount; c++) {
					for (let m = 0; m < mCount; m++) {
						const v = pivot.matrix[r][c].values[m];
						if (typeof v === "number" && Number.isFinite(v)) {
							if (v < bounds[m].min) bounds[m].min = v;
							if (v > bounds[m].max) bounds[m].max = v;
						}
					}
				}
			}
			return { kind: "all", bounds };
		}
		if (state.heatmap === "row") {
			const bounds = Array.from({ length: rCount }, () =>
				Array.from({ length: mCount }, () => ({ min: Infinity, max: -Infinity }))
			);
			for (let r = 0; r < rCount; r++) {
				for (let c = 0; c < cCount; c++) {
					for (let m = 0; m < mCount; m++) {
						const v = pivot.matrix[r][c].values[m];
						if (typeof v === "number" && Number.isFinite(v)) {
							if (v < bounds[r][m].min) bounds[r][m].min = v;
							if (v > bounds[r][m].max) bounds[r][m].max = v;
						}
					}
				}
			}
			return { kind: "row", bounds };
		}
		const bounds = Array.from({ length: cCount }, () =>
			Array.from({ length: mCount }, () => ({ min: Infinity, max: -Infinity }))
		);
		for (let r = 0; r < rCount; r++) {
			for (let c = 0; c < cCount; c++) {
				for (let m = 0; m < mCount; m++) {
					const v = pivot.matrix[r][c].values[m];
					if (typeof v === "number" && Number.isFinite(v)) {
						if (v < bounds[c][m].min) bounds[c][m].min = v;
						if (v > bounds[c][m].max) bounds[c][m].max = v;
					}
				}
			}
		}
		return { kind: "col", bounds };
	}

	function heatmapTint(heat, r, c, m, value) {
		if (!heat || typeof value !== "number" || !Number.isFinite(value)) return "";
		const range = heat.kind === "all" ? heat.bounds[m] : heat.kind === "row" ? heat.bounds[r][m] : heat.bounds[c][m];
		if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return "";
		const ratio = range.max === range.min ? 0.5 : (value - range.min) / (range.max - range.min);
		const pct = Math.round(6 + Math.max(0, Math.min(1, ratio)) * 42);
		return "color-mix(in srgb, var(--special) " + pct + "%, transparent)";
	}

	function el(tag, attrs, ...children) {
		const node = document.createElement(tag);
		if (attrs) {
			for (const [key, val] of Object.entries(attrs)) {
				if (val === undefined || val === null || val === false) continue;
				if (key === "class") node.className = val;
				else if (key === "text") node.textContent = val;
				else if (key === "checked" || key === "selected" || key === "hidden") {
					node[key] = Boolean(val);
					if (val) node.setAttribute(key, "");
				}
				else if (key === "style" && typeof val === "object") Object.assign(node.style, val);
				else if (key.startsWith("on") && typeof val === "function") node.addEventListener(key.slice(2), val);
				else if (val === true) node.setAttribute(key, "");
				else node.setAttribute(key, String(val));
			}
		}
		for (const child of children) {
			if (child === null || child === undefined || child === false) continue;
			node.append(typeof child === "string" ? document.createTextNode(child) : child);
		}
		return node;
	}

	function closePopover() {
		if (activePopover) {
			activePopover.remove();
			activePopover = null;
		}
	}

	function openFilterPopover(field, anchor) {
		if (activePopover && activePopover.dataset.field === field) {
			closePopover();
			return;
		}
		closePopover();

		const values = distinctValues(field);
		const excluded = new Set(state.exclusions[field] || []);
		const pop = el("div", { class: "stwPivotPopover", "data-field": field, role: "dialog", "aria-label": "Filter " + field });
		const search = el("input", { type: "search", class: "stwPivotPopoverSearch", placeholder: "Search values..." });
		const list = el("div", { class: "stwPivotPopoverList" });

		const syncFilter = () => {
			if (excluded.size === 0) delete state.exclusions[field];
			else state.exclusions[field] = [...excluded];
			activeDrill = null;
			saveState();
			renderPivotOutput();
			refreshFilterBadges();
		};

		const renderItems = (query = "") => {
			list.replaceChildren();
			const needle = query.trim().toLowerCase();
			for (const [val, count] of values) {
				if (needle && !val.toLowerCase().includes(needle)) continue;
				const checkbox = el("input", {
					type: "checkbox",
					checked: !excluded.has(val),
					onchange: () => {
						if (checkbox.checked) excluded.delete(val);
						else excluded.add(val);
						syncFilter();
					}
				});
				list.append(el("label", { class: "stwPivotPopoverItem" },
					checkbox,
					el("span", { class: "stwPivotPopoverVal", text: val }),
					el("span", { class: "stwPivotPopoverCount", text: String(count) })
				));
			}
			if (!list.childNodes.length) {
				list.append(el("div", { class: "stwPivotEmpty", text: "No matching values" }));
			}
		};

		search.addEventListener("input", () => renderItems(search.value));
		const actions = el("div", { class: "stwPivotPopoverActions" },
			el("button", { type: "button", text: "All", onclick: () => { excluded.clear(); renderItems(search.value); syncFilter(); } }),
			el("button", { type: "button", text: "None", onclick: () => { values.forEach(([v]) => excluded.add(v)); renderItems(search.value); syncFilter(); } }),
			el("button", { type: "button", text: "Invert", onclick: () => {
				for (const [v] of values) {
					if (excluded.has(v)) excluded.delete(v);
					else excluded.add(v);
				}
				renderItems(search.value);
				syncFilter();
			} }),
			el("button", { type: "button", class: "stwPivotPopoverClose", text: "Done", onclick: closePopover })
		);

		pop.append(
			el("div", { class: "stwPivotPopoverTitle", text: "Filter: " + field }),
			search,
			actions,
			list
		);
		renderItems();
		host.append(pop);
		const hostRect = host.getBoundingClientRect();
		const anchorRect = anchor.getBoundingClientRect();
		pop.style.top = Math.max(4, anchorRect.bottom - hostRect.top + 4) + "px";
		pop.style.left = Math.max(4, Math.min(anchorRect.left - hostRect.left, Math.max(4, hostRect.width - 260))) + "px";
		activePopover = pop;
		search.focus();
	}

	function addFieldToZone(zone, field, targetIndex) {
		if (!fieldIndex.has(field)) return;
		if (zone === "values") {
			const agg = data.fieldTypes[field] === "number" ? (data.config.defaultAggregator || "sum") : "count";
			const entry = { field, agg };
			if (typeof targetIndex === "number" && targetIndex >= 0 && targetIndex <= state.values.length) {
				state.values.splice(targetIndex, 0, entry);
			} else {
				state.values.push(entry);
			}
		} else if (zone === "rows" || zone === "cols" || zone === "filters") {
			// Remove from rows/cols/filters to avoid duplicate placement in dimensional zones
			for (const z of ["rows", "cols", "filters"]) {
				const idx = state[z].indexOf(field);
				if (idx !== -1) state[z].splice(idx, 1);
			}
			if (typeof targetIndex === "number" && targetIndex >= 0 && targetIndex <= state[zone].length) {
				state[zone].splice(targetIndex, 0, field);
			} else {
				state[zone].push(field);
			}
		}
		activeDrill = null;
		saveState();
		renderAll();
	}

	function moveItem(fromZone, fromIndex, toZone, toIndex) {
		if (fromZone === "pool") {
			addFieldToZone(toZone, fromIndex, toIndex);
			return;
		}
		if (fromZone === "values") {
			const item = state.values[fromIndex];
			if (!item) return;
			if (toZone === "values") {
				state.values.splice(fromIndex, 1);
				const insertAt = typeof toIndex === "number" ? (toIndex > fromIndex ? toIndex - 1 : toIndex) : state.values.length;
				state.values.splice(Math.max(0, Math.min(insertAt, state.values.length)), 0, item);
			} else if (toZone === "pool") {
				state.values.splice(fromIndex, 1);
			} else {
				state.values.splice(fromIndex, 1);
				addFieldToZone(toZone, item.field, toIndex);
				return;
			}
		} else if (fromZone === "rows" || fromZone === "cols" || fromZone === "filters") {
			const field = state[fromZone][fromIndex];
			if (!field) return;
			state[fromZone].splice(fromIndex, 1);
			if (toZone === "values") {
				addFieldToZone("values", field, toIndex);
				return;
			} else if (toZone === "rows" || toZone === "cols" || toZone === "filters") {
				let insertAt = typeof toIndex === "number" ? toIndex : state[toZone].length;
				if (fromZone === toZone && typeof toIndex === "number" && toIndex > fromIndex) insertAt--;
				state[toZone].splice(Math.max(0, Math.min(insertAt, state[toZone].length)), 0, field);
			}
		}
		activeDrill = null;
		saveState();
		renderAll();
	}

	function swapAxes() {
		const prevRows = state.rows;
		state.rows = state.cols;
		state.cols = prevRows;
		const prevSort = state.sortRows;
		state.sortRows = state.sortCols;
		state.sortCols = prevSort;
		activeDrill = null;
		saveState();
		renderAll();
	}

	function resetPivot() {
		closePopover();
		activeDrill = null;
		state = defaultState();
		try { sessionStorage.removeItem(stateKey); } catch {}
		renderAll();
	}

	function exportCsv() {
		if (!lastMatrix) return;
		const pivot = lastMatrix;
		const csvEscape = value => {
			const str = value === null || value === undefined ? "" : String(value);
			return /[",\\r\\n]/.test(str) ? '"' + str.replaceAll('"', '""') + '"' : str;
		};
		const lines = [];
		const rowDimCount = state.rows.length;
		const colDimCount = state.cols.length;
		const mCount = pivot.measures.length;
		const showRowTotals = state.totals && state.cols.length > 0;
		const showColTotals = state.totals && state.rows.length > 0;

		for (let lvl = 0; lvl < Math.max(1, colDimCount); lvl++) {
			const headerRow = [];
			for (let i = 0; i < Math.max(1, rowDimCount); i++) {
				headerRow.push(lvl === Math.max(1, colDimCount) - 1 ? (state.rows[i] || "") : "");
			}
			for (const [, cTuple] of pivot.colEntries) {
				for (let m = 0; m < mCount; m++) {
					headerRow.push(colDimCount ? (cTuple[lvl] ?? "") : measureTitle(pivot.measures[m]));
				}
			}
			if (showRowTotals) {
				for (let m = 0; m < mCount; m++) {
					headerRow.push(lvl === 0 ? "Total" : "");
				}
			}
			lines.push(headerRow.map(csvEscape).join(","));
		}

		if (colDimCount > 0 && mCount > 1) {
			const mRow = Array(Math.max(1, rowDimCount)).fill("");
			for (let c = 0; c < pivot.colEntries.length; c++) {
				for (const m of pivot.measures) mRow.push(measureTitle(m));
			}
			if (showRowTotals) {
				for (const m of pivot.measures) mRow.push(measureTitle(m));
			}
			lines.push(mRow.map(csvEscape).join(","));
		}

		pivot.rowEntries.forEach(([, rTuple], rIdx) => {
			const line = [];
			if (rowDimCount) {
				for (let i = 0; i < rowDimCount; i++) line.push(rTuple[i] ?? "");
			} else {
				line.push("Total");
			}
			for (let cIdx = 0; cIdx < pivot.colEntries.length; cIdx++) {
				pivot.measures.forEach((m, mIdx) => {
					line.push(formatValue(pivot.matrix[rIdx][cIdx].values[mIdx], m.agg));
				});
			}
			if (showRowTotals) {
				pivot.measures.forEach((m, mIdx) => {
					line.push(formatValue(pivot.rowTotals[rIdx].values[mIdx], m.agg));
				});
			}
			lines.push(line.map(csvEscape).join(","));
		});

		if (showColTotals) {
			const line = ["Total"];
			for (let i = 1; i < rowDimCount; i++) line.push("");
			for (let cIdx = 0; cIdx < pivot.colEntries.length; cIdx++) {
				pivot.measures.forEach((m, mIdx) => {
					line.push(formatValue(pivot.colTotals[cIdx].values[mIdx], m.agg));
				});
			}
			if (showRowTotals) {
				pivot.measures.forEach((m, mIdx) => {
					line.push(formatValue(pivot.grandTotal.values[mIdx], m.agg));
				});
			}
			lines.push(line.map(csvEscape).join(","));
		}

		const blob = new Blob([lines.join("\\r\\n")], { type: "text/csv;charset=utf-8;" });
		const url = URL.createObjectURL(blob);
		const link = el("a", { href: url, download: "pivot.csv" });
		document.body.append(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	function refreshFilterBadges() {
		host.querySelectorAll("[data-pivot-filter]").forEach(btn => {
			const field = btn.dataset.pivotFilter;
			const count = state.exclusions[field]?.length || 0;
			btn.classList.toggle("stwPivotFilterActive", count > 0);
			btn.title = count > 0 ? "Filter " + field + " (" + count + " excluded)" : "Filter " + field;
		});
	}

	function wireDropZone(zoneEl, zoneName) {
		zoneEl.addEventListener("dragover", event => {
			if (!dragPayload) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = dragPayload.zone === "pool" ? "copy" : "move";
			zoneEl.classList.add("stwPivotDragOver");
		});
		zoneEl.addEventListener("dragleave", event => {
			if (!zoneEl.contains(event.relatedTarget)) zoneEl.classList.remove("stwPivotDragOver");
		});
		zoneEl.addEventListener("drop", event => {
			event.preventDefault();
			zoneEl.classList.remove("stwPivotDragOver");
			if (!dragPayload) return;
			const chip = event.target.closest?.("[data-pivot-index]");
			const targetIndex = chip && zoneEl.contains(chip) ? Number(chip.dataset.pivotIndex) : undefined;
			const payload = dragPayload;
			dragPayload = null;
			moveItem(payload.zone, payload.index, zoneName, targetIndex);
		});
	}

	const toolbarEl = el("div", { class: "stwPivotToolbar" });
	const builderEl = el("div", { class: "stwPivotBuilder" });
	const outputEl = el("div", { class: "stwPivotTableWrap" });
	const drillEl = el("div", { class: "stwPivotDrill", hidden: true });
	host.append(toolbarEl, builderEl, outputEl, drillEl);

	function renderToolbar(filteredCount) {
		toolbarEl.replaceChildren();
		if (!isViewOnly) {
			const toggleBtn = el("button", {
				type: "button",
				class: "stwPivotBtn" + (state.collapsed ? "" : " stwPivotBtnActive"),
				title: state.collapsed ? "Show pivot fields" : "Hide pivot fields",
				onclick: () => { state.collapsed = !state.collapsed; saveState(); renderBuilder(); renderToolbar(lastMatrix?.filtered.length ?? data.rows.length); }
			}, el("i", { class: "fa-light fa-sliders", "aria-hidden": "true" }), el("span", { text: "Fields" }));

			const swapBtn = el("button", {
				type: "button",
				class: "stwPivotBtn",
				title: "Swap Rows and Columns",
				onclick: swapAxes
			}, el("i", { class: "fa-light fa-arrows-rotate", "aria-hidden": "true" }), el("span", { text: "Swap" }));

			const totalsLabel = el("label", { class: "stwPivotToggle", title: "Show row and column totals" },
				el("input", {
					type: "checkbox",
					checked: state.totals,
					onchange: event => { state.totals = event.target.checked; saveState(); renderPivotOutput(); }
				}),
				el("span", { text: "Totals" })
			);

			const heatSelect = el("select", {
				class: "stwPivotSelect",
				"aria-label": "Heatmap shading",
				title: "Heatmap shading",
				onchange: event => { state.heatmap = event.target.value; saveState(); renderPivotOutput(); }
			},
				el("option", { value: "none", text: "Heatmap: Off", selected: state.heatmap === "none" }),
				el("option", { value: "all", text: "Heatmap: Table", selected: state.heatmap === "all" }),
				el("option", { value: "row", text: "Heatmap: Row", selected: state.heatmap === "row" }),
				el("option", { value: "col", text: "Heatmap: Col", selected: state.heatmap === "col" })
			);

			const sortRowsSelect = el("select", {
				class: "stwPivotSelect",
				"aria-label": "Sort rows",
				title: "Sort rows",
				onchange: event => { state.sortRows = event.target.value; saveState(); renderPivotOutput(); }
			},
				el("option", { value: "label-asc", text: "Rows: A-Z", selected: state.sortRows === "label-asc" }),
				el("option", { value: "label-desc", text: "Rows: Z-A", selected: state.sortRows === "label-desc" }),
				el("option", { value: "value-desc", text: "Rows: High-Low", selected: state.sortRows === "value-desc" }),
				el("option", { value: "value-asc", text: "Rows: Low-High", selected: state.sortRows === "value-asc" })
			);

			const sortColsSelect = el("select", {
				class: "stwPivotSelect",
				"aria-label": "Sort columns",
				title: "Sort columns",
				onchange: event => { state.sortCols = event.target.value; saveState(); renderPivotOutput(); }
			},
				el("option", { value: "label-asc", text: "Cols: A-Z", selected: state.sortCols === "label-asc" }),
				el("option", { value: "label-desc", text: "Cols: Z-A", selected: state.sortCols === "label-desc" }),
				el("option", { value: "value-desc", text: "Cols: High-Low", selected: state.sortCols === "value-desc" }),
				el("option", { value: "value-asc", text: "Cols: Low-High", selected: state.sortCols === "value-asc" })
			);

			const resetBtn = el("button", {
				type: "button",
				class: "stwPivotBtn",
				title: "Reset pivot to defaults",
				onclick: resetPivot
			}, el("i", { class: "fa-light fa-rotate-left", "aria-hidden": "true" }), el("span", { text: "Reset" }));

			toolbarEl.append(toggleBtn, swapBtn, totalsLabel, heatSelect, sortRowsSelect, sortColsSelect);
			toolbarEl.append(el("span", { class: "stwPivotSpacer" }));
			toolbarEl.append(
				el("span", {
					class: "stwPivotCount",
					text: filteredCount === data.rows.length
						? intFmt.format(data.rows.length) + " rows"
						: intFmt.format(filteredCount) + " / " + intFmt.format(data.rows.length) + " rows"
				}),
				el("button", {
					type: "button",
					class: "stwPivotBtn",
					title: "Export pivot as CSV",
					onclick: exportCsv
				}, el("i", { class: "fa-light fa-file-csv", "aria-hidden": "true" }), el("span", { text: "CSV" })),
				resetBtn
			);
		} else {
			toolbarEl.append(
				el("span", { class: "stwPivotSpacer" }),
				el("span", { class: "stwPivotCount", text: intFmt.format(filteredCount) + " rows" }),
				el("button", {
					type: "button",
					class: "stwPivotBtn",
					title: "Export pivot as CSV",
					onclick: exportCsv
				}, el("i", { class: "fa-light fa-file-csv", "aria-hidden": "true" }), el("span", { text: "CSV" }))
			);
		}
	}

	function buildPoolChip(field) {
		const usedIn = [];
		if (state.rows.includes(field)) usedIn.push("R");
		if (state.cols.includes(field)) usedIn.push("C");
		if (state.values.some(v => v.field === field)) usedIn.push("V");
		if (state.filters.includes(field)) usedIn.push("F");

		const chip = el("div", {
			class: "stwPivotChip" + (usedIn.length ? " stwPivotChipUsed" : ""),
			draggable: "true",
			"data-pivot-field": field
		});
		chip.addEventListener("dragstart", event => {
			dragPayload = { zone: "pool", index: field };
			event.dataTransfer.effectAllowed = "copyMove";
			event.dataTransfer.setData("text/plain", field);
			chip.classList.add("stwPivotDragging");
		});
		chip.addEventListener("dragend", () => {
			chip.classList.remove("stwPivotDragging");
			dragPayload = null;
			host.querySelectorAll(".stwPivotDragOver").forEach(n => n.classList.remove("stwPivotDragOver"));
		});

		const filterBtn = el("button", {
			type: "button",
			class: "stwPivotChipIcon" + (state.exclusions[field]?.length ? " stwPivotFilterActive" : ""),
			"data-pivot-filter": field,
			title: "Filter " + field,
			onclick: event => { event.stopPropagation(); openFilterPopover(field, filterBtn); }
		}, el("i", { class: "fa-light fa-filter", "aria-hidden": "true" }));

		const quick = el("span", { class: "stwPivotQuickAssign" },
			el("button", { type: "button", text: "R", title: "Add to Rows", onclick: () => addFieldToZone("rows", field) }),
			el("button", { type: "button", text: "C", title: "Add to Columns", onclick: () => addFieldToZone("cols", field) }),
			el("button", { type: "button", text: "V", title: "Add to Values", onclick: () => addFieldToZone("values", field) }),
			el("button", { type: "button", text: "F", title: "Add to Filters", onclick: () => addFieldToZone("filters", field) })
		);

		chip.append(
			el("span", { class: "stwPivotTypeTag", text: data.fieldTypes[field] === "number" ? "#" : "A", title: data.fieldTypes[field] === "number" ? "Numeric field" : "Text field" }),
			el("span", { class: "stwPivotChipLabel", text: field }),
			filterBtn,
			quick
		);
		return chip;
	}

	function buildZoneChip(zone, item, index) {
		const field = zone === "values" ? item.field : item;
		const chip = el("div", {
			class: "stwPivotChip stwPivotZoneChip",
			draggable: "true",
			"data-pivot-index": index,
			"data-pivot-field": field
		});
		chip.addEventListener("dragstart", event => {
			dragPayload = { zone, index };
			event.dataTransfer.effectAllowed = "move";
			event.dataTransfer.setData("text/plain", field);
			chip.classList.add("stwPivotDragging");
		});
		chip.addEventListener("dragend", () => {
			chip.classList.remove("stwPivotDragging");
			dragPayload = null;
			host.querySelectorAll(".stwPivotDragOver").forEach(n => n.classList.remove("stwPivotDragOver"));
		});

		chip.append(
			el("span", { class: "stwPivotTypeTag", text: data.fieldTypes[field] === "number" ? "#" : "A" }),
			el("span", { class: "stwPivotChipLabel", text: field })
		);

		if (zone === "values") {
			const aggSelect = el("select", {
				class: "stwPivotAggSelect",
				"aria-label": "Aggregation for " + field,
				onchange: event => {
					state.values[index].agg = event.target.value;
					saveState();
					renderPivotOutput();
				}
			}, ...AGGS.map(a => el("option", { value: a.id, text: a.label, selected: a.id === item.agg })));
			aggSelect.addEventListener("mousedown", event => event.stopPropagation());
			chip.append(aggSelect);
		} else {
			const filterBtn = el("button", {
				type: "button",
				class: "stwPivotChipIcon" + (state.exclusions[field]?.length ? " stwPivotFilterActive" : ""),
				"data-pivot-filter": field,
				title: "Filter " + field,
				onclick: event => { event.stopPropagation(); openFilterPopover(field, filterBtn); }
			}, el("i", { class: "fa-light fa-filter", "aria-hidden": "true" }));
			chip.append(filterBtn);
		}

		const removeBtn = el("button", {
			type: "button",
			class: "stwPivotChipRemove",
			title: "Remove " + field,
			"aria-label": "Remove " + field,
			onclick: () => {
				state[zone].splice(index, 1);
				activeDrill = null;
				saveState();
				renderAll();
			}
		}, el("i", { class: "fa-light fa-xmark", "aria-hidden": "true" }));

		chip.append(removeBtn);
		return chip;
	}

	function renderBuilder() {
		builderEl.replaceChildren();
		builderEl.hidden = isViewOnly || state.collapsed;
		if (builderEl.hidden) return;

		const poolList = el("div", { class: "stwPivotZoneList" }, ...data.fields.map(buildPoolChip));
		const poolZone = el("div", { class: "stwPivotPool", "data-pivot-zone": "pool" },
			el("div", { class: "stwPivotZoneHead" },
				el("i", { class: "fa-light fa-list", "aria-hidden": "true" }),
				el("span", { text: "Fields" }),
				el("span", { class: "stwPivotHint", text: "Drag fields into zones or click R / C / V / F" })
			),
			poolList
		);
		wireDropZone(poolZone, "pool");

		const makeZone = (zoneName, title, icon, items, placeholder) => {
			const list = el("div", { class: "stwPivotZoneList" });
			if (items.length) {
				items.forEach((item, idx) => list.append(buildZoneChip(zoneName, item, idx)));
			} else {
				list.append(el("span", { class: "stwPivotZoneEmpty", text: placeholder }));
			}
			const zone = el("div", { class: "stwPivotZone", "data-pivot-zone": zoneName },
				el("div", { class: "stwPivotZoneHead" },
					el("i", { class: "fa-light " + icon, "aria-hidden": "true" }),
					el("span", { text: title })
				),
				list
			);
			wireDropZone(zone, zoneName);
			return zone;
		};

		const grid = el("div", { class: "stwPivotZones" },
			makeZone("filters", "Filters", "fa-filter", state.filters, "Drop fields to filter"),
			makeZone("cols", "Columns", "fa-table-columns", state.cols, "Drop fields for columns"),
			makeZone("rows", "Rows", "fa-bars", state.rows, "Drop fields for rows"),
			makeZone("values", "Values", "fa-calculator", state.values, "Drop fields to aggregate (defaults to Count)")
		);

		builderEl.append(poolZone, grid);
	}

	function renderDrillDown() {
		drillEl.replaceChildren();
		if (!activeDrill || !activeDrill.indices.length) {
			drillEl.hidden = true;
			return;
		}
		drillEl.hidden = false;
		const limit = 200;
		const shown = activeDrill.indices.slice(0, limit);
		const title = activeDrill.label + " (" + intFmt.format(activeDrill.indices.length) + " records" +
			(activeDrill.indices.length > limit ? ", showing first " + limit : "") + ")";

		const header = el("div", { class: "stwPivotDrillHead" },
			el("span", { text: title }),
			el("button", {
				type: "button",
				class: "stwPivotChipRemove",
				title: "Close details",
				"aria-label": "Close details",
				onclick: () => { activeDrill = null; renderDrillDown(); }
			}, el("i", { class: "fa-light fa-xmark", "aria-hidden": "true" }))
		);

		const tbl = el("table", { class: "stwPivotDrillTable" },
			el("thead", null, el("tr", null, ...data.fields.map(f => el("th", { text: f })))),
			el("tbody", null, ...shown.map(rowIdx =>
				el("tr", null, ...data.rows[rowIdx].map((val, fIdx) =>
					el("td", {
						class: data.fieldTypes[data.fields[fIdx]] === "number" ? "stwPivotNum" : "",
						text: val === null || val === undefined ? "" : String(val)
					})
				))
			))
		);

		drillEl.append(header, el("div", { class: "stwPivotDrillScroll" }, tbl));
	}

	function renderPivotOutput() {
		const pivot = computePivot();
		lastMatrix = pivot;
		outputEl.replaceChildren();

		const countEl = toolbarEl.querySelector(".stwPivotCount");
		if (countEl) {
			countEl.textContent = pivot.filtered.length === data.rows.length
				? intFmt.format(data.rows.length) + " rows"
				: intFmt.format(pivot.filtered.length) + " / " + intFmt.format(data.rows.length) + " rows";
		}

		if (!pivot.filtered.length) {
			outputEl.append(el("div", { class: "stwPivotEmpty", text: "No records match the current filters." }));
			renderDrillDown();
			return;
		}

		const heat = computeHeatmapBounds(pivot);
		const rowDimCount = state.rows.length;
		const colDimCount = state.cols.length;
		const mCount = pivot.measures.length;
		const showRowTotals = state.totals && colDimCount > 0;
		const showColTotals = state.totals && rowDimCount > 0;
		const showMeasureRow = colDimCount > 0 && mCount > 1;
		const headerRowCount = Math.max(1, colDimCount) + (showMeasureRow ? 1 : 0);

		const table = el("table", { class: "stwPivotTable" });
		const thead = el("thead");

		if (colDimCount === 0) {
			const tr = el("tr");
			if (rowDimCount > 0) {
				for (const rf of state.rows) tr.append(el("th", { class: "stwPivotRowHead", text: rf }));
			} else {
				tr.append(el("th", { class: "stwPivotCorner", text: "Summary" }));
			}
			for (const m of pivot.measures) {
				tr.append(el("th", { class: "stwPivotColHead", text: measureTitle(m) }));
			}
			thead.append(tr);
		} else {
			for (let lvl = 0; lvl < colDimCount; lvl++) {
				const tr = el("tr");
				if (lvl === 0) {
					const cornerText = mCount === 1 ? measureTitle(pivot.measures[0]) : "";
					if (rowDimCount > 0) {
						if (headerRowCount > 1) {
							tr.append(el("th", {
								class: "stwPivotCorner",
								colspan: rowDimCount,
								rowspan: headerRowCount - 1,
								text: cornerText
							}));
						}
					} else {
						tr.append(el("th", {
							class: "stwPivotCorner",
							rowspan: headerRowCount,
							text: cornerText
						}));
					}
				}
				if (lvl === headerRowCount - 1 && rowDimCount > 0) {
					for (const rf of state.rows) tr.append(el("th", { class: "stwPivotRowHead", text: rf }));
				}

				// Span identical column prefixes
				let c = 0;
				while (c < pivot.colEntries.length) {
					let span = 1;
					while (c + span < pivot.colEntries.length) {
						let same = true;
						for (let k = 0; k <= lvl; k++) {
							if (pivot.colEntries[c + span][1][k] !== pivot.colEntries[c][1][k]) {
								same = false;
								break;
							}
						}
						if (!same) break;
						span++;
					}
					tr.append(el("th", {
						class: "stwPivotColHead",
						colspan: span * mCount,
						text: pivot.colEntries[c][1][lvl]
					}));
					c += span;
				}

				if (showRowTotals && lvl === 0) {
					tr.append(el("th", {
						class: "stwPivotTotalHead",
						colspan: mCount,
						rowspan: showMeasureRow ? colDimCount : headerRowCount,
						text: "Total"
					}));
				}
				thead.append(tr);
			}

			if (showMeasureRow) {
				const tr = el("tr");
				if (rowDimCount > 0) {
					for (const rf of state.rows) tr.append(el("th", { class: "stwPivotRowHead", text: rf }));
				}
				for (let c = 0; c < pivot.colEntries.length; c++) {
					for (const m of pivot.measures) tr.append(el("th", { class: "stwPivotMeasureHead", text: measureTitle(m) }));
				}
				if (showRowTotals) {
					for (const m of pivot.measures) tr.append(el("th", { class: "stwPivotTotalHead stwPivotMeasureHead", text: measureTitle(m) }));
				}
				thead.append(tr);
			}
		}
		table.append(thead);

		// Compute vertical rowspan map for row headers
		const rowSpans = Array.from({ length: pivot.rowEntries.length }, () => Array(rowDimCount).fill(0));
		for (let lvl = 0; lvl < rowDimCount; lvl++) {
			let r = 0;
			while (r < pivot.rowEntries.length) {
				let span = 1;
				while (r + span < pivot.rowEntries.length) {
					let same = true;
					for (let k = 0; k <= lvl; k++) {
						if (pivot.rowEntries[r + span][1][k] !== pivot.rowEntries[r][1][k]) {
							same = false;
							break;
						}
					}
					if (!same) break;
					span++;
				}
				rowSpans[r][lvl] = span;
				r += span;
			}
		}

		const tbody = el("tbody");
		const openDrill = (label, indices) => {
			if (!indices.length) return;
			activeDrill = { label, indices };
			renderDrillDown();
		};

		pivot.rowEntries.forEach(([, rTuple], rIdx) => {
			const tr = el("tr");
			if (rowDimCount > 0) {
				for (let lvl = 0; lvl < rowDimCount; lvl++) {
					const span = rowSpans[rIdx][lvl];
					if (span > 0) {
						tr.append(el("th", {
							class: "stwPivotRowLabel",
							rowspan: span > 1 ? span : undefined,
							text: rTuple[lvl]
						}));
					}
				}
			} else {
				tr.append(el("th", { class: "stwPivotRowLabel", text: "Total" }));
			}

			pivot.colEntries.forEach(([, cTuple], cIdx) => {
				const cell = pivot.matrix[rIdx][cIdx];
				pivot.measures.forEach((m, mIdx) => {
					const val = cell.values[mIdx];
					const bg = heatmapTint(heat, rIdx, cIdx, mIdx, val);
					const isNum = typeof val === "number";
					const td = el("td", {
						class: "stwPivotVal" + (isNum ? " stwPivotNum" : "") + (cell.indices.length ? " stwPivotClickable" : ""),
						style: bg ? { backgroundColor: bg } : undefined,
						text: formatValue(val, m.agg),
						title: cell.indices.length ? "Click to inspect " + cell.indices.length + " record(s)" : "",
						onclick: cell.indices.length ? () => {
							const parts = [];
							state.rows.forEach((f, i) => parts.push(f + " = " + rTuple[i]));
							state.cols.forEach((f, i) => parts.push(f + " = " + cTuple[i]));
							openDrill(parts.join(" · ") || "All records", cell.indices);
						} : undefined
					});
					tr.append(td);
				});
			});

			if (showRowTotals) {
				const rt = pivot.rowTotals[rIdx];
				pivot.measures.forEach((m, mIdx) => {
					const val = rt.values[mIdx];
					tr.append(el("td", {
						class: "stwPivotTotal" + (typeof val === "number" ? " stwPivotNum" : "") + (rt.indices.length ? " stwPivotClickable" : ""),
						text: formatValue(val, m.agg),
						title: rt.indices.length ? "Click to inspect " + rt.indices.length + " record(s)" : "",
						onclick: rt.indices.length ? () => {
							const parts = state.rows.map((f, i) => f + " = " + rTuple[i]);
							openDrill("Row Total: " + (parts.join(" · ") || "All"), rt.indices);
						} : undefined
					}));
				});
			}

			tbody.append(tr);
		});
		table.append(tbody);

		if (showColTotals) {
			const tfoot = el("tfoot");
			const tr = el("tr");
			tr.append(el("th", { class: "stwPivotTotalHead", colspan: rowDimCount, text: "Total" }));
			pivot.colEntries.forEach(([, cTuple], cIdx) => {
				const ct = pivot.colTotals[cIdx];
				pivot.measures.forEach((m, mIdx) => {
					const val = ct.values[mIdx];
					tr.append(el("td", {
						class: "stwPivotTotal" + (typeof val === "number" ? " stwPivotNum" : "") + (ct.indices.length ? " stwPivotClickable" : ""),
						text: formatValue(val, m.agg),
						title: ct.indices.length ? "Click to inspect " + ct.indices.length + " record(s)" : "",
						onclick: ct.indices.length ? () => {
							const parts = state.cols.map((f, i) => f + " = " + cTuple[i]);
							openDrill("Column Total: " + (parts.join(" · ") || "All"), ct.indices);
						} : undefined
					}));
				});
			});
			if (showRowTotals) {
				pivot.measures.forEach((m, mIdx) => {
					const val = pivot.grandTotal.values[mIdx];
					tr.append(el("td", {
						class: "stwPivotGrandTotal" + (typeof val === "number" ? " stwPivotNum" : "") + (pivot.grandTotal.indices.length ? " stwPivotClickable" : ""),
						text: formatValue(val, m.agg),
						title: "Click to inspect all " + pivot.grandTotal.indices.length + " record(s)",
						onclick: () => openDrill("Grand Total", pivot.grandTotal.indices)
					}));
				});
			}
			tfoot.append(tr);
			table.append(tfoot);
		}

		outputEl.append(table);
		renderDrillDown();
	}

	function renderAll() {
		renderBuilder();
		renderPivotOutput();
		renderToolbar(lastMatrix?.filtered.length ?? data.rows.length);
	}

	const onDocClick = event => {
		if (activePopover && !activePopover.contains(event.target) && !event.target.closest?.("[data-pivot-filter]")) {
			closePopover();
		}
	};
	const onDocKeydown = event => {
		if (event.key === "Escape" && activePopover) {
			event.preventDefault();
			closePopover();
		}
	};
	document.addEventListener("click", onDocClick);
	document.addEventListener("keydown", onDocKeydown);

	if (typeof MutationObserver === "function" && document.body) {
		const observer = new MutationObserver(() => {
			if (!host.isConnected) {
				observer.disconnect();
				document.removeEventListener("click", onDocClick);
				document.removeEventListener("keydown", onDocKeydown);
			}
		});
		observer.observe(document.body, { childList: true, subtree: true });
	}

	renderAll();
}
<\/script>
</div>`;
	}
}

registerElement("Pivot", STWPivot);

export {
	STWPivot
};
