/**
 * @fileoverview Defines the calendar content element.
 *
 * Groups connector records by date and renders calendar views using the
 * configured layout and localized session context.
 *
 * @author Giancarlo
 * @version 1.0.0
 * @module stwCalendar
 * @note Copilot-assisted
 * @license AGPL-3.0-or-later
 */
import { registerElement } from "../stwComponents/stwFactory.js";
import { STWContent } from "../stwElements/stwContent.js";

class STWCalendar extends STWContent {
	icon = "calendar-days";
	async render(_request, session, records) {
		const fields = records.fields;
		const firstRow = records.rows[0];
		const tz = session.tz || "UTC";
		const firstPlaceholders = new Map(session.placeholders);
		firstPlaceholders.set("@@stworigin", this.uuid);
		if (firstRow)
			for (const [name, value] of Object.entries(firstRow))
				firstPlaceholders.set(`@@${name.toLowerCase()}`, value === 0 ? "0" : value ?? "");
		const layout = this.getLayout(session, "lf\\r".repeat(fields.length));
		const firstRender = await layout.render(fields, firstPlaceholders, session, "cell", this.uuid, `stwFA${this.uuid}`);
		const settings = firstRender.settings;
		const mode = String(settings.get("mode") ?? "month");
		const datetimeField = String(settings.get("field") ?? "date");
		
		let today = new Date(String(settings.get("date")));
		if (isNaN(today.getTime())) today = new Date();
		const renderRow = async (row) => {
			if (row === firstRow)
				return firstRender.HTML;
			const rowPlaceholders = new Map(session.placeholders);
			rowPlaceholders.set("@@stworigin", this.uuid);
			for (const [name, value] of Object.entries(row))
				rowPlaceholders.set(`@@${name.toLowerCase()}`, value === 0 ? "0" : value ?? "");
			return (await layout.render(fields, rowPlaceholders, session, "cell", this.uuid, `stwFA${this.uuid}`)).HTML;
		};

		const recordMap = {};
		for (const row of records.rows || []) {
			const dt = row[datetimeField] ? new Date(row[datetimeField]) : null;
			if (!dt || isNaN(dt.getTime())) continue;
			let key = "";
			if (mode === "month" || mode === "week") {
				key = toLocalDateString(dt, tz);
			} else if (mode === "day") {
				key = toLocalHourString(dt, tz);
			}
			if (!recordMap[key]) recordMap[key] = [];
			recordMap[key].push(row);
		}
		
		let body = "";
		const { year, month, day } = getDateParts(today, tz);
		if (mode === "week") {
			const firstDayOfWeek = getFirstDayOfWeek(session);
			const cursor = new Date(Date.UTC(year, month - 1, day));
			const offset = (cursor.getUTCDay() - firstDayOfWeek + 7) % 7;
			cursor.setUTCDate(cursor.getUTCDate() - offset);
			for (let i = 0; i < 7; i++) {
				const current = new Date(cursor);
				current.setUTCDate(cursor.getUTCDate() + i);
				const dateStr = current.toISOString().slice(0, 10);
				body += `<div class="stwCalendarGroup" data-group="${dateStr}"><div class="stwCalendarDayHeader">${dateStr}</div>`;
				for (const row of recordMap[dateStr] || []) {
					body += await renderRow(row);
				}
				body += `</div>`;
			}
		} else if (mode === "day") {
			const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
			for (let h = 0; h < 24; h++) {
				const hourStr = `${dateStr}T${String(h).padStart(2, "0")}`;
				body += `<div class="stwCalendarGroup" data-group="${hourStr}"><div class="stwCalendarHourHeader">${hourStr}:00</div>`;
				for (const row of recordMap[hourStr] || []) {
					body += await renderRow(row);
				}
				body += `</div>`;
			}
		} else {
			const firstDay = new Date(Date.UTC(year, month - 1, 1));
			const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
			const firstDayOfWeek = getFirstDayOfWeek(session);
			const weekDays = [];
			const locale = session.placeholders.get("@@stwlanguage");
			for (let i = 0; i < 7; i++) {
				const wd = new Date(Date.UTC(2023, 0, 1 + (i + firstDayOfWeek) % 7));
				weekDays.push(wd.toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" }));
			}
			const monthName = new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
			const todayStr = toLocalDateString(new Date(), tz);
			body += `<div class="stwCalendarMonthHeader">${monthName}</div>`;
			body += `<table><thead><tr>`;
			for (const wd of weekDays) body += `<th>${wd}</th>`;
			body += `</tr></thead><tbody><tr>`;
			const firstWeekday = (firstDay.getUTCDay() - firstDayOfWeek + 7) % 7;
			for (let i = 0; i < firstWeekday; i++) body += `<td></td>`;
			for (let d = 1; d <= daysInMonth; d++) {
				const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
				const isToday = dateStr === todayStr;
				body += `<td${isToday ? ' class="stwCalendarToday"' : ""}><div class="stwCalendarDayNum">${d}</div>`;
				for (const row of recordMap[dateStr] || []) {
					body += `<div>` + await renderRow(row) + `</div>`;
				}
				body += `</td>`;
				if ((firstWeekday + d) % 7 === 0 && d !== daysInMonth)
					body += `</tr><tr>`;
			}
			const trailing = (firstWeekday + daysInMonth) % 7;
			if (trailing !== 0) for (let i = trailing; i < 7; i++) body += `<td></td>`;
			body += `</tr></tbody></table>`;
		}
		return body;
	}
}

function getFirstDayOfWeek(session) {
	const locale = new Intl.Locale(session.placeholders.get("@@stwlanguage"));
	const firstDay = locale.weekInfo?.firstDay ?? locale.getWeekInfo?.().firstDay;
	if (firstDay) return firstDay % 7;
	const sundayRegions = new Set(["CA", "IL", "JP", "MX", "PH", "US"]);
	return sundayRegions.has(locale.maximize().region) ? 0 : 1;
}

function getDateParts(date, timeZone) {
	const formatter = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		hourCycle: "h23"
	});
	const parts = formatter.formatToParts(date);
	const year = Number(parts.find((p) => p.type === "year")?.value);
	const month = Number(parts.find((p) => p.type === "month")?.value);
	const day = Number(parts.find((p) => p.type === "day")?.value);
	const hour = Number(parts.find((p) => p.type === "hour")?.value);
	return { year, month, day, hour };
}

function toLocalDateString(date, timeZone) {
	const { year, month, day } = getDateParts(date, timeZone);
	return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function toLocalHourString(date, timeZone) {
	const { year, month, day, hour } = getDateParts(date, timeZone);
	return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}`;
}

registerElement("Calendar", STWCalendar);

export {
	STWCalendar
};
