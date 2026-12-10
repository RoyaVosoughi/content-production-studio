/** The queues a news item can be sent to, in the order the buttons show them. */
export const NEWS_CHANNELS = ["blog", "linkedin", "story", "carousel", "reels", "telegram"] as const;
export type NewsChannel = (typeof NEWS_CHANNELS)[number];

export function isNewsChannel(value: string): value is NewsChannel {
  return (NEWS_CHANNELS as readonly string[]).includes(value);
}

/** Other names a model may use for a channel. */
const ALIASES: Record<string, NewsChannel> = {
  website: "blog",
  article: "blog",
  reel: "reels",
  short: "reels",
  stories: "story",
  instagram: "carousel",
};

/** The channel a model's answer stands for. A free model's near miss mustn't lose the item. */
export function cleanChannel(value: string): NewsChannel {
  const name = value.trim().toLowerCase();
  return isNewsChannel(name) ? name : (ALIASES[name] ?? "linkedin");
}
