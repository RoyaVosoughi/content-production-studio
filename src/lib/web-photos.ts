import { tavily } from "@tavily/core";
import { StudioError } from "./errors";
import { MAX_PHOTO_BYTES, savePictureBytes } from "./media";

// Photos found on the web, for the story step. The search only lists addresses; a photo is downloaded
// (and kept on this computer like an upload) only when you pick it.

const TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Only plain https addresses to public hosts: the studio never fetches from your own network. */
export function isPublicPhotoUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".internal") || host === "localhost") return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[")) return false;
  return true;
}

/** Photo addresses for a topic, from Tavily's image search. */
export async function searchWebPhotos(topic: string, search?: (query: string) => Promise<string[]>): Promise<string[]> {
  const query = topic.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!query) throw new StudioError("There is no topic to search photos for.");
  const found = search ? await search(query) : await tavilyImages(query);
  const urls = [...new Set(found.filter(isPublicPhotoUrl))].slice(0, 12);
  if (urls.length === 0) throw new StudioError("No photos were found for this topic. Try a photo of your own, or an AI picture.");
  return urls;
}

async function tavilyImages(query: string): Promise<string[]> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) throw new StudioError("Add TAVILY_API_KEY to .env.local to search the web for photos.");
  try {
    const response = await tavily({ apiKey }).search(query, { includeImages: true, maxResults: 5, searchDepth: "basic" });
    return response.images.map((image) => (typeof image === "string" ? image : image.url));
  } catch (error) {
    console.error("Tavily photo search failed:", error);
    throw new StudioError("The photo search failed. Check TAVILY_API_KEY and your remaining credits.");
  }
}

/** Downloads one found photo into the media folder and returns its file name. */
export async function savePhotoFromWeb(raw: string, fetchImage: typeof fetch = fetch): Promise<string> {
  if (!isPublicPhotoUrl(raw)) throw new StudioError("This photo address can't be used.");
  let response: Response;
  try {
    // Redirects could lead anywhere, so they are not followed.
    response = await fetchImage(raw, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new StudioError("Couldn't download this photo. Pick another one.");
  }
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!response.ok || !TYPES.includes(type)) throw new StudioError("This photo can't be used (it must be a JPEG, PNG or WebP). Pick another one.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) throw new StudioError("This photo is empty or over 8 MB. Pick another one.");
  return savePictureBytes(bytes, type);
}
