import { axisTicks, niceMax } from "~/lib/chart-scale";

export type Column = {
  key: string;
  /** What goes under the column. */
  label: string;
  value: number;
  /** What a screen reader says for the column, when the label under it is not enough ("14 oct: 3"). */
  describedAs?: string;
  /**
   * Where pressing the column goes. A plain link: the library has its own security policy, which
   * only a new document gets (ADR-018, SAG-89).
   */
  href?: string;
  /** The whole sentence for the hover, the focus and a screen reader: "6: 12 titles". */
  title: string;
};

// The drawing has its own size and scales with the page. Nothing in it is the only way to a number:
// the table next to it has all of them.
const width = 360;
const height = 190;
// Room for half the label of a narrow last column (a day of 30), at the largest size of the text.
const right = 10;
// Room above the top line for half the number written on it, at the largest size of the text.
const top = 16;
const bottom = 24;
const maxBar = 24;
const radius = 4;

/**
 * The text of the drawing, larger in its own units when the chart is narrow, so it stays about 11
 * px or more on screen (SAG-223): a chart 273 px wide (a phone of 320) showed 11 units as 8.3 px.
 * The sizes follow the width of the chart itself (`@container`), not of the window.
 */
const chartTextClass =
  "fill-fg-muted text-[11px] @max-[24rem]:text-[13px] @max-[20rem]:text-[15px]";

/** Room left of the plot for the longest number of the axis, at the largest size of the text. */
const axisRoom = (longest: number) => Math.max(30, 10 + longest * 9);

/** A column with the two upper corners rounded and the base square. */
function columnPath(x: number, base: number, w: number, h: number): string {
  const r = Math.min(radius, h, w / 2);
  return `M${x},${base} V${base - h + r} a${r},${r} 0 0 1 ${r},${-r} H${x + w - r} a${r},${r} 0 0 1 ${r},${r} V${base} Z`;
}

/**
 * Values along an ordered axis (the scores 1 to 10, the years) as columns that grow from one
 * baseline. Drawn as SVG by the server, so it needs no script. A column that has a `href` is a link,
 * and each one says its value with the hover and the focus. The labels are cut to two digits when
 * there are many columns, and the table beside the chart has the whole text.
 */
export function ColumnChart({
  columns,
  format,
}: {
  columns: readonly Column[];
  format: (value: number) => string;
}) {
  const max = niceMax(Math.max(0, ...columns.map((column) => column.value)));
  const ticks = axisTicks(max);
  const left = axisRoom(Math.max(...ticks.map((tick) => format(tick).length)));
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const base = top + plotHeight;
  const slot = plotWidth / Math.max(columns.length, 1);
  // The gap between columns shrinks with the slot, so a chart of 90 days still has bars.
  const barWidth = Math.min(maxBar, slot - Math.min(4, slot * 0.3));
  // Labels as long as a year do not fit side by side in a narrow slot, so they keep their last two
  // digits: "2025" at the largest size of the text (a wide font) needs about 42 units (SAG-223).
  const crowded =
    (columns.length > 8 || slot < 42) &&
    columns.some((column) => column.label.length > 3);
  // Past 12 columns the numbers under them touch each other (30 days of a month), so only every
  // few are written, counted from the last one: the newest column always has its label. Every
  // column still has its value in the hover, in the description and in the table beside the chart.
  const labelStep = columns.length > 12 ? Math.ceil(columns.length / 8) : 1;
  const labelled = (index: number) =>
    (columns.length - 1 - index) % labelStep === 0;
  const y = (value: number) => base - (value / max) * plotHeight;
  // A picture cannot hold links, so a chart with links is a group of them, and the others are
  // one image whose description has every value.
  const linked = columns.some((column) => column.href);

  return (
    // The box the sizes of the text measure (`chartTextClass`).
    <div className="@container w-full max-w-md">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        role={linked ? "group" : "img"}
        aria-label={columns
          .map(
            (column) =>
              column.describedAs ?? `${column.label}: ${format(column.value)}`,
          )
          .join(", ")}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={left}
              x2={width - right}
              y1={y(tick)}
              y2={y(tick)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={left - 6}
              y={y(tick)}
              textAnchor="end"
              dominantBaseline="middle"
              className={chartTextClass}
            >
              {format(tick)}
            </text>
          </g>
        ))}
        {columns.map((column, index) => {
          const x = left + index * slot + (slot - barWidth) / 2;
          const h = (column.value / max) * plotHeight;
          const mark = (
            <>
              <title>{column.title}</title>
              {/* A hit area as wide as the slot and as high as the plot: bigger than the column. */}
              <rect
                x={left + index * slot}
                y={top}
                width={slot}
                height={plotHeight}
                className="fill-transparent"
              />
              {column.value > 0 && (
                <path
                  d={columnPath(x, base, barWidth, h)}
                  className="fill-accent transition-opacity group-hover:opacity-75 group-focus-visible:opacity-75 motion-reduce:transition-none"
                />
              )}
            </>
          );
          return (
            <g key={column.key}>
              {column.href ? (
                <a
                  href={column.href}
                  aria-label={column.title}
                  className="group focus-visible:outline-accent outline-offset-[-2px] focus-visible:outline-2"
                >
                  {mark}
                </a>
              ) : (
                <g className="group">{mark}</g>
              )}
              {labelled(index) && (
                <text
                  x={left + index * slot + slot / 2}
                  y={height - 8}
                  textAnchor="middle"
                  className={chartTextClass}
                  aria-hidden="true"
                >
                  {crowded ? `’${column.label.slice(-2)}` : column.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
