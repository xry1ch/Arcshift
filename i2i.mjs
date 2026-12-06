import { readFileSync } from "node:fs";
import { DEFAULTS, FINISH_FIELDS, buildPrompt, InputError, boolean, text, number, choice } from "./workflow.mjs";
import { validateImageAsset } from "./klein.mjs";
import { libraryImageName } from "./image-library.mjs";

const source = JSON.parse(readFileSync(new URL("./workflows/KREA 2 I2I.json", import.meta.url), "utf8"));
const values = (id) => source.nodes.find((node) => node.id === id).widgets_values_named;
const sampler = values(2), models = values(19), character = values(51), finish = values(68);

export const CHARACTER_SECTIONS = [
  { ignore: "ignore_character_appearance", override: "appearance_override", label: "Appearance" },
  { ignore: "ignore_character_clothing", override: "clothing_override", label: "Clothing" },
  { ignore: "ignore_character_pose", override: "pose_override", label: "Pose and expression" },
  { ignore: "ignore_background", override: "background_override", label: "Background" },
];
export const I2I_DEFAULTS = {
  ...structuredClone(DEFAULTS), prompt: "", lmEnabled: false,
  ...Object.fromEntries(["steps", "cfg", "denoise", "seed"].map((key) => [key, sampler[key]])),
  sampler: sampler.sampler_name, scheduler: sampler.scheduler, randomSeed: sampler.control_after_generate === "randomize",
  model: `KREA 2/${models.unet_name}`, textEncoder: models.clip_name, vae: models.vae_name,
  width: models.width, height: models.height,
  finishEnabled: false,
  finish: { ...Object.fromEntries(FINISH_FIELDS.map(({ key }) => [key, finish[key]])), seed: finish.seed, randomSeed: finish.control_after_generate === "randomize" },
  gridEnabled: false, gridImage: "", characterEnabled: false,
  character: Object.fromEntries([
    "model", "character_trigger", "character_info", "nsfw_level", "identity_mode", "output_style", "prompt_detail",
    "additional_instructions", "server_url", "api_token", "temperature", "max_output_tokens", "timeout_seconds", "manual_model", "unload_model_after_use",
    ...CHARACTER_SECTIONS.flatMap(({ ignore, override }) => [ignore, override]),
  ].map((key) => [key, character[key]])),
};

export function buildI2iPrompt(settings, catalog, asset) {
  if (!settings || typeof settings !== "object") throw new InputError("Image 2 Image settings are missing.");
  const useGrid = boolean(settings.gridEnabled, "Image Library");
  const useCharacter = boolean(settings.characterEnabled, "Character Prompt");
  const instruction = text(settings.prompt, "Prompt");
  const input = useGrid ? libraryImageName(settings.source) : validateImageAsset(asset, "Source image").name;
  if (settings.width * settings.height > 16_000_000) throw new InputError("Choose an output size up to 16 MP.");
  const built = buildPrompt({ ...settings, prompt: useCharacter ? instruction || "Describe the source image." : instruction, lmEnabled: false }, catalog);
  const graph = built.prompt;
  delete graph["19:10"];
  graph.source = { class_type: "LoadImage", inputs: { image: input } };
  graph.resize = { class_type: "ImageScale", inputs: { image: ["source", 0], upscale_method: "area", width: settings.width, height: settings.height, crop: "center" } };
  graph.encode = { class_type: "VAEEncode", inputs: { pixels: ["resize", 0], vae: ["19:4", 0] } };
  graph["2"].inputs.latent_image = ["encode", 0];
  if (useCharacter) {
    const config = settings.character;
    if (!config || typeof config !== "object") throw new InputError("Character Prompt settings are missing.");
    let url;
    try { url = new URL(config.server_url); } catch { throw new InputError("Enter a local LM Studio server URL."); }
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new InputError("Enter a local LM Studio server URL.");
    const inputs = { image: ["source", 0], reference_image: "", reuse_last_prompt: false, server_url: url.origin };
    for (const key of ["model", "manual_model", "api_token", "character_trigger", "character_info", "additional_instructions"]) inputs[key] = text(config[key], key);
    if (!inputs.model.trim() && !inputs.manual_model.trim()) throw new InputError("Select a vision model for Character Prompt.");
    inputs.additional_instructions = [inputs.additional_instructions.trim(), instruction.trim()].filter(Boolean).join("\n\n");
    for (const { ignore, override } of CHARACTER_SECTIONS) { inputs[ignore] = boolean(config[ignore], ignore); inputs[override] = text(config[override], override); }
    inputs.identity_mode = choice(config.identity_mode, ["prepend_exact", "model_integrates"], "Identity handling");
    inputs.output_style = choice(config.output_style, ["natural_language", "hybrid", "booru_tags"], "Prompt format");
    inputs.prompt_detail = choice(config.prompt_detail, ["balanced", "precise_reconstruction"], "Prompt detail");
    inputs.nsfw_level = number(config.nsfw_level, "NSFW intensity", 0, 100, true);
    inputs.temperature = number(config.temperature, "Creativity", 0, 1);
    inputs.max_output_tokens = number(config.max_output_tokens, "Maximum prompt tokens", 64, 2048, true);
    inputs.timeout_seconds = number(config.timeout_seconds, "Timeout", 10, 1800, true);
    inputs.unload_model_after_use = boolean(config.unload_model_after_use, "Unload vision model");
    graph["51"] = { class_type: "ArcshiftCharacterPrompt", inputs };
    graph["6"].inputs.text = ["51", 0];
  }
  const missing = [...new Set(Object.values(graph).map((node) => node.class_type))].filter((type) => !catalog.nodes.includes(type));
  if (missing.length) throw new InputError(`Missing ComfyUI nodes: ${missing.join(", ")}.`);
  return built;
}
