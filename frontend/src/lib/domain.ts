export type ReviewStatus = "pending" | "confirmed_bear" | "not_bear";
export const reviewLabels = {
  pending: "Needs review",
  confirmed_bear: "Bear present",
  not_bear: "No bear present",
};

export interface DetectionEvent {
  id: number;
  animal: string;
  timestamp: string;
  confidence: number;
  image_url: string;
  deterrent: string;
  review_status?: ReviewStatus;
  review_note?: string;
  reviewed_at?: string | null;
}
export interface Telemetry {
  cpu_temp?: number;
  cpu_usage?: number;
  memory_used?: number;
  memory_total?: number;
  disk_usage?: number;
  uptime?: string;
  received_at: string;
}
export interface DeviceStatus {
  serverTime: string;
  telemetry: Telemetry | null;
  commandDevices: string[];
}
export interface Summary {
  total: number;
  last24h: number;
  bearLast24h: number;
  pendingReview: number;
  reviewed: number;
  confirmedBears: number;
  averageConfidence: number | null;
  activity: { hour: string; count: number }[];
}
export interface Filters {
  q: string;
  animal: string;
  confidence: string;
  review: string;
  period: string;
  from: string;
  to: string;
}
export const emptyFilters: Filters = {
  q: "",
  animal: "",
  confidence: "",
  review: "",
  period: "all",
  from: "",
  to: "",
};

export function filterParams(
  filters: Filters,
  now = Date.now(),
): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.animal) params.set("animal", filters.animal);
  if (filters.review) params.set("review", filters.review);
  if (filters.confidence) params.set("confidence", filters.confidence);
  if (filters.period === "day" || filters.period === "week") {
    params.set(
      "since",
      new Date(
        now - (filters.period === "day" ? 1 : 7) * 86400000,
      ).toISOString(),
    );
  } else if (filters.period === "custom") {
    if (filters.from)
      params.set("since", new Date(`${filters.from}T00:00:00`).toISOString());
    if (filters.to) {
      const end = new Date(`${filters.to}T00:00:00`);
      end.setDate(end.getDate() + 1);
      params.set("until", end.toISOString());
    }
  }
  return params;
}
export function filterEvents(
  events: DetectionEvent[],
  params: URLSearchParams,
): DetectionEvent[] {
  return events.filter((event) => {
    const q = (params.get("q") || "").toLowerCase();
    return (
      (!q ||
        `${event.animal} ${event.timestamp} ${event.review_note || ""}`
          .toLowerCase()
          .includes(q)) &&
      (!params.get("animal") ||
        event.animal.toLowerCase() === params.get("animal")?.toLowerCase()) &&
      (!params.get("review") ||
        (event.review_status || "pending") === params.get("review")) &&
      (!params.has("confidence") ||
        event.confidence >= Number(params.get("confidence"))) &&
      (!params.get("since") ||
        Date.parse(event.timestamp) >= Date.parse(params.get("since")!)) &&
      (!params.get("until") ||
        Date.parse(event.timestamp) < Date.parse(params.get("until")!))
    );
  });
}
export function telemetryState(
  connected: boolean,
  timestamp: string | undefined,
  now = Date.now(),
) {
  if (!connected) return "disconnected";
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return "waiting";
  return now - Date.parse(timestamp) > 45000 ? "stale" : "online";
}
export function elapsed(
  timestamp: string | undefined,
  now = Date.now(),
): string {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp)))
    return "No report yet";
  const seconds = Math.max(0, Math.floor((now - Date.parse(timestamp)) / 1000));
  if (seconds < 5) return "Just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
export function uptime(boot: string | undefined, now = Date.now()): string {
  if (!boot) return "Unavailable";
  const parsed = Date.parse(boot);
  if (!Number.isFinite(parsed) || parsed > now) return "Unavailable";
  const minutes = Math.floor((now - parsed) / 60000);
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
}
export function safeImageUrl(path: string, origin: string): string {
  if (!path) return "";
  try {
    const url = new URL(path, origin);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
export function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
export function summaryOf(events: DetectionEvent[], now = Date.now()): Summary {
  const recent = events.filter(
    (event) => Date.parse(event.timestamp) >= now - 86400000,
  );
  const buckets = new Map<string, number>();
  recent.forEach((event) => {
    const date = new Date(event.timestamp);
    date.setUTCMinutes(0, 0, 0);
    const key = date.toISOString();
    buckets.set(key, (buckets.get(key) || 0) + 1);
  });
  return {
    total: events.length,
    last24h: recent.length,
    bearLast24h: recent.filter((event) => event.animal.toLowerCase() === "bear")
      .length,
    pendingReview: events.filter(
      (event) => !event.review_status || event.review_status === "pending",
    ).length,
    reviewed: events.filter(
      (event) => event.review_status && event.review_status !== "pending",
    ).length,
    confirmedBears: events.filter(
      (event) => event.review_status === "confirmed_bear",
    ).length,
    averageConfidence: recent.length
      ? recent.reduce((sum, event) => sum + event.confidence, 0) / recent.length
      : null,
    activity: Array.from(buckets, ([hour, count]) => ({ hour, count })),
  };
}
