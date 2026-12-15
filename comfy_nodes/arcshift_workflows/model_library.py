"""Identify model weights without loading tensors or changing ComfyUI's search paths."""

import asyncio
import json
import os
from functools import lru_cache

from aiohttp import web
import comfy.sd
import comfy.utils
import folder_paths
from server import PromptServer


def model_family(header):
    def shape(key):
        return header[key]["shape"] if key in header else []

    if "pre_block.attn.zero_k_bias" in header:
        return "h3-video-audio-vae"
    if "decoder.transformer_blocks.0.scale1" in header or "decoder.blocks.0.scale1" in header:
        # Image and video decoders can share the same hidden width.
        projection = shape("decoder.proj_out.weight")
        if projection:
            return {768: "h3-image-vae", 3072: "h3-video-vae"}.get(projection[0])
    if shape("decoder.conv_in.weight") == [512, 32, 3, 3] and shape("bn.running_mean") == [128]:
        return "klein-vae"
    if shape("decoder.conv1.weight") == [1152, 64, 1, 3, 3] and shape("conv1.weight") == [128, 128, 1, 1, 1]:
        return "qwen-image-2.1-vae"
    if shape("decoder.conv1.weight") == [384, 16, 3, 3, 3] and shape("conv1.weight") == [32, 32, 1, 1, 1]:
        return "krea2-vae"

    # Match ComfyUI's QWEN3VL_32B conditioning encoder signature in sd.py.
    if "visual.deepstack_merger_list.0.norm.weight" in header and "model.layers.49.self_attn.q_proj.weight" in header:
        return "h3-image-text-encoder"
    if "model.visual.merger.linear_fc2.weight" in header and "text_connector.proj.weight" not in header:
        width = shape("model.visual.merger.linear_fc2.weight")[0]
        if shape("model.embed_tokens.weight") == [151936, width] or shape("model.language_model.embed_tokens.weight") == [151936, width]:
            return {2560: "krea2-text-encoder", 4096: "qwen-image-2.1-text-encoder"}.get(width)
    if shape("model.embed_tokens.weight") == [151936, 4096] and "model.layers.0.self_attn.q_norm.weight" in header and not any("visual." in k for k in header):
        return "klein-text-encoder"
    # Signatures from ComfyUI's model_detection.py. Klein 9B uses the 8B text encoder.
    for prefix in ("", "model.diffusion_model.", "diffusion_model."):
        def has(*names):
            return all(prefix + name + ".weight" in header for name in names)

        if has("txtfusion.projector"):
            return "krea2"
        if has("double_stream_modulation_img.lin", "img_in", "txt_in"):
            if header[prefix + "txt_in.weight"]["shape"][1] == 12288:
                return "klein"
            return None
        if has("video_patch_proj", "condition_proj"):
            return "h3-video" if has("audio_patch_proj") else "h3-image"
        if has("txt_in.text_norm", "modulation.1", "transformer_blocks.0.attn.norm_q", "img_in", "proj_out"):
            if has("transformer_blocks.0.img_mlp.gate_up") or has("transformer_blocks.0.img_mlp.proj"):
                return "qwen-image-2.1"


@lru_cache(maxsize=4096)
def _family(path, size, modified_ns):
    with open(path, "rb") as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 0 < length <= min(size - 8, 8 * 1024 * 1024):
            return None
        return model_family(json.loads(stream.read(length)))


def _root_names():
    try:
        with os.scandir(folder_paths.models_dir) as entries:
            return sorted(entry.name for entry in entries if entry.name.lower().endswith((".safetensors", ".sft"))
                          and entry.is_file(follow_symlinks=False))
    except OSError:
        return []  # ComfyUI may use only external model directories.


def _root_file(name):
    if name not in _root_names():
        raise ValueError("Choose a model file directly inside models/.")
    return os.path.join(folder_paths.models_dir, name)


def _inventory():
    root = _root_names()
    families = {}
    candidates = [("@root/" + name, os.path.join(folder_paths.models_dir, name)) for name in root]
    for folder in ("diffusion_models", "text_encoders", "vae"):
        prefix = "" if folder == "diffusion_models" else folder + "/"
        candidates.extend((prefix + name, folder_paths.get_full_path(folder, name))
                          for name in folder_paths.get_filename_list(folder)
                          if name.lower().endswith((".safetensors", ".sft")))
    for name, path in candidates:
        if not path:
            continue
        try:
            stat = os.stat(path)
            family = _family(path, stat.st_size, stat.st_mtime_ns)
            if family:
                families[name.replace("\\", "/").lower()] = family
        except (OSError, ValueError, KeyError, TypeError, IndexError, RecursionError):
            continue  # Incomplete download or unsupported header.
    return {"root": root, "families": families}


async def _models(request):
    return web.json_response(await asyncio.to_thread(_inventory))


routes = getattr(getattr(PromptServer, "instance", None), "routes", None)
if routes is not None and not any(route.path == "/arcshift/models" for route in routes):
    routes.get("/arcshift/models")(_models)


# The standard loaders only search their role-specific directories. Keep loose
# files out of their global menus, which would otherwise index all subfolders.
class ArcshiftRootUNETLoader:
    CATEGORY = "Arcshift/Models"
    RETURN_TYPES = ("MODEL",)
    FUNCTION = "load"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"unet_name": (_root_names(),), "weight_dtype": (["default"],)}}

    def load(self, unet_name, weight_dtype):
        return (comfy.sd.load_diffusion_model(_root_file(unet_name)),)


class ArcshiftRootCLIPLoader:
    CATEGORY = "Arcshift/Models"
    RETURN_TYPES = ("CLIP",)
    FUNCTION = "load"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip_name": (_root_names(),), "type": (["krea2", "flux2", "minimax", "qwen_image"],),
                             "device": (["default"],)}}

    def load(self, clip_name, type, device):
        return (comfy.sd.load_clip(ckpt_paths=[_root_file(clip_name)], clip_type=comfy.sd.CLIPType[type.upper()],
                                   embedding_directory=folder_paths.get_folder_paths("embeddings")),)


class ArcshiftRootVAELoader:
    CATEGORY = "Arcshift/Models"
    RETURN_TYPES = ("VAE",)
    FUNCTION = "load"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"vae_name": (_root_names(),)}}

    def load(self, vae_name):
        weights, metadata = comfy.utils.load_torch_file(_root_file(vae_name), return_metadata=True)
        vae = comfy.sd.VAE(sd=weights, metadata=metadata)
        vae.throw_exception_if_invalid()
        return (vae,)


NODE_CLASS_MAPPINGS = {cls.__name__: cls for cls in (ArcshiftRootUNETLoader, ArcshiftRootCLIPLoader, ArcshiftRootVAELoader)}
