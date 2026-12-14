"""Save PNGs with generation metadata extracted from the image's source."""

from collections import deque
import json
import os
import re

import numpy as np
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from comfy.cli_args import args
from comfy_execution.graph_utils import is_link
from comfy_execution.utils import get_executing_context
import folder_paths


_FIELDS = {
    "positive_prompt": ("positive_prompt",),
    "cfgScale": ("cfgScale", "cfg", "cfg_scale"),
    "steps": ("steps",),
    "sampler": ("sampler_name", "sampler"),
    "seed": ("seed", "noise_seed"),
    "denoise": ("denoise",),
    "scheduler": ("scheduler",),
}

_PARAMETER_NAMES = {
    "steps": "Steps",
    "sampler": "Sampler",
    "scheduler": "Schedule type",
    "cfgScale": "CFG scale",
    "seed": "Seed",
    "denoise": "Denoising strength",
}
_SAMPLER_NAMES = {
    "euler": "Euler", "euler_ancestral": "Euler a", "heun": "Heun",
    "lms": "LMS", "dpm_2": "DPM2", "dpm_2_ancestral": "DPM2 a",
    "dpmpp_2s_ancestral": "DPM++ 2S a", "dpmpp_2m": "DPM++ 2M",
    "dpmpp_sde": "DPM++ SDE", "dpmpp_sde_gpu": "DPM++ SDE",
    "dpmpp_2m_sde": "DPM++ 2M SDE", "dpmpp_2m_sde_gpu": "DPM++ 2M SDE",
    "dpmpp_3m_sde": "DPM++ 3M SDE", "dpmpp_3m_sde_gpu": "DPM++ 3M SDE",
    "dpm_fast": "DPM fast", "dpm_adaptive": "DPM adaptive",
    "ddim": "DDIM", "plms": "PLMS", "uni_pc": "UniPC",
    "uni_pc_bh2": "UniPC", "lcm": "LCM",
}
_SCHEDULER_NAMES = {
    "normal": "Normal", "karras": "Karras", "exponential": "Exponential",
    "sgm_uniform": "SGM Uniform", "simple": "Simple", "ddim_uniform": "DDIM Uniform",
    "beta": "Beta", "linear_quadratic": "Linear Quadratic", "kl_optimal": "KL Optimal",
}
_PARAMETER_PATTERN = re.compile(r'(?:^|,)\s*([^:,]+):\s*("(?:\\.|[^"\\])*"|[^,]*)')


def _format_parameters(values):
    """A1111 infotext in the parameters chunk is recognized by Civitai."""
    details = []
    for field, label in _PARAMETER_NAMES.items():
        if field not in values:
            continue
        value = str(values[field])
        if field == "sampler":
            value = _SAMPLER_NAMES.get(value, value)
        elif field == "scheduler":
            value = _SCHEDULER_NAMES.get(value, value)
        if any(char in value for char in ',\n\r:"'):
            value = json.dumps(value, ensure_ascii=False)
        details.append(f"{label}: {value}")
    if "width" in values and "height" in values:
        details.append(f"Size: {values['width']}x{values['height']}")
    lines = [str(values["positive_prompt"])] if "positive_prompt" in values else []
    return "\n".join([*lines, ", ".join(details)])


def _parse_parameters(text):
    if not isinstance(text, str):
        return {}
    positive, separator, details = text.rpartition("\n")
    fields = {}
    for label, value in _PARAMETER_PATTERN.findall(details):
        value = value.strip()
        fields[label.strip()] = json.loads(value) if value.startswith('"') else value
    values = {field: fields[label] for field, label in _PARAMETER_NAMES.items() if label in fields}
    size = re.fullmatch(r"(\d+)x(\d+)", fields.get("Size", ""))
    if size:
        values.update(width=size[1], height=size[2])
    if separator and values:
        values["positive_prompt"] = positive.split("Negative prompt:", 1)[0].strip()
    return values


