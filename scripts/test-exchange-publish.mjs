/**
 * Local checks for exchange listing publish/update payloads.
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
const IMMUTABLE_UPDATE_KEYS = ["boundAt", "createdAt", "ownerId", "ownerEmail", "ownerName", "localId"];
const CATEGORIES = [
  "house", "apartment", "plot", "cplot", "shop", "office", "factory",
  "warehouse", "agri", "farmhouse", "car", "bike", "truck", "other"
];
const ALLOWED_KEYS = new Set([
  "title", "category", "purpose", "city", "cityOther", "area", "price", "size",
  "beds", "baths", "furnish", "make", "model", "year", "mileage", "amenities",
  "photos", "whatsapp", "desc", "wantCategory", "wantCity", "wantCityOther",
  "wantBudget", "wantNotes", "location", "ownerId", "ownerName", "ownerEmail",
  "createdAt", "updatedAt", "localId", "boundAt"
]);
const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TINY_WEBP = "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";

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

function isMillis(n) {
  return Number.isInteger(n) && n > 1500000000000 && n < 2500000000000;
}
function jpegDataUrl(p) {
  return typeof p === "string" && p.length >= 24 && p.length <= 180000 && p.slice(0, 23) === "data:image/jpeg;base64,";
}
function httpsPhoto(p) {
  return typeof p === "string" && p.length >= 16 && p.length <= 480 && p.slice(0, 8) === "https://";
}
function photosBytes(list) {
  return (list || []).reduce((n, p) => n + String(p || "").length, 0);
}
function exchangeBodyIssues(data, { requireBoundAt = false } = {}) {
  const issues = [];
  if (!data || typeof data !== "object") return ["payload missing"];
  for (const key of Object.keys(data)) {
    if (!ALLOWED_KEYS.has(key)) issues.push("extra key " + key);
  }
  if (!(typeof data.title === "string" && data.title.length > 0 && data.title.length <= 140)) issues.push("title");
  if (!CATEGORIES.includes(data.category)) issues.push("category");
  if (data.purpose !== "exchange") issues.push("purpose");
  if (!(typeof data.city === "string" && data.city.length > 0 && data.city.length <= 80)) issues.push("city");
  if (!(typeof data.cityOther === "string" && data.cityOther.length <= 80)) issues.push("cityOther");
  if (data.city === "Other" && !(data.cityOther && data.cityOther.length > 0)) issues.push("cityOther required");
  for (const [key, max] of [
    ["area", 120], ["price", 80], ["size", 80], ["beds", 8], ["baths", 8], ["furnish", 24],
    ["make", 40], ["model", 40], ["year", 8], ["mileage", 16], ["whatsapp", 20], ["desc", 2000],
    ["wantCity", 80], ["wantCityOther", 80], ["wantBudget", 120], ["wantNotes", 2000],
    ["ownerName", 80], ["ownerEmail", 120]
  ]) {
    if (!(typeof data[key] === "string" && data[key].length <= max)) issues.push(key);
  }
  if (!(typeof data.wantCategory === "string" && data.wantCategory.length <= 40 && (data.wantCategory === "" || CATEGORIES.includes(data.wantCategory)))) {
    issues.push("wantCategory");
  }
  if (!(data.wantCategory.length > 0 || data.wantCity.length > 0 || data.wantNotes.length > 0)) issues.push("want empty");
  if (!Array.isArray(data.amenities) || data.amenities.length > 10 || data.amenities.some(a => typeof a !== "string" || a.length > 40)) {
    issues.push("amenities");
  }
  if (!Array.isArray(data.photos) || data.photos.length > 6 || data.photos.some(p => !(jpegDataUrl(p) || httpsPhoto(p))) || photosBytes(data.photos) > 900000) {
    issues.push("photos");
  }
  if ("location" in data) {
    const loc = data.location;
    if (!loc || typeof loc !== "object" || Object.keys(loc).some(k => k !== "lat" && k !== "lng")) issues.push("location keys");
    else if (!(typeof loc.lat === "number" && typeof loc.lng === "number" && loc.lat >= -90 && loc.lat <= 90 && loc.lng >= -180 && loc.lng <= 180)) {
      issues.push("location range");
    }
  }
  if (!(typeof data.ownerId === "string" && data.ownerId.length > 0 && data.ownerId.length <= 80)) issues.push("ownerId");
  if (!isMillis(data.createdAt)) issues.push("createdAt");
  if (!isMillis(data.updatedAt)) issues.push("updatedAt");
  if ("localId" in data && !(typeof data.localId === "string" && data.localId.length > 0 && data.localId.length <= 80)) {
    issues.push("localId");
  }
  if (requireBoundAt && !(data.boundAt && typeof data.boundAt.toMillis === "function")) issues.push("boundAt");
  return issues;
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

function isFirestoreWrite(url) {
  return /firestore\.googleapis\.com/i.test(url) && /\/(Write|Commit|BatchWrite)|documents:commit|documents:batchWrite/i.test(url);
}

async function withPage(origin, fn, { seedDrafts = false } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-gpu"]
  });
  const page = await browser.newPage();
  const writes = [];
  page.on("request", (req) => {
    if (isFirestoreWrite(req.url())) writes.push(req.method() + " " + req.url());
  });
  if (seedDrafts) {
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem("pe_listings_v1", JSON.stringify([{
        id: "local-stale-draft-1",
        title: "Stale local draft that must not auto-publish",
        category: "house",
        city: "Lahore",
        createdAt: Date.now(),
        wantNotes: "House"
      }]));
    });
  }
  try {
    await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForFunction(() => window.__PE__ && window.__PE__.getListingsStatus() !== "loading", { timeout: 30000 });
    return await fn(page, writes);
  } finally {
    await browser.close();
  }
}

async function main() {
  const { server, origin } = await startStaticServer();
  try {
    await withPage(origin, async (page, writes) => {
      const status = await page.evaluate(() => window.__PE__.getListingsStatus());
      const listings = await page.evaluate(() => window.__PE__.getListings().map(x => ({
        id: x.id,
        title: x.title,
        boundAtType: x.boundAt && typeof x.boundAt.toMillis === "function" ? "timestamp" : typeof x.boundAt,
        localId: Object.prototype.hasOwnProperty.call(x, "localId") ? x.localId : null,
        createdAt: x.createdAt
      })));
      const cards = await page.$$eval("#featuredGrid .card", els => els.map(el => el.getAttribute("data-id")));
      await page.goto(origin + "/#search", { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(() => window.__PE__ && window.__PE__.getListingsStatus() === "ready", { timeout: 30000 });
      const searchCards = await page.$$eval("#listingGrid .card", els => els.map(el => el.getAttribute("data-id")));
      assert(searchCards.length === listings.length, "search page renders every live ad, got " + searchCards.length + " cards and " + listings.length + " cached");
      assert(searchCards.length >= LIVE_IDS.length, "search page includes the known live ads, got " + searchCards.length);
      await page.goto(origin + "/#detail/u-mxxqv4bd-ee53cc8e", { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(() => {
        const box = document.getElementById("detailBox");
        return box && /Shah Allah ditta/i.test(box.textContent || "");
      }, { timeout: 15000 });
      const toastText = await page.$eval("#toast", el => el.textContent || "");
      assert(!/Firestore blocked this/i.test(toastText), "opening the F-17 ad does not show the old Firestore blocked popup");
      await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(() => window.__PE__ && window.__PE__.getListingsStatus() === "ready", { timeout: 30000 });
      assert(status === "ready", "homepage listings status is ready");
      assert(listings.length >= LIVE_IDS.length, "homepage cache includes the known live ads, got " + listings.length);
      assert(cards.length === Math.min(8, listings.length), "homepage featured grid renders the live ads, got " + cards.length);
      for (const id of LIVE_IDS) {
        assert(listings.some(x => x.id === id), "live listing present: " + id);
        assert(cards.includes(id), "homepage card present: " + id);
      }
      assert(listings.every(x => x.boundAtType === "timestamp"), "normalizeFromCloud keeps boundAt as a Firestore Timestamp");
      const f17 = listings.find(x => x.id === "u-mxxqv4bd-ee53cc8e");
      assert(f17 && f17.localId == null, "F-17 listing omits absent localId after normalizeFromCloud");
      assert(writes.length === 0, "homepage load made no Firestore writes: " + writes.join(" | "));

      const createPayload = await page.evaluate(async (png, webp) => {
        const payload = await window.__PE__.payloadFromForm({
          title: "",
          category: "not-a-real-category",
          city: "",
          cityOther: "",
          photos: [
            png,
            webp,
            "not-a-photo",
            "http://example.com/insecure.jpg",
            "HTTPS://example.com/upper.jpg",
            "https://x",
            "https://example.com/ok-photo.jpg"
          ],
          amenities: ["Parking", 12, "This amenity name is definitely longer than forty chars"],
          wantCategory: "",
          wantCity: "",
          wantNotes: "",
          location: { lat: "nope", lng: 73 }
        }, {
          ownerId: "",
          ownerName: "Tester",
          ownerEmail: "visitor@example.com",
          createdAt: 1797885932588.9,
          updatedAt: 1797885932589.2,
          localId: ""
        });
        return payload;
      }, TINY_PNG, TINY_WEBP);

      const createIssues = exchangeBodyIssues(createPayload);
      assert(createIssues.length === 0, "create payload matches firestore.rules: " + createIssues.join(", "));
      assert(createPayload.city === "Islamabad", "empty city defaults to Islamabad");
      assert(createPayload.wantNotes === "Open to property exchange offers", "empty want fields get default notes");
      assert(!Object.prototype.hasOwnProperty.call(createPayload, "localId"), "create payload omits empty localId");
      assert(!Object.prototype.hasOwnProperty.call(createPayload, "location"), "invalid location is omitted");
      assert(createPayload.createdAt === 1797885932588, "createdAt is floored integer millis");
      assert(createPayload.photos.every(p => jpegDataUrl(p) || httpsPhoto(p)), "photos are jpeg data URLs or https URLs");
      assert(createPayload.photos.some(p => p.slice(0, 23) === "data:image/jpeg;base64,"), "PNG/WebP photos convert to JPEG");
      assert(!createPayload.photos.some(p => /png|webp|http:\/\/|HTTPS:\/\//.test(p.slice(0, 24))), "invalid photos are stripped");
      assert(createPayload.photos.length <= 6, "photos capped at 6");
      assert(photosBytes(createPayload.photos) <= 850000, "photosBytes stays under 850000");

      const otherCity = await page.evaluate(() => window.__PE__.buildExchangePayload({
        title: "Other city ad",
        category: "plot",
        city: "Other",
        cityOther: "",
        wantCategory: "house"
      }, { ownerId: "abc", createdAt: Date.now(), updatedAt: Date.now(), localId: "" }));
      assert(otherCity.city === "Other" && otherCity.cityOther === "Pakistan", "Other city with empty cityOther defaults to Pakistan");
      assert(!Object.prototype.hasOwnProperty.call(otherCity, "localId"), "buildExchangePayload omits localId empty string");

      const update = await page.evaluate((createdAt) => {
        const boundAt = {
          seconds: 1797885937,
          nanoseconds: 958000000,
          toMillis() { return 1797885937958; }
        };
        const previousMissingLocalId = {
          id: "u-mxxqv4bd-ee53cc8e",
          createdAt,
          boundAt,
          ownerId: "QjlHDZJkpNPx2ousIGb0iaL2Vvf2",
          ownerName: "Teamwork Complex",
          ownerEmail: "teamworkcomplex@gmail.com",
          location: { lat: 33.7, lng: 73.1 }
        };
        const previousWithLocalId = Object.assign({}, previousMissingLocalId, {
          localId: "u-1796008300846",
          ownerEmail: "abdulahadkhan19890@gmail.com"
        });
        const murreePrevious = {
          id: "u-mxxsdzcq-9e22e7a7",
          createdAt: 1797888492593,
          updatedAt: 1797888492593,
          boundAt,
          ownerId: "usr-1797888298796",
          ownerName: "Asi",
          ownerEmail: "abdulahadkhan19890@gmail.com"
        };
        const payload = window.__PE__.buildExchangePayload({
          title: "Edited title",
          category: "apartment",
          city: "Islamabad",
          wantNotes: "Exchange possible with any property",
          photos: []
        }, {
          ownerId: previousMissingLocalId.ownerId,
          ownerName: previousMissingLocalId.ownerName,
          ownerEmail: previousMissingLocalId.ownerEmail,
          createdAt: previousMissingLocalId.createdAt,
          updatedAt: Date.now(),
          localId: ""
        });
        const murreeForm = {
          title: "5 Marla plot for exchange in murree holiday resort",
          category: "plot",
          purpose: "exchange",
          city: "Other",
          cityOther: "Murree",
          area: "Holiday Resort",
          price: "2500000",
          size: "5 Marla",
          beds: "",
          baths: "",
          furnish: "",
          make: "",
          model: "",
          year: "",
          mileage: "",
          amenities: [],
          photos: [],
          whatsapp: "923458514492",
          desc: "",
          wantCategory: "apartment",
          wantCity: "Rawalpindi",
          wantCityOther: "",
          wantBudget: "",
          wantNotes: ""
        };
        const bodyMissing = window.__PE__.buildUpdateBody(previousMissingLocalId, payload);
        const bodyPresent = window.__PE__.buildUpdateBody(previousWithLocalId, payload);
        const murreePayload = window.__PE__.buildExchangePayload(murreeForm, {
          ownerId: murreePrevious.ownerId,
          ownerName: murreePrevious.ownerName,
          ownerEmail: murreePrevious.ownerEmail,
          createdAt: murreePrevious.createdAt,
          updatedAt: 1797888600000
        });
        const murreeBody = window.__PE__.buildUpdateBody(murreePrevious, murreePayload);
        window.__PE__.fillAddForm(Object.assign({}, murreeForm, {
          id: murreePrevious.id,
          ownerId: murreePrevious.ownerId
        }));
        const hydrated = window.__PE__.collectAddForm();
        const snap = {
          id: "u-mxxqv4bd-ee53cc8e",
          data() {
            return {
              title: "1 bed room Apartment for Exchange in Shah Allah ditta",
              category: "apartment",
              purpose: "exchange",
              city: "Islamabad",
              cityOther: "",
              area: "",
              price: "",
              size: "",
              beds: "1",
              baths: "1",
              furnish: "",
              make: "",
              model: "",
              year: "",
              mileage: "",
              amenities: ["Parking"],
              photos: [],
              whatsapp: "923458514492",
              desc: "",
              wantCategory: "plot",
              wantCity: "Lahore",
              wantCityOther: "",
              wantBudget: "",
              wantNotes: "Exchange possible with any property",
              ownerId: "QjlHDZJkpNPx2ousIGb0iaL2Vvf2",
              ownerName: "Teamwork Complex",
              ownerEmail: "teamworkcomplex@gmail.com",
              createdAt,
              updatedAt: createdAt,
              boundAt
            };
          }
        };
        const normalized = window.__PE__.normalizeFromCloud(snap);
        return {
          bodyMissing,
          bodyPresent,
          murreeBody,
          hydrated,
          normalizedBoundAt: normalized && normalized.boundAt === boundAt,
          normalizedHasLocalId: !!(normalized && Object.prototype.hasOwnProperty.call(normalized, "localId")),
          mutable: window.__PE__.EXCHANGE_MUTABLE_KEYS.slice()
        };
      }, 1797885932588);

      function leakedImmutable(body) {
        return IMMUTABLE_UPDATE_KEYS.filter(key => Object.prototype.hasOwnProperty.call(body, key));
      }
      assert(update.normalizedBoundAt, "normalizeFromCloud preserves the original boundAt Timestamp");
      assert(!update.normalizedHasLocalId, "normalizeFromCloud deletes absent localId");
      assert(leakedImmutable(update.bodyMissing).length === 0, "update omits immutable fields when localId is absent: " + leakedImmutable(update.bodyMissing).join(","));
      assert(leakedImmutable(update.bodyPresent).length === 0, "update omits localId and owner fields even when the stored ad has them");
      assert(!Object.prototype.hasOwnProperty.call(update.bodyMissing, "location"), "cleared location is omitted from the patch so the writer can deleteField it");
      assert(update.bodyMissing.title === "Edited title", "update patch carries the edited title");
      assert(update.bodyMissing.createdAt == null, "update patch does not send createdAt");
      assert(isMillis(update.bodyMissing.updatedAt), "update patch sends a fresh updatedAt");
      assert(update.murreeBody.city === "Other" && update.murreeBody.cityOther === "Murree", "Murree Other-city edit keeps city and cityOther");
      assert(update.murreeBody.wantNotes === "" && update.murreeBody.desc === "", "empty wantNotes and desc stay empty when another want field is set");
      assert(update.murreeBody.wantCategory === "apartment" && update.murreeBody.wantCity === "Rawalpindi", "Murree edit keeps want category and city");
      assert(leakedImmutable(update.murreeBody).length === 0, "Murree edit does not send owner or timestamp fields");
      assert(update.hydrated.city === "Other" && update.hydrated.cityOther === "Murree", "Edit form keeps city Other and cityOther Murree");
      assert(update.hydrated.wantCity === "Rawalpindi" && update.hydrated.wantNotes === "" && update.hydrated.desc === "", "Edit form keeps Rawalpindi and empty notes");
      const mutableIssues = exchangeBodyIssues(Object.assign({
        ownerId: "usr-1797888298796",
        ownerName: "Asi",
        ownerEmail: "abdulahadkhan19890@gmail.com",
        createdAt: 1797888492593
      }, update.murreeBody));
      assert(mutableIssues.length === 0, "Murree update fields still satisfy exchangeBodyOk aside from server-owned keys: " + mutableIssues.join(", "));

      const errMsg = await page.evaluate(() => window.__PE__.firestoreErrorMessage({
        code: "permission-denied",
        message: "Missing or insufficient permissions."
      }, "publish"));
      assert(errMsg.indexOf("Could not save right now") === 0, "permission-denied uses a short user-facing message");
      assert(errMsg.indexOf("Firebase Console") < 0, "permission-denied message no longer tells visitors to paste firestore.rules");
      assert(errMsg.indexOf("permission-denied") >= 0, "permission-denied message includes the short error code");
      assert(await page.evaluate(() => window.__PE__.maybeAutoMigrate == null), "auto-migrate is not exposed as a page-load publisher");
    });

    await withPage(origin, async (page, writes) => {
      await page.waitForSelector("[data-clear-drafts]", { timeout: 15000 });
      const banner = await page.$eval("#homeMigrate", el => el.textContent);
      assert(/saved ad/.test(banner), "stale local drafts show the manual publish banner");
      assert(await page.$("[data-clear-drafts]") != null, "banner includes Clear saved drafts");
      const publishOrSignIn = await page.$("[data-publish-saved], #homeMigrate a[href='#login']");
      assert(publishOrSignIn != null, "banner keeps a manual publish or owner sign-in action");
      await new Promise(r => setTimeout(r, 2500));
      assert(writes.length === 0, "stale local drafts are not auto-published on page load");
      const before = await page.evaluate(() => window.__PE__.getListings().map(x => x.id).sort().join(","));
      await page.click("[data-clear-drafts]");
      await page.waitForFunction(() => !document.querySelector("[data-clear-drafts]"));
      const after = await page.evaluate(() => ({
        ids: window.__PE__.getListings().map(x => x.id).sort().join(","),
        local: JSON.parse(localStorage.getItem("pe_listings_v1") || "[]")
      }));
      assert(after.ids === before, "clearing drafts does not change live listings");
      assert(after.local.length === 0, "Clear saved drafts removes unpublished localStorage ads");
      assert(writes.length === 0, "clearing drafts made no Firestore writes");
    }, { seedDrafts: true });
  } finally {
    server.close();
  }

  if (failed) {
    console.error("\n" + failed + " assertion(s) failed");
    process.exit(1);
  }
  console.log("\nAll exchange publish checks passed. No production writes were made.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
