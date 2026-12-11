import type { ImageSize } from "./post-image";

// The template library: the looks that every image step draws from. A template is a small set of
// choices (colours from your brand, where the text sits, how it is framed), so one definition draws
// the live preview and the finished picture, and always stays in your brand's colours.
// Kept free of server code so the editor can use it.

export const TEMPLATE_TYPES = ["reels_cover", "animation_cover", "carousel", "blog_cover", "story", "post_image"] as const;
export type TemplateType = (typeof TEMPLATE_TYPES)[number];
export const isTemplateType = (value: unknown): value is TemplateType => TEMPLATE_TYPES.includes(value as TemplateType);

/** The picture each type is drawn on. */
export const TEMPLATE_SIZE: Record<TemplateType, ImageSize> = {
  reels_cover: "tall",
  animation_cover: "landscape",
  carousel: "portrait",
  blog_cover: "wide",
  story: "tall",
  post_image: "square",
};

/** What each type is for, in words the AI designs from. */
export const TEMPLATE_USES: Record<TemplateType, string> = {
  reels_cover: "the cover of an Instagram Reel, tall 9:16, seen small in a grid",
  animation_cover: "the cover of an animated video, wide 16:9",
  carousel: "the first slide and style of an Instagram carousel, 4:5",
  blog_cover: "the cover of a blog article, wide, also seen small in search results",
  story: "an Instagram Story, tall 9:16, with the title large and readable",
  post_image: "the square picture that goes out with a LinkedIn or Telegram post",
};

/** The tabs that take a template from the library, and the type they take. The others join as their steps are built. */
export const TEMPLATE_FOR_TAB = { blog: "blog_cover", linkedin: "post_image", telegram: "post_image", story: "story" } as const satisfies Record<string, TemplateType>;

export const LOOK_OPTIONS = {
  background: ["cobalt", "deep", "canvas", "amber"],
  accent: ["amber", "cobalt", "deep", "canvas"],
  align: ["start", "center"],
  position: ["top", "middle", "bottom"],
  frame: ["bar", "border", "corner", "none"],
  scale: ["small", "medium", "large"],
} as const;
export type TemplateLook = { -readonly [K in keyof typeof LOOK_OPTIONS]: (typeof LOOK_OPTIONS)[K][number] };

export const LOOK_DEFAULT: TemplateLook = {
  background: "cobalt",
  accent: "amber",
  align: "start",
  position: "middle",
  frame: "bar",
  scale: "medium",
};

export const TEMPLATE_NAME_LIMIT = 60;
export const MAX_SAMPLES = 6;

const pick = <K extends keyof TemplateLook>(key: K, value: unknown, fallback: TemplateLook[K]): TemplateLook[K] =>
  (LOOK_OPTIONS[key] as readonly unknown[]).includes(value) ? (value as TemplateLook[K]) : fallback;

/** Keeps only choices the drawing knows, so a bad value from the AI or a form can't break a picture. */
export function cleanLook(value: unknown): TemplateLook {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const look: TemplateLook = {
    background: pick("background", raw.background, LOOK_DEFAULT.background),
    accent: pick("accent", raw.accent, LOOK_DEFAULT.accent),
    align: pick("align", raw.align, LOOK_DEFAULT.align),
    position: pick("position", raw.position, LOOK_DEFAULT.position),
    frame: pick("frame", raw.frame, LOOK_DEFAULT.frame),
    scale: pick("scale", raw.scale, LOOK_DEFAULT.scale),
  };
  // An accent the same colour as the background would vanish.
  if (look.accent === look.background) look.accent = look.background === "amber" ? "deep" : "amber";
  return look;
}

const PRESETS: TemplateLook[] = [
  LOOK_DEFAULT,
  { background: "canvas", accent: "cobalt", align: "start", position: "bottom", frame: "border", scale: "large" },
  { background: "deep", accent: "amber", align: "center", position: "middle", frame: "corner", scale: "medium" },
  { background: "amber", accent: "deep", align: "start", position: "top", frame: "bar", scale: "large" },
];

/** A look worked out by code from the name alone: the same name always gives the same look. */
export function guessLook(name: string): TemplateLook {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return { ...PRESETS[hash % PRESETS.length] };
}

/** The words every preview is drawn with, until the template is used on a real post. */
export const PREVIEW_IMAGE = (type: TemplateType, look: TemplateLook, heading: string, text: string) => ({
  kind: "cover" as const,
  size: TEMPLATE_SIZE[type],
  heading,
  text,
  items: [] as string[],
  look,
});
