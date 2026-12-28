# stwContents Folder Overview

This folder contains content modules. Each file defines a specific type of content that can be rendered or managed in the system. Most modules query a connector and render one or more records, providing interactive or visual representations of the underlying data. The name of each content module suggests how the queried data will be rendered (e.g., as a tree, chart, or table). The precise details of presentation and arrangement are described in the layout using WBLL (Webbase Layout Language).

---

## stwAPI.js

Implements the `STWAPI` content type. A GET request executes its connector and returns the resource directly over HTTP, subject to content visibility. The connector must return no records (an empty 200 response) or one record with string fields `mime` and `content`. The optional `encoding` field is `utf8` (default) or `base64`; Base64 must use standard padded encoding. Invalid records and connector errors return 500 and are logged. Other HTTP methods return 405.

Assign a section to display the generated response on a page as literal, whitespace-preserving text. HTML and XML are escaped, not interpreted; Base64 responses are decoded before being displayed as text. Captions, headers, footers, and content-error handling follow normal content rendering. Without a section, the API remains endpoint-only and is not executed through WebSockets. The HTTP response is unchanged regardless of the section, so WBLL `O()` can continue to consume the resource. A sectioned shortcut to an API can also display its response.

For example, a Node connector command can return text:

```js
console.log(JSON.stringify({ mime: "text/plain; charset=utf-8", content: "Hello" }));
```

For binary resources, return the bytes encoded as Base64, for example `{ "mime": "application/pdf", "content": "...", "encoding": "base64" }`. Include a charset in `mime` when clients need to know the text encoding. A shortcut to an API is also served directly, provided both the shortcut and target are visible.

---

## stwAccordion.js

Implements the `STWAccordion` content type. Displays localized, expandable sections that load referenced content when opened, with optional links and parameters.

---

## stwBreadcrumbs.js

Implements the `STWBreadcrumbs` content type. Displays breadcrumb navigation based on the current element’s position in the hierarchy, helping users understand and navigate their location. Left and right panel toggles are included by default; set `\s('mode="none"')` to omit them.

---

## stwBPMN.js

The `bpmn` content displays one BPMN 2.0 XML diagram returned by a connector.
Set the XML field with `\s('field="diagram" mode="view"')`; `field` is required
and `mode` is `view` (default) or `edit`. No record, null, or an empty XML field
uses the content's `nodata` behavior. Multiple records or an invalid field produce
a content error. The XML field cannot use the reserved `stw` prefix. Invalid
BPMN XML is reported in the diagram area.

In edit mode the remaining WBLL layout is rendered as a form. Add a WBLL button
to choose a connector action and any other fields needed by that action. The
current diagram is serialized and submitted under the configured XML field name;
do not add a second form input with that name. For example:

```text
\s('field="diagram" mode="edit" key="id"')e(';id;@@id')\a('type="hidden"')b('.;stwupdate')t('Save')
```

Configure the query and connector for the desired database or other action.
The view mode does not render editing controls; enforce write authorization
through content visibility and the configured action. The diagram canvas defaults to
`30rem` high. The browser loads bpmn-js and its styles from unpkg; bpmn-js is
subject to its own license and attribution requirements.

---

## stwCalendar.js

Implements the `STWCalendar` content type. Shows events or records in a calendar view (month, week, or day), with navigation and localization support. Month and week views use the first day of the week for the selected session language.

---

## stwKeypad.js

The `Keypad` content type renders keys from the `mode` setting, for example
`\s('mode="789\n456\n123\n0.{ENTER}{TAB}"')`. Each character is a key and `\n`
starts a new row; `{ENTER}` and `{TAB}` are special keys. Other brace tokens
are rejected. Keys edit the focused text-like input or textarea, including
number inputs, at its selection. Tab moves to the next visible, enabled,
editable keypad-compatible field on the page in tab order and wraps to the
first field. Fields excluded from keyboard tabbing are skipped.
Enter activates the input's form's default submit button, or submits the form
if it has no submit button.

