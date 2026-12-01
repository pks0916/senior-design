import test from "node:test";
import assert from "node:assert/strict";
import {
  csvCell,
  emptyFilters,
  filterEvents,
  filterParams,
  safeImageUrl,
  summaryOf,
  telemetryState,
  uptime,
} from "../src/lib/domain.ts";
const now = Date.parse("2026-11-27T20:00:00Z");
const event = {
  id: 1,
  animal: "Bear",
  timestamp: "2026-11-27T19:00:00Z",
  confidence: 0.95,
  image_url: "/static/bear.png",
  deterrent: "Unconfirmed",
};
test("device reports become stale after 45 seconds and missing data is unknown", () => {
  assert.equal(telemetryState(true, "2026-11-27T19:59:30Z", now), "online");
  assert.equal(telemetryState(true, "2026-11-27T19:59:00Z", now), "stale");
  assert.equal(telemetryState(true, undefined, now), "waiting");
  assert.equal(telemetryState(false, event.timestamp, now), "disconnected");
});
test("uptime is elapsed time, with invalid and future timestamps handled", () => {
  assert.equal(uptime("2026-11-25T18:00:00Z", now), "2d 2h");
  assert.equal(uptime("bad", now), "Unavailable");
  assert.equal(uptime("2027-01-01", now), "Unavailable");
});
test("filters combine search, animal, confidence, and date range", () => {
  const params = filterParams(
    {
      ...emptyFilters,
      q: "bear",
      animal: "Bear",
      confidence: ".9",
      period: "day",
    },
    now,
  );
  const events = [
    event,
    { ...event, id: 2, confidence: 0.6 },
    { ...event, id: 3, animal: "Dog" },
    { ...event, id: 4, timestamp: "2026-11-20T00:00:00Z" },
  ];
  assert.deepEqual(
    filterEvents(events, params).map((item) => item.id),
    [1],
  );
});
test("custom end dates include the whole selected day", () => {
  const params = filterParams(
    { ...emptyFilters, period: "custom", from: "2026-11-27", to: "2026-11-27" },
    now,
  );
  const end = new Date(params.get("until")!);
  assert.equal(end.getDate(), 28);
  assert.equal(end.getHours(), 0);
});
test("export cells quote CSV punctuation and neutralize spreadsheet formulas", () => {
  assert.equal(csvCell("Bear, cub"), '"Bear, cub"');
  assert.equal(csvCell("=1+1"), '"\'=1+1"');
  assert.equal(csvCell('Bear "cub"'), '"Bear ""cub"""');
});
test("image URLs allow HTTP and HTTPS only", () => {
  assert.equal(
    safeImageUrl("/static/bear.png", "http://localhost:5000"),
    "http://localhost:5000/static/bear.png",
  );
  assert.equal(safeImageUrl("javascript:alert(1)", "http://localhost"), "");
  assert.equal(safeImageUrl("data:text/html,bad", "http://localhost"), "");
});
test("summary excludes old detections from daily counts", () => {
  const result = summaryOf(
    [
      event,
      { ...event, id: 2, animal: "Dog" },
      { ...event, id: 3, timestamp: "2026-11-20T00:00:00Z" },
    ],
    now,
  );
  assert.equal(result.total, 3);
  assert.equal(result.last24h, 2);
  assert.equal(result.bearLast24h, 1);
  assert.equal(
    result.activity.reduce((sum, item) => sum + item.count, 0),
    2,
  );
});

test("human review is separate from the model prediction and participates in filters", () => {
  const reviewed = {
    ...event,
    review_status: "not_bear" as const,
    review_note: "Dog",
  };
  const params = filterParams(
    { ...emptyFilters, review: "not_bear", animal: "Bear" },
    now,
  );
  assert.equal(filterEvents([event, reviewed], params).length, 1);
  assert.equal(reviewed.animal, "Bear");
  params.set("q", "dog");
  assert.equal(filterEvents([event, reviewed], params).length, 1);
  const stats = summaryOf([event, reviewed], now);
  assert.equal(stats.pendingReview, 1);
  assert.equal(stats.reviewed, 1);
  assert.equal(stats.confirmedBears, 0);
  assert.equal(stats.bearLast24h, 2);
});
