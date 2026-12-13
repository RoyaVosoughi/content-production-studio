import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isPublicPhotoUrl, savePhotoFromWeb, searchWebPhotos } from "@/lib/web-photos";

describe("photos from the web", () => {
  it("accepts only https addresses to public hosts", () => {
    expect(isPublicPhotoUrl("https://images.example.com/a.jpg")).toBe(true);
    for (const bad of ["http://images.example.com/a.jpg", "https://localhost/a.jpg", "https://127.0.0.1/a.jpg", "https://[::1]/a.jpg", "https://u:p@x.example/a.jpg", "file:///a.jpg", "nonsense"]) {
      expect(isPublicPhotoUrl(bad)).toBe(false);
    }
  });

  it("lists each usable address once, and says when there are none", async () => {
    const urls = await searchWebPhotos("bakery", async () => ["https://a.example/1.jpg", "https://a.example/1.jpg", "http://bad.example/2.jpg"]);
    expect(urls).toEqual(["https://a.example/1.jpg"]);
    await expect(searchWebPhotos("bakery", async () => [])).rejects.toThrow(/No photos/);
  });

  it("keeps a picked photo like an upload, and refuses what is not a photo", async () => {
    const png = new Response(Buffer.from([1, 2, 3]), { headers: { "content-type": "image/png" } });
    const name = await savePhotoFromWeb("https://a.example/1.png", async () => png);
    expect(name).toMatch(/\.png$/);
    const dir = path.resolve(process.env.MEDIA_DIR ?? ".data/media");
    expect([...(await readFile(path.join(dir, name)))]).toEqual([1, 2, 3]);
    await expect(savePhotoFromWeb("https://a.example/x", async () => new Response("<html>", { headers: { "content-type": "text/html" } }))).rejects.toThrow(/can't be used/);
  });
});
