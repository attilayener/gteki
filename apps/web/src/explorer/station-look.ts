import type { StationLook } from "@gteki/scene-api";
import { tokyoHour } from "../../../../stations/ikebukuro/scene/time-band.ts";

export function resolveStationLook(params: URLSearchParams, now = new Date()): StationLook | undefined {
  if (params.get("next") === "1") return;
  const look = params.get("look");
  if (look === "day" || look === "anime") return "day";
  if (look === "night" || look === "dusk") return "night";
  if (look === "legacy") return;
  const band = params.get("qaTimeBand");
  if (band === "morning" || band === "midday" || band === "day" || band === "afternoon") return "day";
  if (band === "evening" || band === "night" || band === "dusk") return "night";
  const hour = tokyoHour(now);
  return hour >= 6 && hour < 18 ? "day" : "night";
}
