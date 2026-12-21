/**
 * Firestore emulator checks for exchange listing edits.
 * Does not touch production.
 *
 * Install firebase and @firebase/rules-unit-testing where Node can resolve them,
 * start the Firestore emulator for project demo-property-auctions, then run:
 *   node scripts/test-exchange-rules.mjs
 * The emulator sets FIRESTORE_EMULATOR_HOST. This file uploads firestore.rules itself.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  Timestamp,
  deleteField,
  doc,
  getDoc,
  serverTimestamp,
  updateDoc,
  writeBatch
} from "firebase/firestore";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RULES = readFileSync(resolve(ROOT, "firestore.rules"), "utf8");
const TOKEN = "ab".repeat(32);
const OTHER_TOKEN = "cd".repeat(32);
const JPEG = "data:image/jpeg;base64," + "A".repeat(80);

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed++;
    console.error("FAIL:", msg);
  } else {
    console.log("ok:", msg);
  }
}

function jpeg(char, n) {
  return "data:image/jpeg;base64," + String(char).repeat(n);
}

function baseListing(over = {}) {
  const body = Object.assign({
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
    photos: [JPEG],
    whatsapp: "923458514492",
    desc: "",
    wantCategory: "apartment",
    wantCity: "Rawalpindi",
    wantCityOther: "",
    wantBudget: "",
    wantNotes: "",
    ownerId: "usr-1797888298796",
    ownerName: "Asi",
    ownerEmail: "abdulahadkhan19890@gmail.com",
    createdAt: 1797888492593,
    updatedAt: 1797888492593
  }, over);
  if (!over.localId) delete body.localId;
  if (!over.location) delete body.location;
  return body;
}

function mutablePatch(data, extra = {}) {
  const patch = Object.assign({}, data, { updatedAt: 1797888600000 }, extra);
  ["boundAt", "createdAt", "ownerId", "ownerEmail", "ownerName", "localId"].forEach((key) => {
    delete patch[key];
  });
  return patch;
}

let seq = 0;
function nextId() {
  seq += 1;
  return "u-rules-" + seq;
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set. Start the Firestore emulator first.");
  }
  const testEnv = await initializeTestEnvironment({
    projectId: "demo-property-auctions",
    firestore: { rules: RULES }
  });
  const anon = () => testEnv.unauthenticatedContext().firestore();
  const owner = () => testEnv.authenticatedContext("QjlHDZJkpNPx2ousIGb0iaL2Vvf2", {
    email: "teamworkcomplex@gmail.com",
    email_verified: true
  }).firestore();
  const stranger = () => testEnv.authenticatedContext("visitor-uid", {
    email: "abdulahadkhan19890@gmail.com",
    email_verified: true
  }).firestore();

  async function createListing(id, extra = {}, token = TOKEN, database = anon()) {
    const batch = writeBatch(database);
    batch.set(doc(database, "exchangeListings", id), Object.assign({}, baseListing(extra), {
      boundAt: serverTimestamp()
    }));
    batch.set(doc(database, "exchangeListings", id, "access", "editor"), { token });
    await batch.commit();
    const saved = await getDoc(doc(anon(), "exchangeListings", id));
    return saved.data();
  }

  async function posterUpdate(database, id, patch, token = TOKEN) {
    const batch = writeBatch(database);
    batch.set(doc(database, "exchangeListings", id, "access", "session"), {
      token,
      at: serverTimestamp()
    });
    batch.update(doc(database, "exchangeListings", id), patch);
    await batch.commit();
  }

  async function expectOk(label, fn) {
    try {
      await fn();
      assert(true, label);
    } catch (err) {
      assert(false, label + " -> " + (err.code || err.message));
    }
  }

  async function expectDeny(label, fn) {
    try {
      await fn();
      assert(false, label + " was allowed");
    } catch (err) {
      const code = String(err.code || err.message || "");
      assert(code.indexOf("permission-denied") >= 0 || code.indexOf("PERMISSION_DENIED") >= 0, label);
    }
  }

  const bigPhotos = [0, 1, 2, 3, 4].map((i) => jpeg("ABCDE"[i], 90000 + i * 8000));

  await expectOk("create Murree-shaped ad with empty wantNotes and no localId", async () => {
    await createListing(nextId(), { photos: bigPhotos });
  });

  await expectDeny("anonymous create cannot claim the owner mailbox", async () => {
    const database = anon();
    const id = nextId();
    const batch = writeBatch(database);
    batch.set(doc(database, "exchangeListings", id), Object.assign({}, baseListing({
      ownerEmail: "teamworkcomplex@gmail.com"
    }), { boundAt: serverTimestamp() }));
    batch.set(doc(database, "exchangeListings", id, "access", "editor"), { token: TOKEN });
    await batch.commit();
  });

  await expectOk("poster updates a 5-photo Murree ad without rewriting server fields", async () => {
    const id = nextId();
    const data = await createListing(id, { photos: bigPhotos });
    const patch = mutablePatch(data, { title: data.title + " edited" });
    assert(!("boundAt" in patch) && !("createdAt" in patch) && !("ownerEmail" in patch), "patch helper drops immutable keys");
    await posterUpdate(anon(), id, patch);
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(after.data().title.endsWith("edited"), "title change is stored");
    assert(after.data().city === "Other" && after.data().cityOther === "Murree", "city Other / Murree stays");
    assert(after.data().wantNotes === "" && after.data().desc === "", "empty wantNotes and desc stay empty");
    assert(after.data().ownerId === "usr-1797888298796", "ownerId unchanged");
    assert(after.data().ownerEmail === "abdulahadkhan19890@gmail.com", "ownerEmail unchanged");
    assert(!("localId" in after.data()), "absent localId stays absent");
    assert(typeof after.data().boundAt.toMillis === "function", "boundAt timestamp stays on the server");
    assert(after.data().createdAt === 1797888492593, "createdAt stays exact");
    assert(after.data().photos.length === 5, "unchanged photos stay in place");
  });

  await expectOk("signed-in non-owner can edit their ad with the editor token", async () => {
    const id = nextId();
    const data = await createListing(id, { photos: bigPhotos });
    await posterUpdate(stranger(), id, mutablePatch(data, {
      title: "Edited by the signed-in poster",
      area: "Holiday Resort phase 2",
      desc: "Updated description",
      wantNotes: "Prefer an apartment in Rawalpindi",
      photos: bigPhotos.slice(0, 3),
      amenities: ["Parking", "Gas"]
    }));
  });

  await expectOk("poster can replace photos on a large ad", async () => {
    const id = nextId();
    const data = await createListing(id, { photos: bigPhotos });
    await posterUpdate(anon(), id, mutablePatch(data, { photos: bigPhotos.slice(0, 4) }));
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(after.data().photos.length === 4, "photo replacement is stored");
  });

  await expectOk("poster update keeps an existing localId without sending it", async () => {
    const id = nextId();
    const data = await createListing(id, { localId: "u-1796008300846", photos: bigPhotos });
    await posterUpdate(anon(), id, mutablePatch(data, { price: "2600000" }));
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(after.data().localId === "u-1796008300846", "localId stays on the server");
    assert(after.data().price === "2600000", "price change is stored");
  });

  await expectOk("owner updateDoc edits another person's ad without a session", async () => {
    const id = nextId();
    const data = await createListing(id, { photos: bigPhotos });
    await updateDoc(doc(owner(), "exchangeListings", id), mutablePatch(data, { title: "Owner edit" }));
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(after.data().title === "Owner edit", "owner edit is stored");
    assert(after.data().ownerEmail === "abdulahadkhan19890@gmail.com", "owner edit leaves the poster email");
  });

  await expectOk("owner updateDoc edits an ad that has localId and the owner mailbox", async () => {
    const id = nextId();
    const data = await createListing(id, {
      localId: "u-1796008300846",
      ownerId: "QjlHDZJkpNPx2ousIGb0iaL2Vvf2",
      ownerName: "Teamwork Complex",
      ownerEmail: "teamworkcomplex@gmail.com",
      photos: [JPEG]
    }, TOKEN, owner());
    await updateDoc(doc(owner(), "exchangeListings", id), mutablePatch(data, { size: "10 Marla" }));
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(after.data().localId === "u-1796008300846", "owner edit keeps localId");
    assert(after.data().ownerEmail === "teamworkcomplex@gmail.com", "owner edit keeps owner email");
    assert(after.data().size === "10 Marla", "owner size edit is stored");
  });

  await expectOk("poster can clear location with deleteField", async () => {
    const id = nextId();
    const data = await createListing(id, { location: { lat: 33.907, lng: 73.394 } });
    const patch = mutablePatch(data, { title: data.title });
    delete patch.location;
    patch.location = deleteField();
    await posterUpdate(anon(), id, patch);
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(!("location" in after.data()), "location field is removed");
  });

  await expectDeny("poster update without a session is denied", async () => {
    const id = nextId();
    const data = await createListing(id);
    await updateDoc(doc(anon(), "exchangeListings", id), mutablePatch(data, { title: "no session" }));
  });

  await expectDeny("wrong editor token is denied", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, mutablePatch(data), OTHER_TOKEN);
  });

  await expectDeny("a leftover session cannot authorize a later update", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, mutablePatch(data, { updatedAt: 1797888600000 }));
    await updateDoc(doc(anon(), "exchangeListings", id), mutablePatch(data, { updatedAt: 1797888605000, title: "stale" }));
  });

  await expectDeny("poster cannot change ownerEmail", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, Object.assign(mutablePatch(data), { ownerEmail: "other@example.com" }));
  });

  await expectDeny("poster cannot change boundAt", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, Object.assign(mutablePatch(data), {
      boundAt: Timestamp.fromMillis(data.boundAt.toMillis() + 60000)
    }));
  });

  await expectDeny("poster cannot add localId", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, Object.assign(mutablePatch(data), { localId: "u-new" }));
  });

  await expectDeny("city Other with an empty cityOther is denied", async () => {
    const id = nextId();
    const data = await createListing(id, { city: "Islamabad", cityOther: "" });
    await posterUpdate(anon(), id, mutablePatch(data, { city: "Other", cityOther: "" }));
  });

  await expectDeny("clearing every want field is denied", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, mutablePatch(data, {
      wantCategory: "",
      wantCity: "",
      wantNotes: ""
    }));
  });

  await expectDeny("a non-jpeg photo is denied", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, mutablePatch(data, { photos: ["https://example.com/ok.jpg", "not-a-photo"] }));
  });

  await expectDeny("an unknown field is denied", async () => {
    const id = nextId();
    const data = await createListing(id);
    await posterUpdate(anon(), id, Object.assign(mutablePatch(data), { secret: "nope" }));
  });

  await expectOk("poster can delete their ad with a fresh session", async () => {
    const id = nextId();
    await createListing(id);
    const database = anon();
    const batch = writeBatch(database);
    batch.set(doc(database, "exchangeListings", id, "access", "session"), {
      token: TOKEN,
      at: serverTimestamp()
    });
    batch.delete(doc(database, "exchangeListings", id));
    await batch.commit();
    const after = await getDoc(doc(anon(), "exchangeListings", id));
    assert(!after.exists(), "deleted ad is gone");
  });

  await testEnv.cleanup();
  if (failed) {
    console.error("\n" + failed + " rules assertion(s) failed");
    process.exit(1);
  }
  console.log("\nAll exchange rules checks passed. No production writes were made.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
