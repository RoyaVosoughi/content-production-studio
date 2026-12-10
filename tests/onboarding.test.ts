import { describe, expect, it } from "vitest";
import { interviewDocument, interviewIsEnough } from "@/lib/brand-interview";

describe("the brand interview", () => {
  it("needs who you are, and who you write for or what about", () => {
    expect(interviewIsEnough({ who: "A designer" })).toBe(false);
    expect(interviewIsEnough({ who: "A designer", topics: "Checkout design" })).toBe(true);
    expect(interviewIsEnough({ audience: "Shop owners", topics: "Checkout" })).toBe(false);
  });

  it("becomes a short brand document with only the questions you answered", () => {
    const text = interviewDocument({ who: "A designer", audience: "Shop owners", avoid: "  " });
    expect(text).toContain("## Who are you and what do you do?\nA designer");
    expect(text).toContain("Shop owners");
    expect(text).not.toContain("never do or say");
  });
});
