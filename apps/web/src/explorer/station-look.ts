import type { StationLook } from "@gteki/scene-api";

export function resolveStationLook(params: URLSearchParams, now = new Date()): StationLook | undefined {
  if (params.get("next") === "1") return;
  const look = params.get("look");
  if (look === "day" || look === "anime") return "day";
  if (look === "night" || look === "dusk") return "night";
  if (look !== "v2" && look !== "auto") return;
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo", hour: "numeric", hourCycle: "h23",
  }).format(now));
  return hour >= 6 && hour < 18 ? "day" : "night";
}
