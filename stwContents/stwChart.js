/**
 * @fileoverview Renders connector records as a D3 line chart.
 *
 * @author Gemini
 * @module stwChart
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { numberFormatSpec } from "../stwComponents/stwWBLL.js";
import { STWContent } from "../stwElements/stwContent.js";

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function numberValue(value, field, row) {
	const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
	if (!numeric.test(text) || !Number.isFinite(Number(text)))
		throw new Error(`Invalid chart value in record ${row + 1}, field ${field}: expected a number`);
	return Number(text);
}

class STWChart extends STWContent {
	icon = "chart-column";
	async render(_request, session, records, placeholders = session.placeholders) {
		const layout = this.getLayout(session);
		const layoutPlaceholders = new Map(placeholders);
		layoutPlaceholders.set("@@stworigin", this.uuid);
		const { settings, chartAxes } = await layout.render(records.fields, layoutPlaceholders, session, "cell", this.uuid);
		const mode = settings.get("mode") ?? "line";
		if (mode !== "line") throw new Error(`Unsupported chart mode: ${mode}`);
		if (chartAxes.filter(axis => axis.axis === "x").length !== 1 ||
			!chartAxes.some(axis => axis.axis === "y") ||
			chartAxes.filter(axis => axis.axis === "z").length > 1)
			throw new Error("Line chart requires one x, at least one y, and at most one z symbol");
		if (chartAxes.some(axis => axis.args.length > 3))
			throw new Error("Chart symbols accept a format, label, and unit");
		const locale = session.placeholders.get("@@stwlanguage");
		const formats = chartAxes.map(axis => {
			const format = axis.args[0]?.trim() || "";
			if (!format) return null;
			const spec = numberFormatSpec(format);
			if (!spec) throw new Error(`Invalid chart numeric format: ${format}`);
			new Intl.NumberFormat(locale, spec.options);
			return spec;
		});
		if (!records.rows.length) return "";
		if (chartAxes.length > records.fields.length)
			throw new Error("Chart has more axis symbols than record fields");

		const axes = chartAxes.map((axis, index) => ({
			axis: axis.axis,
			field: records.fields[index],
			format: axis.args[0]?.trim() || "",
			label: axis.args[1]?.trim() || records.fields[index],
			unit: axis.args[2]?.trim() || "",
			numberFormat: formats[index]
		}));
		const x = axes.find(axis => axis.axis === "x");
		const series = axes.filter(axis => axis.axis === "y");
		const z = axes.find(axis => axis.axis === "z");
		let zType;
		const rows = records.rows.map((row, index) => {
			const point = {
				x: numberValue(row[x.field], x.field, index),
				y: series.map(axis => numberValue(row[axis.field], axis.field, index))
			};
			if (z) {
				const value = row[z.field];
				if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "")
					throw new Error(`Invalid chart value in record ${index + 1}, field ${z.field}: expected a number or category`);
				const text = String(value).trim();
				const type = numeric.test(text) ? "number" : "category";
				if ((type === "number" && !Number.isFinite(Number(text))) || (typeof value === "number" && type !== "number"))
					throw new Error(`Invalid chart value in record ${index + 1}, field ${z.field}: expected a finite number`);
				if (zType && zType !== type)
					throw new Error(`Inconsistent chart color values in field ${z.field}`);
				zType = type;
				point.z = type === "number" ? Number(text) : text;
			}
			return point;
		});
		if (zType === "category" && z.numberFormat)
			throw new Error(`Chart numeric format cannot be applied to categorical field ${z.field}`);
		const data = Buffer.from(JSON.stringify({ x, series, z, zType, locale, rows }), "utf8").toString("base64");
		return `<div class="stwChartPlot" data-stw-chart="${data}">
<svg role="img" aria-label="Line chart"></svg>
<script name="APISTWChart" src="https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js"><\/script>
<script name="STWChart" onload="fnSTWChart(this)">
function stwChartFitText(container, svg, width) {
	const node = svg.node();
	const observer = new ResizeObserver(() => {
		if (!container.isConnected) {
			observer.disconnect();
			return;
		}
		const renderedWidth = node.getBoundingClientRect().width;
		if (!renderedWidth) return;
		const maxSize = parseFloat(getComputedStyle(container).fontSize) * Math.min(1, width / renderedWidth);
		svg.style("font-size", maxSize + "px");
		svg.selectAll(".stwChartAxis").style("font-size", Math.min(10, maxSize) + "px");
	});
	observer.observe(node);
}

function fnSTWChart(script) {
	const container = script.parentElement;
	const chart = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(container.dataset.stwChart), char => char.charCodeAt(0))));
	const label = axis => axis.label + (axis.unit ? " (" + axis.unit + ")" : "");
	const formatter = axis => {
		if (!axis?.numberFormat) return null;
		const spec = axis.numberFormat;
		const number = new Intl.NumberFormat(chart.locale, spec.options);
		return value => spec.prefix + number.format(value) + spec.suffix;
	};
	const xFormat = formatter(chart.x);
	const zFormat = formatter(chart.z);
	const colors = d3.scaleOrdinal(d3.schemeTableau10);
	const categories = chart.zType === "category" ? [...new Set(chart.rows.map(row => row.z))] : [];
	const zDomain = chart.zType === "number" ? d3.extent(chart.rows, row => row.z) : null;
	const zColor = chart.zType === "number" ? d3.scaleSequential(d3.interpolateTurbo).domain(zDomain)
		: chart.zType === "category" ? d3.scaleOrdinal(categories, d3.schemeTableau10) : null;
	const legend = chart.z ? chart.zType === "number"
		? (zDomain[0] === zDomain[1] ? [zDomain[0]] : d3.range(5).map(i => zDomain[0] + (zDomain[1] - zDomain[0]) * i / 4))
		: categories : [];
	const leftAxes = Math.ceil(chart.series.length / 2);
	const rightAxes = Math.floor(chart.series.length / 2);
	const margin = { top: 24, bottom: 60, left: 30 + leftAxes * 70, right: 30 + rightAxes * 70 };
	const width = Math.max(720, margin.left + margin.right + 300);
	const plotHeight = 300;
	const height = margin.top + plotHeight + margin.bottom + (chart.z ? 26 + legend.length * 18 : 0);
	const right = width - margin.right;
	const bottom = margin.top + plotHeight;
	const svg = d3.select(container.querySelector("svg"))
		.attr("viewBox", [0, 0, width, height]).attr("width", "100%")
		.attr("aria-label", "Line chart: " + label(chart.x));
	svg.append("title").text("Line chart: " + label(chart.x));
	const x = d3.scaleLinear().domain(d3.extent(chart.rows, row => row.x)).nice().range([margin.left, right]);
	const xAxis = d3.axisBottom(x).ticks(6);
	if (xFormat) xAxis.tickFormat(xFormat);
	svg.append("g").attr("class", "stwChartAxis").attr("transform", "translate(0," + bottom + ")").call(xAxis);
	svg.append("text").attr("x", (margin.left + right) / 2).attr("y", bottom + 45)
		.attr("text-anchor", "middle").attr("fill", "currentColor").text(label(chart.x));
	chart.series.forEach((axis, index) => {
		const color = colors(index);
		const y = d3.scaleLinear().domain(d3.extent(chart.rows, row => row.y[index])).nice().range([bottom, margin.top]);
		const yFormat = formatter(axis);
		const axisX = index % 2 === 0 ? margin.left - Math.floor(index / 2) * 70 : right + Math.floor(index / 2) * 70;
		const yAxis = (index % 2 === 0 ? d3.axisLeft(y) : d3.axisRight(y)).ticks(5);
		if (yFormat) yAxis.tickFormat(yFormat);
		svg.append("g").attr("class", "stwChartAxis").attr("transform", "translate(" + axisX + ",0)")
			.attr("color", color).call(yAxis);
		svg.append("text").attr("transform", "translate(" + (axisX + (index % 2 === 0 ? -48 : 48)) + "," + (margin.top + plotHeight / 2) + ") rotate(-90)")
			.attr("text-anchor", "middle").attr("fill", color).text(label(axis));
		svg.append("path").datum(chart.rows).attr("fill", "none").attr("stroke", color).attr("stroke-width", 2)
			.attr("d", d3.line().x(row => x(row.x)).y(row => y(row.y[index])));
		svg.append("g").selectAll("circle").data(chart.rows).join("circle")
			.attr("cx", row => x(row.x)).attr("cy", row => y(row.y[index]))
			.attr("r", 4).attr("fill", row => zColor ? zColor(row.z) : color)
			.append("title").text(row => label(chart.x) + ": " + (xFormat ? xFormat(row.x) : row.x) +
				", " + label(axis) + ": " + (yFormat ? yFormat(row.y[index]) : row.y[index]) +
				(chart.z ? ", " + label(chart.z) + ": " + (zFormat ? zFormat(row.z) : row.z) : ""));
	});
	if (chart.z) {
		const top = bottom + margin.bottom + 5;
		svg.append("text").attr("x", margin.left).attr("y", top).attr("fill", "currentColor").text(label(chart.z));
		const items = svg.append("g").selectAll("g").data(legend).join("g")
			.attr("transform", (_value, index) => "translate(" + margin.left + "," + (top + 8 + index * 18) + ")");
		items.append("rect").attr("width", 12).attr("height", 12).attr("fill", zColor);
		items.append("text").attr("x", 18).attr("y", 10).attr("fill", "currentColor")
			.text(value => zFormat ? zFormat(value) : typeof value === "number" ? d3.format(".4~g")(value) : value);
	}
	stwChartFitText(container, svg, width);
}
<\/script></div>`;
	}
}

registerElement("Chart", STWChart);
export { STWChart };
