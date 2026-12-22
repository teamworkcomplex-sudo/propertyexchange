/**
 * Browser checks for live listing load and hash routing.
 * Reads public Firestore listings. Never writes to production.
 */
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const LIVE_IDS = [
  "u-1796008300846",
  "u-mx3m4tbu-86fada51",
  "u-mxvh6m4r-cc533c18",
  "u-mxwdxg02-9ca04b33",
  "u-mxxqv4bd-ee53cc8e",
  "u-mxxsdzcq-9e22e7a7"
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json"
};

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed++;
    console.error("FAIL:", msg);
  } else {
    console.log("ok:", msg);
  }
}

function startStaticServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith("/")) path += "index.html";
    const file = join(ROOT, path.replace(/^\/+/, ""));
    if (!file.startsWith(ROOT) || !existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((resolveServer) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveServer({ server, origin: "http://127.0.0.1:" + port });
    });
  });
}

function isFirestoreTraffic(url) {
  return /firestore\.googleapis\.com/i.test(url);
}

function isFirestoreWrite(url) {
  return isFirestoreTraffic(url) && /\/(Write|Commit|BatchWrite)|documents:commit|documents:batchWrite/i.test(url);
}

async function launchBrowser() {
  return puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-gpu"]
  });
}

async function featuredState(page) {
  return page.evaluate(() => ({
    hash: location.hash,
    page: window.__PE__.currentPage(),
    visible: window.__PE__.visiblePage(),
    status: window.__PE__.getListingsStatus(),
    error: window.__PE__.getListingsError(),
    slow: window.__PE__.getListingsSlow(),
    count: window.__PE__.getListings().length,
    cards: [...document.querySelectorAll("#featuredGrid .card")].map(el => el.getAttribute("data-id")),
    featuredText: document.getElementById("featuredGrid")?.innerText || "",
    homeStatus: document.getElementById("homeLiveStatus")?.innerText || "",
    homeActive: document.getElementById("page-home")?.classList.contains("active")
  }));
}

async function waitForReady(page, timeout = 45000) {
  await page.waitForFunction(() => window.__PE__ && window.__PE__.getListingsStatus() === "ready", { timeout });
}

async function assertHomeCards(page, label) {
  const state = await featuredState(page);
  assert(state.homeActive, label + ": homepage is visible");
  assert(state.status === "ready", label + ": listings status is ready, got " + state.status);
  assert(state.cards.length >= LIVE_IDS.length, label + ": featured grid rendered live ads, got " + state.cards.length);
  assert(!/Loading live exchange listings/.test(state.featuredText), label + ": homepage is not stuck on the loading message");
  for (const id of LIVE_IDS) {
    assert(state.cards.includes(id), label + ": homepage card present: " + id);
  }
  return state;
}

async function withPage(origin, fn, { interceptFirestore = false } = {}) {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const writes = [];
  const held = [];
  let releaseFirestore = () => {};
  const firestoreGate = interceptFirestore
    ? new Promise(resolve => { releaseFirestore = resolve; })
    : Promise.resolve();

  if (interceptFirestore) {
    await page.setRequestInterception(true);
    page.on("request", req => {
      const url = req.url();
      if (isFirestoreWrite(url)) writes.push(req.method() + " " + url);
      if (isFirestoreTraffic(url)) {
        held.push(url);
        firestoreGate.then(() => req.continue()).catch(() => {});
        return;
      }
      req.continue();
    });
  } else {
    page.on("request", req => {
      if (isFirestoreWrite(req.url())) writes.push(req.method() + " " + req.url());
    });
  }

  try {
    return await fn(page, { writes, held, releaseFirestore });
  } finally {
    releaseFirestore();
    await browser.close();
  }
}

