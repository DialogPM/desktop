// Leaflet maps (lazy loaded: leaflet is only fetched when a location is shown).
//
// Tiles never come from a third-party tile server: they come through our own server
// (GET /v1/tiles/..., docs/API.md "Map tiles"), fetched by the core over IPC (map_tile),
// anonymously. The small map of a location message asks only for the four tiles around the
// point (`bubbleView`), so even our server learns "somewhere in these ~2 km", not the point.

import L from "leaflet";
import { useEffect, useMemo } from "react";
import { MapContainer, Marker, useMap, useMapEvents } from "react-leaflet";
import { api } from "../../lib/api";
import type { MapInfo } from "../../lib/types";
import { useMapInfo } from "./mapInfo";

/** Zoom of the small map of a location message; its tiles are the 2x2 block of the tile of the point one level up. */
const BUBBLE_ZOOM = 15;
const MAX_ZOOM = 19;

const tileUrls = new Map<string, Promise<string>>();
const MAX_TILES = 300;

function tileUrl(z: number, x: number, y: number): Promise<string> {
  const key = `${z}/${x}/${y}`;
  let p = tileUrls.get(key);
  if (!p) {
    p = api.mapTile({ z, x, y }).then((b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    });
    p.catch(() => tileUrls.delete(key));
    tileUrls.set(key, p);
    if (tileUrls.size > MAX_TILES) {
      const oldest = tileUrls.keys().next().value;
      if (oldest !== undefined) {
        const gone = tileUrls.get(oldest);
        tileUrls.delete(oldest);
        // Leaflet keeps its own <img> elements: revoking later does not blank tiles on screen.
        void gone?.then((u) => window.setTimeout(() => URL.revokeObjectURL(u), 60_000), () => undefined);
      }
    }
  }
  return p;
}

/** A Leaflet layer whose tiles come from the core (our server), never from a URL of its own. */
const ServerTiles = L.GridLayer.extend({
  createTile(this: L.GridLayer, coords: L.Coords, done: L.DoneCallback) {
    const img = document.createElement("img");
    img.alt = "";
    img.setAttribute("role", "presentation");
    const n = 2 ** coords.z;
    if (coords.y < 0 || coords.y >= n) {
      window.setTimeout(() => done(undefined, img), 0);
      return img;
    }
    const x = ((coords.x % n) + n) % n;
    tileUrl(coords.z, x, coords.y).then(
      (url) => {
        img.onload = () => done(undefined, img);
        img.onerror = () => done(new Error("tile"), img);
        img.src = url;
      },
      (e: unknown) => done(e instanceof Error ? e : new Error("tile"), img),
    );
    return img;
  },
}) as unknown as new (options: L.GridLayerOptions) => L.GridLayer;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The tile layer of a map; `bounds` limits what may be asked for. */
function Tiles({ info, bounds }: { info: MapInfo; bounds?: L.LatLngBounds }) {
  const map = useMap();
  useEffect(() => {
    const layer = new ServerTiles({
      tileSize: 256,
      minZoom: 0,
      maxZoom: MAX_ZOOM,
      maxNativeZoom: Math.max(0, Math.min(info.max_zoom, MAX_ZOOM)),
      attribution: escapeHtml(info.attribution),
      keepBuffer: 0,
      ...(bounds ? { bounds } : {}),
    });
    layer.addTo(map);
    return () => {
      layer.remove();
    };
  }, [map, info, bounds]);
  return null;
}

/**
 * Where the small map of a location message looks: inside the 2x2 block of zoom-15 tiles that
 * makes up the zoom-14 tile of the point, as close to centred on the point as the block allows.
 * Its tiles say where the block is, not where in it the point is.
 */
