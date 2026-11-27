import { useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import Icon from "./components/Icon";
import Modal from "./components/Modal";
import EventReview from "./components/EventReview";
import ProjectProgress from "./components/ProjectProgress";
import {
  reviewLabels,
  summaryOf,
  csvCell,
  elapsed,
  emptyFilters,
  filterEvents,
  filterParams,
  safeImageUrl,
  telemetryState,
  uptime,
} from "./lib/domain";
import type {
  ReviewStatus,
  DetectionEvent,
  DeviceStatus,
  Filters,
  Summary,
} from "./lib/domain";
import { sampleData } from "./lib/demo";
import "./dashboard.css";

const API = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const PAGE_SIZE = 25;
const dateTime = (value: string) =>
  new Date(value).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const number = (value: number | undefined, unit = "") =>
  value === undefined || !Number.isFinite(value)
    ? "—"
    : `${Math.round(value)}${unit}`;
async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? "This server does not have the updated dashboard API."
        : "The server could not load this information.",
    );
  return response.json();
}
function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Capture({
  event,
  demo,
  large = false,
}: {
  event: DetectionEvent | null;
  demo: boolean;
  large?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const src = event
    ? safeImageUrl(
        event.image_url,
        demo ? window.location.origin : API || window.location.origin,
      )
    : "";
  return (
    <div className={`capture ${large ? "large-capture" : ""}`}>
      {src && !failed ? (
        <img
          src={src}
          alt={`${demo ? "Illustrated sample" : event?.animal} capture`}
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="capture-placeholder">
          <Icon name="camera" size={42} />
          <strong>
            {event ? "Image unavailable" : "Waiting for the first detection"}
          </strong>
          <span>
            {event
              ? "The event record is still available below."
              : "New captures will appear here automatically."}
          </span>
        </div>
      )}
      {event && src && !failed && (
        <>
          <span className="capture-tag">
            <span className="dot" />
            {demo ? "SAMPLE CAPTURE · ILLUSTRATION" : "SAVED CAPTURE"}
          </span>
          <span className="capture-time">{dateTime(event.timestamp)}</span>
        </>
      )}
    </div>
  );
}

export default function HomePage() {
  const [demo, setDemo] = useState(
    () => new URLSearchParams(window.location.search).get("demo") === "1",
  );
  const [view, setView] = useState<
    "overview" | "history" | "system" | "project"
  >("overview");
  const [sampleClock] = useState(Date.now);
  const sampleBase = useMemo(() => sampleData(sampleClock), [sampleClock]);
  const [sampleReviews, setSampleReviews] = useState<
    Record<
      number,
      Pick<DetectionEvent, "review_status" | "review_note" | "reviewed_at">
    >
  >({});
  const samples = useMemo(() => {
    const events = sampleBase.events.map((event) => ({
      ...event,
      ...sampleReviews[event.id],
    }));
    return { ...sampleBase, events, summary: summaryOf(events, sampleClock) };
  }, [sampleBase, sampleReviews, sampleClock]);
  const [now, setNow] = useState(Date.now);
  const [clockOffset, setClockOffset] = useState(0);
  const [socketConnected, setSocketConnected] = useState(false);
  const [apiOnline, setApiOnline] = useState(false);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [recent, setRecent] = useState<DetectionEvent[]>([]);
  const [events, setEvents] = useState<DetectionEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [animals, setAnimals] = useState<string[]>([]);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [loading, setLoading] = useState(!demo);
  const [lastSync, setLastSync] = useState<string>();
  const [selected, setSelected] = useState<DetectionEvent | null>(null);
  const [about, setAbout] = useState(false);
  const [confirm, setConfirm] = useState<"horn" | "light" | null>(null);
  const [commandPending, setCommandPending] = useState(false);
  const [commandResult, setCommandResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const socketRef = useRef<ReturnType<typeof io> | null>(null);
  const requestRef = useRef<string | null>(null);
  const commandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterClock =
    Math.floor((demo ? sampleClock : now + clockOffset) / 60000) * 60000;
  const query = useMemo(
    () => filterParams(filters, filterClock).toString(),
    [filters, filterClock],
  );
  const invalidDates =
    filters.period === "custom" &&
    Boolean(filters.from && filters.to && filters.from > filters.to);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((previous) => ({ ...previous, q: search }));
      setPage(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (demo) return;
    const socket = io(API || undefined, {
      transports: ["websocket", "polling"],
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    });
    socketRef.current = socket;
    socket.on("connect", () => {
      setSocketConnected(true);
      setRevision((value) => value + 1);
    });
    socket.on("disconnect", () => setSocketConnected(false));
    socket.on("connect_error", () => setSocketConnected(false));
    socket.on("detection_update", () => setRevision((value) => value + 1));
    socket.on("telemetry_update", () => setRevision((value) => value + 1));
    socket.on("detection_reviewed", () => setRevision((value) => value + 1));
    socket.on(
      "manual_trigger_result",
      (result: { ok: boolean; message: string; request_id?: string }) => {
        if (!requestRef.current || result.request_id !== requestRef.current)
          return;
        requestRef.current = null;
        if (commandTimer.current) clearTimeout(commandTimer.current);
        setCommandPending(false);
        setCommandResult(result);
        if (result.ok) setCooldown(Date.now() + 5000);
      },
    );
    return () => {
      socket.disconnect();
      socketRef.current = null;
      requestRef.current = null;
      if (commandTimer.current) clearTimeout(commandTimer.current);
    };
  }, [demo]);
  useEffect(() => {
    if (demo) return;
    let cancelled = false;
    async function sync() {
      try {
        const [device, stats, latest] = await Promise.all([
          get<DeviceStatus>("/api/status"),
          get<Summary>("/api/detections/summary"),
          get<{ events: DetectionEvent[] }>("/api/detections?limit=6"),
        ]);
        if (cancelled) return;
        setStatus(device);
        setSummary(stats);
        setRecent(latest.events);
        setApiOnline(true);
        setLoadError("");
        setLastSync(new Date().toISOString());
        const delta = Date.parse(device.serverTime) - Date.now();
        setClockOffset((previous) =>
          Math.abs(previous - delta) > 5000 ? delta : previous,
        );
      } catch (error) {
        if (!cancelled) {
          setApiOnline(false);
          setLoadError(
            error instanceof Error
              ? error.message
              : "Unable to connect to the server.",
          );
        }
      }
    }
    void sync();
    const timer = setInterval(() => setRevision((value) => value + 1), 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [demo, revision]);
  useEffect(() => {
    if (demo || invalidDates) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const result = await get<{
          events: DetectionEvent[];
          total: number;
          animals: string[];
        }>(
          `/api/detections?${query}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
        );
        if (!cancelled) {
          if (page > 0 && page * PAGE_SIZE >= result.total) {
            setPage(Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1));
            return;
          }
          setEvents(result.events);
          setTotal(result.total);
          setAnimals(result.animals);
          setHistoryError("");
        }
      } catch (error) {
        if (!cancelled)
          setHistoryError(
            error instanceof Error
              ? error.message
              : "History could not be loaded.",
          );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [demo, query, page, revision, invalidDates]);

  const displayStatus = demo ? samples.status : status;
  const stats = demo ? samples.summary : summary;
  const telemetry = displayStatus?.telemetry;
  const displayNow = demo
    ? sampleClock + (now - sampleClock)
    : now + clockOffset;
  const deviceState = demo
    ? "online"
    : telemetryState(apiOnline, telemetry?.received_at, displayNow);
  const deviceLabels = {
    online: "Reporting normally",
    waiting: "Waiting for Pi",
    stale: "Health report overdue",
    disconnected: "Server unreachable",
  };
  const sampleMatches = filterEvents(
    samples.events,
    new URLSearchParams(query),
  );
  const rows = demo
    ? sampleMatches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    : events;
  const resultCount = demo ? sampleMatches.length : total;
  const availableAnimals = demo ? ["Bear", "Dog", "Person"] : animals;
  const latest = (demo ? samples.events : recent)[0] || null;
  const tableRows =
    view === "overview" ? (demo ? samples.events : recent).slice(0, 5) : rows;
  const canCommand =
    demo ||
    (apiOnline &&
      socketConnected &&
      (displayStatus?.commandDevices.length || 0) > 0 &&
      deviceState === "online");
  const coolingDown = cooldown > now;
  const busy = commandPending || coolingDown;
  const hours = Array.from({ length: 24 }, (_, index) => {
    const date = new Date(
      (demo ? sampleClock : displayNow) - (23 - index) * 3600000,
    );
    date.setUTCMinutes(0, 0, 0);
    return {
      time: date,
      count:
        stats?.activity.find((item) => Date.parse(item.hour) === date.getTime())
          ?.count || 0,
    };
  });
  const maxCount = Math.max(1, ...hours.map((hour) => hour.count));

  function openReviewQueue() {
    setSearch("");
    setFilters({ ...emptyFilters, review: "pending" });
    setPage(0);
    setView("history");
  }
  async function saveReview(verdict: ReviewStatus, note: string) {
    if (!selected) return;
    if (demo) {
      const review = {
        review_status: verdict,
        review_note: note,
        reviewed_at: new Date().toISOString(),
      };
      setSampleReviews((previous) => ({ ...previous, [selected.id]: review }));
      setSelected((previous) =>
        previous ? { ...previous, ...review } : previous,
      );
    } else {
      const response = await fetch(
        `${API}/api/detections/${selected.id}/review`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ verdict, note }),
          signal: AbortSignal.timeout(10000),
        },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error || "Review could not be saved. Please try again.",
        );
      setSelected(result.event);
      setRevision((value) => value + 1);
    }
  }
  function updateFilter(key: keyof Filters, value: string) {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setPage(0);
  }
  function resetFilters() {
    setFilters(emptyFilters);
    setSearch("");
    setPage(0);
    setExportError("");
  }
  function switchMode() {
    const next = !demo;
    setDemo(next);
    setPage(0);
    setCommandResult(null);
    setConfirm(null);
    setCommandPending(false);
    setCooldown(0);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("demo", "1");
    else url.searchParams.delete("demo");
    window.history.replaceState({}, "", url);
  }
  function sendCommand() {
    if (!confirm || !canCommand || busy) return;
    const device = confirm;
    setConfirm(null);
    if (demo) {
      setCommandResult({
        ok: true,
        message: `Preview only: ${device === "horn" ? "horn pulse" : "light toggle"} reviewed. No command was sent.`,
      });
      return;
    }
    if (!socketRef.current?.connected) {
      setCommandResult({
        ok: false,
        message: "Connection lost. No command was sent.",
      });
      return;
    }
    const requestId = crypto.randomUUID();
    requestRef.current = requestId;
    setCommandPending(true);
    setCommandResult(null);
    socketRef.current.emit("manual_trigger", {
      device,
      action: device === "horn" ? "test" : "toggle",
      request_id: requestId,
    });
    commandTimer.current = setTimeout(() => {
      requestRef.current = null;
      setCommandPending(false);
      setCommandResult({
        ok: false,
        message:
          "No server response received. Delivery is unknown; check the device before trying again.",
      });
      setCooldown(Date.now() + 5000);
    }, 8000);
  }
  async function exportHistory() {
    setExporting(true);
    setExportError("");
    try {
      if (demo) {
        const csv = [
          [
            "id",
            "animal",
            "timestamp",
            "confidence",
            "review_status",
            "review_note",
          ],
          ...sampleMatches.map((event) => [
            event.id,
            event.animal,
            event.timestamp,
            event.confidence,
            event.review_status || "pending",
            event.review_note || "",
          ]),
        ]
          .map((row) => row.map(csvCell).join(","))
          .join("\r\n");
        download(
          new Blob([csv], { type: "text/csv;charset=utf-8" }),
          "bear-be-gone-sample-events.csv",
        );
      } else {
        const response = await fetch(
          `${API}/api/detections/export.csv?${query}`,
          { signal: AbortSignal.timeout(30000) },
        );
        if (!response.ok)
          throw new Error("The export failed. Please try again.");
        download(await response.blob(), "bear-be-gone-events.csv");
      }
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : "Could not export events.",
      );
    } finally {
      setExporting(false);
    }
  }
  function controls() {
    return (
      <section className="card controls-card">
        <div className="card-heading">
          <div>
            <span className="eyebrow">MANUAL OVERRIDE</span>
            <h2>Deterrent controls</h2>
          </div>
          <span className="small-icon">
            <Icon name="shield" />
          </span>
        </div>
        <p className="muted control-description">
          {demo
            ? "Try the confirmation flow without sending a command."
            : canCommand
              ? "Commands go to every connected device."
              : "A reporting Pi and command connection are required."}
        </p>
        <div className="control-buttons">
          <button
            disabled={!canCommand || busy}
            onClick={() => setConfirm("horn")}
          >
            <Icon name="horn" />
            <span>Pulse horn</span>
            <Icon name="arrow" size={15} />
          </button>
          <button
            disabled={!canCommand || busy}
            onClick={() => setConfirm("light")}
          >
            <Icon name="light" />
            <span>Toggle lights</span>
            <Icon name="arrow" size={15} />
          </button>
        </div>
        <div className="control-footnote">
          <span className={`dot ${canCommand ? "" : "gray"}`} />
          {demo
            ? "Preview controls · no hardware"
            : commandPending
              ? "Waiting for server response…"
              : coolingDown
                ? "Please wait before another command"
                : `${displayStatus?.commandDevices.length || 0} device(s) listening`}
        </div>
        {commandResult && (
          <p
            className={`command-result ${commandResult.ok ? "success" : "failure"}`}
            role="status"
          >
            {commandResult.message}
          </p>
        )}
      </section>
    );
  }
  function historyTable() {
    return (
      <>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Detection</th>
                <th>
                  Captured at <span className="sort-arrow">↓</span>
                </th>
                <th>Confidence</th>
                <th>Human review</th>
                <th>
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((event) => (
                <tr key={event.id}>
                  <td>
                    <div className="animal-cell">
                      <span
                        className={`animal-icon ${event.animal.toLowerCase() === "bear" ? "is-bear" : ""}`}
                      >
                        <Icon
                          name={
                            event.animal.toLowerCase() === "bear"
                              ? "bear"
                              : "camera"
                          }
                          size={20}
                        />
                      </span>
                      <div>
                        <strong>{event.animal}</strong>
                        <small>Event #{event.id}</small>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className="table-date">
                      {dateTime(event.timestamp)}
                    </span>
                    <small className="table-secondary">
                      {elapsed(event.timestamp, displayNow)}
                    </small>
                  </td>
                  <td>
                    <div className="confidence-cell">
                      <span>{Math.round(event.confidence * 100)}%</span>
                      <span className="mini-track">
                        <i style={{ width: `${event.confidence * 100}%` }} />
                      </span>
                    </div>
                  </td>
                  <td>
                    <span
                      className={`review-badge ${event.review_status || "pending"}`}
                    >
                      {reviewLabels[event.review_status || "pending"]}
                    </span>
                  </td>
                  <td>
                    <button
                      className="row-link"
                      onClick={() => setSelected(event)}
                      aria-label={`View ${event.animal} event ${event.id}`}
                    >
                      <span>Review capture</span>
                      <Icon name="arrow" size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!tableRows.length && (
          <div className="empty-state">
            <span className="empty-icon">
              <Icon name={view === "history" ? "search" : "camera"} size={28} />
            </span>
            <h3>
              {view === "history" &&
              (filters.q ||
                filters.animal ||
                filters.confidence ||
                filters.review ||
                filters.period !== "all")
                ? "No events match your filters"
                : "No detections recorded yet"}
            </h3>
            <p>
              {view === "history"
                ? "Try another search, lower the confidence filter, or choose a wider date range."
                : "Your first saved detection will appear here automatically."}
            </p>
            {view === "history" && (
              <button className="secondary-button" onClick={resetFilters}>
                Clear filters
              </button>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      <a href="#main" className="skip-link">
        Skip to main content
      </a>
      <aside className="sidebar">
        <a
          className="brand"
          aria-label="Bear-Be-Gone overview"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setView("overview");
          }}
        >
          <span className="brand-mark">
            <Icon name="bear" size={27} />
          </span>
          <span>
            Bear-Be-Gone<small>OBSERVE. REVIEW. RESPOND.</small>
          </span>
        </a>
        <div className="workspace-label">YOUR FIELD STATION</div>
        <nav aria-label="Main navigation">
          {(
            [
              { key: "overview", label: "Overview", icon: "grid" },
              { key: "history", label: "Detection history", icon: "history" },
              { key: "system", label: "System status", icon: "pulse" },
              { key: "project", label: "Our progress", icon: "shield" },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              aria-label={item.label}
              title={item.label}
              aria-current={view === item.key ? "page" : undefined}
              className={view === item.key ? "nav-active" : ""}
              onClick={() => setView(item.key)}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {item.key === "history" && stats && (
                <span className="nav-count">{stats.total}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="station-card">
            <span className={`dot ${demo || apiOnline ? "" : "gray"}`} />
            <span>
              {demo ? "Sample station" : "Local station"}
              <small>
                {demo
                  ? "Demonstration data"
                  : apiOnline
                    ? "Server reachable"
                    : "Awaiting connection"}
              </small>
            </span>
            <Icon name="wifi" size={18} />
          </div>
          <button className="about-link" onClick={() => setAbout(true)}>
            <Icon name="info" size={17} />
            About this project
          </button>
          <div className="university">
            <strong>UCONN</strong>
            <span>
              2026–27
              <br />
              CSE 35 + ECE 2721
            </span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            Field station <span>/</span>{" "}
            <strong>
              {view === "overview"
                ? "Overview"
                : view === "history"
                  ? "Detection history"
                  : view === "project"
                    ? "Our progress"
                    : "System status"}
            </strong>
          </div>
          <div className="topbar-actions">
            <span
              className={`connection-pill ${demo || socketConnected ? "connected" : ""}`}
            >
              <span className="dot" />
              {demo
                ? "Sample mode"
                : socketConnected
                  ? "Live updates connected"
                  : "Live updates disconnected"}
            </span>
            <button className="mode-button" onClick={switchMode}>
              {demo ? "Switch to live" : "Try sample mode"}
              <Icon name="arrow" size={14} />
            </button>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          <div
            className={`page-heading ${view === "overview" ? "overview-heading" : ""}`}
          >
            <div>
              <span className="eyebrow">
                {view === "project"
                  ? "OUR NEXT CHAPTER"
                  : "WILDLIFE AWARENESS, AT A GLANCE"}
              </span>
              <h1>
                {view === "overview" ? (
                  <>
                    Know what’s
                    <br />
                    <em>out there.</em>
                  </>
                ) : view === "history" ? (
                  "Detection history"
                ) : view === "project" ? (
                  "Made to move forward."
                ) : (
                  "A healthy system starts here."
                )}
              </h1>
              <p>
                {view === "overview"
                  ? "Your field station for wildlife activity, thoughtful review, and a system you can keep an eye on."
                  : view === "history"
                    ? "Find, inspect, and export the detections saved by your system."
                    : view === "project"
                      ? "A look at the improvements behind our 2026–27 software preview."
                      : "Know when your device last checked in—and what still needs attention."}
              </p>
            </div>
            <div className="heading-actions">
              {view === "project" ? (
                <button
                  className="secondary-button"
                  onClick={() => window.print()}
                >
                  <Icon name="download" size={17} />
                  Print project summary
                </button>
              ) : view === "history" ? (
                <button
                  className="primary-button"
                  disabled={
                    exporting ||
                    invalidDates ||
                    !resultCount ||
                    (!demo && Boolean(historyError))
                  }
                  onClick={() => void exportHistory()}
                >
                  <Icon name="download" size={17} />
                  {exporting ? "Exporting…" : "Export CSV"}
                </button>
              ) : (
                <button
                  className="secondary-button"
                  onClick={() => {
                    if (!demo) setRevision((value) => value + 1);
                  }}
                  disabled={demo}
                >
                  <Icon name="refresh" size={16} />
                  Refresh
                </button>
              )}
            </div>
          </div>
          {demo ? (
            <div className="notice sample-notice">
              <span className="notice-icon">
                <Icon name="info" size={18} />
              </span>
              <div>
                <strong>You’re exploring sample data.</strong>
                <span>
                  {" "}
                  Images are illustrations. Controls never send commands in this
                  mode.
                </span>
              </div>
              <span className="notice-label">PREVIEW</span>
            </div>
          ) : loadError ? (
            <div className="notice error-notice" role="status">
              <Icon name="wifi" />
              <div>
                <strong>Server connection unavailable.</strong>
                <span> {loadError} Displayed records may be out of date.</span>
              </div>
              <button onClick={() => setRevision((value) => value + 1)}>
                Retry
              </button>
            </div>
          ) : !socketConnected ? (
            <div className="notice" role="status">
              <Icon name="info" />
              <div>
                <strong>Live updates are reconnecting.</strong>
                <span> Saved data refreshes every 15 seconds.</span>
              </div>
            </div>
          ) : null}
          {(view === "overview" || view === "system") && (
            <div className="metrics-grid">
              <article className="metric">
                <div className="metric-top">
                  Recorded events
                  <Icon name="history" size={18} />
                </div>
                <strong>{stats ? stats.total.toLocaleString() : "—"}</strong>
                <span>All saved detections</span>
              </article>
              <article className="metric">
                <div className="metric-top">
                  Bears detected
                  <Icon name="bear" size={19} />
                </div>
                <strong>
                  {stats ? stats.bearLast24h : "—"}
                  <small> / 24h</small>
                </strong>
                <span>Model classifications, not confirmations</span>
              </article>
              <article className="metric">
                <div className="metric-top">
                  Device health
                  <Icon name="pulse" size={18} />
                </div>
                <strong
                  className={`health-value ${deviceState === "online" ? "healthy" : ""}`}
                >
                  <span
                    className={`dot ${deviceState === "online" ? "" : "amber"}`}
                  />
                  {deviceState === "online"
                    ? "Online"
                    : deviceState === "stale"
                      ? "Overdue"
                      : "Unknown"}
                </strong>
                <span>
                  {demo
                    ? "Sample health report"
                    : telemetry
                      ? `Last report ${elapsed(telemetry.received_at, displayNow).toLowerCase()}`
                      : "No health report received"}
                </span>
              </article>
              <article className="metric review-metric">
                <div className="metric-top">
                  Awaiting a second look
                  <Icon name="check" size={18} />
                </div>
                <strong>{stats?.pendingReview ?? "—"}</strong>
                <button className="metric-link" onClick={openReviewQueue}>
                  Open review queue
                  <Icon name="arrow" size={14} />
                </button>
              </article>
            </div>
          )}
          {view === "overview" && (
            <>
              <div className="overview-grid">
                <section className="card latest-card">
                  <div className="card-heading">
                    <div>
                      <span className="eyebrow">LATEST CAPTURE</span>
                      <h2>
                        {latest
                          ? `${latest.animal} detected`
                          : "Your latest detection"}
                      </h2>
                    </div>
                    {latest ? (
                      <span className="confidence-badge">
                        {Math.round(latest.confidence * 100)}% confidence
                      </span>
                    ) : (
                      <span className="neutral-badge">No capture yet</span>
                    )}
                  </div>
                  <button
                    className="capture-button"
                    disabled={!latest}
                    onClick={() => setSelected(latest)}
                    aria-label="Open latest detection details"
                  >
                    <Capture
                      key={`${demo}-${latest?.id}`}
                      event={latest}
                      demo={demo}
                    />
                    {latest && (
                      <span className="image-expand">
                        <Icon name="camera" size={15} />
                        Inspect capture
                      </span>
                    )}
                  </button>
                  <div className="capture-footer">
                    <div>
                      <Icon name="clock" size={16} />
                      <span>
                        {latest
                          ? dateTime(latest.timestamp)
                          : "No event timestamp"}
                      </span>
                    </div>
                    <span className="record-label">
                      Saved image · not a video feed
                    </span>
                  </div>
                </section>
                <div className="overview-rail">
                  <section className="card activity-card">
                    <div className="card-heading">
                      <div>
                        <span className="eyebrow">LAST 24 HOURS</span>
                        <h2>Detection activity</h2>
                      </div>
                      <span className="activity-total">
                        {stats?.last24h ?? "—"}
                        <small>events</small>
                      </span>
                    </div>
                    <div
                      className="bar-chart"
                      role="img"
                      aria-label={`Hourly detection activity. ${stats?.last24h ?? 0} events in the last 24 hours.`}
                    >
                      {hours.map((hour, index) => (
                        <div
                          className="bar-column"
                          key={index}
                          title={`${hour.time.toLocaleTimeString([], { hour: "numeric" })}: ${hour.count} event(s)`}
                        >
                          <div
                            className={`bar ${hour.count ? "" : "empty-bar"}`}
                            style={{
                              height: `${hour.count ? Math.max(12, (hour.count / maxCount) * 100) : 4}%`,
                            }}
                          />
                        </div>
                      ))}
                    </div>
                    <div className="chart-axis">
                      <span>24h ago</span>
                      <span>12h ago</span>
                      <span>Now</span>
                    </div>
                  </section>
                  {controls()}
                </div>
              </div>
              <section className="review-callout">
                <div className="callout-icon">
                  <Icon name="check" size={24} />
                </div>
                <div>
                  <span className="eyebrow">A SECOND LOOK MATTERS</span>
                  <h2>Every capture is a chance to learn.</h2>
                  <p>
                    Review the image, record what you see, and leave a useful
                    note for the next round of model evaluation.
                  </p>
                </div>
                <button className="primary-button" onClick={openReviewQueue}>
                  Review captures
                  <Icon name="arrow" size={17} />
                </button>
              </section>
              <section className="card history-card">
                <div className="card-heading">
                  <div>
                    <span className="eyebrow">ACTIVITY LOG</span>
                    <h2>A record of what passed by.</h2>
                  </div>
                  <button
                    className="text-button"
                    onClick={() => setView("history")}
                  >
                    View all history
                    <Icon name="arrow" size={15} />
                  </button>
                </div>
                {historyTable()}
              </section>
            </>
          )}
          {view === "history" && (
            <section className="card history-card">
              <div className="history-tabs" aria-label="Filter by human review">
                <span>HUMAN REVIEW</span>
                {[
                  { value: "", label: "All captures" },
                  { value: "pending", label: "Needs review" },
                  { value: "confirmed_bear", label: "Bear present" },
                  { value: "not_bear", label: "No bear" },
                ].map((item) => (
                  <button
                    key={item.value}
                    aria-pressed={filters.review === item.value}
                    className={filters.review === item.value ? "active" : ""}
                    onClick={() => updateFilter("review", item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="filter-bar">
                <div className="search-field">
                  <Icon name="search" size={19} />
                  <label className="sr-only" htmlFor="event-search">
                    Search detections
                  </label>
                  <input
                    id="event-search"
                    placeholder="Search labels, dates, or review notes…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {search && (
                    <button
                      className="icon-button"
                      onClick={() => setSearch("")}
                      aria-label="Clear search"
                    >
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </div>
                <label className="select-field">
                  <span>Animal</span>
                  <select
                    value={filters.animal}
                    onChange={(e) => updateFilter("animal", e.target.value)}
                  >
                    <option value="">All animals</option>
                    {availableAnimals.map((animal) => (
                      <option key={animal}>{animal}</option>
                    ))}
                  </select>
                </label>
                <label className="select-field">
                  <span>Confidence</span>
                  <select
                    value={filters.confidence}
                    onChange={(e) => updateFilter("confidence", e.target.value)}
                  >
                    <option value="">Any confidence</option>
                    <option value="0.5">50% and above</option>
                    <option value="0.7">70% and above</option>
                    <option value="0.9">90% and above</option>
                  </select>
                </label>
                <label className="select-field">
                  <span>Time range</span>
                  <select
                    value={filters.period}
                    onChange={(e) => updateFilter("period", e.target.value)}
                  >
                    <option value="all">All time</option>
                    <option value="day">Last 24 hours</option>
                    <option value="week">Last 7 days</option>
                    <option value="custom">Custom dates</option>
                  </select>
                </label>
              </div>
              {filters.period === "custom" && (
                <div className="custom-dates">
                  <label>
                    From
                    <input
                      aria-label="From date"
                      type="date"
                      value={filters.from}
                      onChange={(e) => updateFilter("from", e.target.value)}
                    />
                  </label>
                  <label>
                    Through
                    <input
                      aria-label="Through date"
                      type="date"
                      value={filters.to}
                      onChange={(e) => updateFilter("to", e.target.value)}
                    />
                  </label>
                  {invalidDates && (
                    <span className="error-text">
                      The end date must be on or after the start date.
                    </span>
                  )}
                </div>
              )}
              <div className="results-heading">
                <span>
                  {!demo && loading
                    ? "Loading detections…"
                    : `${resultCount.toLocaleString()} ${resultCount === 1 ? "event" : "events"} found`}
                  {demo && " · sample data"}
                </span>
                <button className="text-button" onClick={resetFilters}>
                  Reset filters
                </button>
              </div>
              {(exportError || (!demo && historyError)) && (
                <p className="inline-error" role="alert">
                  {exportError || historyError}
                </p>
              )}
              {!invalidDates && historyTable()}
              <div className="pagination">
                <span>
                  {resultCount
                    ? `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, resultCount)} of ${resultCount}`
                    : "0 events"}
                  <small>Newest captures first</small>
                </span>
                <div>
                  <button
                    className="secondary-button"
                    disabled={page === 0 || invalidDates}
                    onClick={() => setPage((value) => value - 1)}
                  >
                    Previous
                  </button>
                  <button
                    className="secondary-button"
                    disabled={
                      (page + 1) * PAGE_SIZE >= resultCount || invalidDates
                    }
                    onClick={() => setPage((value) => value + 1)}
                  >
                    Next
                    <Icon name="arrow" size={14} />
                  </button>
                </div>
              </div>
            </section>
          )}
          {view === "system" && (
            <>
              <section className="card system-card">
                <div className="card-heading">
                  <div>
                    <span className="eyebrow">RASPBERRY PI</span>
                    <h2>Device health</h2>
                  </div>
                  <span
                    className={`status-label ${deviceState === "online" ? "healthy" : ""}`}
                  >
                    <span className="dot" />
                    {deviceLabels[deviceState]}
                  </span>
                </div>
                <p className="muted">
                  {demo
                    ? "These readings are sample values for reviewing the dashboard."
                    : "Readings come from the latest health report. Reports become overdue after 45 seconds."}
                </p>
                <div className="health-grid">
                  {[
                    {
                      label: "CPU temperature",
                      value: number(telemetry?.cpu_temp, "°C"),
                      percent: Math.max(
                        0,
                        Math.min(100, telemetry?.cpu_temp || 0),
                      ),
                      hint: "Reported processor temperature",
                      warn: (telemetry?.cpu_temp || 0) > 75,
                    },
                    {
                      label: "CPU usage",
                      value: number(telemetry?.cpu_usage, "%"),
                      percent: telemetry?.cpu_usage || 0,
                      hint: "Current processing load",
                      warn: (telemetry?.cpu_usage || 0) > 90,
                    },
                    {
                      label: "Memory usage",
                      value: telemetry?.memory_total
                        ? `${((telemetry.memory_used || 0) / 1024 ** 3).toFixed(1)} / ${(telemetry.memory_total / 1024 ** 3).toFixed(0)} GB`
                        : "—",
                      percent: telemetry?.memory_total
                        ? ((telemetry.memory_used || 0) /
                            telemetry.memory_total) *
                          100
                        : 0,
                      hint: "Used / total memory",
                      warn: Boolean(
                        telemetry?.memory_total &&
                        (telemetry.memory_used || 0) / telemetry.memory_total >
                          0.9,
                      ),
                    },
                    {
                      label: "Storage used",
                      value: number(telemetry?.disk_usage, "%"),
                      percent: telemetry?.disk_usage || 0,
                      hint: "Space used on the device",
                      warn: (telemetry?.disk_usage || 0) > 85,
                    },
                  ].map((item) => (
                    <article key={item.label} className="health-item">
                      <span>{item.label}</span>
                      <strong>{item.value}</strong>
                      <div
                        className={`health-track ${item.warn ? "warning-track" : ""}`}
                      >
                        <i
                          style={{
                            width: `${Math.max(0, Math.min(100, item.percent))}%`,
                          }}
                        />
                      </div>
                      <small>{item.hint}</small>
                    </article>
                  ))}
                </div>
                <div className="device-info">
                  <div>
                    <span>Device uptime</span>
                    <strong>{uptime(telemetry?.uptime, displayNow)}</strong>
                  </div>
                  <div>
                    <span>Last health report</span>
                    <strong>
                      {telemetry
                        ? dateTime(telemetry.received_at)
                        : "No report received"}
                    </strong>
                  </div>
                  <div>
                    <span>Live updates</span>
                    <strong>
                      {demo
                        ? "Sample mode"
                        : socketConnected
                          ? "Connected"
                          : "Disconnected"}
                    </strong>
                  </div>
                </div>
              </section>
              <div className="system-bottom">
                {controls()}
                <section className="card connection-card">
                  <span className="eyebrow">CONNECTION DETAILS</span>
                  <h2>Know what’s connected.</h2>
                  <dl>
                    <div>
                      <dt>Server</dt>
                      <dd>
                        {demo
                          ? "Sample server"
                          : apiOnline
                            ? "Reachable"
                            : "Unreachable"}
                      </dd>
                    </div>
                    <div>
                      <dt>Command listeners</dt>
                      <dd>
                        {demo
                          ? "1 sample device"
                          : displayStatus?.commandDevices.join(", ") ||
                            "None connected"}
                      </dd>
                    </div>
                    <div>
                      <dt>Hardware confirmation</dt>
                      <dd>Not available</dd>
                    </div>
                    <div>
                      <dt>Last successful refresh</dt>
                      <dd>
                        {demo
                          ? "Sample mode"
                          : lastSync
                            ? dateTime(lastSync)
                            : "Not yet connected"}
                      </dd>
                    </div>
                  </dl>
                  <p className="muted">
                    <Icon name="info" size={16} />A queued command means the
                    server accepted it. It does not confirm that the horn or
                    lights activated.
                  </p>
                </section>
              </div>
            </>
          )}
          {view === "project" && <ProjectProgress />}
          <footer className="page-footer">
            <button className="footer-about" onClick={() => setAbout(true)}>
              <Icon name="shield" size={14} />
              Bear-Be-Gone · UConn Senior Design
            </button>
            <span>
              {demo
                ? "Sample data · no live hardware"
                : lastSync
                  ? `Updated ${elapsed(lastSync, now).toLowerCase()}`
                  : "Waiting for server connection"}
            </span>
          </footer>
        </main>
      </div>
      {selected && (
        <Modal
          title={`Detection #${selected.id}`}
          wide
          onClose={() => setSelected(null)}
        >
          <div className="capture-review-layout">
            <div className="capture-review-image">
              <Capture
                key={`${demo}-${selected.id}`}
                event={selected}
                demo={demo}
                large
              />
              <div className="detail-grid">
                <div>
                  <span>Model prediction</span>
                  <strong>{selected.animal}</strong>
                </div>
                <div>
                  <span>Model confidence</span>
                  <strong>{Math.round(selected.confidence * 100)}%</strong>
                </div>
                <div>
                  <span>Captured at</span>
                  <strong>
                    {new Date(selected.timestamp).toLocaleString()}
                  </strong>
                  <small>
                    {Intl.DateTimeFormat().resolvedOptions().timeZone}
                  </small>
                </div>
                <div>
                  <span>Deterrent activation</span>
                  <strong>Unconfirmed</strong>
                </div>
              </div>
              <p className="detail-note">
                <Icon name="info" size={17} />
                {demo
                  ? "Illustrated sample capture. This is not a wildlife test result."
                  : "Model predictions and human observations are recorded separately. Physical deterrent activation is unconfirmed."}
              </p>
            </div>
            <EventReview
              key={`${demo}-${selected.id}`}
              event={selected}
              demo={demo}
              onSave={saveReview}
            />
          </div>
          <div className="modal-actions">
            <button
              className="secondary-button"
              onClick={() => setSelected(null)}
            >
              Close details
            </button>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={
            confirm === "horn" ? "Send a horn pulse?" : "Toggle the lights?"
          }
          onClose={() => setConfirm(null)}
        >
          <div className="confirm-icon">
            <Icon name={confirm} size={30} />
          </div>
          <p className="confirm-copy">
            {demo
              ? "You are in sample mode. This previews the confirmation only; no hardware command will be sent."
              : confirm === "horn"
                ? `This requests a horn pulse on all ${displayStatus?.commandDevices.length || 0} connected device(s). The pulse duration comes from each device’s configuration.`
                : `This requests a light toggle on all ${displayStatus?.commandDevices.length || 0} connected device(s). The current physical light state is unknown.`}
          </p>
          <p className="detail-note">
            <Icon name="info" size={17} />
            The server can confirm queuing only. Hardware activation remains
            unconfirmed.
          </p>
          <div className="modal-actions">
            <button
              className="secondary-button"
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
            <button
              className="primary-button"
              disabled={!canCommand || busy}
              onClick={sendCommand}
            >
              {demo ? "Try preview control" : "Send command"}
            </button>
          </div>
        </Modal>
      )}
      {about && (
        <Modal title="About Bear-Be-Gone" onClose={() => setAbout(false)}>
          <p className="confirm-copy">
            A UConn senior design project exploring automated bear detection and
            deterrence. The system connects a camera and Raspberry Pi detector
            to a server and monitoring dashboard.
          </p>
          <div className="about-team">
            <strong>CSE Team 35</strong>
            <p>
              Andy Vo · Jason Grewal · Khaled Khan · Amareen Singh · Parth
              Sachdev
            </p>
            <strong>Hardware collaboration</strong>
            <p>ECE Team 2721</p>
            <strong>Sponsor</strong>
            <p>Holly Beum · Interface Technologies</p>
          </div>
          <p className="detail-note">
            This project builds on the previous team’s prototype. Detecting an
            animal and successfully deterring it are separate outcomes.
          </p>
        </Modal>
      )}
    </div>
  );
}
