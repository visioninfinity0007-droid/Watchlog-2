// The legacy feed knows that a snapshot exists, not whether the day is complete.
export function reportNotice(item) {
  if (item?.kind !== "report" || item.title !== "Daily report ready") return item;
  let label = "";
  if (typeof item.href === "string" && item.href.startsWith("/reports/?")) {
    const query = new URLSearchParams(item.href.split("?")[1].split("#")[0]);
    const date = query.get("date");
    if (query.getAll("date").length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const day = new Date(date + "T00:00:00Z");
      if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date) {
        label = day.toLocaleDateString("en-GB", {
          day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
        });
      }
    }
  }
  return {
    ...item,
    title: label ? "Daily report · " + label : "Daily report saved",
    body: "Open the report to check which hours were covered and what could be confirmed.",
  };
}

// Each saved day and revision has its own link and read state.
export function reportGroupKey(item) {
  return item.kind === "report" ? JSON.stringify([item.site_id, item.id, item.href]) : "";
}
