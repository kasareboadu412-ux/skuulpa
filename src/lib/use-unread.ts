"use client";

import { useEffect, useState } from "react";

const CHANGED = "skuulr:messages-changed";
/** Say that messages were read, so the number in the menu is refreshed now. */
export const messagesChanged = () => window.dispatchEvent(new Event(CHANGED));

/** How many conversations have something new: on opening, then every minute. null = don't ask. */
export function useUnread(url: string | null): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!url) return;
    const load = async () => {
      try {
        const res = await fetch(`${url}?unread=1`);
        if (res.ok) setUnread((await res.json()).unread ?? 0);
      } catch { /* offline: try again next time */ }
    };
    void load();
    const timer = setInterval(load, 60_000);
    window.addEventListener(CHANGED, load);
    return () => { clearInterval(timer); window.removeEventListener(CHANGED, load); };
  }, [url]);
  return unread;
}