---

## stwChart.js

The `Chart` content type renders D3 line charts. Use
`\s('mode="line"')x('0.0000;Time;sec')y('0.00;Distance;km')y('0.00;Speed;km/h')z('0.0;Power;HP')`.
The symbols consume connector fields in their written order; arguments are
`format;label;unit`. Each may be omitted, keeping the semicolons when needed.
Numeric formats use the same masks and session locale as WBLL `f`, and apply
to axis ticks, point tooltips, and the numeric Z legend. Leave the format empty
for categorical Z values. One `x`, one or more `y`, and at most one optional
`z` are supported. X and Y values must be finite numbers (numeric strings are
also accepted). Each Y series has its own colored axis and scale. Z values
color the points and may be consistently numeric or categorical. Empty results
use the content's `nodata` behavior. Line is the default and only supported
mode; unsupported modes or invalid data produce a content error. Chart text
scales with the chart but does not exceed the surrounding portal font size.

---

## stwError.js

Implements the `STWError` content type (`errorContent`). Renders developer-facing error details and serialized content properties at the location of a failed content when `session.dev` is enabled, or removes the failed content (`DELETE`) for non-developer sessions.

---

## stwForm.js

Implements the `STWForm` content type. Renders dynamic HTML forms for data input, submission, and validation.

---

## stwGeomap.js

Implements the `STWGeomap` content type. Displays an interactive OpenStreetMap using Leaflet. The `.stwGeomapCanvas` container defaults to a height of `20rem`.

The WBLL setting `\s('mode="topographic" ')` fixes the map style to `standard`, `topographic` (OpenTopoMap), or `humanitarian` (OpenStreetMap France). Without a `mode`, the map starts with `standard` and provides a layer selector. Tile providers have their own usage policies and attribution requirements.

The expand control fills the browser window; use it again or press Escape to restore the map.

For connector records, set `field` to the coordinate field, e.g., `\s('field="latlng" ')`. Each value must be a `latitude, longitude` string; the remaining layout is rendered for each marker's popup using that record's placeholders. Missing fields or invalid coordinates produce a content error. The map fits the markers, or retains its default view when there are no records.

---

## stwGraph.js

Implements the `STWGraph` content type. Renders graph visualizations to display relationships or network data.

---

## stwImagemap.js

Implements the `STWImagemap` content type. Renders responsive `<img usemap>` and `<map><area></map>` regions with a synchronized SVG highlight overlay from connector records (`\s('src="image-url" field="area-definition-field" key="recordset-id"')`).

- **Area descriptor format (`field`)**: Compact coordinates in natural image pixels — `rect:x1,y1,x2,y2`, `circle:cx,cy,r`, `poly:x1,y1,x2,y2,...`, or `default` (JSON `{"shape","coords"}` and raw `<area shape="..." coords="...">` strings are also accepted on read).
- **View mode**: WBLL row layouts (`a(...)p(...)f(...)` or `o(...)`) define each `<area>` target link, modal embed, or detail dialog, while rendered `<area>` coordinates automatically rescale with image dimensions.
- **Edit mode**: Activated automatically when `key` is specified and CUD buttons (`stwinsert`, `stwupdate`, `stwdelete`) are defined (and not disabled), providing interactive SVG drawing tools (`Rect`, `Circle`, `Poly`), draggable reshape handles, and WBLL CUD forms.

---

## stwLanguages.js

Implements the `STWLanguages` content type. Displays a language selection bar for switching the interface language.

---

## stwList.js

Implements the `STWList` content type. Renders lists of items from connector with customizable layouts.

---

## stwMenus.js

