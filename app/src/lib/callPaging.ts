// Pages of tiles in large group calls, and how tall each shown video is (the media server sends
// only the videos on screen, each in the layer its tile needs: store/groupCalls.ts
// `setGroupVisibleTiles`).

/** Tiles per grid page (ours included on the first). */
export const PAGE_SIZE = 9;
/** Tiles in the speaker view's strip whose video is requested (the rest show avatars). */
export const STRIP_VIDEOS = 6;

export function pageCount(tiles: number, size = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(tiles / size));
}

/** The tiles of one page (the page is clamped to the ones that exist). */
export function pageOf<T>(tiles: T[], page: number, size = PAGE_SIZE): T[] {
  const p = Math.min(Math.max(0, page), pageCount(tiles.length, size) - 1);
  return tiles.slice(p * size, p * size + size);
}

/** Height in device pixels of each tile of a grid of `n` tiles in a `height` CSS px area. */
export function gridTileHeight(n: number, height: number, dpr: number): number {
  const cols = Math.ceil(Math.sqrt(Math.max(1, n)));
  const rows = Math.ceil(Math.max(1, n) / cols);
  return Math.round((height / rows) * dpr);
}

/** What to ask the media server for: tile key -> height in device pixels, only for videos that
 *  are on (`withVideo`) and on screen. */
export function visibleTiles(opts: {
  layout: "grid" | "speaker";
  /** Grid: the tiles of the current page; speaker: the strip, in order. */
  shown: string[];
  /** Speaker view: the large tile. */
  main: string | null;
  withVideo: (key: string) => boolean;
  viewportHeight: number;
  dpr: number;
}): Record<string, number> {
  const out: Record<string, number> = {};
  const area = opts.viewportHeight * 0.7;
  if (opts.layout === "speaker" && opts.main) {
    if (opts.withVideo(opts.main)) out[opts.main] = Math.round(area * opts.dpr);
    for (const k of opts.shown.filter(opts.withVideo).slice(0, STRIP_VIDEOS)) out[k] = Math.round(110 * opts.dpr);
    return out;
  }
  const h = gridTileHeight(opts.shown.length, area, opts.dpr);
  for (const k of opts.shown) if (opts.withVideo(k)) out[k] = h;
  return out;
}
