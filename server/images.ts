import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { Refused } from "./util.js";

// Preview deploys share the site's blob storage, so they write to a store of their own.
const isProduction = () => Netlify.context?.deploy?.context === "production";
const ownStore = () => getStore({ name: isProduction() ? "images" : "images-preview", consistency: "strong" });

/** Stores a JPEG sent as a data URL and returns its key, or null when none was sent. */
export async function saveImage(dataUrl: unknown): Promise<string | null> {
  if (typeof dataUrl !== "string" || !dataUrl) return null;
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  const bytes = m && Buffer.from(m[1], "base64");
  if (!bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Refused("ملف الصورة غير صالح");
  if (bytes.length > 3_000_000) throw new Refused("الصورة كبيرة جداً");
  const key = `${randomUUID()}.jpg`;
  await ownStore().set(key, new Uint8Array(bytes).buffer);
  return key;
}

export async function readImage(key: string) {
  const own = await ownStore().get(key, { type: "arrayBuffer" });
  // A preview's database is a copy of production, so its rows can name production images.
  return own ?? (isProduction() ? null : getStore("images").get(key, { type: "arrayBuffer" }));
}

export const deleteImage = async (key: string | null) => {
  if (key) await ownStore().delete(key);
};