export function bubbleView(lat: number, lng: number, width: number, height: number): { center: L.LatLng; bounds: L.LatLngBounds } {
  const crs = L.CRS.EPSG3857;
  const p = crs.latLngToPoint(L.latLng(lat, lng), BUBBLE_ZOOM);
  const bx = Math.floor(p.x / 512) * 512;
  const by = Math.floor(p.y / 512) * 512;
  const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi));
  const cx = clamp(p.x, bx + width / 2, bx + 512 - width / 2);
  const cy = clamp(p.y, by + height / 2, by + 512 - height / 2);
  // A pixel inside the block on each side, so that no neighbouring tile is asked for.
  const nw = crs.pointToLatLng(L.point(bx + 1, by + 1), BUBBLE_ZOOM);
  const se = crs.pointToLatLng(L.point(bx + 511, by + 511), BUBBLE_ZOOM);
  return { center: crs.pointToLatLng(L.point(cx, cy), BUBBLE_ZOOM), bounds: L.latLngBounds(nw, se) };
}

// The design's pin: a white disc with the "mappin" icon.
const PIN_SVG =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><path d="M12 7.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z"/></svg>';

const pinIcon = L.divIcon({
  className: "",
  html: `<div class="map-pin">${PIN_SVG}</div>`,
  iconSize: [40, 40],
  iconAnchor: [20, 20],
});

/** Keeps a non-interactive map on its view (the point moves: live locations). */
function KeepView({ center }: { center: L.LatLng }) {
  const map = useMap();
  useEffect(() => {
    map.setView(center, BUBBLE_ZOOM, { animate: false });
  }, [map, center]);
  return null;
}

/** Small, non-interactive map for a location bubble (`width` x `height` pixels). */
export default function LocationMap({ lat, lng, info, width, height }: { lat: number; lng: number; info: MapInfo; width: number; height: number }) {
  const { center, bounds } = useMemo(() => bubbleView(lat, lng, width, height), [lat, lng, width, height]);
  const block = `${bounds.getNorth().toFixed(6)},${bounds.getWest().toFixed(6)}`;
  // The block changes only when the point leaves it: keep the same bounds object until then.
  const stableBounds = useMemo(() => bounds, [block]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <MapContainer
      key={block}
      center={center}
      zoom={BUBBLE_ZOOM}
      zoomControl={false}
      dragging={false}
      scrollWheelZoom={false}
      doubleClickZoom={false}
      touchZoom={false}
      boxZoom={false}
      keyboard={false}
      attributionControl
    >
      <KeepView center={center} />
      <Tiles info={info} bounds={stableBounds} />
      <Marker position={[lat, lng]} icon={pinIcon} interactive={false} />
    </MapContainer>
  );
}

function ClickHandler({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

function FlyTo({ lat, lng, zoom }: { lat: number; lng: number; zoom: number }) {
  const map = useMap();
  useEffect(() => {
    map.flyTo([lat, lng], Math.max(map.getZoom(), zoom), { duration: 0.6 });
  }, [lat, lng, zoom, map]);
  return null;
}

function InvalidateSize() {
  const map = useMap();
  useEffect(() => {
    // Maps inside modals measure 0x0 on first render.
    const id = window.setTimeout(() => map.invalidateSize(), 200);
    return () => window.clearTimeout(id);
  }, [map]);
  return null;
}

export function PickerMap({
  point,
  focus,
  onPick,
}: {
  point: { lat: number; lng: number } | null;
  /** When set, the map flies there. */
  focus: { lat: number; lng: number } | null;
  onPick: (lat: number, lng: number) => void;
}) {
  const info = useMapInfo();
  const center: [number, number] = point ? [point.lat, point.lng] : [48.2, 12.5];
  return (
    <MapContainer center={center} zoom={point ? 15 : 4} className="picker-map" scrollWheelZoom>
      {info && <Tiles info={info} />}
      <InvalidateSize />
      <ClickHandler onPick={onPick} />
      {focus && <FlyTo lat={focus.lat} lng={focus.lng} zoom={15} />}
      {point && (
        <Marker
          position={[point.lat, point.lng]}
          icon={pinIcon}
          draggable
          eventHandlers={{
            dragend: (e) => {
              const ll = (e.target as L.Marker).getLatLng();
              onPick(ll.lat, ll.lng);
            },
          }}
        />
      )}
    </MapContainer>
  );
}