class _MetadataReader:
    def __init__(self, prompt=None, dynprompt=None, execution_list=None, read_files=True):
        self.prompt = prompt or {}
        self.dynprompt = dynprompt
        self.execution_list = execution_list
        self.read_files = read_files

    def node(self, node_id):
        if self.dynprompt is not None and self.dynprompt.has_node(node_id):
            return self.dynprompt.get_node(node_id)
        return self.prompt.get(node_id, {})

    def upstream(self, node_id, skip=()):
        pending = deque([node_id])
        seen = set()
        while pending:
            current = pending.popleft()
            if current in seen:
                continue
            seen.add(current)
            node = self.node(current)
            yield current, node
            pending.extend(
                value[0] for name, value in node.get("inputs", {}).items()
                if name not in skip and is_link(value)
            )

    def scalar(self, value, consumer_id, seen=None):
        if not is_link(value):
            return value if isinstance(value, (str, int, float)) else None
        node_id, slot = value
        seen = set() if seen is None else seen
        if node_id in seen:
            return None
        seen.add(node_id)
        if self.execution_list is not None:
            cached = self.execution_list.get_cache(node_id, consumer_id)
            # Completed consumers lose their edge cache; generated outputs live here.
            if cached is None:
                cached = self.execution_list.output_cache.get_local(node_id)
            if cached is not None and cached.outputs is not None:
                output = cached.outputs[int(slot)]
                context = get_executing_context()
                index = context.list_index if context and context.list_index is not None else 0
                if len(output):
                    resolved = output[min(index, len(output) - 1)]
                    if isinstance(resolved, (str, int, float)):
                        return resolved
        inputs = self.node(node_id).get("inputs", {})
        for name in ("value", "text", "string"):
            if name in inputs:
                return self.scalar(inputs[name], node_id, seen)
        return None

    def fields(self, node_id):
        inputs = self.node(node_id).get("inputs", {})
        values = {}
        for field, aliases in _FIELDS.items():
            for name in aliases:
                if name in inputs:
                    value = self.scalar(inputs[name], node_id)
                    if value is not None:
                        values[field] = value
                        break
        return values

    def positive_text(self, value, consumer_id, seen=None):
        if not is_link(value):
            return value if isinstance(value, str) else None
        node_id = value[0]
        seen = set() if seen is None else seen
        if node_id in seen:
            return None
        seen.add(node_id)
        resolved = self.scalar(value, consumer_id)
        if isinstance(resolved, str):
            return resolved
        node = self.node(node_id)
        inputs = node.get("inputs", {})
        if node.get("class_type") == "TextEncodeQwenImage21":
            return self.scalar(inputs.get("prompt"), node_id)
        texts = []
        for name, source in inputs.items():
            if name in ("text", "text_g", "text_l", "positive", "positive_prompt", "conditioning") or name.startswith("conditioning_"):
                text = self.positive_text(source, node_id, seen)
                if text is not None and text not in texts:
                    texts.append(text)
        return "\n".join(texts) if texts else None

    def generation(self, sampler_id):
        node = self.node(sampler_id)
        inputs = node.get("inputs", {})
        values = self.fields(sampler_id)
        positive = inputs.get("positive", inputs.get("positive_prompt"))
        if is_link(inputs.get("guider")):
            guider_id = inputs["guider"][0]
            values.update(self.fields(guider_id))
            positive = self.node(guider_id).get("inputs", {}).get("positive")
            positive_id = guider_id
        else:
            positive_id = sampler_id
        text = self.positive_text(positive, positive_id)
        if text is not None:
            values["positive_prompt"] = text
        for branch, wanted in (
            ("noise", ("seed",)),
            ("sampler", ("sampler",)),
            ("sigmas", ("steps", "scheduler", "denoise")),
        ):
            link = inputs.get(branch)
            if not is_link(link):
                continue
            for source_id, source in self.upstream(link[0], skip=("model",)):
                fields = self.fields(source_id)
                scheduler = {"KarrasScheduler": "karras", "ExponentialScheduler": "exponential"}.get(source.get("class_type"))
                if branch == "sigmas" and scheduler:
                    fields["scheduler"] = scheduler
                for name in wanted:
                    if name not in values and name in fields:
                        values[name] = fields[name]
        if node.get("class_type") in ("KSampler", "KSamplerAdvanced") and "denoise" not in inputs:
            values["denoise"] = 1.0
        return values

    def from_image(self, node_id):
        source_file = None
        for source_id, node in self.upstream(
            node_id, skip=("model", "clip", "vae", "positive", "negative")
        ):
            inputs = node.get("inputs", {})
            if node.get("class_type") in ("SamplerCustom", "SamplerCustomAdvanced") or (
                "steps" in inputs and ("seed" in inputs or "noise_seed" in inputs)
                and ("positive" in inputs or "positive_prompt" in inputs)
            ):
                return self.generation(source_id)
            if source_file is None and self.read_files and node.get("class_type") in ("LoadImage", "LoadImageOutput"):
                image = self.scalar(inputs.get("image"), source_id)
                if isinstance(image, str):
                    source_file = image
        return _metadata_from_file(folder_paths.get_annotated_filepath(source_file)) if source_file is not None else {}


