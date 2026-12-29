// A picked picture made ready for a story: the types the core accepts go as they are, any other
// one this window can draw is converted first.

import { STORY_PHOTO_TYPES } from "../../lib/stories";
import { blobToBase64, type PickedFile } from "../../lib/platform";
import type { StoryPostRequest } from "../../lib/types";

/** Longest side of a converted picture. */
const MAX_SIDE = 2560;

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("the picture cannot be read"));
    img.src = url;
  });
}

/** Throws when the picture cannot be read. */
export async function storyPhoto(f: PickedFile): Promise<NonNullable<StoryPostRequest["photo"]>> {
  const img = await load(f.url);
  if (STORY_PHOTO_TYPES.includes(f.mime)) {
    if (f.path) return { path: f.path };
    if (f.file) return { data_base64: await blobToBase64(f.file) };
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("the picture cannot be converted");
  return { data_base64: await blobToBase64(blob) };
}
