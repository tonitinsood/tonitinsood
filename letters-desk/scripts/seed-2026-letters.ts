/**
 * Batch-update config/funds.json seeds from fund index_url discovery.
 * Usage: npx tsx letters-desk/scripts/seed-2026-letters.ts [--dry-run] [--priority-only] [--fund=id]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  discoverIndexedPdfCandidates,
  isDeniedDiscoveryUrl,
  isGood2026DiscoveryUrl,
  parseDiscoverLimitFromEnv,
  scoreDiscoveryUrl,
  slugId,
  titleFromPdfUrl,
} from "../src/discover.js";
import { loadFunds } from "../src/ingest.js";
import { letterQuarter } from "../src/quarter.js";
import type { FundConfig, FundStatus, SeedLetter } from "../src/types.js";
import { isCalendar2026Letter } from "../src/year.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CONFIG_PATH = path.join(REPO_ROOT, "config/funds.json");

const LETTER_IN_TITLE_RE =
  /shareholder|partner[-_.\s]?letter|investor[-_.\s]?letter|letter|commentary|outlook|quarter|quarterly|q[1-4]/i;

const TOKEN_STOP = new Set([
  "fund",
  "funds",
  "equity",
  "capital",
  "management",
  "advisors",
  "advisers",
  "partners",
  "partner",
  "llc",
  "inc",
  "the",
  "and",
  "class",
  "share",
  "shares",
  "group",
]);

function decodeBlob(title: string, url: string): string {
  try {
    return decodeURIComponent(`${title} ${url}`).toLowerCase();
  } catch {
    return `${title} ${url}`.toLowerCase();
  }
}

/** URL/title must prove 2026 before we infer a 2026 period-end date. */
export function has2026Signal(title: string, url: string): boolean {
  const blob = decodeBlob(title, url);
  if (/\b2026\b/.test(blob)) return true;
  return (
    /(?:q[1-4]|1q|2q|3q|4q|h1|h2)\s*26\b/i.test(blob) ||
    /(?:q[1-4]|1q|2q|3q|4q)26/i.test(blob) ||
    /\b26[\s._-](?:q[1-4]|1q|2q|3q|4q)\b/i.test(blob)
  );
}

function fundMatchTokens(fund: FundConfig): string[] {
  const words = `${fund.name} ${fund.id}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 3 && !TOKEN_STOP.has(w));
  return [...new Set(words)];
}

const REQUIRED_FUND_MARKERS: Record<string, RegExp> = {
  "harding-loevner-international-equity": /\binternational\b|\/ie\/|intl[-_.\s]equity/i,
  "harding-loevner-global-equity": /\bglobal\b.*\bequity\b|\/ge\/|global[-_.\s]equity/i,
  "harding-loevner-global-small": /global[-_.\s]small|\/gsc\//i,
  "harding-loevner-intl-small": /intl[-_.\s]small|international[-_.\s]small|\/isc\//i,
};

function productPathConflict(fund: FundConfig, blob: string): boolean {
  const required = REQUIRED_FUND_MARKERS[fund.id];
  if (required && !required.test(blob)) return true;
  const id = fund.id;
  const hasIntl = /\binternational\b|\/ie\/|\/isc\/|intl[-_.\s]?small/i.test(blob);
  const hasGlobal = /\bglobal[-_.\s]?(?:equity|small|developed)\b|\/ge\/|\/gsc\//i.test(blob);
  if (id.includes("international") && hasGlobal && !hasIntl) return true;
  if (id.includes("global") && hasIntl && !hasGlobal && !id.includes("international")) return true;
  if (id.includes("small-mid") && /\bultra[-_.\s]?short\b|\bincome\b/i.test(blob) && !/\bsmall\b.*\bmid\b|\bmid\b.*\bcap\b/i.test(blob)) {
    return true;
  }
  return false;
}

export function urlMatchesFund(fund: FundConfig, title: string, url: string): boolean {
  const blob = decodeBlob(title, url);
  if (productPathConflict(fund, blob)) return false;
  const tokens = fundMatchTokens(fund);
  if (tokens.length === 0) return true;
  const hits = tokens.filter((t) => blob.includes(t));
  if (hits.length >= 1) return true;
  // Allow compact fund tickers in path (e.g. rplgf, tascx).
  const slugBits = fund.id.split("-").filter((b) => b.length >= 4 && !TOKEN_STOP.has(b));
  return slugBits.some((b) => blob.includes(b));
}

export function displayTitleFromUrl(url: string): string {
  const raw = (url.split("?")[0]!.split("/").pop() ?? "")
    .replace(/\.pdf$/i, "")
    .replace(/^[\da-f]{10,}[_-]+/i, "");
  const decoded = (() => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  })();
  const title = titleFromPdfUrl(`https://x/${decoded}.pdf`) || titleFromPdfUrl(url);
  return title.replace(/%20/g, " ");
}

