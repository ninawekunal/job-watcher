/**
 * Review guide
 * Read first: fetchWithRetry.
 * Decisions:
 * - 4xx answers (404, 403) fail at once, because retrying cannot fix them and each retry burns billed Actions minutes.
 * - Workday passes failFastOn429, because it answers 429 to GitHub Actions IPs for the whole run.
 * Proven by: not tested in a unit test (the 429 and 404 fail-fast paths were checked with the live run, see the PR).
 */
import { execFile } from "node:child_process";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export interface FetchOptions {
  /**
   * "curl" sends the request through the curl binary instead of Node's fetch. Since 2026-11-16, Workday's Cloudflare
   * answers 429 to every request from Node's TLS client (any HTTP version, any IP) while curl gets 200.
   */
  transport?: "fetch" | "curl";
  /**
   * Fail on the first 429 instead of retrying. Workday answers 429 to GitHub Actions IPs for the whole run, so retries
   * only burn billed Actions minutes (about 7 seconds per request).
   */
  failFastOn429?: boolean;
}

export async function fetchJson<T>(url: string, init: RequestInit = {}, opts: FetchOptions = {}): Promise<T> {
  const res = await fetchWithRetry(
    url,
    { ...init, headers: { "user-agent": USER_AGENT, accept: "application/json", ...init.headers } },
    opts.transport === "curl" ? curlFetch : fetch,
    opts.failFastOn429 ? { retryOn429: false } : {},
  );
  return (await res.json()) as T;
}

/** A fetch-shaped wrapper around the curl binary (present on macOS and the Actions Ubuntu runner). */
async function curlFetch(url: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const headers = Object.entries((init.headers ?? {}) as Record<string, string>).flatMap(([k, v]) => ["-H", `${k}: ${v}`]);
  const args = ["-sS", "--compressed", "--max-time", "30", "-X", init.method ?? "GET", ...headers, "-w", "\n%{http_code}"];
  if (init.body !== undefined && init.body !== null) args.push("--data-binary", "@-");
  args.push(String(url));
  const out = await new Promise<string>((resolve, reject) => {
    const child = execFile("curl", args, { maxBuffer: 50 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    child.stdin?.end(typeof init.body === "string" ? init.body : undefined);
  });
  const split = out.lastIndexOf("\n");
  return new Response(out.slice(0, split), { status: Number(out.slice(split + 1)) });
}

export async function fetchText(url: string, init: RequestInit = {}): Promise<string> {
  const res = await fetchWithRetry(url, {
    ...init,
    headers: { "user-agent": USER_AGENT, ...init.headers },
  });
  return res.text();
}

/** An answer that retrying cannot fix (404, 403, or a 429 we chose not to retry). */
class NoRetryError extends Error {}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  send: typeof fetch = fetch,
  { retryOn429 = true, attempts = 3 }: { retryOn429?: boolean; attempts?: number } = {},
): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await send(url, { ...init, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return res;
      const retryable = res.status >= 500 || (res.status === 429 && retryOn429);
      if (!retryable) {
        // Not worth retrying: stop at once so the error is not swallowed by the retry sleep below.
        throw new NoRetryError(`${init.method ?? "GET"} ${url} -> ${res.status}`);
      }
      lastError = new Error(`${init.method ?? "GET"} ${url} -> ${res.status}`);
    } catch (err) {
      if (err instanceof NoRetryError) throw err;
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastError;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