async function main() {
  const { server, origin } = await startStaticServer();
  try {
    await withPage(origin, async (page, { writes }) => {
      await page.goto(origin + "/#listings", { waitUntil: "domcontentloaded", timeout: 60000 });
      await waitForReady(page);
      const state = await assertHomeCards(page, "#listings");
      assert(state.page === "home", "#listings is treated as the homepage");
      assert(writes.length === 0, "#listings load made no Firestore writes");
    });

    await withPage(origin, async (page, { writes }) => {
      await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForSelector("a.skip", { timeout: 10000 });
      await page.focus("a.skip");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash === "#main", { timeout: 5000 });
      await waitForReady(page);
      const state = await assertHomeCards(page, "skip link");
      assert(state.page === "home", "Skip to content keeps the homepage as the current page");
      const focused = await page.evaluate(() => document.activeElement && document.activeElement.id);
      assert(focused === "main", "Skip to content moves focus to main, got " + focused);
      assert(writes.length === 0, "skip-link load made no Firestore writes");
    });

    await withPage(origin, async (page, { writes }) => {
      await page.goto(origin + "/#not-a-real-page", { waitUntil: "domcontentloaded", timeout: 60000 });
      await waitForReady(page);
      await assertHomeCards(page, "unknown hash");
      assert(writes.length === 0, "unknown-hash load made no Firestore writes");
    });

    await withPage(origin, async (page, { writes, held, releaseFirestore }) => {
      await page.evaluateOnNewDocument(() => {
        const orig = window.setTimeout;
        window.setTimeout = function(fn, ms, ...args) {
          /* Speed up the slow-connection notice so the test does not wait 15s,
             while still proving a late snapshot recovers the homepage. */
          if (ms === 15000) ms = 700;
          if (ms === 12000) ms = 700;
          return orig.call(this, fn, ms, ...args);
        };
      });
      const nav = page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(() => window.__PE__, { timeout: 15000 });
      await new Promise(r => setTimeout(r, 2500));
      const during = await featuredState(page);
      assert(held.length > 0, "slow-load test held Firestore traffic, held " + held.length);
      assert(during.status === "loading", "slow Firestore load stays in loading, got " + during.status);
      assert(!/taking too long/i.test(during.error + " " + during.homeStatus + " " + during.featuredText),
        "slow load does not show the premature timeout error");
      assert(/Loading live exchange listings|still loading/i.test(during.homeStatus + " " + during.featuredText),
        "slow load keeps a visible loading state");
      if (during.slow) {
        assert(/Refresh/.test(during.homeStatus), "slow-connection notice includes a refresh control");
      }
      releaseFirestore();
      await nav;
      await waitForReady(page, 60000);
      const after = await assertHomeCards(page, "slow load");
      assert(after.error === "", "slow load clears any earlier notice after the snapshot");
      assert(writes.length === 0, "slow load made no Firestore writes");
    }, { interceptFirestore: true });

    await withPage(origin, async (page) => {
      await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
      await waitForReady(page);
      const recovered = await page.evaluate((ids) => {
        const docs = ids.map(id => {
          const item = window.__PE__.getListings().find(x => x.id === id);
          return {
            id,
            data() { return Object.assign({}, item, { boundAt: item && item.boundAt }); }
          };
        });
        window.__PE__.applyExchangeSnapshot({
          docs: [],
          metadata: { fromCache: true }
        });
        const afterEmptyCache = {
          status: window.__PE__.getListingsStatus(),
          cards: document.querySelectorAll("#featuredGrid .card").length
        };
        window.__PE__.applyExchangeSnapshot({
          docs,
          metadata: { fromCache: false }
        });
        return {
          afterEmptyCache,
          status: window.__PE__.getListingsStatus(),
          cards: [...document.querySelectorAll("#featuredGrid .card")].map(el => el.getAttribute("data-id"))
        };
      }, LIVE_IDS);
      assert(recovered.afterEmptyCache.status === "ready", "empty cache snapshot does not wipe a ready homepage");
      assert(recovered.status === "ready", "late server snapshot keeps listings ready");
      assert(recovered.cards.length >= LIVE_IDS.length, "late snapshot still renders homepage cards");
    });
  } finally {
    server.close();
  }

  if (failed) {
    console.error("\n" + failed + " assertion(s) failed");
    process.exit(1);
  }
  console.log("\nAll exchange listing load checks passed. No production writes were made.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
