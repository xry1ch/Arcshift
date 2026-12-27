import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildPrompt, DEFAULTS, FINISH_FIELDS, FINISH_PRESETS, InputError, boolean, choice, number } from "./workflow.mjs";
import { buildEditPrompt, buildMaskPrompt, EDIT_DEFAULTS, EDIT_PRESETS } from "./klein.mjs";
import {
  buildQwenImageEditPrompt, MAX_QWEN_EDIT_REFERENCES, QWEN_EDIT_CLASSES, QWEN_EDIT_DEFAULTS, QWEN_EDIT_OPTIONAL_CLASSES, QWEN_EDIT_PRESETS,
} from "./qwen-image-edit.mjs";
import { MAX_IMAGE_BYTES, canonicalPreparedName, inputAssetReference, readLimited, pngAsset } from "./images.mjs";
import { MAX_INPUT_BYTES } from "./public/image-input.js";
import { stopComfy } from "./shutdown.mjs";
import { configuredComfyInstallation, configureComfyInstallation, findComfyInstallations, portableComfyPaths, prepareRestart } from "./start.mjs";
import { buildI2iPrompt, I2I_DEFAULTS, CHARACTER_SECTIONS } from "./i2i.mjs";
import { buildCharacterPrompt, CHARACTER_CLASSES, CHARACTER_DEFAULTS, characterSource } from "./character-workspace.mjs";
import { createCharacterProfileStore } from "./character-profile-store.mjs";
import { buildCharacterSwapPrompt, CHARACTER_SWAP_CLASSES, CHARACTER_SWAP_DEFAULTS, CHARACTER_SWAP_MODELS, CHARACTER_SWAP_OUTPUT, CHARACTER_SWAP_UPSAMPLER_CLASSES, characterIdentityInput, characterSwapInput, characterSwapModels, characterSwapUpsampler } from "./character-swap.mjs";
import { createCharacterSwapStore } from "./character-swap-store.mjs";
import { createImageLibrary } from "./image-library.mjs";
import { createLoraLibrary } from "./lora-library.mjs";
import { civitaiDetails } from "./civitai.mjs";
import { scanLoras } from "./lora-scan.mjs";
import { AUDIO_CLASSES } from "./video-output.mjs";
import { VIDEO_EDIT_DEFAULTS, buildTrackPreview, buildVideoEdit, editAssignments, shorterVideoEdit, videoEditCatalog, videoEditDefaults } from "./video-edit.mjs";
import { buildPostPrompt, POST_DEFAULTS, POST_CLASSES, POST_INPUT, AUDIO_INPUT, POST_OUTPUT, MAX_POST_BYTES, COLOR_FIELDS, LOW_FIELDS, LOW_PRESETS, postAsset } from "./post.mjs";
import { APP_ID, APP_NAME, APP_REPOSITORY, APP_VERSION, SERVER_VERSION } from "./server-version.mjs";
import { createGitHubReleaseCheck } from "./github-releases.mjs";
import { installRelease, updateBlocker } from "./app-update.mjs";
import { VIDEO_DEFAULTS, VIDEO_CLASSES, VIDEO_OPTIONAL_CLASSES, DEROPE_CLASSES, VIDEO_ENHANCE_NODE, buildVideoPrompt, buildVideoImport, buildVideoFinish, buildSequencePrompt, buildSoundtrack, continuationSource, originalReference, videoReferences, trackVideoTime } from "./video.mjs";
import { PRUNA_DEFAULTS, PRUNA_CLASSES, buildPrunaPrompt, prunaImages, refmodDraft, buildRefmodPrompt, savedRefmod } from "./pruna.mjs";
import { REFMOD_NODES, STUDIO_REFMODS_DIRECTORY, checkUserRefmodDirectory, deleteLibraryRefmod, refmodIsEnabled, sameRefmodPath } from "./refmod-library.mjs";
import { createPresetStore } from "./preset-store.mjs";
import { createWorkspaceStore, recentSavesLimits, workspacePreferences } from "./workspace-store.mjs";
import { withoutPrompts } from "./public/workspace-state.js";
import { createVramRelease, idleQueue, vramOptions } from "./vram-release.mjs";
import { createVideoPlan } from "./video-plan.mjs";
import { videoEnhanceSetting, videoEnhanceFields } from "./public/video-size.js";
import { captureSavedImage, savedImageEntry } from "./saved-images.mjs";
import { setupGenerationModels, setupHardware, setupLoraDirectories } from "./onboarding-generation.mjs";
import { createOnboardingDownloads } from "./onboarding-downloads.mjs";
import { loraChoices, loraFolders, validateLoraFolders } from "./onboarding-lora-folders.mjs";
import { storageDirectory, storageDisplayPath, storageFolders, storagePrefix, storageTask, validateStorage, workspaceTasks } from "./onboarding-storage.mjs";
import { CHARACTER_SWAP_PACK, EDIT_PACKS, GENERATION_PACKS, VIDEO_EDIT_PACK, VIDEO_PACKS, VIDEO_REFERENCE_PACK, matchesModelFile, modelField, modelPathKey } from "./onboarding-model-sources.mjs";
import { setupGoalPacks, setupGoals, workspaceModelChoices, workspaceModelPlan, workspaceModelStatus } from "./workspace-models.mjs";
import { installNodePackages, NODE_PACKAGE_SOURCES } from "./onboarding-node-install.mjs";
import { modelPackPanel, workspaceNodeClasses, workspaceNodeStatus } from "./workspace-nodes.mjs";

const approvalPath = "/arcshift/image-approval";
const previousApprovalPath = "/framefield/image-approval";
const legacyApprovalPath = "/lmstudio/image-approval";
const approvalPaths = new Map([
  ["ArcshiftImageApproval", approvalPath], ["ArcshiftVideoApproval", approvalPath],
  ["FramefieldImageApproval", previousApprovalPath], ["FramefieldVideoApproval", previousApprovalPath],
  ["LMStudioImageApproval", legacyApprovalPath], ["LMStudioVideoApproval", legacyApprovalPath],
]);
const isImageApproval = (graph) => ["ArcshiftImageApproval", "FramefieldImageApproval", "LMStudioImageApproval"].includes(graph?.["47"]?.class_type);

const CLASSES = [
  "UNETLoader", "CLIPLoader", "VAELoader", "LoraLoader", "EmptyLatentImage", "CLIPTextEncode",
  "KSampler", "VAEDecode", "ConditioningKrea2Rebalance", "Power Lora Loader (rgthree)",
  "> LMStudio", "ArcshiftPhotoFinish", "ArcshiftImageApproval", "ArcshiftSaveImageMinimal",
];
const EDIT_CLASSES = ["VAEEncode", "ReferenceLatent", "ConditioningZeroOut", "CFGGuider", "Flux2Scheduler", "KSamplerSelect", "SamplerCustomAdvanced", "RandomNoise", "EmptyFlux2LatentImage", "SetLatentNoiseMask", "ImageCrop", "CropMask", "ImageToMask", "ImageCompositeMasked", "CheckpointLoaderSimple", "SAM3_Detect", "MaskToImage", "ArcshiftPreviewImage"];
const I2I_CLASSES = ["VAEEncode", "ImageScale", "ArcshiftCharacterPrompt"];
const ASSETS = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/updates.js", ["updates.js", "text/javascript; charset=utf-8"]],
  ["/size-picker.js", ["size-picker.js", "text/javascript; charset=utf-8"]],
  ["/lora-picker.js", ["lora-picker.js", "text/javascript; charset=utf-8"]],
  ["/tag-input.js", ["tag-input.js", "text/javascript; charset=utf-8"]],
  ["/media-settings.js", ["media-settings.js", "text/javascript; charset=utf-8"]],
  ["/app-settings.js", ["app-settings.js", "text/javascript; charset=utf-8"]],
  ["/settings-models.js", ["settings-models.js", "text/javascript; charset=utf-8"]],
  ["/settings-preferences.js", ["settings-preferences.js", "text/javascript; charset=utf-8"]],
  ["/theme.js", ["theme.js", "text/javascript; charset=utf-8"]],
  ["/theme-light.css", ["theme-light.css", "text/css; charset=utf-8"]],
  ["/theme-retrowave.css", ["theme-retrowave.css", "text/css; charset=utf-8"]],
  ["/onboarding-models.js", ["onboarding-models.js", "text/javascript; charset=utf-8"]],
  ["/workspace-model-setup.js", ["workspace-model-setup.js", "text/javascript; charset=utf-8"]],
  ["/completion-sound.js", ["completion-sound.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
  ["/huggingface.svg", ["huggingface.svg", "image/svg+xml"]],
  ["/edit-media.js", ["edit-media.js", "text/javascript; charset=utf-8"]],
  ["/image-compare.js", ["image-compare.js", "text/javascript; charset=utf-8"]],
  ["/i2i-media.js", ["i2i-media.js", "text/javascript; charset=utf-8"]],
  ["/character-media.js", ["character-media.js", "text/javascript; charset=utf-8"]],
  ["/character-size.js", ["character-size.js", "text/javascript; charset=utf-8"]],
  ["/character-profiles.js", ["character-profiles.js", "text/javascript; charset=utf-8"]],
  ["/character-swap.js", ["character-swap.js", "text/javascript; charset=utf-8"]],
  ["/post-media.js", ["post-media.js", "text/javascript; charset=utf-8"]],
  ["/color-suite.js", ["color-suite.js", "text/javascript; charset=utf-8"]],
  ["/color-editor.js", ["color-editor.js", "text/javascript; charset=utf-8"]],
  ["/video-media.js", ["video-media.js", "text/javascript; charset=utf-8"]],
  ["/video-edit.js", ["video-edit.js", "text/javascript; charset=utf-8"]],
  ["/soundtrack.js", ["soundtrack.js", "text/javascript; charset=utf-8"]],
  ["/video-templates.js", ["video-templates.js", "text/javascript; charset=utf-8"]],
  ["/video-templates.json", ["video-templates.json", "application/json; charset=utf-8"]],
  ["/video-director.js", ["video-director.js", "text/javascript; charset=utf-8"]],
  ["/sequence-builder.js", ["sequence-builder.js", "text/javascript; charset=utf-8"]],
  ["/pruna-media.js", ["pruna-media.js", "text/javascript; charset=utf-8"]],
  ["/video-size.js", ["video-size.js", "text/javascript; charset=utf-8"]],
  ["/mask-tools.js", ["mask-tools.js", "text/javascript; charset=utf-8"]],
  ["/image-input.js", ["image-input.js", "text/javascript; charset=utf-8"]],
  ["/draft-media.js", ["draft-media.js", "text/javascript; charset=utf-8"]],
  ["/workspace-state.js", ["workspace-state.js", "text/javascript; charset=utf-8"]],
  ["/vendor/heic-to.js", ["vendor/heic-to.js", "text/javascript; charset=utf-8"]],
]);
const idPattern = /^[\w-]{1,100}$/;
const draftPrefix = "/api/workspace/drafts/";
const panels = ["generation", "edit", "qwen", "i2i", "character", "character-swap", "pruna", "video", "video-edit", "post"];
const queueTitles = {
  "video-edit": "Video Edit",
  generation: "Image Generation", "h3-generation": "Image Generation", edit: "Image Edit", "h3-edit": "Image Edit", "qwen-edit": "Image Edit",
  i2i: "Image 2 Image", character: "Character", "character-swap": "Character Swap", video: "Video Generation", post: "Post Processing",
};
const onboardingPreviewReads = new Set([
  "/api/loras", "/api/loras/cover",
  "/api/health", "/api/update", "/github", "/api/setup", "/api/setup/installations", "/api/bootstrap", "/api/presets", "/api/workspace/state", "/api/character/profiles",
  "/api/character-swap/profiles", "/api/pasted-images", "/api/setup/hardware", "/api/setup/image-models", "/api/setup/lora-folders", "/api/setup/storage",
]);
const onboardingPreviewWrites = new Set(["/api/setup", "/api/setup/hardware", "/api/setup/image-models", "/api/setup/nodes", "/api/setup/finish", "/api/setup/storage/open-folder", "/api/settings", "/api/workspace/state"]);
const setupModelPacks = { models: GENERATION_PACKS, edit: EDIT_PACKS, video: VIDEO_PACKS };
const modelStages = Object.keys(setupModelPacks);
const modelCatalogPacks = { ...setupModelPacks, "character-swap": [CHARACTER_SWAP_PACK], "video-edit": [VIDEO_EDIT_PACK], "h3-reference": [VIDEO_REFERENCE_PACK] };
const modelCatalogStages = [...Object.keys(modelCatalogPacks), "workspaces"];
const setupStages = ["hardware", ...modelStages, "loras", "storage", "theme"];
const themes = ["midnight", "light", "retrowave"];
const startupWorkspaces = [...workspaceTasks, "last"];
const imageProfiles = {
  "video-edit": VIDEO_EDIT_DEFAULTS,
  generation: DEFAULTS, edit: EDIT_DEFAULTS, qwen: QWEN_EDIT_DEFAULTS, pruna: PRUNA_DEFAULTS, i2i: I2I_DEFAULTS,
  character: CHARACTER_DEFAULTS, "character-swap": CHARACTER_SWAP_DEFAULTS, post: POST_DEFAULTS,
};
const basename = (name) => name.split(/[\\/]/).pop().toLowerCase();

function checkedGoals(goals) {
  if (!Array.isArray(goals) || !goals.length || goals.length > Object.keys(setupGoals).length ||
      goals.some((goal) => typeof goal !== "string" || !Object.hasOwn(setupGoals, goal))) {
    throw new InputError("Choose at least one valid workspace.");
  }
  return [...new Set(goals)];
}

function modelCatalog(url) {
  const stage = choice(url.searchParams.get("stage") ?? "models", modelCatalogStages, "Model setup step");
  const packs = stage === "workspaces" ? setupGoalPacks(checkedGoals(url.searchParams.getAll("goal"))) : modelCatalogPacks[stage];
  return { stage, packs };
}

function generalPreferences(state) {
  const visible = workspaceTasks.filter((task) => Array.isArray(state?.visibleWorkspaces) && state.visibleWorkspaces.includes(task));
  const visibleWorkspaces = visible.length ? visible : workspaceTasks;
  return {
    ...workspacePreferences(state),
    saveOutputMetadata: state?.saveOutputMetadata !== false,
    startupWorkspace: state?.startupWorkspace === "last" || visibleWorkspaces.includes(state?.startupWorkspace)
      ? state.startupWorkspace : visibleWorkspaces[0],
    visibleWorkspaces,
    generateShortcut: state?.generateShortcut !== false,
    simplifyQueue: state?.simplifyQueue === true,
    desktopNotifications: state?.desktopNotifications === true,
    reduceAnimations: state?.reduceAnimations === true,
    freeVram: vramOptions.includes(state?.freeVram) ? state.freeVram : "off",
    normalizeLoraNames: state?.normalizeLoraNames !== false,
    autoFillLoras: state?.autoFillLoras === true,
  };
}

function completedModelSteps(state) {
  if (state?.steps && typeof state.steps === "object" && !Array.isArray(state.steps)) return state.steps;
  if (!Array.isArray(state?.files)) return {};
  if (state.stage === "edit") return { models: { files: state.files, preferences: state.preferences } };
  if (state.stage === "complete") {
    const saved = new Set(state.files);
    return Object.fromEntries(modelStages.map((stage) => [stage, {
      files: setupModelPacks[stage].flatMap(({ files }) => files.filter(({ id }) => saved.has(id)).map(({ id }) => id)),
    }]));
  }
  return {};
}

function pendingSetupStep(state) {
  if (!state || state.stage === "hardware" || ![...setupStages, "complete"].includes(state.stage)) return "hardware";
  const steps = completedModelSteps(state);
  const models = modelStages.find((stage) => !Array.isArray(steps[stage]?.files));
  if (models) return models;
  try { validateLoraFolders(state.loraFolders); }
  catch { return "loras"; }
  try { validateStorage(state.storage); }
  catch { return "storage"; }
  return themes.includes(state.theme) ? "complete" : "theme";
}

function setupPreferences(state) {
  const steps = completedModelSteps(state);
  return Object.assign({}, state?.preferences, ...modelStages.map((stage) => steps[stage]?.preferences));
}

function withSetupModels(defaults, state, panel, mode) {
  if (!["generation", "i2i", "character", "edit", "qwen", "pruna", "video"].includes(panel)) return defaults;
  const saved = setupPreferences(state);
  const selected = panel === "pruna"
    ? (mode === "edit" ? saved["h3-edit"] ?? saved["h3-generation"] : saved["h3-generation"] ?? saved["h3-edit"])
    : saved[panel === "qwen" ? "qwen-edit" : panel] ?? (["i2i", "character"].includes(panel) ? saved.generation : null);
  if (!selected) return defaults;
  const modelFields = ["model", "textEncoder", "vae", "audioVae", "refModel"];
  const models = modelFields.filter((key) => typeof defaults[key] === "string" && typeof selected[key] === "string" && selected[key]);
  return { ...defaults, ...Object.fromEntries(models.map((key) => [key, selected[key]])) };
}

