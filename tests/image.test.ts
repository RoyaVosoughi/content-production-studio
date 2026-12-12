import { describe, expect, it } from "vitest";
import { pictureOf } from "@/lib/ai/image";

describe("a picture from Gemini", () => {
  it("is read from the first part that holds one, in either spelling of the field", () => {
    const data = Buffer.from("png-bytes").toString("base64");
    expect(pictureOf({ candidates: [{ content: { parts: [{ text: "Here you go" }, { inlineData: { mimeType: "image/png", data } }] } }] })?.bytes.toString()).toBe("png-bytes");
    expect(pictureOf({ candidates: [{ content: { parts: [{ inline_data: { mime_type: "image/jpeg", data } }] } }] })?.type).toBe("image/jpeg");
  });

  it("is null when the answer has no picture", () => {
    expect(pictureOf({ candidates: [{ content: { parts: [{ text: "Sorry" }] } }] })).toBeNull();
    expect(pictureOf(null)).toBeNull();
  });
});
