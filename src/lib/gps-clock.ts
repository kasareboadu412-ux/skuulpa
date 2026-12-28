"use client";

export interface ClockResult {
  ok: boolean;
  error?: string;
  time?: string;
  data?: {
    clock_in_time: string | null;
    clock_out_time: string | null;
    is_late: boolean;
    late_minutes?: number | null;
  };
}

export interface TodayClock {
  clock_in_time: string | null;
  clock_out_time: string | null;
  is_late?: boolean;
}

/** Fired on window whenever the teacher clocks in or out, so every clock display updates. */
export const CLOCK_EVENT = "skuulr:clock-changed";

export function announceClockChange(today: TodayClock): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<TodayClock>(CLOCK_EVENT, { detail: today }));
}

/** Run `fn` whenever the teacher clocks in or out anywhere in the portal. Returns an unsubscribe. */
export function onClockChange(fn: (today: TodayClock) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<TodayClock>).detail);
  window.addEventListener(CLOCK_EVENT, handler);
  return () => window.removeEventListener(CLOCK_EVENT, handler);
}

/**
 * Clock the signed-in teacher in or out. Always goes through
 * /api/teachers/clockin, which enforces the school's GPS fence.
 */
export function clockWithGps(type: "in" | "out"): Promise<ClockResult> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ ok: false, error: "Your browser does not support GPS. Please update your browser." });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await fetch("/api/teachers/clockin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type, lat: pos.coords.latitude, lng: pos.coords.longitude }),
          });
          const json = await res.json();
          if (!res.ok) {
            resolve({ ok: false, error: json.error ?? `Failed to clock ${type}.` });
            return;
          }
          if (json.data) announceClockChange(json.data);
          resolve({ ok: true, time: json.time, data: json.data });
        } catch {
          resolve({ ok: false, error: "Network error. Please try again." });
        }
      },
      (err) => {
        resolve({
          ok: false,
          error:
            err.code === 1
              ? "Location permission denied. Please allow location access and try again."
              : err.code === 2
                ? "Unable to determine location. Move to an open area and try again."
                : "Location timed out. Please try again.",
        });
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}
