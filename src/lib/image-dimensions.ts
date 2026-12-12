import { imageSize } from "image-size";

export interface ImageDimensions {
  width: number;
  height: number;
}

export function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  try {
    const info = imageSize(bytes);
    if (!info.width || !info.height) return null;
    const rotated = (info.orientation ?? 1) >= 5;
    return rotated ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
  } catch {
    return null;
  }
}
