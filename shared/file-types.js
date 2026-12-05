export const IMAGE_MIMES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["ico", "image/x-icon"],
]);
const PLAYABLE_MIMES = new Map([
  ["mp4", "video/mp4"],
  ["m4v", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["ogv", "video/ogg"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["aac", "audio/aac"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["oga", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["flac", "audio/flac"],
]);
const extensionOf = (name) =>
  /\.([a-z0-9]{1,16})$/i.exec(name)?.[1].toLowerCase();

export function previewMime(name) {
  const extension = extensionOf(name);
  return IMAGE_MIMES.get(extension) || PLAYABLE_MIMES.get(extension);
}

export function nonImageType(name) {
  const extension = extensionOf(name);
  return {
    ext: extension && !IMAGE_MIMES.has(extension) ? extension : "bin",
    type: PLAYABLE_MIMES.get(extension) || "application/octet-stream",
  };
}
