// Guard against zip bombs: reads only the directory of a ZIP archive (3MF, project file) and refuses it when the
// unpacked size would be implausibly large, before anything is decompressed.
import { unzipSync } from 'three/addons/libs/fflate.module.js';

// More than any real model needs (a 3MF with 10 million triangles unpacks to well under 1.5 GB), and below what
// the window can hold in memory
export const ZIP_MAX_BYTES = 2 * 1024 ** 3;
export const ZIP_MAX_FILES = 20000;

// Returns null when the archive is acceptable, otherwise the reason
export function zipTooLarge(u8) {
  let total = 0, files = 0;
  try {
    unzipSync(u8, { filter: (f) => { total += f.originalSize; files++; return false; } });
  } catch { return null; } // not a valid archive: the actual loader reports the error
  if (files > ZIP_MAX_FILES) return { files, total };
  if (total > ZIP_MAX_BYTES) return { files, total };
  return null;
}