function nodeOptions(node, input) {
  const definition = node?.input?.required?.[input] ?? node?.input?.optional?.[input];
  return Array.isArray(definition?.[0]) ? definition[0] : Array.isArray(definition?.[1]?.options) ? definition[1].options : [];
}

function errorMessage(data, fallback) {
  const errors = Object.values(data?.node_errors ?? {}).flatMap((node) => node.errors ?? []);
  return errors.map((error) => [error.message, error.details].filter(Boolean).join(": ")).join("\n")
    || data?.error?.message || (typeof data?.error === "string" ? data.error : "") || fallback;
}

export function createApp({ comfyUrl = process.env.COMFYUI_URL || "http://127.0.0.1:8188", stopComfyUI = stopComfy, prepareServiceRestart = prepareRestart, presetsFile, characterProfilesFile, characterSwapDirectory,
  refmodModelsDirectory, refmodUserDirectory = STUDIO_REFMODS_DIRECTORY,
  imageLibraryDirectory, openLibraryFolder, libraryThumbnail, portable = false, setup, onboardingPreview = false, setupProgressFile,
  previewSamples = false, previewModelsDirectory, previewStoragePaths, resolveStoragePaths = portableComfyPaths,
  downloadModels = !onboardingPreview && Boolean(setupProgressFile), modelDownloadFetch, legacyEnhancePresetsFile, workspaceDirectory,
  nodePackageInstaller = installNodePackages, releaseFetch, civitaiFetch = fetch } = {}) {
  const upstream = new URL(comfyUrl);
  if (upstream.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(upstream.hostname)
    || upstream.username || upstream.password || upstream.pathname !== "/" || upstream.search || upstream.hash) {
    throw new Error("COMFYUI_URL must be a local HTTP address, for example http://127.0.0.1:8188.");
  }
  const clientId = randomUUID();
  const releases = createGitHubReleaseCheck({ repository: APP_REPOSITORY, version: APP_VERSION, fetchRelease: releaseFetch });
  const presets = createPresetStore(presetsFile);
  const workspaceParentFile = presetsFile ?? setupProgressFile;
  workspaceDirectory ??= workspaceParentFile ? dirname(workspaceParentFile) : join(tmpdir(), `arcshift-workspace-${clientId}`);
  const workspaceStore = createWorkspaceStore(workspaceDirectory, setupProgress);
  const scanController = new AbortController();
  let loraScan;
  const loraLibrary = createLoraLibrary(workspaceDirectory, setupModelsDirectory, async () => {
    const loaders = ["LoraLoader", "LoraLoaderModelOnly"];
    return (await Promise.all(loaders.map(async (loader) =>
      nodeOptions((await comfy("/object_info/" + loader).catch(() => ({})))[loader], "lora_name")))).flat();
  });
  const characterProfiles = createCharacterProfileStore(characterProfilesFile);
  const characterSwapProfiles = createCharacterSwapStore(characterSwapDirectory);
  // Normal sessions keep using the configured ComfyUI roots. Preview scans must stay local.
  const folderOptions = { followConfiguredLink: !onboardingPreview };
  const libraryOptions = { directory: imageLibraryDirectory, openFolder: openLibraryFolder, thumbnail: libraryThumbnail,
    resolvePaths: resolveStoragePaths, folderOptions };
  let imageLibrary;
  const activeImageLibrary = () => imageLibrary ??= storageSettings()
    .then(({ galleryFolder }) => createImageLibrary({ ...libraryOptions, galleryFolder }));
  function resetImageLibrary() {
    void imageLibrary?.then((library) => library.close(), () => {});
    imageLibrary = undefined;
  }
  const progress = new Map();
  const activeEdits = new Map(), editRetries = new Map();
  const autoApprovals = new Set();
  const pendingQueueJobs = new Set();
  const imageCaptures = new Map();
  const refmodOperations = new Map();
  let socket;
  let connecting;
  let autoApprovalTimer;
  let shuttingDown = false;
  const tracksSetup = onboardingPreview || Boolean(setupProgressFile);
  const downloads = downloadModels && !previewSamples ? createOnboardingDownloads({ fetchFile: modelDownloadFetch }) : null;
  const simulatedDownloads = onboardingPreview && !downloads;
  const downloadAvailable = Boolean(downloads);
  const simulatedModels = new Map();
  const stagedNodes = new Set();
  let installingNodes = false;
  let installingUpdate = false;
  let installedUpdate;
  let previousAssets;
  const nodeRestartAvailable = !onboardingPreview && Boolean(setup?.installation);
  const nodeInstallAvailable = onboardingPreview || nodeRestartAvailable;
  let previewProgress, previewLocated = false;
  let setupWrites = Promise.resolve();

  async function setupProgress() {
    if (onboardingPreview) return previewProgress;
    if (!setupProgressFile) return;
    try {
      if (!(await lstat(dirname(setupProgressFile))).isDirectory() || !(await lstat(setupProgressFile)).isFile()) return;
      return JSON.parse(await readFile(setupProgressFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw new InputError("Could not read the onboarding progress.", 500);
    }
  }

  async function saveSetupProgress(value) {
    if (onboardingPreview) { previewProgress = value; return; }
    if (!setupProgressFile) throw new InputError("Installation setup is unavailable.", 503);
    const root = dirname(setupProgressFile), temporary = `${setupProgressFile}.${randomUUID()}.tmp`;
    try {
      await mkdir(root, { recursive: true });
      if (!(await lstat(root)).isDirectory()) throw new Error("Onboarding folder must be an ordinary directory.");
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
      await rename(temporary, setupProgressFile);
    } catch { throw new InputError("Could not save the onboarding progress.", 500); }
    finally { await unlink(temporary).catch(() => {}); }
  }

  function updateSetupProgress(update) {
    const write = setupWrites.then(async () => {
      const previous = await setupProgress();
      const state = update(previous);
      if (state !== previous) await saveSetupProgress(state);
      return state;
    });
    setupWrites = write.catch(() => {});
    return write;
  }

  function setupResult(state, stage = pendingSetupStep(state)) {
    return { ok: true, stage, preferences: stage === "complete" ? setupPreferences(state) : {},
      ...(stage === "complete" && { theme: state.theme }) };
  }

  async function advanceSetup(changes = {}, modelStep) {
    const state = await updateSetupProgress((previous) => {
      const steps = { ...completedModelSteps(previous), ...modelStep };
      const next = { ...previous, ...changes, steps, stage: "complete" };
      next.stage = pendingSetupStep(next);
      if (next.stage === "complete") next.files = [...new Set(next.selections
        ? Object.values(next.selections).flat() : modelStages.flatMap((step) => steps[step].files))];
      return next;
    });
    return setupResult(state);
  }

  async function storageSettings() {
    return (await setupProgress())?.storage ?? { tabs: {}, galleryFolder: "" };
  }

  async function configuredStoragePaths() {
    if (previewSamples) return previewStoragePaths;
    return resolveStoragePaths().catch(() => null);
  }

  async function validateStorageDestination(type, folder) {
    if (!folder) return;
    const root = (await configuredStoragePaths())?.[type];
    if (root) await storageDirectory(root, folder, { ...folderOptions, allowMissing: true });
  }

  async function checkedStorage(form) {
    const storage = validateStorage(form);
    if (previewSamples) return storage;
    const paths = await configuredStoragePaths();
    if (storage.galleryFolder && (!paths?.input || !await storageDirectory(paths.input, storage.galleryFolder, folderOptions))) {
      throw new InputError("Choose an existing Image Library folder inside ComfyUI's input directory.");
    }
    await Promise.all(Object.values(storage.tabs).flatMap(({ inputFolder, outputFolder }) =>
      [[paths?.input, inputFolder], [paths?.output, outputFolder]]
        .filter(([root, folder]) => root && folder)
        .map(([root, folder]) => storageDirectory(root, folder, { ...folderOptions, allowMissing: true }))));
    return storage;
  }

  async function setupModelsDirectory() {
    return (await configuredStoragePaths())?.models;
  }

  async function modelLibrary(info) {
    const inventory = await comfy("/arcshift/models", undefined, { allowMissing: true }).catch(() => null);
    const families = inventory?.families ?? {};
    const root = (inventory?.root ?? []).map((name) => "@root/" + name);
    const packs = [...GENERATION_PACKS, ...EDIT_PACKS, ...VIDEO_PACKS, VIDEO_EDIT_PACK];
    function options(loader, input, folder) {
      const standard = nodeOptions(info[loader], input);
      const loose = root.filter((name) => packs.some((pack) => pack.files.some((file) =>
        file.folder === folder && matchesModelFile(pack.id, file, name, families))));
      return [...standard, ...loose];
    }
    return {
      families, models: options("UNETLoader", "unet_name", "diffusion_models"),
      textEncoders: options("CLIPLoader", "clip_name", "text_encoders"), vaes: options("VAELoader", "vae_name", "vae"),
    };
  }

  async function installedModels(modelPacks, locate) {
    if (!modelPacks.some((pack) => pack.files.length)) return modelPacks;
    if (previewSamples) {
      const packs = await setupGenerationModels(previewModelsDirectory, undefined, locate, modelPacks);
      return packs.map((pack) => ({ ...pack, files: pack.files.map((file) => {
        const found = file.id === "krea2-vae" || (previewLocated && file.id === "krea2-text-encoder");
        return file.installed || found
          ? { ...file, installed: true, location: file.location || file.filename }
          : { ...file, installed: false, location: null };
      }) }));
    }
    const [models, unet, clip, vae, lora, checkpoint] = await Promise.all([
      setupModelsDirectory(),
      comfy("/object_info/UNETLoader").catch(() => ({})),
      comfy("/object_info/CLIPLoader").catch(() => ({})),
      comfy("/object_info/VAELoader").catch(() => ({})),
      comfy("/object_info/LoraLoaderModelOnly").catch(() => ({})),
      modelPacks.some(({ id }) => id === "video-edit") ? comfy("/object_info/CheckpointLoaderSimple").catch(() => ({})) : {},
    ]);
    return setupGenerationModels(models, {
      ...await modelLibrary({ ...unet, ...clip, ...vae }),
      loras: nodeOptions(lora.LoraLoaderModelOnly, "lora_name"),
      checkpoints: nodeOptions(checkpoint.CheckpointLoaderSimple, "ckpt_name"),
    }, locate, modelPacks);
  }

  async function setupModels(modelPacks, locate = false) {
    const packs = await installedModels(modelPacks, locate);
    if (downloads) return packs.map((pack) => ({ ...pack, files: pack.files.map((file) => {
      const state = downloads.get(file.id);
      if (!state || (file.installed && state.downloadStatus === "failed") ||
        (!file.installed && state.downloadStatus === "complete")) return file;
      return { ...file, ...state };
    }) }));
    if (!simulatedDownloads) return packs;
    const now = performance.now();
    return packs.map((pack) => ({ ...pack, files: pack.files.map((file) => {
      if (file.installed) return { ...file, simulated: false };
      const download = simulatedModels.get(file.id);
      const progress = download
        ? Math.max(0, Math.min(100, Math.floor(100 * (now - download.startedAt) / download.duration)))
        : undefined;
      const simulated = progress === 100;
      return { ...file, installed: simulated, simulated, progress };
    }) }));
  }

  function nodeStatus(panel, loaded, checkFailures) {
    return workspaceNodeStatus(panel, loaded, { installAvailable: nodeInstallAvailable, simulated: onboardingPreview, staged: stagedNodes, checkFailures });
  }

  async function installedNodeClasses(classes, checkFailures) {
    const entries = await Promise.all(classes.map(async (name) => {
      try {
        const result = await comfy(`/object_info/${encodeURIComponent(name)}`);
        return result[name] ? name : null;
      } catch {
        if (!checkFailures) throw new InputError(`Could not verify ComfyUI node "${name}". Check the ComfyUI startup log and try again.`, 502);
        checkFailures.add(name);
        return null;
      }
    }));
    return new Set(entries.filter(Boolean));
  }

  async function modelSetupPage(modelPacks, locate) {
    const packs = await setupModels(modelPacks, locate);
    const panelsFor = ({ id, workspaces }) => id === "krea2" && workspaces ? workspaces : [modelPackPanel[id]];
    const workflows = packs.flatMap(panelsFor);
    const classes = [...new Set(workflows.flatMap((panel) => workspaceNodeClasses(panel)))];
    const checkFailures = new Set();
    const loaded = previewSamples ? new Set(classes) : await installedNodeClasses(classes, checkFailures);
    return packs.map((pack) => {
      const dependencies = panelsFor(pack).flatMap((panel) => nodeStatus(panel, loaded, checkFailures));
      const nodePacks = [...new Map(dependencies.map((node) => [node.id, node])).values()];
      if (pack.id === "h3-reference") nodePacks.find(({ feature }) => feature === "References").required = true;
      const files = pack.files.map((file) => ({ ...file, setting: modelField(file) }));
      const missing = new Set(files.map((file) => file.setting));
      for (const file of files) if (file.installed || file.location) missing.delete(file.setting);
      const needsRefresh = files.some((file) => file.needsRefresh &&
        !files.some((other) => other.setting === file.setting && other.location && !other.needsRefresh));
      return { ...pack, nodePacks, files, missing: [...missing], needsRefresh };
    });
  }

  async function finishWorkspaces(previous, goals, selections, changes) {
    goals = checkedGoals(goals);
    const catalog = setupGoalPacks(goals);
    if (!selections || typeof selections !== "object" || Array.isArray(selections) ||
        Object.keys(selections).some((id) => !catalog.some((pack) => pack.id === id))) {
      throw new InputError("Choose valid workspaces.");
    }
    const chosen = catalog.filter((pack) => {
      const files = Object.hasOwn(selections, pack.id) ? selections[pack.id] : [];
      if (!Array.isArray(files) || files.length > pack.files.length || files.some((id) => !pack.files.some((file) => file.id === id))) {
        throw new InputError("Choose valid model files.");
      }
      return files.length || (pack.id === "post" && Object.hasOwn(selections, pack.id));
    });
    const packs = chosen.length ? await modelSetupPage(chosen, true) : [];
    const steps = {};
    const saved = setupPreferences(previous);
    const preferences = { ...saved };
    for (const pack of packs) {
      const selected = selections[pack.id];
      if (pack.needsRefresh) throw new InputError(`Restart ComfyUI to load ${pack.name}, then locate files again.`, 409);
      if (pack.missing.length || pack.files.some((file) => selected.includes(file.id) && !file.installed && !file.location)) {
        throw new InputError(`Locate the required files for ${pack.name} or set it up later.`, 409);
      }
      if (pack.nodePacks.some(({ required, installed }) => required && !installed)) {
        throw new InputError(`Check the required ComfyUI nodes for ${pack.name} or set it up later.`, 409);
      }
      if (previewSamples || ["post", "character-swap", "video-edit"].includes(pack.id)) continue;
      const settings = {};
      for (const file of pack.files) {
        if (file.location && !file.needsRefresh && (!settings[file.setting] || selected.includes(file.id))) settings[file.setting] = file.location;
      }
      if (pack.id === "h3-reference") {
        settings.refModel = settings.model;
        delete settings.model;
        if (!packs.some(({ id }) => id === "h3-video")) settings.mode = "ref2va";
      }
      if (pack.id === "klein" || pack.workspaces.includes("video")) settings.loras = [];
      for (const id of pack.workspaces) {
        if (changes && saved[id]) continue;
        preferences[id] = { ...preferences[id], ...settings };
      }
    }
    // Keep the existing checkpoints readable by installations resuming the older three-step picker.
    const files = new Set(Object.values(selections).flat());
    for (const stage of modelStages) {
      const ids = setupModelPacks[stage].flatMap((pack) => pack.files.map((file) => file.id));
      steps[stage] = { files: ids.filter((id) => files.has(id)) };
    }
    const skipLoras = goals.length === 1 && goals[0] === "post" && !previous?.loraFolders;
    const result = await advanceSetup({ goals, selections, preferences,
      ...(skipLoras && { loraFolders: { global: true, folders: {} } }), ...changes }, steps);
    if (changes?.storage) resetImageLibrary();
    return result;
  }

  function requireIdleQueue(queue, action) {
    if (!idleQueue(queue)) {
      throw new InputError("Wait for the ComfyUI queue to finish before " + action + ".", 409);
    }
  }

  async function installMissingNodes(ids) {
    const selected = [...new Set(ids)];
    const classes = [...new Set(panels.flatMap((panel) => workspaceNodeClasses(panel, { packageIds: selected })))];
    const loaded = previewSamples ? null : await installedNodeClasses(classes);
    const missing = new Set(loaded ? panels.flatMap((panel) => nodeStatus(panel, loaded))
      .filter(({ source, installed, restartRequired }) => source === "external" && !installed && !restartRequired)
      .map(({ id }) => id) : selected);
    const requested = selected.filter((id) => missing.has(id));
    if (onboardingPreview) {
      for (const id of requested) stagedNodes.add(id);
      return { simulated: true, restartRequired: false, results: requested.map((id) => ({ id, status: "installed" })) };
    }
    if (!requested.length) return {
      simulated: false, restartRequired: selected.some((id) => stagedNodes.has(id)), results: [],
    };
    const [paths, configured, stats, queue] = await Promise.all([
      configuredStoragePaths(), setup.installation(), comfy("/system_stats"), comfy("/queue"),
    ]);
    const sameWindowsPath = (a, b) => typeof a === "string" && typeof b === "string" &&
      win32.isAbsolute(a) && win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
    const argv = Array.isArray(stats?.system?.argv) ? stats.system.argv : [];
    const baseIndex = argv.findLastIndex((arg) => typeof arg === "string" && (arg === "--base-directory" || arg.startsWith("--base-directory=")));
    const baseDirectory = baseIndex < 0 ? "ComfyUI" : argv[baseIndex] === "--base-directory"
      ? argv[baseIndex + 1] : argv[baseIndex].slice("--base-directory=".length);
    if (!paths?.directory || !sameWindowsPath(configured, paths.directory) ||
      !sameWindowsPath(argv[0], win32.join(paths.directory, "ComfyUI", "main.py")) ||
      typeof baseDirectory !== "string" ||
      !sameWindowsPath(win32.resolve(paths.directory, baseDirectory, "custom_nodes"),
        paths.customNodesDirectory || win32.join(paths.directory, "ComfyUI", "custom_nodes"))) {
      throw new InputError("Start this ComfyUI Portable installation through the Arcshift launcher before installing nodes.", 409);
    }
    requireIdleQueue(queue, "installing nodes");
    const results = await nodePackageInstaller(paths, requested);
    for (const { id, status } of results) if (status === "installed" || status === "present") stagedNodes.add(id);
    return { simulated: false, restartRequired: selected.some((id) => stagedNodes.has(id)), results };
  }

  async function withRefmod(name, operation) {
    const key = name.replaceAll("\\", "/").toLowerCase();
    const previous = refmodOperations.get(key) || Promise.resolve();
    const task = previous.catch(() => {}).then(operation);
    refmodOperations.set(key, task);
    try { return await task; }
    finally { if (refmodOperations.get(key) === task) refmodOperations.delete(key); }
  }

  async function comfy(path, body, { allowMissing = false } = {}) {
    let response;
    try {
      response = await fetch(new URL(path, upstream), {
        method: body === undefined ? "GET" : "POST",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new InputError(`Cannot connect to ComfyUI at ${upstream.origin}. Start ComfyUI and click Reconnect.`, 502);
    }
    if (allowMissing && response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new InputError(errorMessage(data, `ComfyUI returned HTTP ${response.status}.`), 502);
    return data;
  }

  async function lmModels(connection) {
    const host = choice(connection.host, ["localhost", "127.0.0.1", "[::1]"], "LM Studio host");
    const port = number(connection.port, "LM Studio port", 1, 65535, true);
    const disconnected = "Start the LM Studio Local Server to list your installed language models.";
    let response, data;
    try {
      response = await fetch(`http://${host}:${port}/api/v1/models`, { signal: AbortSignal.timeout(5_000), redirect: "error" });
      data = await response.json();
    } catch { throw new InputError(disconnected, 502); }
    if (!response.ok || !Array.isArray(data?.models)) throw new InputError(disconnected, 502);
    const llms = data.models.filter((model) => model?.type === "llm" && typeof model.key === "string" && model.key.trim());
    const keys = (items) => [...new Set(items.map(({ key }) => key))].sort((a, b) => a.localeCompare(b));
    return { models: keys(llms), visionModels: keys(llms.filter((model) => model.capabilities?.vision === true)) };
  }

  async function characterVisionOptions(connection) {
    const info = (await comfy(`/object_info/${VIDEO_ENHANCE_NODE}`))[VIDEO_ENHANCE_NODE]?.input;
    const inputs = { ...info?.required, ...info?.optional };
    if (!inputs.model || inputs.image?.[0] !== "IMAGE" || !inputs.ip || !inputs.port) {
      throw new InputError("Restart ComfyUI with Start Arcshift.bat to load Arcshift's image description node.", 502);
    }
    const { visionModels: models } = await lmModels({ ...CHARACTER_DEFAULTS.lm, ...connection });
    return { models, optionNames: Object.keys(inputs), temperatureSupported: inputs.temperature?.[0] === "FLOAT" };
  }

  async function videoEnhanceOptions({ connection, discover = false } = {}) {
    const node = VIDEO_ENHANCE_NODE;
    const info = (await comfy(`/object_info/${node}`))[node];
    const input = info?.input;
    if (!input) {
      throw new InputError("Restart ComfyUI using Start Arcshift.bat to load Arcshift's Video Enhance node.", 502);
    }
    const temperatureSupported = (input.required?.temperature ?? input.optional?.temperature)?.[0] === "FLOAT";
    const connectionOptionsSupported = ["ip", "port", "max_tokens", "draft_model", "reasoning_tag", "seed", "unload_llm", "unload_comfy_models"]
      .every((option) => input.optional?.[option] || input.required?.[option]);
    const defaults = [input.required?.model?.[1]?.default, ...nodeOptions(info, "model")]
      .filter((model) => typeof model === "string" && model.trim());
    const options = { node, temperatureSupported, optional: input.optional };
    // Older nodes expose a fixed list of vision models instead of a configurable LM Studio connection.
    if (!connectionOptionsSupported) return { ...options, models: defaults, visionModels: defaults };
    try {
      const { models, visionModels } = await lmModels({ ...VIDEO_DEFAULTS.lm, ...connection });
      return { ...options, connectionOptionsSupported, visionModels,
        models: [...new Set([...defaults.filter((name) => models.includes(name)), ...visionModels, ...models])] };
    }
    catch (error) {
      if (!discover) throw error;
      return { ...options, connectionOptionsSupported, models: [], visionModels: [], modelError: error.message };
    }
  }

  async function refmodCatalog(vaes, families) {
    const library = await comfy("/refmods/library").catch(() => null);
    if (!Array.isArray(library)) return { refmods: [], refmodVae: "", refmodNodes: [] };
    const refmods = library.filter((item) => ["image", "video", "bundle"].includes(item?.kind) && typeof item.name === "string"
      && !/^studio\/[0-9a-f-]{36}\/Identity-[0-9a-f]{48}$/i.test(item.name.replaceAll("\\", "/"))).map((item) => item.name);
    const refmodVae = ["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_video_vae_int8_convrot.safetensors"]
      .map((file) => vaes.find((name) => basename(name) === file)).find(Boolean)
      || workspaceModelChoices("video", "vae", vaes, families).find((name) => !name.startsWith("@root/")) || "";
    return { refmods, refmodVae, refmodNodes: REFMOD_NODES };
  }

  async function catalog(panel = "generation", reportDependencies = false) {
    const workflowClasses = panel === "video-edit" ? workspaceNodeClasses(panel)
      : panel === "post" ? POST_CLASSES : panel === "video" ? VIDEO_CLASSES : panel === "pruna" ? PRUNA_CLASSES : panel === "character-swap" ? CHARACTER_SWAP_CLASSES
      : panel === "qwen" ? [...QWEN_EDIT_CLASSES, ...QWEN_EDIT_OPTIONAL_CLASSES]
      : [...CLASSES, ...(panel === "edit" ? EDIT_CLASSES : panel === "i2i" ? I2I_CLASSES : panel === "character" ? CHARACTER_CLASSES : [])];
    const dependencies = workspaceNodeClasses(panel);
    const required = new Set(workspaceNodeClasses(panel, { requiredOnly: true }));
    const classes = reportDependencies || panel === "qwen" ? [...new Set([...workflowClasses, ...dependencies])] : workflowClasses;
    const responses = await Promise.all(classes.map(async (name) => {
      if (panel === "qwen" && name === "LoadImage") return {};
      try { return await comfy(`/object_info/${encodeURIComponent(name)}`, undefined, { allowMissing: panel === "qwen" || panel === "video-edit" }); }
      catch (error) {
        if (!required.has(name) && (panel === "qwen" || dependencies.includes(name))) return {};
        throw new InputError(`Could not read ComfyUI node "${name}": ${error.message}`, error.status || 502);
      }
    }));
    const info = Object.assign({}, ...responses);
    const optionalClasses = panel === "video" ? VIDEO_OPTIONAL_CLASSES
      : panel === "video-edit" ? ["ModelAttentionBackend"]
      : panel === "post" ? [...AUDIO_CLASSES, "RTXVideoSuperResolution", "UpscaleModelLoader", "ImageUpscaleWithModel", "ImageScale", "ArcshiftVideoEffects", "ArcshiftImageWatermark", "RIFE VFI"]
      : panel === "character-swap" ? CHARACTER_SWAP_UPSAMPLER_CLASSES
      : ["generation", "edit", "qwen"].includes(panel) ? ["ArcshiftPromptTrigger"] : [];
    if (optionalClasses.length) {
      const optional = await Promise.all(optionalClasses.filter((name) => !classes.includes(name))
        .map((name) => comfy(`/object_info/${name}`).catch(() => null)));
      Object.assign(info, ...optional);
    }
    const options = (name, input) => nodeOptions(info[name], input);
    if (panel === "post") {
      // Newer RTX nodes require encoding and strength in addition to the original VSR inputs.
      const rtxInputs = info.RTXVideoSuperResolution?.input?.required;
      const rtxDefaults = {};
      for (const key of ["strength", "image_encoding"]) {
        if (rtxInputs?.[key]) rtxDefaults[key] = rtxInputs[key][1]?.default ?? options("RTXVideoSuperResolution", key)[0];
      }
      return {
        nodes: [...Object.keys(info), "LoadImage", "LoadVideo"], rtxDefaults,
        transitions: !!info.ArcshiftVideoEffects?.input?.optional?.start_seconds,
        colorSuite: !!info.ArcshiftVideoEffects?.input?.optional?.color_grade,
        optimize: !!info.ArcshiftVideoApproval?.input?.optional?.optimize_crf,
        mmaudio: options("MMAudioModelLoader", "mmaudio_model"),
        rife: options("RIFE VFI", "ckpt_name").includes("rife49.pth"),
        upscaleModels: options("UpscaleModelLoader", "model_name"),
        ditModels: options("SeedVR2LoadDiTModel", "model"), upscaleVaes: options("SeedVR2LoadVAEModel", "model"), devices: options("SeedVR2LoadDiTModel", "device"),
      };
    }
    const { models, vaes, textEncoders, families } = await modelLibrary(info);
    if (panel === "video-edit") return videoEditCatalog([...Object.keys(info), "LoadImage"], { models, vaes, textEncoders }, options);
    const compatible = (field, names) => workspaceModelChoices(panel, field, names, families);
    const maskModels = options("CheckpointLoaderSimple", "ckpt_name").filter((name) => /sam3/i.test(name));
    if (panel === "qwen") return {
      families, nodes: [...Object.keys(info), "LoadImage"],
      models: compatible("model", models), textEncoders: compatible("textEncoder", textEncoders), vaes: compatible("vae", vaes),
      loras: options("LoraLoader", "lora_name"),
      samplers: options("KSampler", "sampler_name"), schedulers: options("KSampler", "scheduler"),
      maskModels,
    };
    if (panel === "character-swap") {
      const current = {
        nodes: [...Object.keys(info), "LoadImage"], models, vaes, textEncoders, upsamplers: textEncoders,
        loras: options("LoraLoaderModelOnly", "lora_name"),
      };
      try { current.characterSwapModels = characterSwapModels(current); }
      catch (error) { current.characterSwapError = error.message; }
      try { characterSwapUpsampler(current); }
      catch (error) { current.characterSwapUpsamplerError = error.message; }
      return current;
    }
    const { refmods, refmodVae, refmodNodes = [] } = ["pruna", "video"].includes(panel) ? await refmodCatalog(vaes, families) : {};
    const h3Nodes = [...Object.keys(info), "LoadImage", ...refmodNodes];
    const videoModels = ["pruna", "video"].includes(panel) ? workspaceModelChoices("video", "model", models, families) : [];
    if (panel === "pruna") {
      if (!info.MiniMaxH3ImageConditioning) throw new InputError("MiniMax H3 Image requires ComfyUI 0.45.0 or later with MiniMaxH3ImageConditioning.", 502);
      return {
        families, nodes: h3Nodes, refmods, refmodVae,
        models: [...compatible("model", models).filter((name) => !videoModels.includes(name)), ...videoModels],
        loras: options("LoraLoaderModelOnly", "lora_name").filter((name) => basename(name) !== "p-h3-image_lora_bf16.safetensors"),
        textEncoders: compatible("textEncoder", textEncoders),
        upsamplers: textEncoders.filter((name) => basename(name).startsWith("p-h3-image_prompt_upsampler")),
        vaes: compatible("vae", vaes),
      };
    }
    if (panel === "video") return {
      mmaudio: options("MMAudioModelLoader", "mmaudio_model"),
      families, nodes: [...h3Nodes, "LoadVideo", "LoadAudio"], refmods, refmodVae, models: videoModels,
      maskModels: info.SAM3_Detect && info.CLIPTextEncode ? maskModels : [],
      referenceQualities: options("ArcshiftH3VideoReference", "quality"),
      latentUpscalers: options("LatentUpscaleModelLoader", "model_name").filter((name) => /h3/i.test(name)),
      rife: !!info.ArcshiftH3RifeTiming && options("RIFE VFI", "ckpt_name").includes("rife49.pth"),
      deropeSchedulers: DEROPE_CLASSES.every((key) => info[key])
        ? options("H3InjectSchedule", "scheduler").filter((name) => options("BasicScheduler", "scheduler").includes(name)) : [],
      refModels: [...models.filter((name) => /ref2va/i.test(basename(name)) && (families?.[modelPathKey(name)] === "h3-video"
        || /h3/i.test(basename(name)) && !/(lora|vae|upsampler)/i.test(basename(name)))),
        ...videoModels.filter((name) => !/fl2va/i.test(basename(name)))],
      textEncoders: compatible("textEncoder", textEncoders),
      vaes: compatible("vae", vaes), audioVaes: compatible("audioVae", vaes),
      loras: options("LoraLoader", "lora_name"), samplers: options("KSamplerSelect", "sampler_name"), schedulers: options("BasicScheduler", "scheduler"),
    };
    const compatibleModels = new Set(compatible("model", models));
    return {
      // Core LoadImage lists input files in INPUT_TYPES; uploads may need to create that folder first.
      families, nodes: [...Object.keys(info), ...(panel !== "generation" ? ["LoadImage"] : [])],
      models: models.filter((name) => compatibleModels.has(name)), textEncoders, vaes,
      loras: options("LoraLoader", "lora_name"), samplers: options("KSampler", "sampler_name"),
      schedulers: panel === "edit" ? ["flux2"] : options("KSampler", "scheduler"),
      maskModels: panel === "edit" ? maskModels : [],
      visionModels: panel === "i2i" ? options("ArcshiftCharacterPrompt", "model") : [],
    };
  }

  async function uploadFolder(panel) {
    if (!panel) return "";
    const task = panel === "character-swap" ? "character" : panel;
    const { tabs } = await storageSettings();
    const folder = Object.hasOwn(tabs, task) ? tabs[task].inputFolder : "";
    if (folder) await validateStorageDestination("input", folder);
    return folder || "";
  }

  async function allowedInputFolder(folder) {
    if (!folder) return true;
    const { tabs } = await storageSettings();
    if (!Object.values(tabs).some((tab) => tab.inputFolder === folder)) return false;
    await validateStorageDestination("input", folder);
    return true;
  }

  const assetReferenceName = (subfolder, filename) => subfolder ? `${subfolder}/${filename}` : filename;

  async function imageAsset(name, alignment = 16) {
    const reference = inputAssetReference(name);
    if (!reference || !(await allowedInputFolder(reference.subfolder))) throw new InputError("Upload an image first.");
    const response = await fetch(new URL(`/view?${new URLSearchParams({ ...reference, type: "input" })}`, upstream), { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new InputError("This image is no longer available. Upload it again.", 404);
    const bytes = await readLimited(response.body, MAX_IMAGE_BYTES);
    const asset = pngAsset(bytes, alignment);
    if (asset.name !== canonicalPreparedName(reference.filename)) throw new InputError("The uploaded image has changed. Upload it again.");
    return { ...asset, name };
  }

  async function uploadInputPng(bytes, asset, alignment, folder = "") {
    const form = new FormData();
    form.set("image", new Blob([bytes], { type: "image/png" }), asset.name);
    form.set("type", "input"); form.set("overwrite", "false");
    if (folder) form.set("subfolder", folder);
    const response = await fetch(new URL("/upload/image", upstream), { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new InputError(`ComfyUI could not upload the image (HTTP ${response.status}). Check that its default input folder is available and writable.`, 502);
    const result = await response.json();
    if (result.name !== asset.name || (result.subfolder || "").replaceAll("\\", "/") !== folder || result.type !== "input") throw new InputError("ComfyUI returned an unexpected image reference.", 502);
    return imageAsset(assetReferenceName(folder, result.name), alignment);
  }

  async function uploadIdentity({ mosaic, photos }, folder = "") {
    return Promise.all((photos ?? [mosaic]).map(bytes => uploadInputPng(bytes, pngAsset(bytes, 1), 1, folder)));
  }

  async function postInput(name, kind, type = "input") {
    const reference = inputAssetReference(name, kind === "audio" ? AUDIO_INPUT : POST_INPUT);
    if (!reference || (reference.subfolder && (type !== "input" || !(await allowedInputFolder(reference.subfolder))))) throw new InputError("Attach a source file first.");
    const response = await fetch(new URL(`/view?${new URLSearchParams({ ...reference, type })}`, upstream), { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new InputError("This source is unavailable. Attach it again.", 404);
    const mime = name.endsWith(".mov") ? "video/quicktime" : name.endsWith(".webm") ? "video/webm" : "";
    const asset = postAsset(await readLimited(response.body, kind === "video" ? MAX_POST_BYTES : MAX_IMAGE_BYTES), kind, mime);
    if (asset.name !== canonicalPreparedName(reference.filename)) throw new InputError("The source file changed. Attach it again.");
    return { ...asset, name, ...(type === "temp" && { type }) };
  }

  async function pendingApprovals(path) {
    return (await comfy(path + "/pending", undefined, { allowMissing: true }))?.pending ?? [];
  }

  function scheduleAutoApprovals() {
    if (shuttingDown || autoApprovalTimer || !autoApprovals.size) return;
    autoApprovalTimer = setTimeout(reviewAutoApprovals, 500);
    autoApprovalTimer.unref();
  }

  function autoApproveJob(id) {
    autoApprovals.add(id);
    scheduleAutoApprovals();
  }

  async function reviewAutoApprovals() {
    const jobs = [...autoApprovals];
    try {
      const queue = await comfy("/queue");
      const approvals = await pendingApprovals(approvalPath);
      const active = new Set([...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])].map((item) => item[1]));
      const pending = new Map(approvals.filter((item) => String(item.node_id) === "47").map((item) => [item.prompt_id, item.request_id]));
      for (const id of jobs) {
        if (shuttingDown || !autoApprovals.has(id)) continue;
        const requestId = pending.get(id);
        if (requestId) {
          try { await comfy(approvalPath + "/decision", { request_id: requestId, decision: "accept" }); }
          catch { /* Leave the request available for manual review if the decision fails. */ }
          autoApprovals.delete(id);
        } else if (!active.has(id)) autoApprovals.delete(id);
      }
    } catch { /* Retry a failed poll while there are opted-in jobs. */ }
    finally {
      autoApprovalTimer = null;
      scheduleAutoApprovals();
    }
  }

  // Keep the original queue ID for polling, cancellation and approval across attempts.
  function retryEdit(id, failure) {
    const edit = activeEdits.get(id);
    if (!edit) return;
    activeEdits.delete(id);
    autoApprovals.delete(id);
    const prompt = !shuttingDown && shorterVideoEdit(edit.prompt, failure);
    if (!prompt) return;
    const root = edit.root;
    const prior = editRetries.get(root);
    const retry = { id, seconds: prompt.plan.inputs.clip_seconds,
      started: prior?.started ?? progress.get(id)?.generationStarted ?? Date.now() };
    editRetries.set(root, retry);
    imageCaptures.delete(id);
    retry.pending = (async () => {
      try {
        await connect();
        if (retry.canceled || shuttingDown) return;
        const result = await comfy("/prompt", { prompt, client_id: clientId, extra_data: edit.extra });
        if (!result.prompt_id || Object.keys(result.node_errors ?? {}).length) throw new Error(errorMessage(result, "ComfyUI rejected the shorter edit."));
        retry.id = result.prompt_id;
        vramRelease.submitted();
        if (!retry.canceled) {
          activeEdits.set(retry.id, { ...edit, prompt });
          if (edit.autoApprove) autoApproveJob(retry.id);
        }
      } catch (error) {
        retry.error = error.message;
      } finally {
        retry.pending = null;
      }
    })();
  }

  async function submit(built, {
    autoApprove = false, clientResponse, panel, settings, queueLabel = settings?.queueLabel, fallbackLabel, refmodCreation = false, inputPolicy,
  } = {}) {
    const task = storageTask(panel, settings?.mode);
    const preferences = task ? await setupProgress() : undefined;
    const save = built.prompt["69"];
    if (task && typeof save?.inputs?.filename_prefix === "string") {
      const storage = preferences?.storage?.tabs?.[task];
      await validateStorageDestination("output", storage?.outputFolder);
      save.inputs.filename_prefix = storagePrefix(save.inputs.filename_prefix, storage);
      if (save.class_type === "ArcshiftH3RenderSequence" || built.originalVideo) save.inputs.metadata = preferences?.saveOutputMetadata !== false;
      else if (preferences?.saveOutputMetadata === false) {
        const node = save.class_type === "SaveVideo" ? "ArcshiftSaveVideoWithoutMetadata" : "ArcshiftSaveImageWithoutMetadata";
        if (!(await comfy(`/object_info/${node}`))[node]) {
          throw new InputError("Restart ComfyUI through the Arcshift launcher to enable saving without metadata.", 409);
        }
        save.class_type = node;
      }
    }
    for (const node of Object.values(built.prompt)) {
      const field = { UNETLoader: "unet_name", CLIPLoader: "clip_name", VAELoader: "vae_name" }[node.class_type];
      if (field && node.inputs[field]?.startsWith("@root/")) {
        node.class_type = "ArcshiftRoot" + node.class_type;
        node.inputs[field] = node.inputs[field].slice(6);
      }
    }
    const imageJob = built.prompt["47"]?.class_type === "ArcshiftImageApproval";
    if (imageJob && built.prompt["36"]?.class_type === "> LMStudio") {
      built.prompt["47"].inputs.enhanced_prompt = ["36", 0];
    }
    const seeds = {
      seed: built.seed,
      lmSeed: built.prompt["36"]?.inputs.seed ?? built.prompt.h3_enhance?.inputs.seed ?? built.prompt.character_describe?.inputs.seed,
      finishSeed: built.prompt["48"]?.inputs.seed,
    };
    const videoReview = built.prompt["47"]?.class_type === "ArcshiftVideoApproval";
    const videoJob = videoReview || save?.class_type === "ArcshiftH3RenderSequence";
    if (videoJob && !inputPolicy) inputPolicy = await workspaceStore.savedImageInputPolicy().catch(() => undefined);
    const defaults = panel === "video" ? VIDEO_DEFAULTS : imageProfiles[panel];
    const capture = built.originalVideo ? {
      panel: "video", workspaceId: "video", settings: {}, originalVideo: built.originalVideo,
    } : (imageJob || videoJob) && defaults ? {
      ...captureSavedImage(panel, defaults, settings, built, seeds, inputPolicy?.rememberPrompts === true),
      inputsRevision: inputPolicy?.revision,
    } : null;
    await connect();
    if (clientResponse?.destroyed) return;
    const extra_data = panel ? { framefield_panel: panel, ...(capture && { framefield_saved_image: capture }) } : undefined;
    const acceptance = (async () => {
      const result = await comfy("/prompt", { prompt: built.prompt, client_id: clientId, extra_data });
      if (!result.prompt_id || Object.keys(result.node_errors ?? {}).length) throw new InputError(errorMessage(result, "ComfyUI rejected the workflow."), 502);
      vramRelease.submitted();
      if (capture) imageCaptures.set(result.prompt_id, capture);
      if (imageCaptures.size > 128) imageCaptures.delete(imageCaptures.keys().next().value);
      const job = { id: result.prompt_id, ...seeds, started: Date.now() };
      if (panel === "video-edit") activeEdits.set(job.id, { root: job.id, prompt: built.prompt, extra: extra_data, autoApprove });
      if (autoApprove === true && (imageJob || videoReview)) {
        job.autoApprove = true;
        autoApproveJob(job.id);
      }
      if (panel) {
        const workspaceId = panel === "pruna" ? (settings?.mode === "edit" ? "h3-edit" : "h3-generation") : panel === "qwen" ? "qwen-edit" : panel;
        const caption = queueLabel ?? settings?.prompt;
        const label = (workspacePreferences(preferences).rememberPrompts && typeof caption === "string" && caption.trim().replace(/\s+/g, " ").slice(0, 100))
          || fallbackLabel || queueTitles[workspaceId];
        Object.assign(job, { panel, workspaceId, label, ...(refmodCreation && { refmodCreation }) });
        // ComfyUI already accepted this job, so keep its ID available if local storage fails.
        try { await workspaceStore.update({}, { add: [{ ...job, state: { status: "queued" } }] }); }
        catch (error) { console.warn("Could not record this queued job in the Arcshift workspace.", error.message); }
      }
      // Live drafts use the same filtered settings and actual seeds as Recent saves.
      if (clientResponse && settings && capture && Object.keys(capture.settings).length) job.settings = capture.settings;
      return job;
    })();
    if (panel) pendingQueueJobs.add(acceptance);
    try { return await acceptance; }
    finally { pendingQueueJobs.delete(acceptance); }
  }

  function connect() {
    if (socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (connecting) return connecting;
    const url = new URL("/ws", upstream);
    url.protocol = "ws:";
    url.searchParams.set("clientId", clientId);
    const current = new WebSocket(url);
    socket = current;
    current.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      const { type, data } = message;
      if (type === "status") vramRelease.queueChanged();
      if (!data?.prompt_id) return;
      const state = progress.get(data.prompt_id) ?? {};
      const timestamp = Number.isFinite(data.timestamp) ? data.timestamp : Date.now();
      trackVideoTime(state, type, data, timestamp, activeEdits.has(data.prompt_id));
      if (type === "execution_start") { state.generationStarted = timestamp; delete state.generationFinished; }
      // All panels enter manual review at node 47; approval and saving are not generation time.
      if ((type === "executing" && String(data.node) === "47") || ["execution_error", "execution_interrupted", "execution_success"].includes(type)) state.generationFinished ??= timestamp;
      if (type === "executing") { state.node = data.node; state.step = null; state.steps = null; }
      if (type === "progress") { state.step = data.value; state.steps = data.max; }
      if (type === "execution_error") state.error = data.exception_message;
      if (type === "executed" && String(data.node) === "69") {
        const entry = savedImageEntry(data.prompt_id, imageCaptures.get(data.prompt_id), data.output, timestamp);
        if (entry) {
          void workspaceStore.archiveImage(entry).then(() => imageCaptures.delete(entry.id), (error) => console.warn(error.message));
        }
      } else if (["execution_error", "execution_interrupted"].includes(type)) imageCaptures.delete(data.prompt_id);
      progress.set(data.prompt_id, state);
      if (type === "execution_error") retryEdit(data.prompt_id, data);
      if (state.generationFinished) activeEdits.delete(data.prompt_id);
      if (progress.size > 100) progress.delete(progress.keys().next().value);
      if (editRetries.size > 100) {
        for (const [root, retry] of editRetries) {
          if (!retry.pending && !activeEdits.has(retry.id)) { editRetries.delete(root); break; }
        }
      }
    });
    connecting = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { current.close(); reject(new InputError("Could not open the ComfyUI progress connection.", 502)); }, 5000);
      current.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      current.addEventListener("error", () => { clearTimeout(timer); reject(new InputError("Could not open the ComfyUI progress connection.", 502)); }, { once: true });
      current.addEventListener("close", () => {
        clearTimeout(timer);
        if (socket === current) socket = null;
        reject(new InputError("The ComfyUI progress connection closed.", 502));
      }, { once: true });
    }).finally(() => { connecting = null; });
    return connecting;
  }

  const imageUrl = (image) => `/api/image?${new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || "", type: image.type || "temp" })}`;
  const mediaResult = (item) => ({ ...item, media_type: /\.(mp4|mov|webm|mkv|avi)$/i.test(item.filename) ? "video" : "image", url: imageUrl(item) });

  const isSwap = (panel, graph) => panel ? panel === "character-swap" : graph?.["69"]?.inputs?.filename_prefix === CHARACTER_SWAP_OUTPUT;

  function imageComparison(graph, images, panel) {
    if (images[0]?.media_type !== "image" || !isImageApproval(graph)) return {};
    const klein = graph.sigmas?.class_type === "Flux2Scheduler" && graph.reference_encode?.class_type === "VAEEncode";
    const qwen = graph.qwen_conditioning?.class_type === "TextEncodeQwenImage21";
    const h3Conditioning = graph.pruna_conditioning;
    const h3Source = h3Conditioning?.inputs?.["images.image_1"];
    const guide = graph.swap_pose_guide;
    const swap = isSwap(panel, graph);
    const swapGuide = swap && h3Source?.[0] === "swap_pose_guide"
      && guide?.class_type === "ImageCompositeMasked" && guide.inputs?.destination?.[0] === "pruna_image_1" && guide.inputs.destination[1] === 0;
    const h3 = (h3Conditioning?.class_type === "MiniMaxH3ImageConditioning" || swap && h3Conditioning?.class_type === "PH3ImageConditioning")
      && Array.isArray(h3Source) && (h3Source[0] === "pruna_image_1" || swapGuide) && h3Source[1] === 0;
    const post = panel ? panel === "post" : graph["69"]?.inputs?.filename_prefix === POST_OUTPUT;
    const source = klein || qwen || post ? graph.source : h3 ? graph.pruna_image_1 : null;
    const reference = inputAssetReference(source?.inputs?.image);
    return source?.class_type === "LoadImage" && reference
      ? { sourceImage: imageUrl({ ...reference, type: "input" }) } : {};
  }

  async function status(root) {
    const retry = editRetries.get(root);
    if (retry?.pending) return { status: "running", node: "retry", retrySeconds: retry.seconds, generationStarted: retry.started };
    const id = retry?.id ?? root;
    const state = await promptStatus(id);
    if (["approval", "saved", "discarded", "missing"].includes(state.status)) activeEdits.delete(id);
    // A socket error may have arrived while history was in flight.
    if (editRetries.get(root) !== retry) return status(root);
    if (!retry) return state;
    if (retry.error) return { status: "failed", error: retry.error };
    if (state.phases && state.generationStarted > retry.started) {
      state.phases = { "Earlier attempts + wait": state.generationStarted - retry.started, ...state.phases };
    }
    return { ...state, retrySeconds: retry.seconds, generationStarted: retry.started };
  }

  async function promptStatus(id) {
    if (!idPattern.test(id)) throw new InputError("Invalid job ID.");
    const [history, queue] = await Promise.all([comfy(`/history/${id}`), comfy("/queue")]);
    const running = (queue.queue_running ?? []).find((item) => item[1] === id);
    const position = (queue.queue_pending ?? []).findIndex((item) => item[1] === id);
    // A job can finish between the concurrent history and queue reads.
    const record = history[id] ?? (!running && position < 0 ? (await comfy(`/history/${id}`))[id] : undefined);
    const workflow = record?.prompt ?? running ?? queue.queue_pending?.[position];
    const panel = workflow?.[3]?.framefield_panel;
    const swap = isSwap(panel, workflow?.[2]) ? { panel: "character-swap" } : {};
    const timing = {
      generationStarted: progress.get(id)?.generationStarted ?? record?.status?.messages?.find(([type]) => type === "execution_start")?.[1]?.timestamp,
      generationFinished: progress.get(id)?.generationFinished,
      ...(["video", "video-edit"].includes(panel) && { phases: progress.get(id)?.phases }),
    };
    const path = approvalPaths.get(running?.[2]?.["47"]?.class_type);
    let pending;
    if (path) {
      for (const candidate of new Set([path, approvalPath])) {
        pending = (await pendingApprovals(candidate)).find((item) => item.prompt_id === id && String(item.node_id) === "47");
        if (pending) break;
      }
    }
    if (pending) {
      if (autoApprovals.has(id)) return { status: "running", node: "69", ...timing, ...swap };
      const graph = running?.[2];
      const prompt = graph?.["36"]?.inputs?.prompt ?? graph?.lm_trigger?.inputs?.prompt ?? graph?.["6"]?.inputs?.text;
      const animationPrompt = graph?.["19:10"]?.class_type === "EmptyLatentImage" &&
        isImageApproval(graph) && typeof prompt === "string" ? prompt : undefined;
      const images = pending.images.map(mediaResult);
      const { enhanced_prompt: enhancedPrompt, ...approval } = pending;
      const originalVideo = (imageCaptures.get(id) ?? workflow?.[3]?.framefield_saved_image)?.originalVideo;
      return { status: "approval", originalVideo, ...timing, ...swap, ...imageComparison(graph, images, panel), enhancedPrompt, approval: { ...approval, images, animationPrompt } };
    }
    if (record) {
      const tracked = record.outputs?.track_preview?.images?.[0];
      if (record.status?.status_str === "success" && tracked) {
        const tracks = record.outputs.tracks;
        return { status: "tracks-ready", video: mediaResult(tracked), count: tracks.count[0], signature: tracks.signature[0],
          cached: tracks.cached?.[0] === true, frames: tracks.frames?.[0], maskLayout: tracks.mask_layout?.[0] };
      }
      const refmod = savedRefmod(record.outputs?.refmod_save?.text?.[0]);
      if (record.status?.status_str === "success" && refmod) return { status: "saved", refmod, ...timing };
      const masks = record.outputs?.mask_preview?.images;
      if (record.status?.status_str === "success" && masks?.length) return { status: "mask-ready", images: masks.map((image) => ({ ...image, url: imageUrl(image) })) };
      const output = record.outputs?.["69"];
      if (record.status?.status_str === "success" && record.prompt?.[2]?.["69"]?.class_type === "ArcshiftH3DialoguePreview" && output?.audio?.length) {
        return { status: "saved", ...timing, images: [{ ...mediaResult(output.audio[0]), media_type: "audio" }] };
      }
      const images = (output?.images ?? []).map(mediaResult);
      if (record.status?.status_str === "success" && images.length) {
        const savedAt = record.status.messages?.find(([type]) => type === "execution_success")?.[1]?.timestamp;
        const capture = imageCaptures.get(id) ?? workflow?.[3]?.framefield_saved_image;
        const entry = savedImageEntry(id, capture, output, Number.isFinite(savedAt) ? savedAt : undefined);
        let savedImage = false, savedImageUnavailable = false;
        if (entry) {
          try {
            savedImage = Boolean(await workspaceStore.archiveImage(entry));
            imageCaptures.delete(id);
          } catch (error) {
            savedImageUnavailable = true;
            console.warn(error.message);
          }
        }
        const source = continuationSource(record);
        let clip;
        if (source) {
          try {
            clip = await workspaceStore.archiveClip({ id, source, image: images[0], frames: source.frames - source.trim,
              available: source.frames, seed: record.prompt[2].h3_noise?.inputs.noise_seed, phases: timing.phases,
              width: source.profile.width, height: source.profile.height });
          } catch (error) { console.warn("Could not save this clip to the timeline.", error.message); }
        }
        return { status: "saved", ...timing, ...swap, images, ...imageComparison(record.prompt?.[2], images, panel),
          enhancedPrompt: record.outputs?.["47"]?.enhanced_prompt?.[0],
          ...(source && { canContinueVideo: true, clip }),
          ...(capture?.originalVideo && { originalVideo: capture.originalVideo }),
          ...(savedImage && { savedImage }), ...(savedImageUnavailable && { savedImageUnavailable }) };
      }
      const messages = record.status?.messages ?? [];
      const interrupted = messages.some(([type]) => type === "execution_interrupted");
      const failure = messages.find(([type]) => type === "execution_error")?.[1];
      // Reconcile an error missed during a socket reconnect. The first handler
      // consumes the active attempt, so concurrent polls cannot duplicate it.
      if (failure && !interrupted) retryEdit(id, failure);
      return { status: interrupted ? "discarded" : "failed", ...timing, ...swap, error: failure?.exception_message || "ComfyUI could not complete the image." };
    }
    if (running) {
      void connect().catch(() => {});
      const { phase, phaseStart, phases, ...current } = progress.get(id) ?? {};
      return { status: "running", ...current, ...swap };
    }
    if (position >= 0) return { status: "queued", position: position + 1, ...swap };
    return { status: "missing" };
  }

  async function prepareVideoEnhance(settings, currentCatalog) {
    let enhanceReference;
    if (settings[videoEnhanceSetting(settings)] === true) {
      const { node, models, visionModels, optional, temperatureSupported, connectionOptionsSupported } =
        await videoEnhanceOptions({ connection: settings.lm });
      if (!models.length) throw new InputError("Start the LM Studio Local Server and make a language model available.");
      if (settings.enhanceModel === "" || settings.enhanceModel === undefined) settings.enhanceModel = models[0];
      const vision = visionModels.includes(settings.enhanceModel);
      if (!vision) settings.enhanceUseFirstFrame = false;
      const withReference = vision && settings.mode === "t2va" && settings.enhanceReference != null;
      if (((settings.mode !== "i2va" || settings.enhanceUseFirstFrame === false) && !optional?.image)
        || (withReference && !optional?.reference_image)) {
        throw new InputError("Restart ComfyUI using Start Arcshift.bat to load Arcshift's Video Enhance node.", 502);
      }
      currentCatalog.videoEnhanceModels = models;
      currentCatalog.videoEnhanceTemperature = temperatureSupported;
      currentCatalog.videoEnhanceConnection = connectionOptionsSupported;
      currentCatalog.nodes.push(node);
      if (withReference) {
        const name = settings.enhanceReference;
        if (inputAssetReference(name)?.subfolder !== "") throw new InputError("Attach an Enhance reference image.");
        enhanceReference = await postInput(name, "image", "temp");
      }
    }
    return enhanceReference;
  }

  async function queueVideo(settings, clientResponse, autoApprove = false) {
    const generate = async () => {
      const currentCatalog = await catalog("video");
      const asset = settings.mode === "i2va" || (settings.mode === "ref2va" && settings.source && !settings.dialoguePreview)
        ? await postInput(settings.source, "image", choice(settings.sourceType ?? "input", ["input", "temp"], "First-frame storage"))
        : null;
      const lastFrame = settings.mode === "i2va" && asset && settings.lastFrame
        ? await postInput(settings.lastFrame, "image", choice(settings.lastFrameType ?? "input", ["input", "temp"], "Last-frame storage")) : null;
      if (settings.mode === "ref2va") {
        settings.references = videoReferences(settings.references);
        for (const { name, kind } of settings.references) await postInput(name, kind);
      }
      const enhanceReference = await prepareVideoEnhance(settings, currentCatalog);
      const dialogue = settings.dialoguePreview === true;
      return submit(buildVideoPrompt(settings, currentCatalog, asset, enhanceReference, "", { lastFrame, dialogue }),
        { clientResponse, panel: "video", settings, autoApprove, ...(dialogue && { fallbackLabel: "Voice preview" }) });
    };
    return refmodIsEnabled(settings) && typeof settings.refmod === "string" && settings.refmod && settings.refmodStrength > 0
      ? withRefmod(settings.refmod, generate) : generate();
  }

  async function videoSource(id) {
    if (typeof id !== "string" || !idPattern.test(id)) throw new InputError("Select an approved video to continue.");
    const stored = await workspaceStore.videoSource(id);
    if (stored) return stored;
    const record = (await comfy(`/history/${id}`))[id];
    const source = continuationSource(record);
    if (!source) throw new InputError("This video's continuation state is unavailable. Generate and approve a new video with at least 39 frames.", 404);
    return { ...source, image: record.outputs["69"].images[0] };
  }

  async function continueVideo({ id, prompt, duration, queueLabel, autoApprove, contextFrames = 39, transition, seed, loras, enhance, originalRefModel,
    unloadTextEncoder = VIDEO_DEFAULTS.unloadTextEncoder, unloadH3 = VIDEO_DEFAULTS.unloadH3 }, clientResponse) {
    const source = await videoSource(id);
    if (contextFrames > source.frames) throw new InputError("Select a shorter context for this clip.");
    const settings = { ...VIDEO_DEFAULTS, ...source.profile, ...originalReference(source, originalRefModel),
      mode: source.profile.references || originalRefModel ? "ref2va" : "t2va",
      loras: loras === undefined ? source.loras ?? source.profile.loras : loras,
      prompt, duration, randomSeed: seed == null, seed, unloadTextEncoder, unloadH3 };
    settings[videoEnhanceSetting(settings)] = enhance?.enabled === true;
    if (enhance?.enabled === true) Object.assign(settings, videoEnhanceFields(enhance));
    const generate = async () => {
      const models = await catalog("video");
      const originalImage = originalRefModel && source.originalImage;
      if (originalImage) {
        choice(originalRefModel, models.refModels, "H3 reference model");
        if (!models.nodes.includes("MiniMaxH3ReferenceToVideo")) throw new InputError("Update ComfyUI to use REF2VA.");
        try { await postInput(originalImage.name, "image", originalImage.type); }
        catch (error) {
          if (!(error instanceof InputError)) throw error;
          throw new InputError("The original image is unavailable or changed. Turn off the original image reference to continue.");
        }
      }
      await prepareVideoEnhance(settings, models);
      return submit(buildVideoPrompt(settings, models, null, null, source.checkpoint, {
        contextFrames, transition, originalImage, chainLoras: source.profile.loras, previousVideo: source.image,
      }), { clientResponse, panel: "video", settings, queueLabel, autoApprove, fallbackLabel: "Continue video" });
    };
    return typeof settings.refmod === "string" && settings.refmod ? withRefmod(settings.refmod, generate) : generate();
  }

  const videoPlan = createVideoPlan({
    catalog: () => catalog("video"), videoSource, queueVideo, continueVideo, status,
    decide: (request_id, decision) => comfy(approvalPath + "/decision", { request_id, decision }),
    stopping: () => shuttingDown,
  });
  const vramRelease = createVramRelease(comfy, () => shuttingDown || pendingQueueJobs.size
    || videoPlan.read().plan?.job || [...editRetries.values()].some((retry) => retry.pending));

  async function body(request, maxBytes = 512_000) {
    if (!request.headers["content-type"]?.startsWith("application/json")) throw new InputError("Expected JSON.", 415);
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > maxBytes) throw new InputError("Request body is too large.", 413);
      chunks.push(chunk);
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new InputError("Invalid JSON."); }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new InputError("Expected a JSON object.");
    return data;
  }

  const server = createServer(async (request, response) => {
    const json = (data, code = 200) => {
      response.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(data));
    };
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const host = request.headers.host;
      const port = request.socket.localPort;
      if (![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host)
        || (request.headers.origin && request.headers.origin !== `http://${host}`)
        || request.headers["sec-fetch-site"] === "cross-site") throw new InputError("Access is restricted to the local app.", 403);
      const url = new URL(request.url, `http://${host}`);
      const configuring = request.method === "POST" && url.pathname === "/api/setup";
      const draftKey = url.pathname.startsWith(draftPrefix) ? url.pathname.slice(draftPrefix.length) : "";
      const previewRead = request.method === "GET" && (ASSETS.has(url.pathname) || onboardingPreviewReads.has(url.pathname) || draftKey);
      const previewWrite = (request.method === "POST" && onboardingPreviewWrites.has(url.pathname)) || (request.method === "PUT" && draftKey);
      if (onboardingPreview && !previewWrite && !previewRead) {
        throw new InputError("This action requires the normal Arcshift session.", 403);
      }
      if (shuttingDown && ["POST", "PUT"].includes(request.method)) throw new InputError("Studio is shutting down.", 503);

      if (request.method === "GET" && ASSETS.has(url.pathname)) {
        const [name, type] = ASSETS.get(url.pathname);
        let content = previousAssets?.get(name) ?? await readFile(new URL(`./public/${name}`, import.meta.url));
        // The startup animation begins before the browser can load /api/setup.
        if (name === "index.html" && (await setupProgress().catch(() => null))?.reduceAnimations === true) {
          content = content.toString("utf8").replace("<html ", "<html data-reduce-animations ");
        }
        response.writeHead(200, { "Content-Type": type });
        response.end(content);
      } else if (request.method === "GET" && url.pathname === "/api/health") {
        json({ app: APP_ID, version: SERVER_VERSION, appVersion: APP_VERSION, instanceId: clientId });
      } else if (request.method === "GET" && url.pathname === "/api/update") {
        const update = installedUpdate ?? await releases.check(!installingUpdate && url.searchParams.has("refresh"));
        if (!url.searchParams.has("details")) return json({ update });
        json({ current: APP_VERSION, latest: installedUpdate ?? releases.latest, failed: releases.failed,
          installing: installingUpdate, restartRequired: Boolean(installedUpdate),
          blocked: nodeRestartAvailable ? await updateBlocker() : "Start Arcshift with ComfyUI Portable to install updates." });
      } else if (request.method === "POST" && url.pathname === "/api/update") {
        const { version } = await body(request, 1024);
        const release = releases.latest;
        if (!release?.newer || release.version !== version || releases.failed) throw new InputError("Check for updates again before installing.", 409);
        if (installingNodes || installingUpdate || installedUpdate || shuttingDown) throw new InputError("An installation or restart is already pending.", 409);
        installingUpdate = true;
        try {
          const blocked = await updateBlocker();
          if (blocked) throw new InputError(blocked, 409);
          const python = nodeRestartAvailable && (await configuredStoragePaths())?.python;
          if (!python) throw new InputError("Set up ComfyUI Portable before updating.", 409);
          requireIdleQueue(await comfy("/queue"), "updating Arcshift");
          // A reload before restart must still get the UI matching this server.
          previousAssets = new Map(await Promise.all([...ASSETS.values()].map(async ([name]) =>
            [name, await readFile(new URL(`./public/${name}`, import.meta.url))])));
          await installRelease(release, python, releaseFetch);
          installedUpdate = release;
          json({ restartRequired: true });
        } finally {
          installingUpdate = false;
          if (!installedUpdate) previousAssets = undefined;
        }
      } else if (request.method === "GET" && url.pathname === "/github") {
        if (!releases.repositoryUrl) throw new InputError("GitHub repository is not configured.", 404);
        response.writeHead(302, { Location: releases.repositoryUrl }).end();
      } else if (request.method === "GET" && url.pathname === "/api/workspace/state") {
        // A reload can arrive after the previous tab's submission reached ComfyUI.
        if (pendingQueueJobs.size) {
          await Promise.race([Promise.allSettled([...pendingQueueJobs]), delay(16_000, undefined, { ref: false })]);
        }
        json(await workspaceStore.read());
      } else if (request.method === "POST" && url.pathname === "/api/workspace/state") {
        const { values = {}, jobs } = await body(request, 2 * 1024 * 1024);
        await workspaceStore.update(values, jobs);
        json({ ok: true });
      } else if (request.method === "GET" && draftKey) {
        const handle = await workspaceStore.openDraft(draftKey);
        try {
          const { size } = await handle.stat();
          response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": size });
          await pipeline(handle.createReadStream({ autoClose: false }), response);
        } finally { await handle.close(); }
      } else if (request.method === "PUT" && draftKey) {
        await workspaceStore.saveDraft(draftKey, request);
        response.writeHead(204).end();
      } else if (request.method === "GET" && url.pathname === "/api/setup") {
        let connected = false;
        try {
          const stats = await fetch(new URL("/system_stats", upstream), { signal: AbortSignal.timeout(2000), redirect: "error" });
          if (stats.ok) connected = typeof (await stats.json())?.system?.comfyui_version === "string";
          else await stats.body?.cancel();
        } catch { /* ComfyUI may still be starting or the port may be unused. */ }
        const installation = await setup?.installation() ?? null;
        const launchError = !connected && setup?.launchError?.();
        const progress = await setupProgress();
        const configured = setup ? Boolean(installation) : portable || connected;
        const stage = tracksSetup && configured ? pendingSetupStep(progress) : null;
        json({ connected, appVersion: APP_VERSION, comfyUrl: upstream.origin, portable: Boolean(installation) || portable,
          installation, needsSetup: !configured, ...generalPreferences(progress),
          ...(progress?.goals && { goals: progress.goals }),
          ...(progress?.autoFillLoras && !scanController.signal.aborted && { loraScan }),
          ...(launchError && { launchError }), ...(setupStages.includes(stage) && { onboarding: stage }),
          ...(themes.includes(progress?.theme) && { theme: progress.theme }),
          ...(stage === "complete" && { preferences: setupPreferences(progress) }),
          ...(progress?.loraFolders && { loraFolders: progress.loraFolders }) });
      } else if (request.method === "GET" && url.pathname === "/api/setup/installations") {
        json({ installations: await setup?.findInstallations() ?? [] });
      } else if (configuring) {
        if (!setup) throw new InputError("Installation setup is unavailable.", 503);
        const { directory } = await body(request, 4096);
        if (typeof directory !== "string" || !directory.trim() || directory.length > 1024) throw new InputError("Enter your ComfyUI Portable folder.");
        const firstSetup = tracksSetup && !await setupProgress();
        const installation = await setup.configure(directory.trim(), upstream.href);
        if (firstSetup) await updateSetupProgress((previous) => previous ?? { stage: "hardware" });
        resetImageLibrary();
        json({ installation });
      } else if (tracksSetup && request.method === "GET" && url.pathname === "/api/setup/hardware") {
        const [stats, directory] = await Promise.all([comfy("/system_stats"), setupModelsDirectory()]);
        const hardware = await setupHardware(stats, directory);
        if (previewSamples) await delay(450);
        json({ hardware: previewSamples ? { ...hardware, disk: 487 * 1024 ** 3 } : hardware, simulated: previewSamples });
      } else if (tracksSetup && request.method === "POST" && url.pathname === "/api/setup/hardware") {
        await body(request);
        if (setup && !await setup.installation()) throw new InputError("Set up ComfyUI first.", 409);
        const previous = await setupProgress();
        const stage = pendingSetupStep(previous);
        json(stage === "hardware" ? await advanceSetup() : setupResult(previous, stage));
      } else if (tracksSetup && request.method === "GET" && url.pathname === "/api/setup/lora-folders") {
        const [info, directories] = await Promise.all([
          previewSamples ? null : comfy("/object_info/LoraLoader").catch(() => null),
          (previewSamples ? Promise.resolve(previewModelsDirectory) : setupModelsDirectory()).then(setupLoraDirectories),
        ]);
        const catalogLoras = nodeOptions(info?.LoraLoader, "lora_name");
        json({ folders: loraFolders(catalogLoras, directories) });
      } else if (tracksSetup && request.method === "GET" && url.pathname === "/api/setup/storage") {
        const [paths, previous] = await Promise.all([configuredStoragePaths(), setupProgress()]);
        const sample = "C:\\AI\\ComfyUI_windows_portable\\ComfyUI";
        const [input, output, gallery, inputFolders, outputFolders] = await Promise.all([
          paths?.input ? storageDisplayPath(paths.input) : previewSamples ? sample + "\\input" : null,
          paths?.output ? storageDisplayPath(paths.output) : previewSamples ? sample + "\\output" : null,
          paths?.input && storageDirectory(paths.input, "pasted", folderOptions).catch(() => null),
          paths?.input ? storageFolders(paths.input, folderOptions).catch(() => []) : [],
          paths?.output ? storageFolders(paths.output, folderOptions).catch(() => []) : [],
        ]);
        json({ input, output, inputFolders, outputFolders, galleryDefault: gallery ? "pasted" : "", storage: previous?.storage ?? { tabs: {}, galleryFolder: "" },
          loraFolders: previous?.loraFolders, simulated: previewSamples });
      } else if (tracksSetup && request.method === "POST" && url.pathname === "/api/setup/storage/open-folder") {
        const { type } = await body(request, 1024);
        choice(type, ["input", "output"], "Storage folder");
        if (previewSamples) return json({ opened: false, simulated: true });
        const root = (await configuredStoragePaths())?.[type];
        const folder = root && await storageDirectory(root, "", folderOptions);
        if (!folder || process.platform !== "win32") throw new InputError("The configured folder could not be opened.", 404);
        const explorer = spawn(join(process.env.SystemRoot || "C:\\Windows", "explorer.exe"), [folder], { detached: true, stdio: "ignore" });
        try { await once(explorer, "spawn"); }
        catch { throw new InputError("Could not open the configured folder in File Explorer.", 502); }
        explorer.unref();
        json({ opened: true });
      } else if (url.pathname === "/api/setup/image-models" && request.method === "GET") {
        const { stage, packs } = modelCatalog(url);
        if (downloads && url.searchParams.get("progress") === "1") {
          // A download can run for hours. Don't rescan models and query every node for each progress tick.
          const progress = Object.fromEntries(packs.flatMap(({ files }) => files.map(({ id }) => [id, downloads.get(id)])));
          return json({ progress });
        }
        const locate = url.searchParams.get("locate") === "1";
        if (previewSamples && locate && (stage === "models" || stage === "workspaces")) previewLocated = true;
        const progress = await setupProgress();
        const selected = stage === "workspaces" ? progress?.selections : completedModelSteps(progress)[stage]?.files;
        json({ packs: await modelSetupPage(packs, locate), simulated: simulatedDownloads, downloadAvailable, nodeInstallAvailable, nodeRestartAvailable, selected });
      } else if (url.pathname === "/api/setup/nodes" && request.method === "POST") {
        if (!nodeInstallAvailable) throw new InputError("Node installation requires a configured ComfyUI Portable session.", 409);
        const { ids } = await body(request, 4096);
        if (!Array.isArray(ids) || !ids.length || ids.length > Object.keys(NODE_PACKAGE_SOURCES).length ||
          ids.some((id) => typeof id !== "string" || !Object.hasOwn(NODE_PACKAGE_SOURCES, id))) {
          throw new InputError("Choose known Arcshift node packages.");
        }
        if (installingNodes || installingUpdate) throw new InputError("An installation is already in progress.", 409);
        installingNodes = true;
        try { json(await installMissingNodes(ids)); }
        finally { installingNodes = false; }
      } else if ((downloads || simulatedDownloads) && url.pathname === "/api/setup/image-models" && request.method === "POST") {
        const { packs: modelPacks } = modelCatalog(url);
        const { files } = await body(request, 4096);
        const packs = await setupModels(modelPacks, true);
        const allowed = new Map(packs.flatMap(({ files }) => files.map((file) => [file.id, file])));
        if (!Array.isArray(files) || !files.length || files.length > allowed.size || files.some((id) => !allowed.has(id))) {
          throw new InputError("Select valid model files.");
        }
        const missing = [...new Set(files)].map((id) => allowed.get(id)).filter((file) => !file.installed);
        if (downloads) {
          if (missing.length) await downloads.start(await setupModelsDirectory(), missing);
        } else {
          const now = performance.now();
          let offset = 0;
          for (const file of missing) {
            if (simulatedModels.has(file.id)) continue;
            const duration = Math.min(3000, 1700 + (file.bytes || 0) / 1e7);
            simulatedModels.set(file.id, { startedAt: now + offset, duration });
            offset += 140;
          }
        }
        json({ packs: await modelSetupPage(modelPacks), simulated: simulatedDownloads, downloadAvailable, nodeInstallAvailable, nodeRestartAvailable });
      } else if (tracksSetup && request.method === "POST" && url.pathname === "/api/settings") {
        const form = await body(request, 16_384);
        const fields = Object.keys(form);
        const allowed = ["theme", "loraFolders", "storage", "rememberInputs", "rememberPrompts", "rememberMedia", "saveOutputMetadata",
          "startupWorkspace", "visibleWorkspaces", "generateShortcut", "simplifyQueue", "recentSavesLimit", "desktopNotifications",
          "reduceAnimations", "freeVram", "normalizeLoraNames", "autoFillLoras"];
        if (fields.some((key) => !allowed.includes(key))) throw new InputError("Unknown general setting.");
        const changes = {};
        if (Object.hasOwn(form, "theme")) changes.theme = choice(form.theme, themes, "Theme");
        if (Object.hasOwn(form, "rememberInputs")) {
          if (Object.hasOwn(form, "rememberPrompts") || Object.hasOwn(form, "rememberMedia")) throw new InputError("Conflicting draft settings.");
          changes.rememberInputs = boolean(form.rememberInputs, "Remember prompts and inputs");
        }
        if (Object.hasOwn(form, "rememberPrompts")) changes.rememberPrompts = boolean(form.rememberPrompts, "Remember prompts");
        if (Object.hasOwn(form, "rememberMedia")) changes.rememberMedia = boolean(form.rememberMedia, "Remember media");
        if (Object.hasOwn(form, "saveOutputMetadata")) changes.saveOutputMetadata = boolean(form.saveOutputMetadata, "Save output metadata");
        if (Object.hasOwn(form, "startupWorkspace")) changes.startupWorkspace = choice(form.startupWorkspace, startupWorkspaces, "Startup workspace");
        if (Object.hasOwn(form, "visibleWorkspaces")) {
          const visible = form.visibleWorkspaces;
          if (!Array.isArray(visible) || !visible.length || visible.length > workspaceTasks.length
            || visible.some((task) => !workspaceTasks.includes(task)) || new Set(visible).size !== visible.length) {
            throw new InputError("Choose at least one valid workspace.");
          }
          changes.visibleWorkspaces = workspaceTasks.filter((task) => visible.includes(task));
        }
        if (Object.hasOwn(form, "recentSavesLimit")) changes.recentSavesLimit = choice(form.recentSavesLimit, recentSavesLimits, "Recent saves limit");
        if (Object.hasOwn(form, "desktopNotifications")) changes.desktopNotifications = boolean(form.desktopNotifications, "Desktop notifications");
        if (Object.hasOwn(form, "reduceAnimations")) changes.reduceAnimations = boolean(form.reduceAnimations, "Reduce animations");
        if (Object.hasOwn(form, "freeVram")) changes.freeVram = choice(form.freeVram, vramOptions, "Free VRAM");
        if (Object.hasOwn(form, "generateShortcut")) changes.generateShortcut = boolean(form.generateShortcut, "Generate shortcut");
        if (Object.hasOwn(form, "simplifyQueue")) changes.simplifyQueue = boolean(form.simplifyQueue, "Simplify queue");
        if (Object.hasOwn(form, "normalizeLoraNames")) changes.normalizeLoraNames = boolean(form.normalizeLoraNames, "Normalize LoRA names");
        if (Object.hasOwn(form, "autoFillLoras")) changes.autoFillLoras = boolean(form.autoFillLoras, "Auto-fill LoRA details");
        if (Object.hasOwn(form, "loraFolders")) changes.loraFolders = validateLoraFolders(form.loraFolders);
        if (Object.hasOwn(form, "storage")) changes.storage = await checkedStorage(form.storage);
        const saveSettings = () => updateSetupProgress((previous) => {
          if (!fields.length) return previous;
          const next = { ...previous, ...changes };
          if (Object.hasOwn(changes, "rememberInputs")) {
            delete next.rememberPrompts;
            delete next.rememberMedia;
          }
          if (changes.visibleWorkspaces || changes.startupWorkspace) next.startupWorkspace = generalPreferences(next).startupWorkspace;
          return next;
        });
        const draftChanges = Object.hasOwn(changes, "rememberInputs")
          ? { ...changes, rememberPrompts: changes.rememberInputs, rememberMedia: changes.rememberInputs } : changes;
        const state = draftChanges.rememberPrompts === false || draftChanges.rememberMedia === false || changes.recentSavesLimit
          ? await workspaceStore.updatePreferences(draftChanges, saveSettings) : await saveSettings();
        if (draftChanges.rememberPrompts === false) {
          for (const capture of imageCaptures.values()) capture.settings = withoutPrompts(capture.settings);
        }
        if (Object.hasOwn(changes, "storage")) resetImageLibrary();
        if (changes.freeVram && !onboardingPreview && !previewSamples) vramRelease.configure(changes.freeVram);
        if (changes.autoFillLoras === false) scanController.abort();
        json({ theme: themes.includes(state?.theme) ? state.theme : themes[0],
          ...generalPreferences(state),
          loraFolders: state?.loraFolders ?? { global: true, folders: {} },
          storage: state?.storage ?? { tabs: {}, galleryFolder: "" } });
      } else if (tracksSetup && request.method === "POST" && url.pathname === "/api/setup/finish") {
        const { files, goals, selections, stage: requestedStage = "models", loraFolders: form, storage: storageForm, theme: themeChoice } = await body(request, 16_384);
        const previous = await setupProgress();
        const pending = pendingSetupStep(previous);
        if (requestedStage === "workspaces") {
          if (pending === "hardware") throw new InputError("Complete the system check first.", 409);
          // Reopening setup is optional. Commit its edits together only when the user opens a workspace.
          const changes = pending === "complete" ? {
            ...(themeChoice !== undefined && { theme: choice(themeChoice, themes, "Theme") }),
            ...(form !== undefined && { loraFolders: validateLoraFolders(form) }),
            ...(storageForm !== undefined && { storage: await checkedStorage(storageForm) }),
          } : null;
          return json(await finishWorkspaces(previous, goals, selections, changes));
        }
        const stage = choice(requestedStage, setupStages.slice(1), "Onboarding step");
        if (setupStages.indexOf(pending) < setupStages.indexOf(stage)) {
          throw new InputError("Complete the previous setup step first.", 409);
        }
        if (requestedStage === "loras") {
          return json(await advanceSetup({ loraFolders: validateLoraFolders(form) }));
        }
        if (requestedStage === "storage") {
          const storage = await checkedStorage(storageForm);
          const result = await advanceSetup({ storage });
          resetImageLibrary();
          return json(result);
        }
        if (requestedStage === "theme") {
          const theme = choice(themeChoice, themes, "Theme");
          const result = await advanceSetup({ theme });
          resetImageLibrary();
          return json(result);
        }
        const available = new Set(setupModelPacks[stage].flatMap(({ files }) => files.map(({ id }) => id)));
        if (!Array.isArray(files) || files.length > available.size || files.some((id) => !available.has(id))) {
          throw new InputError("Choose valid model files.");
        }
        const chosen = new Set(files);
        const packs = chosen.size ? await setupModels(setupModelPacks[stage], true) : [];
        const chosenPacks = packs.filter((pack) => pack.files.some((file) => chosen.has(file.id)));
        if (chosenPacks.some((pack) => pack.files.some((file) => !file.installed && !file.location && chosen.has(file.id)))) {
          throw new InputError("Locate all selected model files before continuing.", 409);
        }
        const requiredClasses = new Set(chosenPacks.flatMap(({ id }) => workspaceNodeClasses(modelPackPanel[id], { requiredOnly: true })));
        const loaded = previewSamples ? requiredClasses : await installedNodeClasses([...requiredClasses]);
        if (chosenPacks.some(({ id }) => nodeStatus(modelPackPanel[id], loaded).some(({ required, installed }) => required && !installed))) {
          throw new InputError("Load the required ComfyUI nodes for the selected workflows before continuing.", 409);
        }
        const workspaces = { krea2: "generation", klein: "edit", "qwen-image-2.1": "qwen-edit", "h3-image": stage === "models" ? "h3-generation" : "h3-edit", "h3-video": "video" };
        const preferences = {};
        if (!previewSamples) {
          for (const pack of chosenPacks) {
            const installed = pack.files.filter((file) => file.location);
            const fields = new Set(pack.files.map(modelField).filter(Boolean));
            const entries = [...fields].map((field) => {
              const matching = installed.filter((file) => modelField(file) === field);
              const file = matching.find((item) => chosen.has(item.id)) || matching[0];
              return [field, file?.location];
            });
            if (entries.every(([, location]) => location)) {
              const settings = Object.fromEntries(entries);
              // Fresh installs can run the base models without the templates' optional LoRAs.
              if (pack.id === "klein" || pack.id === "h3-video") settings.loras = [];
              preferences[workspaces[pack.id]] = settings;
            }
          }
        }
        json(await advanceSetup({}, { [stage]: { files: [...chosen], preferences } }));
      } else if (request.method === "GET" && url.pathname === "/api/presets") {
        json(await presets.read());
      } else if (request.method === "POST" && url.pathname === "/api/presets") {
        json(await presets.update(await body(request, 16 * 1024 * 1024)));
      } else if (request.method === "GET" && url.pathname === "/api/character/profiles") {
        json(await characterProfiles.read());
      } else if (request.method === "POST" && url.pathname === "/api/character/profiles") {
        json(await characterProfiles.update(await body(request, 224 * 1024)));
      } else if (request.method === "GET" && url.pathname === "/api/character-swap/profiles") {
        json(await characterSwapProfiles.read());
      } else if (request.method === "POST" && url.pathname === "/api/character-swap/profiles") {
        json(await characterSwapProfiles.update(await body(request, 42 * 1024 * 1024)));
      } else if (request.method === "GET" && url.pathname === "/api/character-swap/image") {
        const bytes = await characterSwapProfiles.image(url.searchParams.get("profileId"), url.searchParams.get("photoId"));
        response.writeHead(200, { "Content-Type": "image/png", "Content-Length": bytes.length });
        response.end(bytes);
      } else if (request.method === "POST" && ["/api/shutdown", "/api/restart"].includes(url.pathname)) {
        const { idleOnly = false } = await body(request);
        boolean(idleOnly, "Restart with an idle queue");
        if (installingUpdate) throw new InputError("Wait for the update to finish before restarting or shutting down.", 409);
        if (installingNodes) throw new InputError("Wait for the node installation to finish before restarting or shutting down.", 409);
        if (shuttingDown) throw new InputError("Studio is shutting down.", 503);
        shuttingDown = true;
        const restarting = url.pathname === "/api/restart";
        let result, cancelRestart;
        try {
          if (idleOnly) requireIdleQueue(await comfy("/queue"), "restarting ComfyUI");
          if (restarting) {
            try { cancelRestart = await prepareServiceRestart(upstream.href, port); }
            catch (error) {
              if (error instanceof InputError) throw error;
              throw new InputError("Could not prepare the restart. Check the portable ComfyUI launcher and try again.", 502);
            }
          }
          if (idleOnly) requireIdleQueue(await comfy("/queue"), "restarting ComfyUI");
          result = await stopComfyUI(upstream.href);
        } catch (error) {
          try { cancelRestart?.(); } catch { /* The restart helper times out while Studio is still running. */ }
          shuttingDown = false;
          scheduleAutoApprovals();
          throw error;
        }
        if (!idleOnly) await workspaceStore.clearJobs().catch((error) => console.warn(error.message));
        const closeStudio = () => {
          response.off("finish", closeStudio);
          response.off("close", closeStudio);
          setTimeout(() => { server.close(); server.closeAllConnections(); }, 150);
        };
        if (response.destroyed) closeStudio();
        else {
          response.once("finish", closeStudio);
          response.once("close", closeStudio);
          json({ ok: true, ...result, ...(restarting && { instanceId: clientId }) });
        }
      } else if (request.method === "GET" && url.pathname === "/api/bootstrap") {
        const panel = url.searchParams.get("panel") || "generation";
        if (!panels.includes(panel)) throw new InputError("Invalid panel.");
        const progress = await setupProgress().catch(() => undefined);
        let currentCatalog = null;
        let connectionError = null;
        try { currentCatalog = await catalog(panel, true); } catch (error) { connectionError = error.message; }
        if (currentCatalog?.loras) {
          let choices = loraChoices(currentCatalog.loras, panel, progress?.loraFolders);
          if (panel === "character-swap") choices = choices.filter((name) => basename(name) !== basename(CHARACTER_SWAP_MODELS.lora));
          if (choices !== currentCatalog.loras) currentCatalog.loraChoices = choices;
        }
        const nodeDependencies = currentCatalog ? nodeStatus(panel, new Set(currentCatalog.nodes)) : [];
        const factory = panel === "video" ? VIDEO_DEFAULTS : imageProfiles[panel];
        const availableDefaults = panel === "video" && !nodeDependencies.some(({ id, installed }) => id === "comfyui-kjnodes" && installed)
          ? { ...factory, lowVram: false } : factory;
        const defaults = { ...withSetupModels(availableDefaults, progress, panel, url.searchParams.get("mode")) };
        if (panel === "video-edit" && currentCatalog) Object.assign(defaults, videoEditDefaults(currentCatalog));
        if (panel === "video" && !currentCatalog?.models.length && currentCatalog?.refModels.length) defaults.mode = "ref2va";
        const plan = simulatedDownloads && currentCatalog && workspaceModelPlan(panel);
        let simulatedPack;
        if (plan) {
          const [base, reference] = await setupModels(panel === "video" ? [plan.pack, VIDEO_REFERENCE_PACK] : [plan.pack]);
          simulatedPack = base;
          if (reference?.files[0].installed && currentCatalog.nodes.includes("MiniMaxH3ReferenceToVideo")) {
            const name = reference.files[0].location || reference.files[0].filename;
            if (!currentCatalog.refModels.includes(name)) currentCatalog.refModels.push(name);
            if (!base.files[0].installed && !base.files[0].location) {
              defaults.mode = "ref2va";
              defaults.refModel = name;
              simulatedPack = reference;
            }
          }
        }
        const modelStatus = workspaceModelStatus(panel, currentCatalog, simulatedPack, {
          textEncoder: url.searchParams.get("textEncoder"), vae: url.searchParams.get("vae"),
        });
        if (currentCatalog) delete currentCatalog.families;
        for (const [field, choices] of Object.entries(modelStatus.modelChoices ?? {})) {
          if (!choices.length || typeof defaults[field] !== "string") continue;
          defaults[field] = choices.find((name) => modelPathKey(name) === modelPathKey(defaults[field]))
            ?? choices.find((name) => basename(name) === basename(defaults[field])) ?? choices[0];
        }
        if (simulatedPack && panel === "character-swap" && modelStatus.modelSetup === null) {
          // Simulated installs update setup state without adding files to the mock ComfyUI catalog.
          delete currentCatalog.characterSwapError;
        }
        const missingNodes = nodeDependencies.filter(({ installed, required }) => !installed && required);
        if (missingNodes.length) {
          const modelPlan = workspaceModelPlan(panel);
          modelStatus.modelSetup ??= modelPlan
            ? { stage: modelPlan.stage, packId: modelPlan.pack.id, name: modelPlan.pack.name, fileIds: [] }
            : { name: queueTitles[panel], fileIds: [] };
          modelStatus.modelSetup.nodePacks = missingNodes;
        }
        let enhancePresets = panel === "edit" ? EDIT_PRESETS : panel === "qwen" ? QWEN_EDIT_PRESETS : [];
        if (legacyEnhancePresetsFile && ["generation", "video"].includes(panel)) {
          try { enhancePresets = JSON.parse(await readFile(legacyEnhancePresetsFile, "utf8"))[panel] ?? []; }
          catch (error) { if (error.code !== "ENOENT") throw new InputError("Could not read the local Enhance presets.", 500); }
        }
        json({ defaults, presets: enhancePresets, finishFields: FINISH_FIELDS, finishPresets: ["video", "pruna", "character-swap"].includes(panel) ? [] : FINISH_PRESETS, characterSections: CHARACTER_SECTIONS, postFields: { colors: COLOR_FIELDS, low: LOW_FIELDS, looks: LOW_PRESETS }, autoApproveImages: true, catalog: currentCatalog, connectionError, comfyUrl: upstream.origin, nodeDependencies, nodeInstallAvailable, nodeRestartAvailable, ...modelStatus });
      } else if (request.method === "GET" && url.pathname === "/api/enhance/models") {
        const { host, port } = DEFAULTS.lm;
        const { models } = await lmModels({ host: url.searchParams.get("host") ?? host, port: Number(url.searchParams.get("port") ?? port) });
        json({ models });
      } else if (request.method === "GET" && url.pathname === "/api/character/vision-models") {
        const { host, port } = CHARACTER_DEFAULTS.lm;
        const connection = { host: url.searchParams.get("host") ?? host, port: Number(url.searchParams.get("port") ?? port) };
        try {
          const { models } = await characterVisionOptions(connection);
          json({ models });
        } catch (error) {
          if (!(error instanceof InputError) || error.status !== 502) throw error;
          json({ models: [], modelError: error.message });
        }
      } else if (request.method === "GET" && url.pathname === "/api/video/vision-models") {
        const { host, port } = VIDEO_DEFAULTS.lm;
        const connection = { host: url.searchParams.get("host") ?? host, port: Number(url.searchParams.get("port") ?? port) };
        const { node, optional, ...options } = await videoEnhanceOptions({ connection, discover: true });
        json(options);
      } else if (request.method === "GET" && /^\/api\/video-edit\/masks\/[a-f0-9]{64}\/\d{1,8}$/.test(url.pathname)) {
        const path = url.pathname.replace("/api/", "/arcshift/");
        const masks = await fetch(new URL(path, upstream), { signal: AbortSignal.timeout(15_000) });
        if (!masks.ok) {
          await masks.body?.cancel();
          throw new InputError("Tracking expired. Choose Recalculate to select objects again.", 410);
        }
        response.writeHead(200, { "Content-Type": "application/octet-stream" });
        Readable.fromWeb(masks.body).on("error", () => response.destroy()).pipe(response);
      } else if (request.method === "POST" && url.pathname === "/api/video-edit/track") {
        const settings = await body(request);
        if (settings.initialMask) settings.initialMask = (await imageAsset(settings.initialMask, 1)).name;
        const source = await postInput(settings.source, "video");
        json(await submit(buildTrackPreview(settings, await catalog("video-edit"), source), { clientResponse: response }));
      } else if (request.method === "POST" && url.pathname === "/api/video/import") {
        const { source, end, frames, settings, autoApprove } = await body(request);
        const asset = await postInput(source, "video");
        const graph = buildVideoImport(settings, await catalog("video"), asset, end, frames);
        json(await submit(graph, { clientResponse: response, panel: "video", autoApprove, fallbackLabel: "Import clip" }));
      } else if (request.method === "POST" && url.pathname === "/api/video/sequence") {
        const { id } = await body(request);
        if (typeof id !== "string" || !idPattern.test(id)) throw new InputError("Choose a sequence.");
        const sources = await workspaceStore.videoSequence(id);
        json(await submit(buildSequencePrompt(sources, await catalog("video")), {
          clientResponse: response, panel: "video", fallbackLabel: `Render sequence · ${sources.length} clips`,
        }));
      } else if (request.method === "POST" && url.pathname === "/api/video/enhance-audio") {
        const settings = await body(request);
        if (typeof settings.id !== "string" || !idPattern.test(settings.id)) throw new InputError("Choose an approved H3 video.");
        const original = await workspaceStore.approvedVideo(settings.id);
        if (!original) throw new InputError("Choose an approved clip or saved sequence from Recent saves.");
        const built = buildSoundtrack(settings, await catalog("video"), original);
        json(await submit(built, { clientResponse: response, panel: "video", autoApprove: settings.autoApprove, fallbackLabel: "Enhance audio" }));
      } else if (request.method === "POST" && url.pathname === "/api/video/finish") {
        const { id, ...options } = await body(request);
        if (typeof id !== "string" || !idPattern.test(id)) throw new InputError("Select an approved clip.");
        const take = await workspaceStore.videoSource(id);
        if (!take) throw new InputError("Select an approved clip on the timeline.", 404);
        const finish = async () => submit(buildVideoFinish(take, options, await catalog("video")), {
          clientResponse: response, panel: "video", autoApprove: options.autoApprove, fallbackLabel: "Finish clip",
        });
        json(await (take.profile.refmod && options.method !== "rife" ? withRefmod(take.profile.refmod, finish) : finish()));
      } else if (request.method === "GET" && url.pathname === "/api/loras") {
        json(await loraLibrary.read());
      } else if (request.method === "POST" && url.pathname === "/api/loras") {
        json(await loraLibrary.update(await body(request, 150_000)));
      } else if (request.method === "POST" && url.pathname === "/api/loras/civitai") {
        json(await civitaiDetails(await body(request, 16384), civitaiFetch));
      } else if (request.method === "GET" && url.pathname === "/api/loras/scan") {
        json(scanController.signal.aborted ? null : loraScan ?? null);
      } else if (request.method === "GET" && url.pathname === "/api/loras/cover") {
        const bytes = await loraLibrary.cover(url.searchParams.get("id"));
        response.writeHead(200, { "Content-Type": "image/jpeg" });
        response.end(bytes);
      } else if (request.method === "POST" && url.pathname === "/api/video/character") {
        const { characterProfileId, identityPhotoIds, identityMode } = characterIdentityInput(await body(request));
        const identity = await characterSwapProfiles.resolve(characterProfileId, identityPhotoIds, identityMode);
        const images = await uploadIdentity(identity, await uploadFolder("video"));
        json({ references: images.map(({ name }) => ({ kind: "image", name })) });
      } else if (request.method === "GET" && url.pathname === "/api/video/plan") {
        json(videoPlan.read(url.searchParams.get("version")));
      } else if (request.method === "POST" && url.pathname === "/api/video/plan") {
        json(await videoPlan.command(await body(request, 4 * 1024 * 1024)));
      } else if (request.method === "POST" && url.pathname === "/api/video/continue") {
        json(await continueVideo(await body(request), response));
      } else if (request.method === "POST" && url.pathname === "/api/pruna/refmods/delete") {
        const { name } = await body(request);
        if (typeof name !== "string" || !name || name.length > 1000) throw new InputError("Select a RefMod to delete.");
        await withRefmod(name, async () => {
          const library = await comfy("/refmods/library");
          const entry = Array.isArray(library) && library.find((item) => item?.name === name && ["image", "video", "bundle"].includes(item.kind));
          if (!entry) throw new InputError("This RefMod is no longer available. Reconnect to refresh the library.", 404);
          const queue = await comfy("/queue");
          if (queue.queue_running?.length || queue.queue_pending?.length) throw new InputError("Wait for the ComfyUI queue to finish before deleting a RefMod.", 409);
          const models = refmodModelsDirectory || (await portableComfyPaths().catch(() => null))?.models
            || fileURLToPath(new URL("../../ComfyUI/models", import.meta.url));
          await deleteLibraryRefmod(entry, models, refmodUserDirectory);
        });
        json({ deleted: name });
      } else if (request.method === "POST" && url.pathname === "/api/pruna/refmods") {
        const form = await body(request);
        const draft = refmodDraft(form);
        const workspaceId = choice(form.workspaceId ?? "h3-generation", ["h3-generation", "h3-edit", "video"], "RefMod workspace");
        const { VAELoader } = await comfy("/object_info/VAELoader");
        const { vaes, families } = await modelLibrary({ VAELoader });
        const { refmodVae } = await refmodCatalog(vaes, families);
        if (!refmodVae) throw new InputError("Creating a RefMod requires ComfyUI-MiniMaxH3Mod and the MiniMax H3 video VAE.");
        const models = await comfy("/experiment/models").catch(() => null);
        const refmodFolders = Array.isArray(models) && models.find((item) => item?.name === "refmods")?.folders;
        if (!sameRefmodPath(refmodFolders?.[0], refmodUserDirectory)) {
          throw new InputError("Stop the running ComfyUI, then open Start Arcshift.bat to save RefMods in User/refmods.", 409);
        }
        await checkUserRefmodDirectory(refmodUserDirectory);
        const assets = [];
        for (const name of draft.images) {
          const image = await postInput(name, "image");
          if (Math.max(image.width, image.height) > 1024) throw new InputError("RefMod photos must be prepared at 1024 pixels per side or smaller.");
          assets.push(image);
        }
        json(await submit(buildRefmodPrompt(draft, assets, refmodVae), {
          clientResponse: response, panel: workspaceId === "video" ? "video" : "pruna",
          settings: { mode: workspaceId === "h3-edit" ? "edit" : "t2i" },
          queueLabel: `RefMod · ${draft.name}`, fallbackLabel: "RefMod", refmodCreation: true,
        }));
      } else if (request.method === "POST" && url.pathname === "/api/generate") {
        const settings = await body(request);
        if (settings.panel && !panels.includes(settings.panel)) throw new InputError("Invalid panel.");
        const inputPolicy = settings.panel === "video" ? undefined : await workspaceStore.savedImageInputPolicy().catch(() => undefined);
        const submitOptions = { autoApprove: settings.autoApprove === true, clientResponse: response, settings, inputPolicy };
        const edit = settings.panel === "edit";
        if (settings.panel === "video-edit") {
          const ids = editAssignments(settings);
          if (settings.initialMask) settings.initialMask = (await imageAsset(settings.initialMask, 1)).name;
          const [source, models, folder] = await Promise.all([
            postInput(settings.source, "video"), catalog("video-edit"), uploadFolder("video-edit"),
          ]);
          const pictures = await Promise.all(ids.map(async id => {
            if (id === "@portrait") return imageAsset(settings.picture, 1);
            const profile = await characterSwapProfiles.find(id);
            const bytes = await characterSwapProfiles.image(id, profile.images[0].id);
            return uploadInputPng(bytes, pngAsset(bytes, 1), 1, folder);
          }));
          if (!ids.length && settings.picture && settings.mode !== "remove") pictures.push(await imageAsset(settings.picture, 1));
          const built = buildVideoEdit(settings, models, source, pictures);
          const queued = await submit(built, { ...submitOptions, panel: "video-edit" });
          if (queued) json(queued);
          return;
        }
        if (settings.panel === "character-swap") {
          const input = characterSwapInput(settings);
          const identity = await characterSwapProfiles.resolve(input.characterProfileId, input.identityPhotoIds, input.identityMode);
          const [source, references, models] = await Promise.all([
            imageAsset(input.source, 1),
            Promise.all(input.references.map((name) => imageAsset(name, 1))),
            catalog("character-swap"),
          ]);
          if (models.characterSwapError) throw new InputError(models.characterSwapError);
          if (input.upsamplePrompt && models.characterSwapUpsamplerError) throw new InputError(models.characterSwapUpsamplerError);
          const identities = await uploadIdentity(identity);
          const built = buildCharacterSwapPrompt(input, models, source, identities, references);
          const queued = await submit(built, { ...submitOptions, panel: "character-swap" });
          if (queued) json(queued);
          return;
        }
        if (settings.panel === "character") {
          if (!settings.characterProfileId) throw new InputError("Select a saved character profile first.");
          const character = await characterProfiles.find(settings.characterProfileId);
          const name = characterSource(settings);
          const vision = settings.describeImage === true ? await characterVisionOptions(settings.lm) : null;
          const currentCatalog = await catalog("character");
          if (vision) {
            currentCatalog.nodes.push(VIDEO_ENHANCE_NODE);
            const hasPrefix = character.triggerWord || character.traits?.length || (typeof settings.prompt === "string" && settings.prompt.trim());
            if (hasPrefix && (await comfy("/object_info/StringConcatenate")).StringConcatenate) currentCatalog.nodes.push("StringConcatenate");
          }
          const source = await imageAsset(name, 1);
          json(await submit(buildCharacterPrompt(settings, currentCatalog, source, character, vision), { ...submitOptions, panel: "character" }));
          return;
        }
        if (settings.panel === "video") {
          json(await queueVideo(settings, response, submitOptions.autoApprove));
          return;
        }
        if (settings.panel === "pruna") {
          const generate = async () => {
            const currentCatalog = await catalog(settings.panel);
            const images = [];
            for (const name of prunaImages(settings)) images.push(await postInput(name, "image"));
            return submit(buildPrunaPrompt(settings, currentCatalog, images), { ...submitOptions, panel: "pruna" });
          };
          json(await (refmodIsEnabled(settings) && typeof settings.refmod === "string" && settings.refmod && settings.refmodStrength > 0
            ? withRefmod(settings.refmod, generate) : generate()));
          return;
        }
        const currentCatalog = await catalog(settings.panel || "generation");
        if (settings.panel === "qwen") {
          const names = settings.references ?? [];
          if (!Array.isArray(names) || names.length > MAX_QWEN_EDIT_REFERENCES) {
            throw new InputError(`Attach up to ${MAX_QWEN_EDIT_REFERENCES} reference images.`);
          }
          const source = await postInput(settings.source, "image");
          const references = [];
          for (const name of names) references.push(await postInput(name, "image"));
          const mask = settings.maskEnabled === true ? await postInput(settings.mask, "image") : null;
          json(await submit(buildQwenImageEditPrompt(settings, currentCatalog, { source, references, mask }), { ...submitOptions, panel: "qwen" }));
          return;
        }
        if (settings.panel === "post") {
          const source = await postInput(settings.source, settings.post?.mediaType);
          const watermark = settings.post?.effects?.watermark || settings.post?.operation === "watermark"
            ? await postInput(settings.watermark, "image") : null;
          json(await submit(buildPostPrompt(settings, currentCatalog, source, watermark), { ...submitOptions, panel: "post" }));
          return;
        }
        if (settings.panel === "i2i") {
          let asset = null;
          if (settings.gridEnabled === true) await (await activeImageLibrary()).image(settings.source);
          else asset = await imageAsset(settings.source);
          json(await submit(buildI2iPrompt(settings, currentCatalog, asset), { ...submitOptions, panel: "i2i" }));
          return;
        }
        const images = edit ? { source: await imageAsset(settings.source), reference: settings.reference ? await imageAsset(settings.reference) : null, mask: settings.maskEnabled === true ? await imageAsset(settings.mask) : null } : null;
        json(await submit(edit ? buildEditPrompt(settings, currentCatalog, images) : buildPrompt(settings, currentCatalog), { ...submitOptions, panel: edit ? "edit" : "generation" }));
      } else if (request.method === "GET" && url.pathname === "/api/pasted-images") {
        const library = await activeImageLibrary();
        const catalog = await library.catalog(url.searchParams.get("refresh") === "1");
        const selected = url.searchParams.get("selected");
        let selection;
        if (selected && !catalog.images.includes(selected)) {
          try { await library.image(selected); selection = selected; }
          catch (error) { if (!(error instanceof InputError)) throw error; }
        }
        json({ ...catalog, selection });
      } else if (request.method === "GET" && url.pathname === "/api/pasted-image") {
        const library = await activeImageLibrary();
        const { path } = await library.image(url.searchParams.get("filename") || "");
        const bytes = await readLimited(createReadStream(path), MAX_INPUT_BYTES);
        response.writeHead(200, {
          "Content-Type": "application/octet-stream", "Content-Length": bytes.length,
          "Content-Disposition": "attachment", "Cache-Control": "no-store",
        });
        response.end(bytes);
      } else if (request.method === "GET" && url.pathname === "/api/pasted-thumbnail") {
        const library = await activeImageLibrary();
        const source = await library.image(url.searchParams.get("filename") || "");
        const etag = `"library-webp-1-${source.version}"`;
        const versioned = url.searchParams.get("v") === source.version;
        const headers = { ETag: etag, "Cache-Control": versioned ? "private, max-age=604800, immutable" : "private, no-cache" };
        if (request.headers["if-none-match"]?.split(/\s*,\s*/).includes(etag)) {
          response.writeHead(304, headers); response.end();
        } else {
          const bytes = await library.thumbnail(source);
          response.writeHead(200, { ...headers, "Content-Type": "image/webp", "Content-Length": bytes.length });
          response.end(bytes);
        }
      } else if (request.method === "POST" && url.pathname === "/api/pasted-images") {
        const folder = url.searchParams.get("folder") || "";
        if (request.headers["content-type"] !== "image/png") throw new InputError("Upload a PNG image.", 415);
        const bytes = await readLimited(request, MAX_IMAGE_BYTES);
        json({ filename: await (await activeImageLibrary()).save(folder, bytes) });
      } else if (request.method === "POST" && url.pathname === "/api/pasted-images/open-folder") {
        const { folder } = await body(request);
        await (await activeImageLibrary()).open(folder);
        json({ opened: true });
      } else if (request.method === "POST" && url.pathname === "/api/post-upload") {
        const kind = url.searchParams.get("kind");
        const panel = url.searchParams.get("panel");
        const video = panel === "video";
        const reference = video && url.searchParams.get("purpose") === "reference";
        if (!["image", "video"].includes(kind) && !(reference && kind === "audio")) throw new InputError("Select an image or video input.");
        if (video && !reference && kind !== "image") throw new InputError("Upload a first-frame image.");
        if (kind === "image" && request.headers["content-type"] !== "image/png") throw new InputError("Upload a PNG image.", 415);
        const enhance = video && url.searchParams.get("purpose") === "enhance";
        const folder = enhance ? "" : await uploadFolder(panel);
        const type = video && !folder && !reference ? "temp" : "input";
        const limit = kind === "video" ? MAX_POST_BYTES : MAX_IMAGE_BYTES;
        if (Number(request.headers["content-length"]) > limit) throw new InputError("Source file is too large.", 413);
        const bytes = await readLimited(request, limit), asset = postAsset(bytes, kind, request.headers["content-type"]);
        const form = new FormData();
        form.set("image", new Blob([bytes], { type: request.headers["content-type"] || "application/octet-stream" }), asset.name);
        form.set("type", type); form.set("overwrite", "false");
        if (folder) form.set("subfolder", folder);
        const saved = await fetch(new URL("/upload/image", upstream), { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
        if (!saved.ok) throw new InputError(`ComfyUI could not upload this source (HTTP ${saved.status}). Check its ${type === "temp" ? "temporary" : "input"} folder and configured upload size limit.`, 502);
        const result = await saved.json();
        if (result.name !== asset.name || (result.subfolder || "").replaceAll("\\", "/") !== folder || result.type !== type) throw new InputError("ComfyUI returned an unexpected source reference.", 502);
        json(await postInput(assetReferenceName(folder, asset.name), kind, type));
      } else if (request.method === "POST" && url.pathname === "/api/upload") {
        if (request.headers["content-type"] !== "image/png") throw new InputError("Upload a PNG image.", 415);
        const bytes = await readLimited(request, MAX_IMAGE_BYTES);
        const panel = url.searchParams.get("panel");
        const alignment = ["character", "character-swap", "video-edit"].includes(panel) ? 1 : 16;
        json(await uploadInputPng(bytes, pngAsset(bytes, alignment), alignment, await uploadFolder(panel)));
      } else if (request.method === "GET" && url.pathname === "/api/input") {
        const asset = await imageAsset(url.searchParams.get("filename"));
        const reference = inputAssetReference(asset.name);
        const responseImage = await fetch(new URL(`/view?${new URLSearchParams({ ...reference, type: "input" })}`, upstream), { signal: AbortSignal.timeout(30_000) });
        if (!responseImage.ok) throw new InputError("Could not load the input image.", 502);
        response.writeHead(200, { "Content-Type": "image/png" });
        Readable.fromWeb(responseImage.body).on("error", () => response.destroy()).pipe(response);
      } else if (request.method === "POST" && url.pathname === "/api/mask") {
        const settings = await body(request);
        const panel = choice(settings.panel ?? "edit", ["edit", "qwen"], "Mask workspace");
        json(await submit(buildMaskPrompt(settings, await catalog(panel), await imageAsset(settings.source))));
      } else if (request.method === "GET" && url.pathname.startsWith("/api/jobs/")) {
        const id = url.pathname.slice("/api/jobs/".length);
        const state = await status(id);
        json(state.status === "approval" && videoPlan.automatic(id) ? { status: "running", node: "69" } : state);
      } else if (request.method === "POST" && url.pathname === "/api/decision") {
        const { id: root, requestId, decision } = await body(request);
        const id = editRetries.get(root)?.id ?? root;
        if (!idPattern.test(id ?? "") || !["accept", "deny"].includes(decision)) throw new InputError("Invalid decision.");
        for (const path of [approvalPath, previousApprovalPath, legacyApprovalPath]) {
          const approvals = await pendingApprovals(path);
          if (!approvals.some((item) => item.request_id === requestId && item.prompt_id === id && String(item.node_id) === "47")) continue;
          autoApprovals.delete(id);
          return json(await comfy(path + "/decision", { request_id: requestId, decision }));
        }
        throw new InputError("This result is no longer awaiting approval.", 409);
      } else if (request.method === "POST" && url.pathname === "/api/cancel") {
        const { id: root } = await body(request);
        if (!idPattern.test(root ?? "")) throw new InputError("Invalid ID.");
        const retry = editRetries.get(root);
        if (retry) {
          retry.canceled = true;
          await retry.pending;
        }
        const id = retry?.id ?? root;
        activeEdits.delete(id);
        autoApprovals.delete(id);
        // Remove pending work first, then stop it if it became active in the meantime.
        await comfy("/queue", { delete: [id] });
        await comfy("/interrupt", { prompt_id: id });
        json({ ok: true });
      } else if (request.method === "GET" && url.pathname === "/api/saved-images") {
        json(await workspaceStore.savedImages());
      } else if (request.method === "POST" && url.pathname === "/api/saved-images/clear") {
        const { ids } = await body(request);
        await workspaceStore.clearSavedImages(ids);
        json({ ok: true });
      } else if (request.method === "GET" && url.pathname === "/api/saved-image-thumbnail") {
        const id = url.searchParams.get("id") ?? "";
        if (!idPattern.test(id)) throw new InputError("Invalid saved image ID.");
        const entry = (await workspaceStore.savedImages()).find((image) => image.id === id);
        if (!entry || entry.image.media_type === "video") throw new InputError("This saved image is no longer in the recent list.", 404);
        const bytes = await (await activeImageLibrary()).outputThumbnail(entry.image);
        response.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "private, max-age=300" });
        response.end(bytes);
      } else if (request.method === "GET" && url.pathname === "/api/image") {
        const filename = url.searchParams.get("filename") || "";
        const subfolder = url.searchParams.get("subfolder") || "";
        const type = url.searchParams.get("type") || "temp";
        const validType = type === "input"
          ? inputAssetReference(assetReferenceName(subfolder, filename)) && await allowedInputFolder(subfolder)
          : ["temp", "output"].includes(type);
        if (!filename || /[\\/:\0]/.test(filename) || filename === ".." || !validType
          || /[:\0]/.test(subfolder) || /^[\\/]/.test(subfolder) || subfolder.split(/[\\/]/).some((part) => part === "..")) {
          throw new InputError("Invalid image reference.");
        }
        const path = `/view?${new URLSearchParams({ filename, subfolder, type })}`;
        const range = request.headers.range;
        if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw new InputError("Invalid media range.", 416);
        const canceled = new AbortController();
        response.once("close", () => canceled.abort());
        const image = await fetch(new URL(path, upstream), { headers: range ? { Range: range } : {}, signal: AbortSignal.any([canceled.signal, AbortSignal.timeout(60_000)]) });
        if (!image.ok) {
          await image.body?.cancel();
          throw new InputError("Could not load the media from ComfyUI.", image.status === 416 ? 416 : 502);
        }
        const headers = { "Content-Type": image.headers.get("content-type") || "image/png" };
        for (const name of ["Content-Length", "Content-Range", "Accept-Ranges"]) if (image.headers.has(name)) headers[name] = image.headers.get(name);
        response.writeHead(image.status, headers);
        Readable.fromWeb(image.body).on("error", () => response.destroy()).pipe(response);
      } else {
        json({ error: "Route not found." }, 404);
      }
    } catch (error) {
      if (response.destroyed) return;
      if (!response.headersSent) json({ error: error instanceof InputError ? error.message : "Could not complete the operation." }, error.status || 500);
      else response.destroy();
    }
  });
  if (setupProgressFile && !onboardingPreview && !previewSamples) server.once("listening", async () => {
    try {
      const progress = await setupProgress();
      const { signal } = scanController;
      if (!signal.aborted) vramRelease.configure(generalPreferences(progress).freeVram);
      if (progress?.autoFillLoras !== true || signal.aborted) return;
      loraScan = { running: true, checked: 0, total: 0, updated: 0, errors: 0 };
      await scanLoras({ paths: await configuredStoragePaths(), directory: workspaceDirectory,
        library: loraLibrary, request: civitaiFetch, signal, status: loraScan });
    } catch {
      if (loraScan) loraScan.failed = true;
    } finally {
      if (loraScan) loraScan.running = false;
    }
  });
  server.on("close", () => {
    scanController.abort();
    vramRelease.configure("off");
    videoPlan.close();
    void downloads?.close();
    resetImageLibrary();
    clearTimeout(autoApprovalTimer);
    autoApprovals.clear();
    socket?.close();
  });
  return server;
}

async function sampleOnboardingComfy() {
  const sample = "C:\\AI\\ComfyUI_windows_portable";
  let installation = null, readyAt = Infinity;
  const offline = createServer((request, response) => {
    const ready = Date.now() >= readyAt;
    response.writeHead(ready ? 200 : 503, { "Content-Type": "application/json" });
    if (ready && request.url.startsWith("/object_info/")) {
      const node = decodeURIComponent(request.url.slice("/object_info/".length));
      response.end(JSON.stringify({ [node]: { input: { required: {} } } }));
      return;
    }
    response.end(JSON.stringify(ready ? { system: { comfyui_version: "onboarding-preview", cpu_name: "AMD Ryzen 7 7800X3D", ram_total: 64 * 1024 ** 3 },
      devices: [{ type: "cuda", name: "NVIDIA GeForce RTX 4090", vram_total: 24 * 1024 ** 3 }] }
      : { error: "ComfyUI is offline in the onboarding preview." }));
  });
  await once(offline.listen(0, "127.0.0.1"), "listening");
  return {
    comfyUrl: `http://127.0.0.1:${offline.address().port}`,
    close: () => { offline.close(); offline.closeAllConnections(); },
    setup: {
      installation: async () => installation,
      findInstallations: async () => {
        await delay(700);
        return [sample];
      },
      configure: async (folder) => {
        if (!/^[a-y]:[\\/].+/i.test(folder)) throw new InputError("Enter the full path to a ComfyUI Portable folder.");
        installation = folder;
        readyAt = Date.now() + 900;
        return installation;
      },
    },
  };
}

export async function startOnboardingPreview({ modelsDirectory, storagePaths, setup, comfyUrl, resolveStoragePaths, downloadModels = false } = {}) {
  const sample = setup ? null : await sampleOnboardingComfy();
  const directory = join(tmpdir(), `arcshift-onboarding-${randomUUID()}`);
  const app = createApp({
    onboardingPreview: true,
    previewSamples: Boolean(sample),
    previewModelsDirectory: modelsDirectory,
    previewStoragePaths: storagePaths,
    comfyUrl: sample?.comfyUrl ?? comfyUrl,
    setup: sample?.setup ?? setup,
    resolveStoragePaths,
    downloadModels,
    presetsFile: join(directory, "presets.json"),
    characterProfilesFile: join(directory, "characters.json"),
    characterSwapDirectory: join(directory, "character-swap"),
    refmodModelsDirectory: join(directory, "models"),
    refmodUserDirectory: join(directory, "refmods"),
    imageLibraryDirectory: join(directory, "pasted"),
  });
  if (sample) app.once("close", sample.close);
  try { await once(app.listen(0, "127.0.0.1"), "listening"); }
  catch (error) { sample?.close(); throw error; }
  return app;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 3001);
  let launchError = "";
  const setup = process.platform === "win32" ? {
    installation: configuredComfyInstallation,
    findInstallations: findComfyInstallations,
    launchError: () => launchError,
    configure: (directory, comfyUrl) => {
      launchError = "";
      return configureComfyInstallation(directory, comfyUrl, (error) => { launchError = error; });
    },
  } : undefined;
  const setupProgressFile = setup && fileURLToPath(new URL("./User/onboarding.json", import.meta.url));
  const legacyEnhancePresetsFile = new URL("./User/legacy-enhance-presets.json", import.meta.url);
  const workspaceDirectory = fileURLToPath(new URL("./User/", import.meta.url));
  const server = createApp({ setup, setupProgressFile, legacyEnhancePresetsFile, workspaceDirectory, releaseFetch: fetch });
  server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. If Studio is already running, open http://127.0.0.1:${port}.` : error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}`;
    console.log(`${APP_NAME}: ${url}`);
    if (process.argv.includes("--open") && process.platform === "win32") {
      const opener = spawn("cmd.exe", ["/d", "/c", "start", "", url], { windowsHide: true, stdio: "ignore" });
      opener.on("error", () => console.log(`Open ${url} in your browser.`));
    }
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { server.close(); server.closeAllConnections(); });
}
