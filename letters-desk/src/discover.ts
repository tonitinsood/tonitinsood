import { fetchBytes } from "../../idea-screener/bot/lib/ingest/fetch.js";
import { canonicalPdfUrl, isKnownPdf } from "./dedupe.js";
import type { FundConfig } from "./types.js";

const DEFAULT_BLOCKED = new Set([
  "buysidedigest.com",
  "www.buysidedigest.com",
  "bsdpdfapi-production.up.railway.app",
]);

/** Junk IR PDFs that are not partner/shareholder letters. Matched on full URL (lowercased). */
const DENY_URL_RE =
  /(?:adv[-_.]?part|form[-_.]?adv|formadv|part[-_.]?2a|customer[-_.]?relationship|\/crs[./_-]|[-_]crs[-_.]|privacy|cookie|gdpr|esg[-_.]?overview|brochure|semiannual[-_.]?report|semi[-_.]?annual[-_.]?report|factsheet|fact[-_.]?sheet|kiid|key[-_.]?investor|prospectus|sustainability[-_.]?report|esg[-_.]?report|annual[-_.]?report[-_.]?20(1\d|2[0-5])|sec\.gov\/archives\/edgar)/i;

const PREFER_RULES: { re: RegExp; score: number }[] = [
  { re: /shareholder|partner[-_.\s]?letter|investor[-_.\s]?letter/i, score: 12 },
  { re: /letter|commentary|outlook|update[-_.\s]?letter/i, score: 10 },
  { re: /quarter|quarterly|q[1-4][\s._-]|[\s._-]q[1-4]\b/i, score: 8 },
  { re: /\b2026\b/, score: 14 },
  { re: /\b2025\b/, score: -4 },
];

const LETTER_LIKE_URL_RE =
  /shareholder|partner[-_.\s]?letter|investor[-_.\s]?letter|letter|commentary|outlook|update[-_.\s]?letter|quarter|quarterly|q[1-4]/i;

/** After a good 2026 letter URL, ignore lower-scored PDFs from the same page. */
const JUNK_AFTER_GOOD_SCORE = 6;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function absUrl(href: string, base: string): string | undefined {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    u.hash = "";
    return u.href;
  } catch {
    return undefined;
  }
}

export function isDeniedDiscoveryUrl(url: string): boolean {
  const blob = url.toLowerCase();
  return DENY_URL_RE.test(blob);
}

export function scoreDiscoveryUrl(url: string): number {
  if (isDeniedDiscoveryUrl(url)) return -1_000;
  const blob = url.toLowerCase();
  let score = 0;
  for (const { re, score: pts } of PREFER_RULES) {
    if (re.test(blob)) score += pts;
  }
  return score;
}

/** Drop denied URLs, sort by discovery score (desc), preserve stability within ties. */
export function rankDiscoveryPdfUrls(urls: string[]): string[] {
  return urls
    .map((url, index) => ({ url, index, score: scoreDiscoveryUrl(url) }))
    .filter((row) => row.score > -1_000)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.url);
}

export function isGood2026DiscoveryUrl(url: string): boolean {
  if (isDeniedDiscoveryUrl(url)) return false;
  const blob = url.toLowerCase();
  return /\b2026\b/.test(blob) && LETTER_LIKE_URL_RE.test(blob);
}

export function pdfLinksFromHtml(
  html: string,
  baseUrl: string,
  include: string | undefined,
  blocked: Set<string>,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const includeRe = include ? new RegExp(include, "i") : null;
  for (const m of html.matchAll(/href=["']([^"']+\.pdf[^"']*)["']/gi)) {
    const abs = absUrl(m[1] ?? "", baseUrl);
    if (!abs) continue;
    const host = hostOf(abs);
    if (!host || blocked.has(host) || [...blocked].some((b) => host.endsWith(b))) {
      continue;
    }
    if (includeRe && !includeRe.test(abs)) continue;
    const key = canonicalPdfUrl(abs);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    found.push(abs);
  }
  return found;
}

async function fetchRankedIndexPdfs(
  fund: FundConfig,
  blockedHosts: string[],
): Promise<string[]> {
  if (!fund.index_url) return [];
  const blocked = new Set([...DEFAULT_BLOCKED, ...blockedHosts.map((h) => h.toLowerCase())]);
  if (blocked.has(hostOf(fund.index_url))) return [];
  let html = "";
  try {
    const fetched = await fetchBytes(fund.index_url);
    html = fetched.bytes.toString("utf8");
  } catch {
    return [];
  }
  const links = pdfLinksFromHtml(html, fund.index_url, fund.pdf_url_include, blocked);
  return rankDiscoveryPdfUrls(links);
}

/** Ranked PDF hrefs from a fund IR index (for seeding), up to `limit`. */
export async function discoverIndexedPdfCandidates(
  fund: FundConfig,
  blockedHosts: string[],
  limit = 12,
): Promise<string[]> {
  const ranked = await fetchRankedIndexPdfs(fund, blockedHosts);
  const picked: string[] = [];
  let foundGood2026 = false;
  for (const url of ranked) {
    const score = scoreDiscoveryUrl(url);
    if (foundGood2026 && score < JUNK_AFTER_GOOD_SCORE) continue;
    if (isGood2026DiscoveryUrl(url)) foundGood2026 = true;
    picked.push(url);
    if (picked.length >= limit) break;
  }
  return picked;
}

export async function discoverNewPdfs(
  fund: FundConfig,
  knownUrls: Set<string>,
  blockedHosts: string[],
  limit = 12,
): Promise<string[]> {
  const ranked = await fetchRankedIndexPdfs(fund, blockedHosts);
  const fresh: string[] = [];
  let foundGood2026 = false;
  for (const url of ranked) {
    if (isKnownPdf(url, knownUrls)) continue;
    const score = scoreDiscoveryUrl(url);
    if (foundGood2026 && score < JUNK_AFTER_GOOD_SCORE) continue;
    if (isGood2026DiscoveryUrl(url)) foundGood2026 = true;
    fresh.push(url);
    if (fresh.length >= limit) break;
  }
  return fresh;
}

export function titleFromPdfUrl(url: string): string {
  const file = (url.split("?")[0]!.split("/").pop() ?? "")
    .replace(/\.pdf$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (file.length < 8) return "";
  return file.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function slugId(fundId: string, url: string, date = ""): string {
  const file = (url.split("?")[0]!.split("/").pop() ?? "letter")
    .replace(/\.pdf(\?.*)?$/i, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 60);
  const prefix = date ? `${fundId}-${date}` : fundId;
  return `${prefix}-${file}`.replace(/-+/g, "-");
}

export function parseDiscoverLimitFromEnv(raw = process.env.LETTERS_DESK_DISCOVER_LIMIT): number {
  const n = Number(raw?.trim());
  if (Number.isFinite(n) && n >= 1 && n <= 50) return Math.floor(n);
  return 12;
}