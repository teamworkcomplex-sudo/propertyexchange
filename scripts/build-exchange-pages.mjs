import { createRequire } from "node:module";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.SHARP_REQUIRE_FROM || import.meta.url);
const sharp = require("sharp");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://zameenexchange.com";
const PROJECT = "property-auctions";
const LIST_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/exchangeListings`;
const DEFAULT_OG = ORIGIN + "/auction/og-default.jpg";
const DEFAULT_WHATSAPP = "923458514492";
const CALL_DISPLAY_FALLBACK = "0345-8514492";
const STATIC_LASTMOD = "2026-11-30";
const ROOT_STATIC = [
  "/",
  "/auction/",
  "/auction/policy.html",
  "/about.html",
  "/contact.html",
  "/privacy-policy.html",
  "/terms.html",
  "/islamabad-property-exchange.html",
  "/rawalpindi-property-exchange.html",
  "/taxila-hill-view-property.html",
  "/how-property-exchange-works-pakistan.html",
  "/islamabad-rawalpindi-plot-house-exchange-guide.html",
  "/property-exchange-checklist-pakistan.html"
];
const CATEGORY_LABELS = {
  house: "House",
  apartment: "Apartment",
  plot: "Residential Plot",
  cplot: "Commercial Plot",
  shop: "Shop / Commercial",
  office: "Office",
  factory: "Factory",
  warehouse: "Warehouse",
  agri: "Agricultural Land",
  farmhouse: "Farmhouse",
  car: "Car",
  bike: "Motorcycle",
  truck: "Truck / Commercial Vehicle",
  other: "Other"
};
const PUBLIC_KEYS = [
  "title", "category", "purpose", "city", "cityOther", "area", "price", "size",
  "beds", "baths", "furnish", "make", "model", "year", "mileage", "amenities",
  "photos", "whatsapp", "desc", "wantCategory", "wantCity", "wantCityOther",
  "wantBudget", "wantNotes", "location", "ownerName", "createdAt", "updatedAt"
];

function fieldValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) {
    return (v.arrayValue.values || []).map(fieldValue).filter((item) => item != null);
  }
  if ("mapValue" in v) {
    const out = {};
    const fields = (v.mapValue && v.mapValue.fields) || {};
    for (const [key, value] of Object.entries(fields)) out[key] = fieldValue(value);
    return out;
  }
  return null;
}

function docFields(doc) {
  const out = {};
  for (const key of PUBLIC_KEYS) {
    if (doc.fields && doc.fields[key]) out[key] = fieldValue(doc.fields[key]);
  }
  out.id = String(doc.name || "").split("/").pop();
  out.updateTime = doc.updateTime || "";
  return out;
}

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Firestore ${res.status} for ${url}: ${text.slice(0, 240)}`);
  }
  return res.json();
}

