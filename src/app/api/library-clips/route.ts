import { getDb } from "@/lib/db/client";
import { StudioError } from "@/lib/errors";
import { addLibraryClip, LIBRARY_CLIP_BYTES } from "@/lib/library-clips";
import { saveFootageStream } from "@/lib/video/footage";
import { fromStudioPage } from "@/lib/video/serve";

/** Receives a short intro or outro clip for the library, streamed straight to disk. */
export async function POST(request: Request) {
  if (!fromStudioPage(request)) return Response.json({ error: "Uploads only work from the studio." }, { status: 403 });
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "";
  const name = decodeURIComponent(url.searchParams.get("name") ?? "");
  const fileName = decodeURIComponent(request.headers.get("x-file-name") ?? "");
  const size = Number(request.headers.get("content-length"));
  if (!request.body) return Response.json({ error: "Reload the page and try again." }, { status: 400 });
  try {
    const file = await saveFootageStream(request.body, fileName, size, { maxBytes: LIBRARY_CLIP_BYTES });
    await addLibraryClip(await getDb(), kind, name, { file });
    return Response.json({ ok: true });
  } catch (error) {
    if (!(error instanceof StudioError)) console.error(error);
    return Response.json({ error: error instanceof StudioError ? error.message : "The upload didn't work. Please try again." }, { status: 400 });
  }
}
