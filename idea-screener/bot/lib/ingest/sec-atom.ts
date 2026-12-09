import Parser from "rss-parser";

/** SEC fair-access: descriptive app id + contact (not a browser impersonation). */
export const SEC_USER_AGENT = "Nitin Sood Idea Screener contact@tonitinsood.com";

/** browse-edgar `count` must be one of these or SEC returns HTTP 400. */
export const EDGAR_ATOM_VALID_COUNTS = new Set([
  10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 500,
]);

const secAtomParser = new Parser({
  timeout: 20_000,
  headers: {
    "User-Agent": SEC_USER_AGENT,
    Accept: "application/atom+xml,application/xml,text/xml",
  },
});

export function edgarAtomCount(url: string): number | null {
  try {
    const raw = new URL(url).searchParams.get("count");
    if (raw == null || raw === "") return null;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function assertValidEdgarAtomUrl(url: string): void {
  const count = edgarAtomCount(url);
  if (count != null && !EDGAR_ATOM_VALID_COUNTS.has(count)) {
    throw new Error(`Invalid EDGAR atom count=${count} in ${url}`);
  }
}

export async function fetchSecAtomFeed(feedUrl: string): Promise<Parser.Output<Record<string, unknown>>> {
  assertValidEdgarAtomUrl(feedUrl);
  const res = await fetch(feedUrl, {
    headers: {
      "User-Agent": SEC_USER_AGENT,
      Accept: "application/atom+xml,application/xml,text/xml,*/*",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(25_000),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(
      `SEC atom HTTP ${res.status} for ${feedUrl}: ${bodyText.trim().slice(0, 240)}`,
    );
  }
  return secAtomParser.parseString(bodyText);
}