async function listCollection(url) {
  const docs = [];
  let pageToken = "";
  do {
    const pageUrl = new URL(url);
    pageUrl.searchParams.set("pageSize", "100");
    if (pageToken) pageUrl.searchParams.set("pageToken", pageToken);
    const data = await getJson(pageUrl.href);
    docs.push(...(data.documents || []));
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return docs;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function jsonLd(data) {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function clip(s, n) {
  return String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
}

function catLabel(id) {
  return CATEGORY_LABELS[id] || clip(id, 40) || "Property";
}

function displayCity(item) {
  if (!item) return "";
  if (item.city === "Other" || item.cityOther) return clip(item.cityOther || item.city, 80);
  return clip(item.city, 80);
}

function placeLabel(item) {
  const area = clip(item.area, 120);
  const city = displayCity(item);
  if (area && city && area.toLowerCase() !== city.toLowerCase()) return area + ", " + city;
  return area || city || "Pakistan";
}

function wantBudgetText(raw) {
  const text = clip(raw, 120);
  if (!text) return "";
  if (/^\d+(\.\d+)?$/.test(text.replace(/[,،]/g, ""))) {
    const n = parsePKR(text);
    if (n != null) return "PKR " + formatPKR(n);
  }
  return text;
}

function wantLine(item) {
  const bits = [];
  if (item.wantCategory) bits.push(catLabel(item.wantCategory));
  if (item.wantCity) bits.push(item.wantCity === "Other" ? (item.wantCityOther || "Other") : item.wantCity);
  if (item.wantBudget) bits.push(wantBudgetText(item.wantBudget));
  if (!bits.length && !item.wantNotes) return "Open to exchange offers";
  return (bits.join(", ") || "") + (item.wantNotes ? (bits.length ? " — " : "") + clip(item.wantNotes, 400) : "");
}

function parsePKR(text) {
  const s = String(text == null ? "" : text).replace(/[,،]/g, "").toLowerCase();
  const m = s.match(/(\d+(?:\.\d+)?)\s*(crore|cr|lakh|lac|lacs|million|mn|thousand|k)?/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!isFinite(n)) return null;
  const u = m[2] || "";
  if (/crore|^cr$/.test(u)) return n * 1e7;
  if (/lakh|lac/.test(u)) return n * 1e5;
  if (/million|^mn$/.test(u)) return n * 1e6;
  if (/thousand|^k$/.test(u)) return n * 1e3;
  return n >= 1000 ? n : n;
}

function trimNum(n) {
  return String(Math.round(n * 100) / 100);
}

function formatPKR(rupees) {
  if (rupees == null || !isFinite(rupees)) return "";
  if (rupees >= 1e7) return trimNum(rupees / 1e7) + " Crore";
  if (rupees >= 1e5) return trimNum(rupees / 1e5) + " Lakh";
  return Math.round(rupees).toLocaleString("en-US");
}

function priceText(item) {
  const v = parsePKR(item.price);
  return v != null ? "PKR " + formatPKR(v) : (clip(item.price, 80) || "Value on request");
}

function priceNumber(item) {
  const v = parsePKR(item.price);
  return v != null ? String(Math.round(v)) : "";
}

function waDigits(num) {
  let n = String(num || DEFAULT_WHATSAPP).replace(/[^\d]/g, "");
  if (n.startsWith("0")) n = "92" + n.slice(1);
  return n || DEFAULT_WHATSAPP;
}

function displayPhone(num) {
  const n = waDigits(num);
  if (n.startsWith("92") && n.length === 12) return "0" + n.slice(2, 5) + "-" + n.slice(5);
  return n || CALL_DISPLAY_FALLBACK;
}

function waHref(num, text) {
  return "https://wa.me/" + waDigits(num) + (text ? "?text=" + encodeURIComponent(text) : "");
}

function telHref(num) {
  return "tel:+" + waDigits(num);
}

function pageUrlFor(id) {
  return ORIGIN + "/exchange/" + encodeURIComponent(id) + "/";
}

function appUrlFor(id) {
  return ORIGIN + "/#detail/" + encodeURIComponent(id);
}

function seoTitle(item) {
  const title = clip(item.title, 140) || "Exchange listing";
  const area = clip(item.area, 120);
  const city = displayCity(item);
  const lower = title.toLowerCase();
  const extras = [];
  if (area && !lower.includes(area.toLowerCase())) extras.push(area);
  if (city && !lower.includes(city.toLowerCase()) && !extras.some((part) => part.toLowerCase() === city.toLowerCase())) extras.push(city);
  const withPlace = extras.length ? title + ", " + extras.join(", ") : title;
  return withPlace + " | Property Exchange Pakistan | Zameen Exchange";
}

function seoDescription(item) {
  const title = clip(item.title, 140) || "Exchange listing";
  const place = placeLabel(item);
  const price = priceText(item);
  const want = wantLine(item);
  const lower = title.toLowerCase();
  const area = clip(item.area, 120).toLowerCase();
  const city = displayCity(item).toLowerCase();
  const titled = (area && lower.includes(area)) || (city && lower.includes(city)) || lower.includes(place.toLowerCase())
    ? title
    : title + " in " + place;
  const bits = [
    titled + ".",
    "Estimated value " + price + ".",
    "Owner wants " + want + " in exchange.",
    "See photos, specs, and contact the owner on Zameen Exchange."
  ];
  let desc = bits.join(" ");
  if (desc.length > 300) desc = desc.slice(0, 297).replace(/\s+\S*$/, "") + "...";
  return desc;
}

function lastmodOf(item) {
  const fromUpdate = String(item.updateTime || "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromUpdate)) return fromUpdate;
  const ms = Number(item.updatedAt || item.createdAt || 0);
  if (ms > 1500000000000) return new Date(ms).toISOString().slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

function decodeDataUrl(dataUrl) {
  const match = String(dataUrl || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  return Buffer.from(match[1].replace(/\s/g, ""), "base64");
}

async function photoBuffer(src) {
  const value = String(src || "").trim();
  if (!value) return null;
  const decoded = decodeDataUrl(value);
  if (decoded) return decoded;
  if (!/^https:\/\//i.test(value)) return null;
  const res = await fetch(value);
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length ? buf : null;
}

async function jpeg(input, width) {
  const img = sharp(input, { failOn: "none" }).rotate();
  const meta = await img.metadata();
  const target = Math.min(width, meta.width || width);
  const out = sharp(input, { failOn: "none" }).rotate();
  if ((meta.width || 0) > width) out.resize({ width, withoutEnlargement: true });
  const buf = await out.jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  const info = await sharp(buf).metadata();
  return { buf, width: info.width || target, height: info.height || 0 };
}

async function ogCrop(input) {
  return sharp(input, { failOn: "none" })
    .rotate()
    .resize(1200, 630, { fit: "cover", position: "centre" })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
}

function photosOf(item) {
  return (Array.isArray(item.photos) ? item.photos : []).map((p) => String(p || "").trim()).filter(Boolean).slice(0, 6);
}

function furnishLabel(id) {
  if (id === "unfurnished") return "Unfurnished";
  if (id === "semi") return "Semi-furnished";
  if (id === "furnished") return "Fully furnished";
  return clip(id, 24);
}

function factRows(item) {
  const vehicle = ["car", "bike", "truck"].includes(item.category);
  return [
    ["Category", catLabel(item.category)],
    ["City", displayCity(item)],
    ["Area", clip(item.area, 120)],
    ["Estimated value", priceText(item)],
    ["Size", clip(item.size, 80)],
    vehicle ? ["Make", clip(item.make, 40)] : ["Bedrooms", clip(item.beds, 8)],
    vehicle ? ["Model", clip(item.model, 40)] : ["Bathrooms", clip(item.baths, 8)],
    vehicle ? ["Year", clip(item.year, 8)] : ["Furnishing", item.furnish ? furnishLabel(item.furnish) : ""],
    vehicle ? ["Mileage", item.mileage ? clip(item.mileage, 16) + " km" : ""] : ["", ""],
    ["Wants in exchange", wantLine(item)]
  ].filter(([, v]) => v);
}

function pageHtml(item, photos, others) {
  const id = item.id;
  const pageUrl = pageUrlFor(id);
  const appUrl = appUrlFor(id);
  const heading = clip(item.title, 140) || "Exchange listing";
  const fullTitle = seoTitle(item);
  const desc = seoDescription(item);
  const hasPhoto = photos.length > 0;
  const imageUrl = hasPhoto ? pageUrl + "og.jpg" : DEFAULT_OG;
  const city = displayCity(item);
  const place = placeLabel(item);
  const inquire = "Hello, I saw \"" + heading + "\" on Zameen Exchange and I am interested in an exchange.";
  const price = priceNumber(item);
  const ld = {
    "@context": "https://schema.org",
    "@type": "RealEstateListing",
    name: heading,
    description: desc,
    url: pageUrl,
    image: hasPhoto ? [imageUrl, pageUrl + photos[0].file] : imageUrl,
    address: {
      "@type": "PostalAddress",
      streetAddress: clip(item.area, 120) || undefined,
      addressLocality: city || "Pakistan",
      addressCountry: "PK"
    },
    offers: {
      "@type": "Offer",
      price: price || undefined,
      priceCurrency: "PKR",
      availability: "https://schema.org/InStock",
      url: pageUrl
    }
  };
  if (item.location && isFinite(Number(item.location.lat)) && isFinite(Number(item.location.lng))) {
    ld.geo = {
      "@type": "GeoCoordinates",
      latitude: Number(item.location.lat),
      longitude: Number(item.location.lng)
    };
  }
  const gallery = photos.map((photo, i) =>
    `<figure><img src="${escapeHtml(photo.file)}" alt="${escapeHtml(heading + " photo " + (i + 1))}" width="${photo.width}" height="${photo.height}" loading="${i ? "lazy" : "eager"}" decoding="async"></figure>`
  ).join("\n      ");
  const amenities = (Array.isArray(item.amenities) ? item.amenities : []).map((a) => clip(a, 40)).filter(Boolean);
  const maps = item.location && isFinite(Number(item.location.lat)) && isFinite(Number(item.location.lng))
    ? "https://www.google.com/maps?q=" + encodeURIComponent(item.location.lat + "," + item.location.lng)
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#4c1d95" />
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-2DBH5L4NM1"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-2DBH5L4NM1');
  </script>
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48x48.png">
  <link rel="icon" type="image/png" sizes="96x96" href="/favicon-96x96.png">
  <link rel="icon" type="image/png" sizes="192x192" href="/favicon-192x192.png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(desc)}" />
  <link rel="canonical" href="${escapeHtml(pageUrl)}" />
  <meta name="robots" content="index,follow" />
  <meta property="og:site_name" content="Zameen Exchange" />
  <meta property="og:type" content="product" />
  <meta property="og:locale" content="en_PK" />
  <meta property="og:url" content="${escapeHtml(pageUrl)}" />
  <meta property="og:title" content="${escapeHtml(fullTitle)}" />
  <meta property="og:description" content="${escapeHtml(desc)}" />
  <meta property="og:image" content="${escapeHtml(imageUrl)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${escapeHtml(heading)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(fullTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(desc)}" />
  <meta name="twitter:image" content="${escapeHtml(imageUrl)}" />
  <script type="application/ld+json">${jsonLd(ld)}</script>
  <style>
    :root { --navy:#4c1d95; --ink:#1f1633; --muted:#5c5670; --line:#e6e0f2; --bg:#f6f3fb; --gold:#f4c430; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.55; }
    main { max-width: 860px; margin: 0 auto; padding: 20px 16px 48px; }
    h1 { font-size: clamp(1.45rem, 4vw, 1.9rem); line-height: 1.25; margin: 0 0 8px; }
    h2 { font-size: 1.15rem; margin: 22px 0 10px; }
    .meta { color: var(--muted); margin: 0 0 14px; }
    .crumbs { font-size: .92rem; color: var(--muted); margin: 0 0 12px; }
    .crumbs a { color: var(--navy); font-weight: 700; text-decoration: none; }
    .price { font-size: 1.45rem; font-weight: 800; color: var(--navy); margin: 0 0 12px; }
    .gallery { display: grid; gap: 10px; }
    .gallery figure { margin: 0; }
    img { width: 100%; height: auto; border-radius: 16px; background: #ece7f6; display: block; }
    table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 16px; overflow: hidden; }
    th, td { text-align: left; padding: 10px 14px; border-bottom: 1px solid var(--line); vertical-align: top; }
    th { width: 38%; color: var(--muted); font-weight: 600; }
    .want { background: #fff8e6; border: 1px solid #f0d48a; border-radius: 16px; padding: 14px 16px; margin: 16px 0; }
    .want b { display: block; margin-bottom: 4px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
    a.btn, button.btn { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 12px 16px; border-radius: 12px; font-weight: 700; text-decoration: none; border: 0; cursor: pointer; font: inherit; }
    a.btn.wa, button.btn.wa { background: #128C7E; color: #fff; }
    a.btn.call { background: #1f1633; color: #fff; }
    a.btn.ghost { background: #fff; color: var(--navy); border: 1px solid #d4c8ee; }
    a.btn.gold { background: var(--gold); color: #1f1633; }
    .amen { display: flex; flex-wrap: wrap; gap: 8px; }
    .amen span { background: #fff; border: 1px solid var(--line); border-radius: 999px; padding: 5px 12px; font-size: .9rem; }
    .desc { white-space: pre-wrap; background: #fff; border-radius: 16px; padding: 14px 16px; }
    form.inquiry { background: #fff; border-radius: 16px; padding: 16px; display: grid; gap: 10px; }
    form.inquiry label { display: grid; gap: 4px; font-weight: 600; }
    form.inquiry input, form.inquiry textarea { min-height: 44px; border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; font: inherit; }
    .others a { color: var(--navy); font-weight: 700; }
    p.note { color: var(--muted); font-size: .92rem; }
    @media (max-width: 640px) {
      .actions a.btn, .actions button.btn { flex: 1 1 100%; }
      th, td { display: block; width: 100%; }
      th { padding-bottom: 0; border-bottom: 0; }
    }
  </style>
</head>
<body>
  <main>
    <nav class="crumbs" aria-label="Breadcrumb"><a href="${ORIGIN}/">Zameen Exchange</a> › <a href="${ORIGIN}/#search">Exchange ads</a> › <span>${escapeHtml(heading)}</span></nav>
    <p class="meta">Team Work Complex Pvt Ltd · Property exchange · Pakistan</p>
    <h1>${escapeHtml(heading)}</h1>
    <p class="meta">${escapeHtml([place, catLabel(item.category), clip(item.size, 80)].filter(Boolean).join(" · "))}</p>
    <p class="price">${escapeHtml(priceText(item))}</p>
    <div class="actions">
      <a class="btn wa" href="${escapeHtml(waHref(item.whatsapp, inquire))}">WhatsApp</a>
      <a class="btn call" href="${escapeHtml(telHref(item.whatsapp))}">Call ${escapeHtml(displayPhone(item.whatsapp))}</a>
      <a class="btn gold" href="${escapeHtml(appUrl)}">Open in the exchange app</a>
    </div>
    ${gallery ? `<div class="gallery">${gallery}</div>` : ""}
    <div class="want"><b>Wants in exchange</b>${escapeHtml(wantLine(item))}</div>
    <table>
      ${factRows(item).map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join("\n      ")}
    </table>
    ${amenities.length ? `<h2>Amenities</h2><div class="amen">${amenities.map((a) => `<span>${escapeHtml(a)}</span>`).join("")}</div>` : ""}
    ${item.desc ? `<h2>Description</h2><div class="desc">${escapeHtml(item.desc)}</div>` : ""}
    ${maps ? `<p><a class="btn ghost" href="${escapeHtml(maps)}" target="_blank" rel="noopener noreferrer">View location on Google Maps</a></p>` : ""}
    ${item.ownerName ? `<p class="meta">Listed by ${escapeHtml(clip(item.ownerName, 80))}</p>` : ""}
    <h2>Send an inquiry</h2>
    <form class="inquiry" id="inquiryForm">
      <label>Your name <input name="name" required autocomplete="name"></label>
      <label>Phone <input name="phone" required inputmode="tel" autocomplete="tel"></label>
      <label>Message <textarea name="message" rows="3">I am interested in this exchange listing.</textarea></label>
      <button class="btn wa" type="submit">Send inquiry on WhatsApp</button>
    </form>
    <p><a class="btn ghost" href="${ORIGIN}/">Back to all exchange ads</a> <a class="btn ghost" href="${ORIGIN}/#search">Browse exchanges</a></p>
    <h2>Other exchange ads</h2>
    ${others.length ? `<ul class="others">${others.map((other) => `<li><a href="${escapeHtml(pageUrlFor(other.id))}">${escapeHtml(clip(other.title, 140) || "Exchange listing")}</a> · ${escapeHtml(placeLabel(other))}</li>`).join("")}</ul>` : `<p class="note">No other live exchange ads right now.</p>`}
    <p class="note">Always verify ownership documents yourself before any token or transfer. Owner email addresses are not shown on this page.</p>
  </main>
  <script>
    document.getElementById("inquiryForm").addEventListener("submit", function (event) {
      event.preventDefault();
      var form = event.target;
      var name = (form.name.value || "").trim();
      var phone = (form.phone.value || "").trim();
      var message = (form.message.value || "").trim();
      var text = "Hello, I am " + name + " (" + phone + "). " + message + " Listing: " + ${JSON.stringify(heading + " " + pageUrl)};
      window.open(${JSON.stringify(waHref(item.whatsapp, "") + "?text=")} + encodeURIComponent(text), "_blank", "noopener");
    });
  </script>
</body>
</html>
`;
}

function indexHtml(listings) {
  const cards = listings.map((item) => {
    const href = "/exchange/" + encodeURIComponent(item.id) + "/";
    return `<article><a href="${escapeHtml(href)}"><h2>${escapeHtml(clip(item.title, 140) || "Exchange listing")}</h2><p>${escapeHtml(placeLabel(item))} · ${escapeHtml(priceText(item))}</p><p>Wants: ${escapeHtml(wantLine(item))}</p></a></article>`;
  }).join("\n    ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-2DBH5L4NM1"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-2DBH5L4NM1');
  </script>
  <title>Live property exchange ads | Property Exchange Pakistan | Zameen Exchange</title>
  <meta name="description" content="Browse live property exchange ads in Pakistan. Open a listing for photos, price, city, and what the owner wants in exchange." />
  <link rel="canonical" href="${ORIGIN}/exchange/" />
  <meta name="robots" content="index,follow" />
  <meta property="og:title" content="Live property exchange ads | Zameen Exchange" />
  <meta property="og:description" content="Browse live property exchange ads in Pakistan." />
  <meta property="og:url" content="${ORIGIN}/exchange/" />
  <meta property="og:type" content="website" />
  <meta property="og:image" content="${DEFAULT_OG}" />
  <link rel="icon" href="/favicon.ico" sizes="any">
  <style>
    body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; background: #f6f3fb; color: #1f1633; }
    main { max-width: 860px; margin: 0 auto; padding: 24px 16px 48px; }
    a { color: #4c1d95; }
    article { background: #fff; border-radius: 16px; padding: 16px; margin: 0 0 12px; }
    article a { text-decoration: none; color: inherit; display: block; }
    h1 { margin-top: 0; }
    h2 { margin: 0 0 6px; font-size: 1.15rem; color: #4c1d95; }
    p { margin: 0 0 6px; color: #5c5670; }
  </style>
</head>
<body>
  <main>
    <p><a href="${ORIGIN}/">Zameen Exchange</a> · <a href="${ORIGIN}/#search">Open the interactive exchange</a></p>
    <h1>Live property exchange ads</h1>
    ${cards || "<p>No live exchange ads are published right now.</p>"}
  </main>
</body>
</html>
`;
}

function sitemapXml(urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `<lastmod>${escapeHtml(u.lastmod)}</lastmod>` : ""}</url>`).join("\n") +
    `\n</urlset>\n`;
}

function parseSitemap(xml) {
  const urls = [];
  const re = /<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]*)<\/lastmod>)?\s*<\/url>/g;
  let match;
  while ((match = re.exec(xml))) {
    urls.push({ loc: match[1], lastmod: match[2] || "" });
  }
  return urls;
}

async function existingAuctionUrls() {
  const urls = [];
  const dir = join(ROOT, "auction", "p");
  try {
    for (const name of await readdir(dir)) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) continue;
      urls.push(ORIGIN + "/auction/p/" + encodeURIComponent(name) + "/");
    }
  } catch {}
  return urls;
}

async function writeSitemap(listings) {
  const path = join(ROOT, "sitemap.xml");
  let previous = [];
  try { previous = parseSitemap(await readFile(path, "utf8")); } catch { previous = []; }
  const byLoc = new Map(previous.map((u) => [u.loc, u]));
  const keep = [];
  const seen = new Set();
  const add = (loc, lastmod) => {
    if (seen.has(loc)) return;
    seen.add(loc);
    keep.push({ loc, lastmod: lastmod || (byLoc.get(loc) && byLoc.get(loc).lastmod) || STATIC_LASTMOD });
  };
  for (const pathName of ROOT_STATIC) add(ORIGIN + pathName, byLoc.get(ORIGIN + pathName)?.lastmod);
  for (const loc of await existingAuctionUrls()) add(loc, byLoc.get(loc)?.lastmod);
  for (const prev of previous) {
    if (prev.loc.includes("/exchange/")) continue;
    add(prev.loc, prev.lastmod);
  }
  const exchangeIndexLast = listings.map(lastmodOf).filter(Boolean).sort().pop() || STATIC_LASTMOD;
  add(ORIGIN + "/exchange/", exchangeIndexLast);
  for (const item of listings) add(pageUrlFor(item.id), lastmodOf(item));
  await writeFile(path, sitemapXml(keep));
}

async function main() {
  const docs = await listCollection(LIST_URL);
  const listings = [];
  for (const doc of docs) {
    const item = docFields(doc);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(item.id)) continue;
    listings.push(item);
  }
  listings.sort((a, b) => String(b.updateTime || "").localeCompare(String(a.updateTime || "")));

  const dir = join(ROOT, "exchange");
  await mkdir(dir, { recursive: true });
  const keep = new Set(listings.map((item) => item.id));
  for (const name of await readdir(dir)) {
    if (name === "index.html" || name === "ids.json") continue;
    if (!keep.has(name)) await rm(join(dir, name), { recursive: true, force: true });
  }

  const pages = [];
  for (const item of listings) {
    const folder = join(dir, item.id);
    await mkdir(folder, { recursive: true });
    const photos = [];
    for (const src of photosOf(item)) {
      try {
        const buf = await photoBuffer(src);
        if (!buf) continue;
        const image = await jpeg(buf, 1200);
        const file = "photo-" + (photos.length + 1) + ".jpg";
        await writeFile(join(folder, file), image.buf);
        photos.push({ file, width: image.width, height: image.height, source: buf });
      } catch (err) {
        console.warn("Photo skipped for", item.id, err && err.message);
      }
    }
    if (photos.length) {
      await writeFile(join(folder, "og.jpg"), await ogCrop(photos[0].source));
    } else {
      await rm(join(folder, "og.jpg"), { force: true });
    }
    for (const name of await readdir(folder)) {
      if (name === "index.html" || name === "og.jpg") continue;
      if (!/^photo-\d+\.jpg$/.test(name) || !photos.some((p) => p.file === name)) {
        await rm(join(folder, name), { force: true });
      }
    }
    const others = listings.filter((other) => other.id !== item.id);
    await writeFile(join(folder, "index.html"), pageHtml(item, photos, others));
    pages.push({
      id: item.id,
      lastmod: lastmodOf(item),
      photos: photos.length,
      og: photos.length ? pageUrlFor(item.id) + "og.jpg" : DEFAULT_OG
    });
    console.log("Wrote", item.id, photos.length ? photos.length + " photo(s)" : "no photo");
  }

  await writeFile(join(dir, "index.html"), indexHtml(listings));
  const generatedAt = pages.map((page) => page.lastmod).filter(Boolean).sort().pop() || new Date().toISOString().slice(0, 10);
  await writeFile(join(dir, "ids.json"), JSON.stringify({
    generatedAt,
    ids: listings.map((item) => item.id),
    pages
  }, null, 2) + "\n");
  await writeSitemap(listings);
  console.log(`Wrote ${listings.length} exchange page(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
