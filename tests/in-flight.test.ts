import { describe, expect, it } from "vitest";
import { onePerPost } from "@/lib/in-flight";

// A second rewrite of the same post, started while the first still runs, is turned away at once.

describe("one AI change per post at a time", () => {
  it("refuses a second run for the same post and allows it again afterwards", async () => {
    let release: () => void = () => {};
    const first = onePerPost("post-1", () => new Promise<string>((resolve) => (release = () => resolve("done"))));
    await expect(onePerPost("post-1", async () => "second")).rejects.toThrow("already being changed");
    release();
    expect(await first).toBe("done");
    expect(await onePerPost("post-1", async () => "again")).toBe("again");
  });

  it("lets different posts run side by side, and frees the post when the work fails", async () => {
    let release: () => void = () => {};
    const a = onePerPost("a", () => new Promise<string>((resolve) => (release = () => resolve("a"))));
    expect(await onePerPost("b", async () => "b")).toBe("b");
    release();
    await a;
    await expect(onePerPost("c", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await onePerPost("c", async () => "ok")).toBe("ok");
  });
});
