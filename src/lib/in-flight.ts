import { StudioError } from "./errors";

// A rewrite takes 30 to 50 seconds. If a second one for the same post starts meanwhile (a double
// click, a reload while it still runs, a second tab), the first one saves a new version and the
// second one, after all its waiting, fails with "this post changed since you opened it". So only
// one AI change runs per post at a time, and the second is turned away at once with a clear reason.
const running = new Set<string>();

export async function onePerPost<T>(
  key: string,
  work: () => Promise<T>,
  busy = "This post is already being changed. Wait for that to finish, then reload the page.",
): Promise<T> {
  if (running.has(key)) {
    throw new StudioError(busy);
  }
  running.add(key);
  try {
    return await work();
  } finally {
    running.delete(key);
  }
}
