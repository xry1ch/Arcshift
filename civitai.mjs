import { readLimited } from "./images.mjs";
import { InputError, number, text } from "./workflow.mjs";

const imageHosts = new Set(["image.civitai.com", "imagecache.civitai.com", "blobs-b2.civitai.com"]);
const id = /^[1-9]\d{0,14}$/;

async function thumbnail(src, request, signal) {
  let url = URL.parse(src);
  for (let hop = 0; hop < 3; hop++) {
    if (!url || url.protocol !== "https:" || url.port || url.username || url.password || !imageHosts.has(url.hostname)) return;
    if (!hop) url.pathname = url.pathname.replace("/original=true/", "/width=640,format=jpeg/");
    const response = await request(url.href, { redirect: "manual", signal });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      url = location && URL.parse(location, url);
      continue;
    }
    const type = response.headers.get("content-type")?.split(";")[0];
    if (!response.ok || !["image/jpeg", "image/webp", "image/png", "image/avif"].includes(type)) {
      await response.body?.cancel();
      return;
    }
    const data = await readLimited(response.body, 4 * 1024 * 1024);
    if (data.length) return { type, data: data.toString("base64") };
  }
}

export async function civitaiDetails({ url, name = "", index = 0 }, request = fetch) {
  const link = URL.parse(text(url, "Source URL", 2048));
  const modelId = link?.pathname.match(/^\/models\/([1-9]\d{0,14})(?:\/|$)/)?.[1];
  const versionId = link?.searchParams.get("modelVersionId");
  if (!modelId || !["civitai.com", "www.civitai.com"].includes(link.hostname) || link.port || link.username || link.password
      || !["http:", "https:"].includes(link.protocol) || (versionId !== null && !id.test(versionId))) {
    throw new InputError("Paste a Civitai model link.");
  }
  const filename = text(name, "LoRA", 2048).split(/[\\/]/).pop().toLowerCase();
  number(index, "Cover index", 0, 999, true);
  const path = versionId ? "model-versions/" + versionId : "models/" + modelId;
  const signal = AbortSignal.timeout(12000);
  let model;
  try {
    const response = await request("https://civitai.com/api/v1/" + path, { redirect: "error", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    model = JSON.parse((await readLimited(response.body, 8 * 1024 * 1024)).toString("utf8"));
  } catch {
    throw new InputError("Civitai is unavailable or this model is private. You can enter the details manually.", 502);
  }
  const versions = model?.modelVersions;
  const version = versionId ? model : versions?.find(v => v.files?.some(f => f.name?.toLowerCase() === filename)) ?? versions?.[0];
  if (!version || (versionId && (String(version.id) !== versionId || String(version.modelId) !== modelId))) {
    throw new InputError("This version is unavailable for that model. Check the link or enter the details manually.");
  }
  const words = Array.isArray(version.trainedWords) ? version.trainedWords.filter(word => typeof word === "string") : [];
  const images = (version.images ?? []).filter(i => i?.url && (!i.type || i.type === "image") && !/\.(mp4|webm|mov)(\?|$)/i.test(i.url)).slice(0, 100);
  const result = { version: String(version.name ?? version.id).slice(0, 100), triggerWords: words.join(", ").slice(0, 4096), count: images.length };
  for (let offset = 0; offset < Math.min(images.length, 4) && !signal.aborted; offset++) {
    const current = (index + offset) % images.length;
    const cover = await thumbnail(images[current].url, request, signal).catch(() => null);
    if (cover) return { ...result, cover, index: current };
  }
  return result;
}
