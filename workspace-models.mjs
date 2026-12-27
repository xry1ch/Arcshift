import { findCharacterSwapModel } from "./character-swap.mjs";
import {
  CHARACTER_SWAP_PACK, EDIT_PACKS, GENERATION_PACKS, VIDEO_EDIT_PACK, VIDEO_PACKS, VIDEO_REFERENCE_PACK,
  isExactModelFile, matchesModelFile, modelField, modelPathKey,
} from "./onboarding-model-sources.mjs";

const krea = { stage: "models", pack: GENERATION_PACKS.find(({ id }) => id === "krea2") };
const h3Image = { stage: "models", pack: GENERATION_PACKS.find(({ id }) => id === "h3-image") };
const qwen = { stage: "edit", pack: EDIT_PACKS.find(({ id }) => id === "qwen-image-2.1") };
const plans = new Map([
  ["generation", krea], ["i2i", krea], ["character", krea],
  ["edit", { stage: "edit", pack: EDIT_PACKS.find(({ id }) => id === "klein") }],
  ["qwen", qwen],
  ["pruna", h3Image],
  ["character-swap", { stage: "character-swap", pack: CHARACTER_SWAP_PACK, swap: true }],
  ["video", { stage: "video", pack: VIDEO_PACKS[0] }],
  ["video-edit", { stage: "video-edit", pack: VIDEO_EDIT_PACK }],
]);

const catalogFields = { model: "models", textEncoder: "textEncoders", vae: "vaes", audioVae: "audioVaes", lora: "loras" };
const basename = (name) => modelPathKey(name).split("/").at(-1);

export function workspaceModelPlan(panel) {
  return plans.get(panel);
}

// Keep alternatives together and show shared packs once, even across several goals.
export const setupGoals = {
  generation: [["generation", krea.pack], ["i2i", krea.pack], ["h3-generation", h3Image.pack]],
  edit: [["qwen-edit", qwen.pack], ["edit", plans.get("edit").pack], ["h3-edit", h3Image.pack]],
  character: [["character", krea.pack], ["character-swap", CHARACTER_SWAP_PACK]],
  video: [["video", VIDEO_PACKS[0]], ["video", VIDEO_REFERENCE_PACK]],
  "video-edit": [["video-edit", VIDEO_EDIT_PACK]],
  post: [["post", { id: "post", name: "Post Processing", files: [] }]],
};

export function setupGoalPacks(goals) {
  const packs = new Map();
  for (const goal of goals) {
    for (const [workspace, pack] of setupGoals[goal]) {
      if (!packs.has(pack.id)) packs.set(pack.id, { ...pack, goals: [], workspaces: [] });
      if (!packs.get(pack.id).goals.includes(goal)) packs.get(pack.id).goals.push(goal);
      packs.get(pack.id).workspaces.push(workspace);
    }
  }
  return [...packs.values()];
}

export function workspaceModelChoices(panel, field, names, families) {
  const plan = workspaceModelPlan(panel);
  return choicesFor(field, plan.pack.files.filter((file) => modelField(file) === field), names, plan, families);
}

function choicesFor(field, files, names, { pack, swap }, families, hint) {
  if (swap) {
    const installed = findCharacterSwapModel(files[0].filename, names);
    return installed ? [installed] : [];
  }
  const configured = ["krea2", "klein"].includes(pack.id) && ["textEncoder", "vae"].includes(field) && typeof hint === "string"
    ? modelPathKey(hint) : null;
  const accepted = names.filter((name) => modelPathKey(name) === configured || files.some((file) => matchesModelFile(pack.id, file, name, families)));
  const preferred = new Set(files.map((file) => basename(file.filename)));
  const aliases = new Set(files.flatMap((file) => (file.aliases || []).map(basename)));
  const rank = (name) => files.some((file) => isExactModelFile(file, name)) ? 0
    : preferred.has(basename(name)) ? 1 : aliases.has(basename(name)) ? 2 : 3;
  return accepted.sort((a, b) => rank(a) - rank(b));
}

export function workspaceModelStatus(panel, catalog, simulatedPack, hints = {}) {
  const plan = workspaceModelPlan(panel);
  if (!plan || !catalog) return {};
  const { stage, pack, swap } = plan;
  if (!simulatedPack && !["UNETLoader", "CLIPLoader", "VAELoader", ...(swap ? ["LoraLoaderModelOnly"] : [])]
    .every((node) => catalog.nodes?.includes(node))) return {};

  const requirements = new Map();
  for (const file of pack.files) {
    const field = modelField(file);
    if (!requirements.has(field)) requirements.set(field, []);
    requirements.get(field).push(file);
  }
  const installed = new Set(simulatedPack?.files.filter((file) => file.installed || file.location).map(modelField));
  const modelChoices = {};
  const fileIds = [];
  for (const [field, files] of requirements) {
    if (simulatedPack) {
      if (!installed.has(field)) fileIds.push(...files.map((file) => file.id));
    } else {
      const choices = panel === "video-edit" ? catalog.choices[field]
        : choicesFor(field, files, catalog[catalogFields[field]] || [], plan, catalog.families, hints[field]);
      if (!swap) modelChoices[field] = choices;
      const referenceOnly = panel === "video" && field === "model" && catalog.refModels?.length && catalog.nodes.includes("MiniMaxH3ReferenceToVideo");
      if (!choices.length && !referenceOnly) fileIds.push(...files.map((file) => file.id));
    }
  }

  const modelSetup = fileIds.length ? { stage, packId: pack.id, name: pack.name, fileIds } : null;
  return { modelSetup, ...(!simulatedPack && !swap && { modelChoices }) };
}
