import { StudioError } from "../errors";
import { savePictureBytes } from "../media";
import { AiUnavailableError } from "./errors";
import { recordRequest } from "./usage";

/** Gemini's picture model. A model with another name can be set in .env.local. */
const IMAGE_MODEL = () => process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
const ENDPOINT = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

type Part = { inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } };

/** The first picture in a Gemini answer, as bytes and a type. */
export function pictureOf(body: unknown): { bytes: Buffer; type: string } | null {
  const parts = (body as { candidates?: { content?: { parts?: Part[] } }[] } | null)?.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const data = part.inlineData ?? part.inline_data;
    const type = (part.inlineData?.mimeType ?? part.inline_data?.mime_type) || "image/png";
    if (data?.data) return { bytes: Buffer.from(data.data, "base64"), type };
  }
  return null;
}

type AskPart = { text: string } | { inlineData: { mimeType: string; data: string } };

/** Sends one request to Gemini's picture model and keeps the picture it answers with. */
async function askForPicture(parts: AskPart[], aspectRatio?: string): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new StudioError("Making pictures needs a GEMINI_API_KEY in .env.local.");
  const model = IMAGE_MODEL();
  let response: Response;
  try {
    response = await fetch(ENDPOINT(model), {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseModalities: ["IMAGE"], ...(aspectRatio ? { imageConfig: { aspectRatio } } : {}) },
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new AiUnavailableError("Couldn't reach Gemini. Check your connection and try again.", "offline");
  } finally {
    await recordRequest(`gemini:${model}`);
  }
  const body = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 403 || (response.status === 400 && /api key/i.test(JSON.stringify(body)))) {
    throw new StudioError("Gemini rejected the key. Check GEMINI_API_KEY in .env.local.");
  }
  if (response.status === 429) throw new StudioError(`Gemini's limit for ${model} is used up for now, or your key doesn't include picture making.`);
  if (response.status === 404) throw new StudioError(`Gemini doesn't offer ${model}. Set GEMINI_IMAGE_MODEL in .env.local.`);
  if (!response.ok) {
    console.error(`Gemini ${model}: ${response.status} ${JSON.stringify(body).slice(0, 400)}`);
    throw new StudioError("Gemini couldn't make this picture. Try again, or draw a card instead.");
  }
  const picture = pictureOf(body);
  if (!picture) throw new StudioError("Gemini answered without a picture. Try again, or draw a card instead.");
  return savePictureBytes(picture.bytes, picture.type);
}

/** Makes one picture from a description, keeps it in the media folder and returns its file name. */
export async function generatePicture(prompt: string): Promise<string> {
  return askForPicture([{ text: prompt }]);
}

/**
 * Makes a new picture from a photo and a description, such as you in your office for a cover, keeps
 * it in the media folder and returns its file name.
 */
export async function generateFromPhoto(photo: { bytes: Buffer; type: string }, prompt: string, aspectRatio = "9:16"): Promise<string> {
  return askForPicture([{ inlineData: { mimeType: photo.type, data: photo.bytes.toString("base64") } }, { text: prompt }], aspectRatio);
}
