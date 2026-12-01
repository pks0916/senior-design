import { summaryOf } from "./domain";
import type { DetectionEvent, DeviceStatus } from "./domain";

export function sampleData(now: number) {
  const animals = [
    "Bear",
    "Person",
    "Bear",
    "Dog",
    "Bear",
    "Bear",
    "Person",
    "Dog",
  ];
  const events: DetectionEvent[] = Array.from({ length: 36 }, (_, i) => ({
    id: 1036 - i,
    animal: animals[i % animals.length],
    timestamp: new Date(
      now - (i === 0 ? 7 * 60000 : (i * 47 + 7) * 60000),
    ).toISOString(),
    confidence: [0.96, 0.91, 0.87, 0.72, 0.93, 0.68, 0.94, 0.82][i % 8],
    image_url:
      animals[i % animals.length] === "Bear" ? "/sample-capture.svg" : "",
    deterrent: "Unconfirmed",
  }));
  const status: DeviceStatus = {
    serverTime: new Date(now).toISOString(),
    commandDevices: ["sample-pi"],
    telemetry: {
      cpu_temp: 48.2,
      cpu_usage: 24,
      memory_used: 1.3 * 1024 ** 3,
      memory_total: 4 * 1024 ** 3,
      disk_usage: 32,
      uptime: new Date(
        now - (2 * 86400 + 7 * 3600 + 14 * 60) * 1000,
      ).toISOString(),
      received_at: new Date(now).toISOString(),
    },
  };
  return { events, status, summary: summaryOf(events, now) };
}
