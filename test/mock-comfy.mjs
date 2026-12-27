import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULTS } from "../workflow.mjs";
import { EDIT_DEFAULTS } from "../klein.mjs";
import { QWEN_EDIT_CLASSES, QWEN_EDIT_DEFAULTS } from "../qwen-image-edit.mjs";
import { QWEN_EDIT_MASK_CLASSES } from "../qwen-edit-mask.mjs";
import { I2I_DEFAULTS } from "../i2i.mjs";
import { makePng } from "./png.mjs";
import { POST_DEFAULTS, POST_CLASSES } from "../post.mjs";
import { VIDEO_DEFAULTS, VIDEO_CLASSES, VIDEO_ENHANCE_NODE } from "../video.mjs";
import { REFERENCE_QUALITIES } from "../public/video-size.js";
import { STUDIO_REFMODS_DIRECTORY } from "../refmod-library.mjs";

export const CATALOG = {
  inventory: { root: [], families: {
    "krea 2/nested/other.safetensors": "krea2",
    "klein 9b/studio-edit.safetensors": "klein",
    "h3/10eros_max_8stepturbo_v1.0_hybrid-int8_hq.safetensors": "h3-video",
    [VIDEO_DEFAULTS.model.replaceAll("\\", "/").toLowerCase()]: "h3-video",
  } },
  audioVaes: [VIDEO_DEFAULTS.audioVae],
  ditModels: [POST_DEFAULTS.post.ditModel], upscaleVaes: [POST_DEFAULTS.post.vaeModel], devices: ["cuda:0"],
  upscaleModels: ["Custom/2x-photo.safetensors", "4x-UltraSharpV2.pth", "4x_foolhardy_Remacri.pth", "Photo\\4xNomos8kHAT-L_otf.pth"],
  models: [DEFAULTS.model, I2I_DEFAULTS.model, "KREA 2/nested/other.safetensors", EDIT_DEFAULTS.model, "H3/other.safetensors", "KREA 20/other.safetensors", "Other/KREA 2/other.safetensors"],
  textEncoders: [...new Set([DEFAULTS.textEncoder, EDIT_DEFAULTS.textEncoder, I2I_DEFAULTS.textEncoder, VIDEO_DEFAULTS.textEncoder])], vaes: [...new Set([DEFAULTS.vae, EDIT_DEFAULTS.vae, I2I_DEFAULTS.vae, VIDEO_DEFAULTS.vae, VIDEO_DEFAULTS.audioVae])],
  loras: ["KREA/studio-portrait.safetensors", "KREA/nested/other.safetensors", "H3/other.safetensors", "KREA 2/other.safetensors", "Other/KREA/other.safetensors"],
  maskModels: [EDIT_DEFAULTS.maskModel],
  referenceQualities: REFERENCE_QUALITIES,
  visionModels: ["vision-model", "other-vision-model"],
  samplers: ["euler", "heun"], schedulers: ["beta", "normal"],
  nodes: ["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoader", "EmptyLatentImage", "CLIPTextEncode",
    "RTXVideoSuperResolution", "UpscaleModelLoader", "ImageUpscaleWithModel",
    "KSampler", "VAEDecode", "ConditioningKrea2Rebalance", "Power Lora Loader (rgthree)",
    "> LMStudio", "ArcshiftPromptTrigger", "ArcshiftPhotoFinish", "ArcshiftImageApproval", "ArcshiftSaveImageMinimal",
    "ArcshiftSaveImageWithoutMetadata", "ArcshiftSaveVideoWithoutMetadata",
    "LoadImage", "LoadVideo", ...POST_CLASSES, ...VIDEO_CLASSES, "VAEEncode", "ImageScale", "ArcshiftCharacterPrompt", "ReferenceLatent", "ConditioningZeroOut", "CFGGuider", "Flux2Scheduler", "KSamplerSelect", "SamplerCustomAdvanced", "RandomNoise", "EmptyFlux2LatentImage", "SetLatentNoiseMask", "ImageCrop", "CropMask", "ImageToMask", "ImageCompositeMasked", "CheckpointLoaderSimple", "SAM3_Detect", "MaskToImage", "ArcshiftPreviewImage"],
};
CATALOG.models.push(VIDEO_DEFAULTS.model);
CATALOG.models.push(QWEN_EDIT_DEFAULTS.model);
CATALOG.textEncoders.push(QWEN_EDIT_DEFAULTS.textEncoder);
CATALOG.vaes.push(QWEN_EDIT_DEFAULTS.vae);
CATALOG.schedulers.push(QWEN_EDIT_DEFAULTS.scheduler);
CATALOG.nodes.push(...QWEN_EDIT_CLASSES, ...QWEN_EDIT_MASK_CLASSES);

