"use client";
// Face photos chosen in the browser are shrunk to at most 1280 px and sent as JPEG (the server limit
// is 3 MB a photo). Shared by the People page and the staff join page.
export const MAX_SIDE = 1280;

export function fileToJpegB64(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.9).split(",")[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file is not a photo WatchLog can read.")); };
    img.src = url;
  });
}
