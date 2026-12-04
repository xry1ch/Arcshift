import { findCharacterSwapModel } from "./character-swap.mjs";
import { CHARACTER_SWAP_PACK, EDIT_PACKS, GENERATION_PACKS, VIDEO_PACKS } from "./onboarding-model-sources.mjs";

const krea = { stage: "models", pack: GENERATION_PACKS.find(({ id }) => id === "krea2") };
const h3Image = { stage: "models", pack: GENERATION_PACKS.find(({ id }) => id === "h3-image") };
const plans = new Map([
  ["generation", krea], ["i2i", krea], ["character", krea],
  ["edit", { stage: "edit", pack: EDIT_PACKS.find(({ id }) => id === "klein") }],
  ["pruna", h3Image],
  ["character-swap", { stage: "character-swap", pack: CHARACTER_SWAP_PACK, swap: true }],
  ["video", { stage: "video", pack: VIDEO_PACKS[0] }],
]);

const catalogFields = { model: "models", textEncoder: "textEncoders", vae: "vaes", audioVae: "audioVaes", lora: "loras" };
const fileSettings = { diffusion_models: "model", text_encoders: "textEncoder", vae: "vae", loras: "lora" };
const compatibleNames = {
  krea2: { textEncoder: /^qwen3vl4b/, vae: /^wan21vae/ },
  klein: { textEncoder: /^qwen38b/, vae: /^flux2vae/ },
};

const normalized = (name) => name.replaceAll("\\", "/").toLowerCase();
const basename = (name) => normalized(name).split("/").at(-1);
const normalizedStem = (name) => basename(name).replace(/[^a-z0-9]/g, "");

export function workspaceModelPlan(panel) {
  return plans.get(panel);
}

function choicesFor(field, files, catalog, { pack, swap }, hints) {
  const names = catalog[catalogFields[field]] || [];
  if (swap) {
    const installed = findCharacterSwapModel(files[0].filename, names);
    return installed ? [installed] : [];
  }
  const references = files.flatMap((file) => [file.filename, ...(file.aliases || [])]);
  const preferred = new Set(references.map(basename));
  const match = compatibleNames[pack.id]?.[field];
  const selected = typeof hints[field] === "string" ? normalized(hints[field]) : null;
  const accepted = match ? names.filter((name) => preferred.has(basename(name)) || match.test(normalizedStem(name)) || normalized(name) === selected) : names;
  return [...accepted.filter((name) => preferred.has(basename(name))), ...accepted.filter((name) => !preferred.has(basename(name)))];
}

export function workspaceModelStatus(panel, catalog, simulatedPack, hints = {}) {
  const plan = workspaceModelPlan(panel);
  if (!plan || !catalog) return {};
  const { stage, pack, swap } = plan;
  if (!simulatedPack && !["UNETLoader", "CLIPLoader", "VAELoader", ...(swap ? ["LoraLoaderModelOnly"] : [])]
    .every((node) => catalog.nodes?.includes(node))) return {};

  const requirements = new Map();
  for (const file of pack.files) {
    const field = file.setting || fileSettings[file.folder];
    if (!requirements.has(field)) requirements.set(field, []);
    requirements.get(field).push(file);
  }
  const installed = new Set(simulatedPack?.files.filter((file) => file.installed).map((file) => file.id));
  const modelChoices = {};
  const fileIds = [];
  for (const [field, files] of requirements) {
    if (simulatedPack) {
      if (!files.some((file) => installed.has(file.id))) fileIds.push(...files.map((file) => file.id));
    } else {
      const choices = choicesFor(field, files, catalog, plan, hints);
      if (!swap) modelChoices[field] = choices;
      if (!choices.length) fileIds.push(...files.map((file) => file.id));
    }
  }

  const modelSetup = fileIds.length ? { stage, packId: pack.id, name: pack.name, fileIds } : null;
  return { modelSetup, ...(!simulatedPack && !swap && { modelChoices }) };
}