export async function createImageLibraryFixture() {
  const temporary = await realpath(tmpdir());
  const directory = await mkdtemp(join(temporary, "workflow-studio-i2i-"));
  const imageLibraryDirectory = join(directory, "pasted");
  await mkdir(join(imageLibraryDirectory, "Scenes"), { recursive: true });
  await Promise.all([
    writeFile(join(imageLibraryDirectory, "portrait.png"), makePng(320, 480)),
    writeFile(join(imageLibraryDirectory, "Scenes", "landscape.png"), makePng(640, 320)),
  ]);
  const thumbnail = Buffer.from("UklGRkgAAABXRUJQVlA4IDwAAACQAwCdASooADwAPm02mEkkIyKhIqgAgA2JaQB2AAAqNMY4fBmAAP7kAX/rQtCBz/9CjZRMBhA5nFAAAAA=", "base64");
  async function cleanup() {
    const target = await realpath(directory);
    if (dirname(target) !== temporary) throw new Error("Image library fixture escaped its temporary directory.");
    await rm(target, { recursive: true, force: true });
  }
  return { directory, cleanup, options: { imageLibraryDirectory, libraryThumbnail: async () => thumbnail } };
}

export const MOTION_LORAS = ["Cinematic_Long_Exposure_tracking_shots_v3", "Soft light", "Water motion", "Paper texture", "Wide lens"]
  .map((name) => "H3/Motion/" + name + ".safetensors");