function periodEndFromQuarter(label: string): string {
  const q = label.match(/^Q([1-4])\s+(\d{4})$/i);
  if (q) {
    const ends = ["03-31", "06-30", "09-30", "12-31"];
    return `${q[2]!}-${ends[Number(q[1]) - 1]!}`;
  }
  const h = label.match(/^H([12])\s+(\d{4})$/i);
  if (h) return h[1] === "1" ? `${h[2]!}-06-30` : `${h[2]!}-12-31`;
  return "";
}

/** Higher = newer / preferred period within 2026. */
export function quarterSortKey(label: string): number {
  const q = label.match(/^Q([1-4])\s+(\d{4})$/i);
  if (q) return Number(q[2]) * 10 + Number(q[1]);
  const h = label.match(/^H([12])\s+(\d{4})$/i);
  if (h) return Number(h[2]) * 10 + (h[1] === "1" ? 2.5 : 3.5);
  return 0;
}

function inferDate(title: string, url: string): string {
  const head = `${title} ${url}`;
  const quarter = letterQuarter({ title, pdf_url: url });
  const fromQuarter = periodEndFromQuarter(quarter);
  if (fromQuarter) return fromQuarter;
  if (/\bsemi[- ]?annual\b|half[- ]?year\b|h1\b/i.test(head)) {
    if (/\bh2\b|2nd half|second half/i.test(head)) return "2026-12-31";
    return "2026-06-30";
  }
  const pub = head.match(/\b(2026)[_/ -](\d{1,2})[_/ -](\d{1,2})\b/);
  if (pub) {
    const mm = pub[2]!.padStart(2, "0");
    const dd = pub[3]!.padStart(2, "0");
    return `${pub[1]}-${mm}-${dd}`;
  }
  return "2026-06-30";
}

export function seedFromPdfUrl(fund: FundConfig, url: string): SeedLetter | null {
  if (isDeniedDiscoveryUrl(url)) return null;
  const title = displayTitleFromUrl(url);
  if (!has2026Signal(title, url)) return null;
  if (!urlMatchesFund(fund, title, url)) return null;
  const date = inferDate(title, url);
  const hint = { title, date, pdf_url: url };
  if (!isCalendar2026Letter(hint)) return null;
  if (!isGood2026DiscoveryUrl(url)) {
    const combined = decodeBlob(title, url);
    if (!LETTER_IN_TITLE_RE.test(combined) || scoreDiscoveryUrl(url) < 8) return null;
  }
  const id = slugId(fund.id, url, date);
  return {
    id,
    title: title || "2026 Investor Letter",
    date,
    pdf_url: url,
    manager: fund.manager,
  };
}

export function pickBest2026Seed(fund: FundConfig, urls: string[]): SeedLetter | null {
  const candidates: { seed: SeedLetter; key: number; score: number }[] = [];
  for (const url of urls) {
    const seed = seedFromPdfUrl(fund, url);
    if (!seed) continue;
    const key =
      quarterSortKey(letterQuarter({ title: seed.title, pdf_url: seed.pdf_url, date: seed.date })) ||
      quarterSortKey(`Q0 ${seed.date.slice(0, 4)}`) + Number(seed.date.slice(5, 7)) / 100;
    candidates.push({ seed, key, score: scoreDiscoveryUrl(url) });
  }
  candidates.sort((a, b) => b.key - a.key || b.score - a.score);
  return candidates[0]?.seed ?? null;
}

function existingSortKey(seed: SeedLetter): number {
  const q = letterQuarter({ title: seed.title, pdf_url: seed.pdf_url, date: seed.date });
  const key = quarterSortKey(q);
  if (key) return key;
  if (/^\d{4}-\d{2}-\d{2}$/.test(seed.date)) {
    return Number(seed.date.slice(0, 4)) * 10 + Number(seed.date.slice(5, 7)) / 10;
  }
  return 0;
}

