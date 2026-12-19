import { describe, expect, it } from "vitest";
import { cleanCoverTitle, coverCandidates, coverHtml, coverTitleFromText, frameScore } from "@/lib/video/cover";
import type { Phrase } from "@/lib/db/schema";

const brand = {
  name: "Naghmeh",
  instagram: "@ngai",
  headline: "",
  colors: { primary: "#1C8C8C", dark: "#1C2E3A", light: "#F5ECE0", highlight: "#E8664E" },
  headingStyle: "sans" as const,
};

describe("video cover", () => {
  it("cleans a title: trims lines, keeps at most five, and drops a highlight that isn't in them", () => {
    expect(cleanCoverTitle({ lines: [" این انتخاب، ", "کیفیت", "", "جواب AI رو", "عوض می‌کنه.", "x", "y"], highlight: "کیفیت" })).toEqual({
      lines: ["این انتخاب،", "کیفیت", "جواب AI رو", "عوض می‌کنه.", "x"],
      highlight: "کیفیت",
    });
    expect(cleanCoverTitle({ lines: ["a"], highlight: "b" })?.highlight).toBe("");
    expect(cleanCoverTitle({ lines: [" ", ""], highlight: "" })).toBeNull();
    expect(coverTitleFromText("یک\r\nدو", "دو")).toEqual({ lines: ["یک", "دو"], highlight: "دو" });
  });

  it("draws the highlight once, escaped, in a right-to-left page", () => {
    const html = coverHtml({ title: { lines: ["<b>", "کیفیت کیفیت"], highlight: "کیفیت" }, pictureSrc: null, language: "fa", brand });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("&lt;b&gt;");
    expect(html.match(/class="hl"/g)).toHaveLength(1);
  });

  it("looks for the cover frame in pauses between words, inside the kept parts and before the ending", () => {
    const w = (text: string, start: number, end: number) => ({ text, start, end });
    const phrases: Phrase[] = [
      { start: 0, end: 2, text: "a b c", words: [w("a", 0, 0.5), w("b", 0.7, 1.2), w("c", 1.5, 2)] },
      { start: 3, end: 5, text: "d e", words: [w("d", 3, 3.5), w("e", 4, 5)] },
      { start: 6, end: 10, text: "f g", words: [w("f", 6, 7), w("g", 7.5, 10)] },
    ];
    const times = coverCandidates(phrases, new Set([1]), [{ start: 0, end: 2.3 }, { start: 6, end: 10.3 }]);
    expect(times.length).toBeGreaterThan(0);
    // Never in the cut phrase (3 to 5 seconds), never in the last fifth.
    expect(times.every((time) => time < 3 || time > 5)).toBe(true);
    expect(times.every((time) => time <= 10.3 * 0.8)).toBe(true);
  });

  it("scores a sharp frame above a flat one and a dark one", () => {
    const size = 20;
    const flat = new Uint8Array(size * size).fill(128);
    const sharp = Uint8Array.from({ length: size * size }, (_, index) => ((index % size) + Math.floor(index / size)) % 2 ? 200 : 60);
    const dark = Uint8Array.from(sharp, (value) => value / 8);
    expect(frameScore(sharp, size, size)).toBeGreaterThan(frameScore(flat, size, size));
    expect(frameScore(sharp, size, size)).toBeGreaterThan(frameScore(dark, size, size));
  });

  it("draws your logo at the top left only when you have one", () => {
    const base = { title: { lines: ["One"], highlight: "" }, pictureSrc: null, language: "fa" as const, brand };
    expect(coverHtml(base)).not.toContain('class="logo"');
    expect(coverHtml({ ...base, logoSrc: "data:image/png;base64,AA==" })).toContain('<img class="logo" src="data:image/png;base64,AA=="');
  });
});