def _metadata_from_file(path):
    with Image.open(path) as image:
        info = dict(image.info)
    values = _parse_parameters(info.get("parameters"))
    for field, aliases in _FIELDS.items():
        for name in aliases:
            value = info.get(name)
            if isinstance(value, (str, int, float)):
                values[field] = value
                break
    # A standard ComfyUI PNG stores its generation graph in the prompt chunk.
    embedded = info.get("prompt")
    if isinstance(embedded, str):
        try:
            graph = json.loads(embedded)
        except json.JSONDecodeError:
            graph = None
        if isinstance(graph, dict):
            graph = {
                key: node for key, node in graph.items()
                if isinstance(node, dict) and isinstance(node.get("inputs", {}), dict)
            }
            saves = [key for key, node in graph.items()
                     if node.get("class_type") in
                     ("SaveImage", "ArcshiftSaveImageMinimal", "FramefieldSaveImageMinimal", "LMStudioSaveImageMinimal")]
            if len(saves) == 1:
                values = {**_MetadataReader(graph, read_files=False).from_image(saves[0]), **values}
    return values


class ArcshiftSaveImageMinimal:
    def __init__(self):
        self.output_dir = folder_paths.get_output_directory()

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "filename_prefix": ("STRING", {"default": "ComfyUI"}),
            },
            "hidden": {
                "dynprompt": "DYNPROMPT",
                "unique_id": "UNIQUE_ID",
                "execution_list": "EXECUTION_LIST",
            },
        }

    RETURN_TYPES = ()
    FUNCTION = "save_images"
    OUTPUT_NODE = True
    CATEGORY = "Arcshift/Image"
    DESCRIPTION = (
        "Saves Civitai-compatible PNG parameters containing only the positive prompt, "
        "CFG scale, steps, sampler, seed, width, height, denoise and scheduler. "
        "Dimensions come from the saved image. "
        "Generation settings are read automatically from the image's source; "
        "no nodes or workflow are embedded."
    )

    def save_images(
        self,
        images,
        filename_prefix="ComfyUI",
        dynprompt=None,
        unique_id=None,
        execution_list=None,
    ):
        height, width = images.shape[1:3]
        full_output_folder, filename, counter, subfolder, _ = (
            folder_paths.get_save_image_path(
                filename_prefix, self.output_dir, width, height
            )
        )
        metadata = None
        if not args.disable_metadata:
            values = _MetadataReader(
                dynprompt=dynprompt, execution_list=execution_list
            ).from_image(str(unique_id))
            values.update(width=width, height=height)
            metadata = PngInfo()
            metadata.add_text("parameters", _format_parameters(values))

        results = []
        for batch_number, image in enumerate(images):
            pixels = np.clip(255.0 * image.cpu().numpy(), 0, 255).astype(np.uint8)
            if pixels.shape[-1] == 1:
                pixels = pixels[..., 0]
            img = Image.fromarray(pixels)
            batch_filename = filename.replace("%batch_num%", str(batch_number))
            file = f"{batch_filename}_{counter:05}_.png"
            img.save(
                os.path.join(full_output_folder, file),
                pnginfo=metadata,
                compress_level=4,
            )
            results.append({"filename": file, "subfolder": subfolder, "type": "output"})
            counter += 1

        return {"ui": {"images": results}}


NODE_CLASS_MAPPINGS = {
    "ArcshiftSaveImageMinimal": ArcshiftSaveImageMinimal,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftSaveImageMinimal": "Arcshift · Save Image (Minimal Metadata)",
}
