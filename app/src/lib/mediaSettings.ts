// Media settings: the quality photos are sent in (standard: up to 2560 px; high: up to 4096 px,
// less compression; metadata is removed in both) and which received media download by
// themselves. They live in the core (crates/chat-core/src/engine/media_settings.rs) and are
// synced to our other devices; this store mirrors them for Settings and the send screen.

import { create } from "zustand";
import { api } from "./api";
import type { MediaSettings, MediaSettingsPatch } from "./types";

export { AUTO_MEDIA_KINDS, canReplyPrivately } from "./mediaSettingsRules";

export const DEFAULT_MEDIA_SETTINGS: MediaSettings = {
  high_quality: false,
  auto_download: {
    photos: { wifi: true, cellular: true },
    videos: { wifi: false, cellular: false },
    voice: { wifi: true, cellular: true },
    files: { wifi: false, cellular: false },
  },
  metered: false,
};

export const useMediaSettings = create<MediaSettings>(() => ({ ...DEFAULT_MEDIA_SETTINGS }));

export function applyMediaSettings(s: MediaSettings) {
  useMediaSettings.setState({ ...s });
}

export async function setMediaSettings(patch: MediaSettingsPatch) {
  applyMediaSettings(await api.setMediaSettings(patch));
}

export async function loadMediaSettings() {
  try {
    applyMediaSettings(await api.getMediaSettings());
  } catch {
    /* older core: the defaults */
  }
}

