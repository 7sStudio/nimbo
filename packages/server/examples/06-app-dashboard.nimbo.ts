// %% [markdown] id=c_ap0001
/*
# Interactive App Dashboard: SQL, Mermaid, Charts & Reactive Controls

Build a zero-dependency interactive TypeScript dashboard in plain `.nimbo.ts` with built-in SQLite (`sql`), Pele Mermaid diagrams, HTTP response inspection, cross-cell reactive controls, and App Mode (`?app`).

```mermaid
flowchart LR
  SQL["Server SQL (node:sqlite)"] --> RPC["Typed Bridge RPC"]
  CTL["Reactive Slider & Select"] --> CHART["Live SVG Chart"]
  RPC --> CHART
```
*/

// %% [server] id=c_ap0002
const seedOrders = [
  { city: "Paris", category: "Hardware", revenue: 420 },
  { city: "Paris", category: "Software", revenue: 680 },
  { city: "Berlin", category: "Hardware", revenue: 290 },
  { city: "Berlin", category: "Software", revenue: 510 },
  { city: "Tokyo", category: "Hardware", revenue: 840 },
  { city: "Tokyo", category: "Software", revenue: 920 },
  { city: "Austin", category: "Hardware", revenue: 350 },
  { city: "Austin", category: "Software", revenue: 610 },
];

sql.from("orders", seedOrders);

export function queryRevenue(minRevenue: number, category: string) {
  if (category === "All") {
    return sql`
      SELECT city, SUM(revenue) AS total
      FROM orders
      WHERE revenue >= ${minRevenue}
      GROUP BY city
      ORDER BY total DESC
    `;
  }
  return sql`
    SELECT city, SUM(revenue) AS total
    FROM orders
    WHERE revenue >= ${minRevenue} AND category = ${category}
    GROUP BY city
    ORDER BY total DESC
  `;
}

queryRevenue(0, "All");

// %% [server] id=c_ap0003
await display.http({
  method: "GET",
  url: "https://api.internal.local/v1/orders/summary",
  status: 200,
  statusText: "OK",
  durationMs: 14,
  headers: { "content-type": "application/json", authorization: "Bearer hidden-token" },
  body: { tables: sql.tables(), totalOrders: seedOrders.length },
});

// %% [client] id=c_ap0004
const minRev = display.slider({ label: "Min order ($)", min: 0, max: 900, step: 50, value: 0 });
const category = display.select({
  label: "Category",
  options: ["All", "Hardware", "Software"],
  value: "All",
});

// %% [client] id=c_ap0005
const rows = await queryRevenue(minRev.value, category.value);
display.chart(rows, {
  type: "bar",
  x: "city",
  y: "total",
  title: `Revenue (${category.value}, min $${minRev.value})`,
});
rows;
