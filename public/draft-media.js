const draftUrl = (key) => `/api/workspace/drafts/${encodeURIComponent(key)}`;
const sessionAssets = new Map();
let remember = true;
let pendingWrite = Promise.resolve();

function encodeDraft(value) {
  const chunks = [];
  const blobs = [];
  const data = JSON.stringify(value, (_key, item) => {
    if (!(item instanceof Blob)) return item;
    const metadata = { size: item.size, type: item.type };
    if (item instanceof File) {
      metadata.name = item.name;
      metadata.lastModified = item.lastModified;
    }
    const index = chunks.push(item) - 1;
    blobs.push(metadata);
    return { $framefieldBlob: index };
  });
  const header = new TextEncoder().encode(JSON.stringify({ data, blobs }));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, header.byteLength);
  return new Blob([size.buffer, header, ...chunks], { type: "application/octet-stream" });
}

async function decodeDraft(draft) {
  const invalid = () => new Error("Could not read the saved draft.");
  if (draft.size < 4) throw invalid();
  const length = new DataView(await draft.slice(0, 4).arrayBuffer()).getUint32(0);
  let offset = 4 + length;
  if (offset > draft.size) throw invalid();
  const { data, blobs } = JSON.parse(await draft.slice(4, offset).text());
  if (typeof data !== "string" || !Array.isArray(blobs)) throw invalid();
  const chunks = blobs.map(({ size, type, name, lastModified }) => {
    if (!Number.isSafeInteger(size) || size < 0 || size > draft.size - offset) throw invalid();
    const blob = draft.slice(offset, offset + size, type);
    offset += size;
    return typeof name === "string" ? new File([blob], name, { type, lastModified }) : blob;
  });
  if (offset !== draft.size) throw invalid();
  return JSON.parse(data, (_key, item) => {
    if (!item || !Object.hasOwn(item, "$framefieldBlob")) return item;
    const index = item.$framefieldBlob;
    if (!Number.isSafeInteger(index) || !chunks[index]) throw invalid();
    return chunks[index];
  });
}

function persist(key, value) {
  const write = pendingWrite.then(async () => {
    if (!remember) return;
    const response = await fetch(draftUrl(key), { method: "PUT", body: encodeDraft(value) });
    if (!response.ok) throw new Error("Could not save the draft in Arcshift.");
  });
  pendingWrite = write.catch(() => {});
  return write;
}

export async function setDraftMediaPersistence(enabled, saveSession = false) {
  remember = enabled;
  if (enabled && saveSession) {
    await Promise.all([...sessionAssets].map(([key, value]) => persist(key, value)));
  }
}

export async function readDraftAsset(key) {
  if (!remember) return;
  await pendingWrite;
  if (!remember) return;
  const response = await fetch(draftUrl(key), { cache: "no-store" });
  if (!response.ok) {
    await response.text();
    if (response.status === 404) return;
    throw new Error("Could not load the draft from Arcshift.");
  }
  const value = await decodeDraft(await response.blob());
  if (!remember) return;
  if (!sessionAssets.has(key)) sessionAssets.set(key, value);
  return value;
}

export async function writeDraftAsset(key, value) {
  // A null marker prevents a removed Photo Remix source from falling back to legacy data.
  sessionAssets.set(key, value);
  if (remember) await persist(key, value);
}
