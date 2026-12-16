import { videoFrames } from "./video-size.js";

const limit = 4 * 1024 * 1024;
const utf8 = new TextDecoder();
function json(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function inflate(bytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))) {
    length += chunk.length;
    if (length > limit) throw new Error("Compressed metadata is too large.");
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function pngTags(file) {
  const tags = {};
  let read = 0;
  for (let offset = 8, count = 0; offset + 12 <= file.size && count < 4096; count++) {
    const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
    const length = header.getUint32(0), type = utf8.decode(header.buffer.slice(4));
    const start = offset + 8;
    offset += length + 12;
    if (type === "IEND" || offset > file.size) break;
    if (!["tEXt", "iTXt", "zTXt"].includes(type) || (read += length) > limit) continue;
    const data = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
    let pos = data.indexOf(0) + 1;
    const key = utf8.decode(data.subarray(0, pos - 1));
    if (!pos || !["parameters", "prompt"].includes(key) || tags[key]) continue;
    const compressed = type === "zTXt" || (type === "iTXt" && data[pos] === 1);
    if (type === "zTXt") pos++;
    if (type === "iTXt") {
      pos = data.indexOf(0, pos + 2) + 1;
      if (!pos) continue;
      pos = data.indexOf(0, pos) + 1;
      if (!pos) continue;
    }
    const bytes = compressed ? await inflate(data.subarray(pos)) : data.subarray(pos);
    const value = utf8.decode(bytes);
    tags[key] = type !== "iTXt" && value.includes("�") ? new TextDecoder("windows-1252").decode(bytes) : value;
  }
  return tags;
}

// Skip the video stream and read only the metadata boxes, including MP4 comments.
async function movieGraph(file, start = 0, end = file.size, depth = 0) {
  if (depth > 6) return;
  for (let offset = start, count = 0; offset + 8 <= end && count < 512; count++) {
    const header = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    const type = utf8.decode(header.buffer.slice(4, 8));
    let length = header.getUint32(0);
    const body = offset + (length === 1 ? 16 : 8);
    if (length === 1) length = Number(header.getBigUint64(8));
    if (offset + length < body || offset + length > end) break;
    offset += length;
    if (["moov", "udta", "meta", "ilst"].includes(type)) {
      const graph = await movieGraph(file, body + (type === "meta" ? 4 : 0), offset, depth + 1);
      if (graph) return graph;
    } else if (depth && length < limit && !["trak", "free", "covr"].includes(type)) {
      const text = await file.slice(body, offset).text();
      const value = json(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
      const graph = typeof value?.prompt === "string" ? json(value.prompt) : value?.prompt ?? value;
      if (graph?.h3_conditioning) return graph;
    }
  }
}

function parameters(text, current) {
  const lines = text.trim().split(/\r?\n/);
  const fields = Object.fromEntries([...lines.pop().matchAll(/(?:^|,\s*)([\w ]+):\s*([^,]+)/g)].map(([, key, value]) => [key, value.trim()]));
  if (!fields.Steps && !fields.Seed && !fields.Size) return;
  const [prompt, negative] = lines.join("\n").split(/(?:^|\n)Negative prompt:\s*/i);
  const size = fields.Size?.match(/^(\d+)[x×](\d+)$/i);
  const sampler = fields.Sampler?.toLowerCase().replaceAll("++", "pp").replace(/\s+a$/, " ancestral")
    .replaceAll(" ", "_").replace(/^dpm2/, "dpm_2").replace(/^unipc$/, "uni_pc");
  const scheduler = fields["Schedule type"]?.toLowerCase().replaceAll(" ", "_");
  const workspaceId = ["generation", "edit", "qwen-edit", "i2i", "character"].includes(current) ? current : "generation";
  return { workspaceId, settings: {
    prompt: prompt || undefined, negative, steps: Number(fields.Steps), cfg: Number(fields["CFG scale"]),
    denoise: Number(fields["Denoising strength"]), seed: Number(fields.Seed), sampler, scheduler,
    width: Number(size?.[1]), height: Number(size?.[2]),
  } };
}

function graphSettings(graph) {
  const node = (id) => graph?.[id]?.inputs;
  const video = node("h3_conditioning"), image = node("pruna_conditioning");
  if (video || image) {
    const prefix = video ? "h3" : "pruna";
    const get = (key) => node(prefix + "_" + key);
    const { width, height, length, first_frame, prompt } = video || image;
    const ref = get("refmod");
    const settings = {
      seed: get("noise")?.noise_seed, sampler: get("sampler")?.sampler_name,
      model: get("model")?.unet_name, textEncoder: get("clip")?.clip_name, vae: get("vae")?.vae_name,
      refmodEnabled: !!ref, refmod: ref?.mod_1, refmodStrength: ref?.strength_1,
    };
    if (video) {
      const mode = graph.h3_conditioning.class_type === "MiniMaxH3ReferenceToVideo" ? "ref2va" : first_frame ? "i2va" : "t2va";
      const enhance = get("enhance"), stack = json(get("loras")?.stack_data || "[]");
      if (mode === "ref2va") { settings.refModel = settings.model; delete settings.model; }
      const duration = Array.from({ length: 16 }, (_, i) => i + 1).find((s) => videoFrames(s) === length);
      return { workspaceId: "video", settings: { ...settings, mode, width, height, duration, scaleMode: "dimensions",
        prompt: enhance?.prompt ?? prompt, audioVae: get("audio_vae")?.vae_name, refImageSize: video.ref_image_size,
        steps: get("scheduler")?.steps, scheduler: get("scheduler")?.scheduler, sparseRatio: get("sparse")?.sparsity_ratio ?? 0,
        lowVram: !!get("low_attention"), h3Cache: !!get("cache"), unloadH3: !!get("unload_model"), unloadTextEncoder: !!get("unload_encoder"),
        [mode === "i2va" ? "enhanceEnabled" : mode === "ref2va" ? "enhanceRefEnabled" : "enhanceTextEnabled"]: !!enhance,
        enhanceModel: enhance?.model, enhanceTemperature: enhance?.temperature, enhanceUseFirstFrame: !!enhance?.image,
        loras: Array.isArray(stack) ? stack.map((l) => ({ name: l?.lora, strength: l?.str, enabled: l?.on })) : undefined,
      } };
    }
    const ratios = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9", "9:21"];
    const distance = (ratio) => { const [x, y] = ratio.split(":"); return Math.abs(x / y - width / height); };
    const request = get("prompt")?.prompt;
    return { workspaceId: get("image_1") ? "h3-edit" : "h3-generation", settings: { ...settings,
      prompt: typeof request === "string" ? request.split("\nRequest: ").slice(1).join("\nRequest: ") : get("refmod_prompt")?.string_b ?? prompt,
      upsamplePrompt: !!request, upsampler: get("upsampler")?.clip_name, emptyImageReference: !!get("empty_image"),
      ratio: ratios.sort((a, b) => distance(a) - distance(b))[0], prunaMP: String(Math.round(width * height / 1048576)),
      loras: Object.values(graph).filter((n) => n?.class_type === "LoraLoaderModelOnly")
        .map(({ inputs }) => ({ name: inputs?.lora_name, strength: inputs?.strength_model, enabled: true })),
    } };
  }
  const nodes = Object.values(graph || {});
  const sample = nodes.find((n) => n?.class_type === "KSampler")?.inputs;
  if (!sample) return;
  const latent = node(sample.latent_image?.[0]);
  return { workspaceId: "generation", settings: {
    prompt: node("36")?.prompt ?? node(sample.positive?.[0])?.text ?? node("6")?.text, negative: node(sample.negative?.[0])?.text,
    seed: sample.seed, steps: sample.steps, cfg: sample.cfg, sampler: sample.sampler_name, scheduler: sample.scheduler,
    denoise: sample.denoise, width: latent?.width, height: latent?.height,
    model: node("19:1")?.unet_name, textEncoder: node("19:13")?.clip_name, vae: node("19:4")?.vae_name,
    loras: Object.values(node("55") || {}).filter((l) => l?.lora)
      .map((l) => ({ name: l.lora, strength: l.strength, strengthClip: l.strengthTwo, enabled: l.on })),
  } };
}

export async function readMediaSettings(file, current) {
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  let entry;
  if (utf8.decode(header.slice(1, 4)) === "PNG") {
    const tags = await pngTags(file);
    entry = graphSettings(json(tags.prompt)) ?? (tags.parameters && parameters(tags.parameters, current));
  } else if (utf8.decode(header.slice(4, 8)) === "ftyp") {
    entry = graphSettings(await movieGraph(file));
  }
  if (!entry) throw new Error("No compatible settings found. Drop a PNG or MP4 with generation metadata.");
  const s = entry.settings;
  for (const [key, value] of Object.entries(s)) {
    if (typeof value === "boolean" || (typeof value === "string" && value.length <= 100000)) continue;
    if (Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER) continue;
    if (key === "loras" && Array.isArray(value) && value.length <= 64 && value.every((l) =>
      typeof l.name === "string" && l.name.length <= 1000 && typeof l.enabled === "boolean" && Number.isFinite(l.strength)
      && Math.abs(l.strength) <= 100 && (l.strengthClip == null || Number.isFinite(l.strengthClip)))) continue;
    delete s[key];
  }
  if (!s.prompt && !Number.isSafeInteger(s.seed) && !s.steps) throw new Error("Incomplete generation metadata.");
  if (Number.isSafeInteger(s.seed)) s.randomSeed = false;
  const video = entry.workspaceId === "video";
  const validSide = (n) => n >= (video ? 32 : 16) && n <= (video ? 4096 : 16384) && n % (video ? 32 : 8) === 0;
  if (!validSide(s.width) || !validSide(s.height)) { delete s.width; delete s.height; delete s.scaleMode; }
  if (!["2", "4", "8", "16"].includes(s.prunaMP)) delete s.prunaMP;
  return entry;
}
