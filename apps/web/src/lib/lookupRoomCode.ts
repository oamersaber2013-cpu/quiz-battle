import { isRoomId } from "./roomInvites";

type LookupResult = { roomId: string } | { error: "invalid" | "closed" | "rateLimited" | "unavailable" | "offline" };

function waitForRetry(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** Only the read-only lookup is safe to replay while the service wakes up. */
export async function lookupRoomInvite(url: string, signal: AbortSignal, onRetry: () => void): Promise<LookupResult> {
  const delays = [2000, 4000, 8000, 12000, 15000, 15000, 15000, 15000];
  for (let attempt = 0; !signal.aborted; attempt++) {
    try {
      const response = await fetch(url, { signal, cache: "no-store", headers: { Accept: "application/json" } });
      if (response.ok) {
        // A waking service can briefly serve an HTML loading page with HTTP 200.
        const data = await response.json();
        return isRoomId(data?.gameId) ? { roomId: data.gameId } : { error: "unavailable" };
      }
      if (response.status === 404) return { error: "invalid" };
      if (response.status === 410) return { error: "closed" };
      if (response.status === 429) return { error: "rateLimited" };
      if (![408, 500, 502, 503, 504].includes(response.status)) return { error: "unavailable" };
    } catch {
      if (navigator.onLine === false) return { error: "offline" };
    }
    if (signal.aborted || attempt >= delays.length) break;
    onRetry();
    await waitForRetry(delays[attempt], signal);
  }
  return { error: "unavailable" };
}
