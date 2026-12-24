const FIRST_MS = 1000;
const MOST_MS = 30_000;
/** Loads what the app cannot do without. A weak signal drops files, so it asks again, a little later each time. */
export async function insist<T>(load: () => Promise<T>): Promise<T> {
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
