"""Identify diffusion weights without loading tensors or changing ComfyUI's search paths."""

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
    candidates.extend((name, folder_paths.get_full_path("diffusion_models", name))
                      for name in folder_paths.get_filename_list("diffusion_models")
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
