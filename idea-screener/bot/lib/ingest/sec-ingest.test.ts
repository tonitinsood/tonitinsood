import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  EDGAR_ATOM_VALID_COUNTS,
  assertValidEdgarAtomUrl,
  edgarAtomCount,
} from "./sec-atom.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../");

test("edgarAtomCount recognizes allowed browse-edgar values", () => {
  assert.equal(
    edgarAtomCount(
      "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&count=40&output=atom",
    ),
    40,
  );
  assert.equal(EDGAR_ATOM_VALID_COUNTS.has(40), true);
});

test("assertValidEdgarAtomUrl rejects invalid count (SEC returns 400)", () => {
  assert.throws(
    () =>
      assertValidEdgarAtomUrl(
        "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&count=5&output=atom",
      ),
    /Invalid EDGAR atom count=5/,
  );
});

test("config/sec.json atom URLs use SCHEDULE form types and valid count", async () => {
  const text = await readFile(path.join(root, "config/sec.json"), "utf8");
  const cfg = JSON.parse(text) as {
    edgar_atom_urls?: string[];
    edgar_atom_url?: string;
  };
  const urls = [
    ...(cfg.edgar_atom_urls ?? []),
    ...(cfg.edgar_atom_url ? [cfg.edgar_atom_url] : []),
  ];
  assert.ok(urls.length >= 3, "expected SEC atom URLs in config/sec.json");
  for (const url of urls) {
    assertValidEdgarAtomUrl(url);
    assert.match(url, /^https:\/\/www\.sec\.gov\//, url);
    if (url.includes("type=")) {
      assert.doesNotMatch(
        url,
        /type=13[DG](?:&|$)/,
        "use SCHEDULE+13D / SCHEDULE+13G for getcurrent feeds",
      );
    }
  }
  const dUrl = urls.find((u) => u.includes("SCHEDULE+13D"));
  const gUrl = urls.find((u) => u.includes("SCHEDULE+13G"));
  assert.ok(dUrl, "missing SCHEDULE+13D getcurrent feed");
  assert.ok(gUrl, "missing SCHEDULE+13G getcurrent feed");
});