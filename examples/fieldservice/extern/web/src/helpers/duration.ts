import type { DurationFn } from "@/lib/_extern/duration.signature";

export const duration: DurationFn = (minutes) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
};
