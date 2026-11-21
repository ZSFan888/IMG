// Only verified raster images are served inline. Other files are downloads.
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
export function downloadType(name) {
  const extension = /\.([a-z0-9]{1,16})$/i.exec(name)?.[1].toLowerCase();
  return {
    // A fake image must never be served using an image MIME type.
    ext: extension && !IMAGE_MIMES.has(extension) ? extension : "bin",
    type: "application/octet-stream",
  };
}
