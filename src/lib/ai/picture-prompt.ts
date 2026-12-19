// What the picture maker is asked to draw. Kept apart from the call itself so it can be tested and
// reused by every tab that offers an AI picture.

const clean = (value: string, limit: number) => value.replace(/\s+/g, " ").trim().slice(0, limit);

const RULES =
  "No text, letters, numbers, logos, watermarks or faces of real people. Natural light, clean composition, with calm space where a headline can sit.";

/** A background picture for a post, a story or a cover, from the topic and what the post says. */
export function postPicturePrompt(shape: "square" | "portrait" | "wide" | "tall" | "landscape", topic: string, text: string): string {
  const frame = shape === "tall" ? "vertical 9:16" : shape === "landscape" || shape === "wide" ? "wide landscape" : shape === "portrait" ? "portrait 4:5" : "square";
  return `A ${frame} editorial picture for a small business's social media post about: ${clean(topic, 200)}. The post says: "${clean(text, 500)}". ${RULES}`;
}

/** A picture to sit behind one slide of a carousel. */
export function slidePicturePrompt(topic: string, title: string, text: string): string {
  return `A square background picture for one slide of an Instagram carousel about: ${clean(topic, 200)}. The slide says: "${clean(title, 120)}. ${clean(text, 240)}". ${RULES}`;
}

/** The picture behind a Reels cover. */
export function coverPicturePrompt(topic: string, title: string): string {
  return `A vertical 9:16 cover picture for a short video about: ${clean(topic, 200)}. The cover title is "${clean(title, 120)}". ${RULES}`;
}

/**
 * You in your office, for the cover of a filmed Reel: the person in the photo, kept as they are, on
 * the right of a calm, warm, minimal office, with the left of the picture left empty for the title.
 */
export const OFFICE_SCENE_PROMPT = [
  "Make a vertical 9:16 photograph of the person in this photo, sitting at a desk in a calm, minimal, modern home office in the evening.",
  "Keep the person exactly as they are: the same face, features, skin, hair, clothes and expression. Do not make them younger, slimmer or different in any way.",
  "Place the person on the right half of the frame, seen from the waist up, facing the camera, with their head about a third of the way down the frame.",
  "The room: dark charcoal walls, warm light from a desk lamp and a soft warm light strip under a wooden bookshelf with a few books and a small plant, a monitor screen in the soft background, an open laptop on a dark desk, a dark coffee mug, and a closed notebook with a pen.",
  "Keep the left half of the frame calm: a plain dark wall with only soft warm light, nothing busy, so a headline can sit there.",
  "Natural, photographic, shallow depth of field, warm and low-key light. No text, letters, numbers, logos or watermarks anywhere, including on the mug and the laptop.",
].join(" ");