function shouldUpgrade(existing: SeedLetter | undefined, discovered: SeedLetter): boolean {
  if (!existing) return true;
  if (canonicalSame(existing.pdf_url, discovered.pdf_url)) return false;
  const ek = existingSortKey(existing);
  const dk = existingSortKey(discovered);
  if (dk > ek) return true;
  if (dk < ek) return false;
  return scoreDiscoveryUrl(discovered.pdf_url) > scoreDiscoveryUrl(existing.pdf_url);
}

function canonicalSame(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.pathname.toLowerCase() === ub.pathname.toLowerCase();
  } catch {
    return a === b;
  }
}

function applyFundUpdate(
  fund: FundConfig,
  discovered: SeedLetter | null,
): { updated: boolean; reason: string } {
  const existing = fund.letters?.[0];
  if (discovered && shouldUpgrade(existing, discovered)) {
    fund.letters = [discovered];
    fund.letter_url = discovered.pdf_url;
    delete fund.status;
    return { updated: true, reason: existing ? "upgraded" : "new_seed" };
  }
  if (existing && isCalendar2026Letter(existing)) {
    fund.letter_url = existing.pdf_url;
    delete fund.status;
    return { updated: false, reason: "kept_existing" };
  }
  if (!fund.index_url) {
    if (!existing) {
      fund.letter_url = "";
      fund.letters = [];
      fund.status = "no_public_pdf" satisfies FundStatus;
    }
    return { updated: false, reason: "no_index" };
  }
  if (!discovered && !existing) {
    fund.letter_url = "";
    fund.letters = [];
    fund.status = "no_2026_letter" satisfies FundStatus;
    return { updated: false, reason: "no_2026_found" };
  }
  return { updated: false, reason: "unchanged" };
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return out;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const priorityOnly = args.has("--priority-only");
  const fundArg = [...args].find((a) => a.startsWith("--fund="))?.split("=")[1];
  const discoverLimit = parseDiscoverLimitFromEnv(process.env.LETTERS_DESK_DISCOVER_LIMIT);

  const config = loadFunds(CONFIG_PATH);
  const blocked = config.blocked_hosts ?? [];
  let funds = config.funds.filter((f) => f.index_url);
  if (priorityOnly) funds = funds.filter((f) => f.priority);
  if (fundArg) funds = funds.filter((f) => f.id === fundArg);
  funds.sort((a, b) => Number(Boolean(b.priority)) - Number(Boolean(a.priority)) || a.id.localeCompare(b.id));

  const stats = {
    scanned: 0,
    updated: 0,
    upgraded: 0,
    newSeed: 0,
    kept: 0,
    no2026: 0,
    errors: 0,
  };
  const samples: string[] = [];

  await mapPool(funds, 4, async (fund) => {
    stats.scanned += 1;
    try {
      const urls = await discoverIndexedPdfCandidates(fund, blocked, discoverLimit);
      const best = pickBest2026Seed(fund, urls);
      const { updated, reason } = applyFundUpdate(fund, best);
      if (reason === "upgraded") stats.upgraded += 1;
      if (reason === "new_seed") stats.newSeed += 1;
      if (reason === "kept_existing") stats.kept += 1;
      if (reason === "no_2026_found") stats.no2026 += 1;
      if (updated) {
        stats.updated += 1;
        if (fund.priority && samples.length < 15) {
          samples.push(`${fund.id}: ${best?.pdf_url ?? ""}`);
        }
        console.log(`+ ${fund.id} (${reason}) ${best?.title ?? ""}`);
      }
    } catch (e) {
      stats.errors += 1;
      console.warn(`! ${fund.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  // Funds without index_url: ensure status consistency when empty
  for (const fund of config.funds) {
    if (fund.index_url) continue;
    const existing = fund.letters?.[0];
    if (existing && isCalendar2026Letter(existing)) {
      fund.letter_url = existing.pdf_url;
      delete fund.status;
    } else if (!existing && !fund.status) {
      fund.letter_url = "";
      fund.letters = [];
      fund.status = "no_public_pdf";
    }
  }

  console.log("\n--- seed summary ---");
  console.log(JSON.stringify(stats, null, 2));
  if (samples.length) console.log("priority samples:\n" + samples.join("\n"));

  if (!dryRun) {
    fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  } else {
    console.log("(dry-run: funds.json not written)");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});