Implements the `STWMenus` content type. Displays navigation menus, supporting nested and dynamic menu structures.
Non-clickable options with no visible actionable children are hidden. Empty
horizontal top-level options remain spacers; menus after a spacer align their
dropdowns to the right and open nested flyouts to the left.
At viewport widths of 1024px or less, default responsive menus switch to the hamburger presentation,
both side panels collapse, and breadcrumb panel toggles are hidden. Resizing
above 1024px restores the configured layouts and panel state.
Use `\s('mode="vertical"')` to render a visible vertical menu at all viewport widths, or
`\s('mode="horizontal"')` to keep a menu horizontal at all viewport widths (wrapping with
`flex-wrap: wrap` at 1024px or less). Side panels still collapse on small screens.
Studio keeps its own panel layout; its portal preview adapts independently.
The Menus content supplies its own interaction and responsive script; observers
and listeners are stopped when the last menu is removed.

---

## stwPivot.js

Implements the `STWPivot` content type. Renders an interactive pivot table builder and matrix from connector records with drag-and-drop and click-to-assign zones for **Filters**, **Columns**, **Rows**, and **Values**.

Configure optional initial settings in WBLL `\s(...)`, for example:

```text
\s('rows="region,country" cols="year" values="sales:sum,orders:count" filters="channel" totals="true" heatmap="all" mode="interactive"')
```

- `rows`, `cols` (or `columns`), `filters`: comma-separated field names (matched case-insensitively against connector fields).
- `values` (or `vals`): comma-separated `field` or `field:aggregator` entries. Supported aggregators are `sum`, `count`, `countUnique` (`distinct`), `avg`, `min`, `max`, `first`, `last`, `pctRow`, `pctCol`, and `pctTotal`. When omitted, the pivot aggregates record counts.
- `aggregator` (or `agg`): default aggregator for values without an explicit suffix (numeric fields default to `sum`, text fields default to `count`).
- `totals`: `true` (default) or `false` to display row and column grand totals.
- `heatmap`: `none` (default), `all`, `row`, or `col`.
- `sortRows` / `sortCols`: `label-asc` (default), `label-desc`, `value-asc`, or `value-desc`.
- `mode`: `interactive` (default, field builder expanded), `compact` (field builder starts collapsed and can be toggled), or `view` (read-only pivot table with CSV export).

Users can filter per-field values, reorder or swap axes, add multiple aggregations of the same field, click any aggregated cell to inspect its underlying records, and export the rendered pivot as CSV. Interactive state persists per content in `sessionStorage` until reset. Empty recordsets use the content's `nodata` behavior; unknown fields or unsupported settings produce a content error.

---

## stwResource.js

Implements the `STWResource` (`Resource`) content type for static plain-text assets and prose without connector or WBPL expansion. Infers `Content-Type` from the slug extension (`.css`, `.js`, `.mjs`, `.json`, `.html`, `.svg`, etc.), serves directly over HTTP (subject to content visibility), and emits `<script src="...">`, `<link rel="stylesheet" href="...">`, inline HTML, or escaped `<pre>` when rendered in a page section.

---

## stwShortcut.js

Implements the `STWShortcut` content type. Provides references or links to other content or elements.

---

## stwTable.js

Implements the `STWTable` content type. Displays tabular data with dynamic rows and columns.

---

## stwTabs.js

Implements the `STWTabs` content type. Organizes content into tabbed interfaces for switching between sections.
Click the active tab to collapse or reopen its content without reloading it.
Selecting another tab opens that tab. In Studio, collapsing its sidebar tabs
also shrinks the left panel; reopening them restores its previous width.
Studio's left panel initially uses `25rem` when space permits. Both side
panels are limited to `30rem` each.

---

## stwText.js

Implements the `STWText` content type. Renders plain or formatted HTML/text with localization and dynamic WBPL placeholders, and can also serve raw HTTP text resources via slug extensions (`.csv`, `.tsv`, `.txt`, `.xml`, `.json`, etc.) or a leading `\s('mime="..." disposition="..." filename="..." header="..." footer="..."')` directive, including automatic JSON, CSV/TSV, and XML 1.0 serialization when `<layout>` has no body.

---

## stwTree.js

Implements the `STWTree` content type. Renders hierarchical data as an interactive HTML tree, allowing users to expand and collapse branches and view nested structures.
