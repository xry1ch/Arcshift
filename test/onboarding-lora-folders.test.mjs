import assert from "node:assert/strict";
import { test } from "node:test";
import { loraChoices, loraFolders, validateLoraFolders } from "../onboarding-lora-folders.mjs";
import { InputError } from "../workflow.mjs";

const loras = [
  "Root-LoRA.safetensors",
  "Krea\\Characters\\Portrait.safetensors",
  "KREA/characters/Variants/Light.safetensors",
  "Krea/Characters-v2/Portrait.safetensors",
  "Klein/Detail.safetensors",
  "H3/Image/Reference.safetensors",
  "H3/Video/Motion.safetensors",
];

test("LoRA suggestions show only top-level folders and deduplicate case and separators", () => {
  const files = [...loras, "Krea/Characters/Another.safetensors", "../outside.safetensors", "E:\\absolute\\file.safetensors"];
  assert.deepEqual(loraFolders(files, ["Empty", "KREA", "KREA/old-suggestion"]), ["Empty", "H3", "Klein", "KREA"]);
});

test("LoRA folder scopes are optional per model and only match files within that folder", () => {
  const settings = validateLoraFolders({ global: false, folders: { krea2: "  krea\\Characters\\ ", klein: "", "h3-image": "H3/Image", "h3-video": "H3/Video" } });
  assert.deepEqual(settings, {
    global: false, folders: { krea2: "krea/Characters", "h3-image": "H3/Image", "h3-video": "H3/Video" },
  });
  for (const panel of ["generation", "i2i", "character"]) {
    assert.deepEqual(loraChoices(loras, panel, settings), loras.slice(1, 3));
  }
  assert.deepEqual(loraChoices(loras, "pruna", settings), [loras[5]]);
  assert.deepEqual(loraChoices(loras, "character-swap", settings), [loras[5]]);
  assert.deepEqual(loraChoices(loras, "video", settings), [loras[6]]);
  assert.equal(loraChoices(loras, "edit", settings), loras);
  assert.equal(loraChoices(loras, "generation", { ...settings, global: true }), loras);
  assert.equal(loraChoices(loras, "generation"), loras);
  assert.deepEqual(loraChoices(loras, "edit", validateLoraFolders({ global: false, folders: { klein: "Future/Models" } })), []);
});

test("a terminal wildcard includes direct LoRAs and nested folders", () => {
  const direct = "KREA/Direct.safetensors";
  const unrelated = "KREA 2/Other.safetensors";
  for (const scope of ["Krea/*", "Krea\\*", "Krea/", "Krea"]) {
    const raw = { global: false, folders: { krea2: scope } };
    const saved = validateLoraFolders(raw);
    assert.equal(saved.folders.krea2, "Krea");
    const catalog = [direct, unrelated, ...loras];
    assert.deepEqual(loraChoices(catalog, "generation", raw), [direct, ...loras.slice(1, 4)]);
    assert.deepEqual(loraChoices(catalog, "generation", saved), loraChoices(catalog, "generation", raw));
  }
});

test("LoRA folder validation rejects absolute paths, traversal and invalid settings", () => {
  for (const krea2 of ["/outside", "E:\\Models", "E:Models", "\\\\host\\share", "../outside", "Krea\\..\\Elsewhere", "Krea/./More", "Krea//More", "Krea/Bad\0Path",
    "*", "Krea*", "Krea/**", "Krea/*/More", "Krea//*", "../outside/*"]) {
    assert.throws(() => validateLoraFolders({ global: false, folders: { krea2 } }), InputError);
  }
  assert.throws(() => validateLoraFolders({ global: 1 }), InputError);
  assert.throws(() => validateLoraFolders({ global: false, folders: { unknown: "Krea" } }), InputError);
  assert.deepEqual(validateLoraFolders({ global: true }), { global: true, folders: {} });
});