export function createMockComfy({ pruna, extraLoras = [], previewPng, videoVisionModels = CATALOG.visionModels, videoEnhanceTemperature = true, bundledVideoEnhance = false, systemArgs } = {}) {
  const jobs = new Map();
  const sockets = new Set();
  const calls = [];
  const uploads = new Map();
  const uploadTypes = new Map();
  let videoBytes = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
  const nodeErrors = new Map();
  const missingNodes = new Set();
  let rejectPrompt = false;
  const definition = (name) => {
    if (missingNodes.has(name)) return {};
    const required = {
      UNETLoader: { unet_name: [[...CATALOG.models, ...(pruna?.models || [])]] }, CLIPLoader: { clip_name: [[...CATALOG.textEncoders, ...(pruna?.textEncoders || [])]] },
      VAELoader: { vae_name: [[...CATALOG.vaes, ...(pruna?.vaes || [])]] }, LoraLoader: { lora_name: [[...CATALOG.loras, ...extraLoras]] },
      LoraLoaderModelOnly: { lora_name: [[...CATALOG.loras, ...(pruna?.loras || [])]] },
      KSampler: { sampler_name: [CATALOG.samplers], scheduler: [CATALOG.schedulers] },
      KSamplerSelect: { sampler_name: [CATALOG.samplers] }, BasicScheduler: { scheduler: [CATALOG.schedulers] },
      LatentUpscaleModelLoader: { model_name: ["COMBO", { options: ["minimax_h3_latent_upscaler.safetensors", "other.safetensors"] }] },
      "RIFE VFI": { ckpt_name: [["rife49.pth"]] }, H3InjectSchedule: { scheduler: [["beta"]] },
      CheckpointLoaderSimple: { ckpt_name: [CATALOG.maskModels] },
      ArcshiftCharacterPrompt: { model: [CATALOG.visionModels] },
      [VIDEO_ENHANCE_NODE]: { model: bundledVideoEnhance ? ["STRING", { default: "" }] : [videoVisionModels] },
      SeedVR2LoadDiTModel: { model: ["COMBO", { options: CATALOG.ditModels }], device: ["COMBO", { options: CATALOG.devices }] },
      SeedVR2LoadVAEModel: { model: ["COMBO", { options: CATALOG.upscaleVaes }] },
      UpscaleModelLoader: { model_name: ["COMBO", { options: CATALOG.upscaleModels }] },
      RTXVideoSuperResolution: { quality: ["COMBO", { options: ["LOW", "MEDIUM", "HIGH", "ULTRA"] }], strength: ["FLOAT", { default: 1 }], image_encoding: ["COMBO", { default: "8-bit RGB" }] },
    }[name] || {};
    if (name === "ArcshiftH3EditComposite") return { [name]: { input: { required, optional: {
      protect_faces: [["OFF", "ON"]], rtx_quality: [["OFF", "LOW", "MEDIUM", "HIGH", "ULTRA"]],
    } } } };
    if (name === "ArcshiftH3VideoReference") return { [name]: { input: { required, optional: { quality: [CATALOG.referenceQualities] } } } };
    if (name === "ArcshiftVideoEffects") return { [name]: { input: { required, optional: { start_seconds: ["FLOAT"], color_grade: ["STRING"], optimize_crf: ["INT"] } } } };
    if (name === "ArcshiftVideoApproval") return { [name]: { input: { required, optional: { optimize_crf: ["INT"], source_bytes: ["INT"] } } } };
    const optional = { image: ["IMAGE"], reference_image: ["IMAGE"] };
    if (videoEnhanceTemperature) optional.temperature = ["FLOAT", { default: 0.7, min: 0, max: 1, step: 0.01 }];
    if (name === VIDEO_ENHANCE_NODE && bundledVideoEnhance) Object.assign(optional, {
      ip: [["localhost", "127.0.0.1", "[::1]"]], port: ["INT"], max_tokens: ["INT"],
      draft_model: ["STRING"], reasoning_tag: ["STRING"], seed: ["INT"],
      unload_llm: ["BOOLEAN"], unload_comfy_models: ["BOOLEAN"],
    });
    const videoEnhance = name === VIDEO_ENHANCE_NODE;
    return { [name]: { input: videoEnhance ? { required, optional } : { required } } };
  };
  const send = (data) => {
    const bytes = Buffer.from(JSON.stringify(data));
    const header = bytes.length < 126 ? Buffer.from([0x81, bytes.length]) : Buffer.from([0x81, 126, bytes.length >> 8, bytes.length & 255]);
    for (const socket of sockets) socket.write(Buffer.concat([header, bytes]));
  };
  const startNext = () => {
    if ([...jobs.values()].some((job) => ["running", "approval"].includes(job.status))) return;
    const next = [...jobs].find(([, job]) => job.status === "queued");
    if (!next) return;
    const [id, job] = next;
    job.status = "running";
    job.generationStarted = Date.now();
    send({ type: "execution_start", data: { prompt_id: id, timestamp: job.generationStarted } });
    send({ type: "progress", data: { prompt_id: id, value: 3, max: 10 } });
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const data = bytes.length && request.headers["content-type"]?.startsWith("application/json") ? JSON.parse(bytes.toString()) : null;
    calls.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), data });
    const json = (value, status = 200) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(value)); };
    if (url.pathname === "/system_stats") return json({ system: { comfyui_version: "test", argv: systemArgs } });
    if (url.pathname === "/free" && request.method === "POST") return response.end();
    if (url.pathname === "/refmods/library" && pruna?.refmods) return json(pruna.refmods);
    if (url.pathname === "/experiment/models") return json([{ name: "refmods", folders: pruna?.refmodFolders ?? [STUDIO_REFMODS_DIRECTORY] }]);
    if (url.pathname === "/upload/image") {
      const form = await new Response(bytes, { headers: { "Content-Type": request.headers["content-type"] } }).formData();
      calls.at(-1).upload = { type: form.get("type"), subfolder: form.get("subfolder") };
      const image = form.get("image"), subfolder = form.get("subfolder") || "";
      const name = subfolder ? `${subfolder}/${image.name}` : image.name;
      uploads.set(name, Buffer.from(await image.arrayBuffer()));
      const type = form.get("type"); uploadTypes.set(name, type);
      return json({ name: image.name, subfolder, type });
    }
    if (url.pathname === "/arcshift/models") return json(CATALOG.inventory);
    if (url.pathname.startsWith("/object_info/")) {
      const name = decodeURIComponent(url.pathname.slice(13));
      if (nodeErrors.has(name)) return json({}, nodeErrors.get(name));
      return json(definition(name));
    }
    if (url.pathname === "/prompt") {
      if (Object.values(data.prompt || {}).some((node) => ["SaveVideo", "ArcshiftSaveVideoWithoutMetadata"].includes(node.class_type) && (typeof node.inputs.format !== "string" || !node.inputs["format.codec"]))) return json({ error: { message: "SaveVideo requires flattened dynamic format inputs." } }, 400);
      if (rejectPrompt) return json({ error: { message: "Validation failed" }, node_errors: { "2": { errors: [{ message: "Invalid sampler", details: "mock validation" }] } } }, 400);
      const id = randomUUID();
      jobs.set(id, { graph: data.prompt, extra: data.extra_data, status: "queued", approvalId: randomUUID() });
      startNext();
      return json({ prompt_id: id, number: 1, node_errors: {} });
    }
    if (url.pathname.startsWith("/history/")) {
      const id = url.pathname.slice(9);
      const job = jobs.get(id);
      if (job?.status === "failed") {
        return json({ [id]: { status: { status_str: "error", messages: [["execution_error", { exception_message: job.error }]] }, outputs: {} } });
      }
      if (job?.status === "saved" && job.graph.refmod_save) {
        const name = `${job.graph.refmod_save.inputs.subfolder}/${job.graph.refmod_extract.inputs.name}`;
        if (pruna?.refmods && !pruna.refmods.some((item) => item.name === name)) pruna.refmods.push({ name, kind: "image" });
        return json({ [id]: { status: { status_str: "success" }, outputs: { refmod_save: { text: [`${pruna?.refmodFolders?.[0] ?? STUDIO_REFMODS_DIRECTORY}/${name}.safetensors`] } } } });
      }
      if (job?.status === "saved" && job.graph.mask_preview) return json({ [id]: { status: { status_str: "success" }, outputs: { mask_preview: { images: [{ filename: `${id}-mask.png`, subfolder: "", type: "temp" }] } } } });
      if (job?.status === "saved" && job.graph["69"]?.class_type === "ArcshiftH3DialoguePreview") {
        return json({ [id]: { status: { status_str: "success" }, prompt: [0, id, job.graph, job.extra],
          outputs: { "69": { audio: [{ filename: "voice.flac", subfolder: "", type: "temp" }] } } } });
      }
      if (job?.status === "saved") {
        const video = ["SaveVideo", "ArcshiftSaveVideoWithoutMetadata", "ArcshiftH3RenderSequence", "ArcshiftSaveEnhancedAudio"].includes(job.graph["69"].class_type);
        const outputs = { "69": { images: [{ filename: video ? "approved.mp4" : "approved.png", subfolder: "", type: "output" }] } };
        if (job.enhancedPrompt) outputs["47"] = { enhanced_prompt: [job.enhancedPrompt] };
        if (job.graph.h3_save_state) outputs.h3_save_state = { text: [`Saved H3 candidate: ${job.graph.h3_save_state.inputs.filename_prefix}_20261121_000000_${id.replaceAll("-", "")}.safetensors`] };
        return json({ [id]: { status: { status_str: "success" }, prompt: [0, id, job.graph, job.extra], outputs } });
      }
      if (job?.status === "discarded") return json({ [id]: { status: { status_str: "error", messages: [["execution_interrupted", {}]] }, outputs: {} } });
      return json({});
    }
    if (url.pathname === "/queue") {
      if (request.method === "POST") {
        for (const id of data.delete || []) if (jobs.get(id)?.status === "queued") jobs.delete(id);
        return json({});
      }
      return json({
        queue_running: [...jobs].filter(([, job]) => ["running", "approval"].includes(job.status)).map(([id, job]) => [0, id, job.graph, job.extra]),
        queue_pending: [...jobs].filter(([, job]) => job.status === "queued").map(([id, job], index) => [index + 1, id, job.graph, job.extra]),
      });
    }
    if (url.pathname === "/interrupt") {
      const job = jobs.get(data.prompt_id);
      if (job && ["running", "approval"].includes(job.status)) { job.status = "discarded"; startNext(); }
      return json({});
    }
    const pending = (job) => {
      const approval = job.graph["47"]?.class_type;
      const prefix = approval?.startsWith("LMStudio") ? "/lmstudio" : approval?.startsWith("Framefield") ? "/framefield" : "/arcshift";
      return job.status === "approval" && url.pathname.startsWith(prefix + "/image-approval/");
    };
    if (["/arcshift/image-approval/pending", "/framefield/image-approval/pending", "/lmstudio/image-approval/pending"].includes(url.pathname)) {
      for (const [id, job] of jobs) if (pending(job) && !job.generationFinished) {
        job.generationFinished = Date.now(); send({ type: "executing", data: { prompt_id: id, node: "47", timestamp: job.generationFinished } });
      }
      return json({ pending: [...jobs].filter(([, job]) => pending(job)).map(([id, job]) => ({
        enhanced_prompt: job.enhancedPrompt,
        prompt_id: id, node_id: "47", request_id: job.approvalId, images: [{
          filename: job.graph["47"].class_type.endsWith("VideoApproval") ? "preview.mp4" : "preview.png", subfolder: "", type: "temp",
          ...(job.graph["47"].inputs.optimize_crf && { source_bytes: job.graph["47"].inputs.source_bytes, optimized_bytes: videoBytes.length }),
        }],
      })) });
    }
    if (["/arcshift/image-approval/decision", "/framefield/image-approval/decision", "/lmstudio/image-approval/decision"].includes(url.pathname)) {
      const job = [...jobs.values()].find((job) => job.approvalId === data.request_id && pending(job));
      if (!job) return json({ error: "Not pending" }, 404);
      job.status = data.decision === "accept" ? "saved" : "discarded";
      startNext();
      return json({ ok: true, decision: data.decision });
    }
    if (url.pathname === "/view") {
      const filename = url.searchParams.get("filename");
      if (previewPng && filename === "preview.png" && url.searchParams.get("type") === "temp") {
        response.writeHead(200, { "Content-Type": "image/png" }); return response.end(previewPng);
      }
      const type = url.searchParams.get("type");
      if (type === "input" || (type === "temp" && /^(?:arcshift|workflow-studio)-/.test(filename ?? ""))) {
        const subfolder = url.searchParams.get("subfolder");
        const name = subfolder ? `${subfolder}/${filename}` : filename;
        if (!uploads.has(name) || uploadTypes.get(name) !== type) return json({}, 404);
        response.writeHead(200, { "Content-Type": filename.endsWith(".png") ? "image/png" : "video/mp4" }); return response.end(uploads.get(name));
      }
      if (filename?.endsWith(".mp4")) {
        const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
        const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), videoBytes.length - 1) : videoBytes.length - 1;
        const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": end - start + 1 };
        if (range) headers["Content-Range"] = `bytes ${start}-${end}/${videoBytes.length}`;
        response.writeHead(range ? 206 : 200, headers); return response.end(videoBytes.subarray(start, end + 1));
      }
      if (filename?.endsWith("-mask.png")) {
        const job = jobs.get(filename.slice(0, -9));
        const image = uploads.get(job?.graph.source.inputs.image);
        const width = image?.readUInt32BE(16) || 640, height = image?.readUInt32BE(20) || 960;
        const empty = job?.graph.text.inputs.text === "__empty__";
        response.writeHead(200, { "Content-Type": "image/png" });
        return response.end(makePng(width, height, (x, y) => !empty && x > width / 4 && x < width * 3 / 4 && y > height / 4 && y < height * 3 / 4 ? [255, 255, 255] : [0, 0, 0]));
      }
      const status = url.searchParams.get("type") === "output" ? "saved" : "approval";
      const job = [...jobs.values()].findLast((item) => item.status === status);
      const input = uploads.get(job?.graph.source?.inputs.image);
      const { width = input?.readUInt32BE(16) || 1280, height = input?.readUInt32BE(20) || 720 } = job?.graph["19:10"]?.inputs || {};
      response.writeHead(200, { "Content-Type": "image/svg+xml" });
      return response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 1280 720" preserveAspectRatio="none"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#e7d9ef"/><stop offset="1" stop-color="#8f83b1"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/><circle cx="840" cy="245" r="140" fill="#f8eee2"/><path d="M0 600 350 280 660 620 900 400 1280 720H0" fill="#6b638f"/><text x="45" y="670" fill="white" font-size="24" font-family="sans-serif">Test preview · no generation or image files</text></svg>`);
    }
    json({}, 404);
  });
  server.on("upgrade", (request, socket) => {
    const key = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    sockets.add(socket);
    socket.on("data", (bytes) => { if ((bytes[0] & 15) === 8) socket.end(Buffer.from([0x88, 0])); });
    socket.on("close", () => sockets.delete(socket));
  });
  return { server, jobs, calls, sockets, uploads, missingNodes, startNext, send, setVideo(bytes) { videoBytes = bytes; }, setRejectPrompt(value) { rejectPrompt = value; }, setNodeError(name, status) { if (status) nodeErrors.set(name, status); else nodeErrors.delete(name); } };
}
