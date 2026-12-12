import assert from "node:assert/strict";
import test from "node:test";
import {
  isDeniedDiscoveryUrl,
  isGood2026DiscoveryUrl,
  parseDiscoverLimitFromEnv,
  pdfLinksFromHtml,
  rankDiscoveryPdfUrls,
  scoreDiscoveryUrl,
} from "./discover.js";

test("isDeniedDiscoveryUrl rejects regulatory and policy PDFs", () => {
  const denied = [
    "https://fund.com/docs/form-adv-part-2a.pdf",
    "https://fund.com/ADV-Part-1.pdf",
    "https://fund.com/crs.pdf",
    "https://fund.com/privacy-policy.pdf",
    "https://fund.com/cookie-notice.pdf",
    "https://fund.com/media/esg-overview-2026.pdf",
    "https://fund.com/brochure.pdf",
    "https://fund.com/files/semiannual-report-2025.pdf",
    "https://www.sec.gov/Archives/edgar/data/000/file.pdf",
  ];
  for (const url of denied) {
    assert.equal(isDeniedDiscoveryUrl(url), true, url);
  }
});

test("scoreDiscoveryUrl prefers letter and 2026 URLs", () => {
  assert.ok(
    scoreDiscoveryUrl("https://fund.com/2026-q1-shareholder-letter.pdf") >
      scoreDiscoveryUrl("https://fund.com/random-deck.pdf"),
  );
  assert.ok(
    scoreDiscoveryUrl("https://fund.com/partner-letter-q2-2026.pdf") >
      scoreDiscoveryUrl("https://fund.com/presentation-q2-2026.pdf"),
  );
});

test("rankDiscoveryPdfUrls puts letters ahead of junk on the same page", () => {
  const urls = [
    "https://am.com/form-adv-part-2.pdf",
    "https://am.com/docs/privacy.pdf",
    "https://am.com/letters/2025-partner-commentary.pdf",
    "https://am.com/letters/2026-q1-shareholder-letter.pdf",
    "https://am.com/media/esg-overview.pdf",
  ];
  const ranked = rankDiscoveryPdfUrls(urls);
  assert.deepEqual(ranked, [
    "https://am.com/letters/2026-q1-shareholder-letter.pdf",
    "https://am.com/letters/2025-partner-commentary.pdf",
  ]);
});

test("isGood2026DiscoveryUrl requires 2026 plus letter-like signals", () => {
  assert.equal(isGood2026DiscoveryUrl("https://fund.com/2026-q1-shareholder-letter.pdf"), true);
  assert.equal(isGood2026DiscoveryUrl("https://fund.com/annual-report-2026.pdf"), false);
  assert.equal(isGood2026DiscoveryUrl("https://fund.com/privacy-2026.pdf"), false);
});

test("pdfLinksFromHtml still finds PDF hrefs", () => {
  const html = `<a href="/files/Q1-2026-Letter.pdf">letter</a><a href="/adv-part-1.pdf">adv</a>`;
  const links = pdfLinksFromHtml(html, "https://fund.com/ir/", undefined, new Set());
  assert.equal(links.length, 2);
  assert.match(links[0]!, /Q1-2026-Letter/);
});

test("parseDiscoverLimitFromEnv defaults to 12 and clamps", () => {
  assert.equal(parseDiscoverLimitFromEnv(undefined), 12);
  assert.equal(parseDiscoverLimitFromEnv(""), 12);
  assert.equal(parseDiscoverLimitFromEnv("3"), 3);
  assert.equal(parseDiscoverLimitFromEnv("99"), 12);
  assert.equal(parseDiscoverLimitFromEnv("0"), 12);
});