const FIRST_MS = 1000;
const MOST_MS = 30_000;
/** Loads a part that the app cannot start without. After a failure it tries again, with longer and longer pauses. */
export async function loadWithRetry<T>(load: () => Promise<T>): Promise<T> {
  for (let wait = FIRST_MS; ; wait = Math.min(wait * 2, MOST_MS)) {
    try {
      return await load();
    } catch {
      await new Promise(done => {
        setTimeout(done, wait);
      });
    }
  }
}
