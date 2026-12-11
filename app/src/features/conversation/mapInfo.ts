// What our server says about its map tiles (docs/API.md "Map tiles"): kept apart from maps.tsx
// so that message bubbles know it without loading leaflet.

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { MapInfo } from "../../lib/types";

let infoPromise: Promise<MapInfo> | null = null;
/** What our server says about its tiles (asked once per run). */
export function mapInfo(): Promise<MapInfo> {
  infoPromise ??= api.mapInfo().catch(() => {
    infoPromise = null;
    return { available: false, max_zoom: 0, attribution: "" };
  });
  return infoPromise;
}

export function useMapInfo(): MapInfo | null {
  const [info, setInfo] = useState<MapInfo | null>(null);
  useEffect(() => {
    let alive = true;
    void mapInfo().then((i) => alive && setInfo(i));
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

