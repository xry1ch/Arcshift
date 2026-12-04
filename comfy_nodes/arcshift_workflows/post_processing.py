"""Arcshift image finishing runs locally."""

import math
from fractions import Fraction

import torch
import torch.nn.functional as F

from .low_quality_video import ArcshiftLowQualityVideo


COLOR_FIELDS = {
    "exposure": (0, -2, 2, 0.05),
    "brightness": (0, -100, 100, 1),
    "contrast": (0, -100, 100, 1),
    "saturation": (0, -100, 100, 1),
    "vibrance": (0, -100, 100, 1),
    "warmth": (0, -100, 100, 1),
    "tint": (0, -100, 100, 1),
    "highlights": (0, -100, 100, 1),
    "shadows": (0, -100, 100, 1),
    "gamma": (1, 0.2, 3, 0.05),
    "sharpness": (0, -100, 100, 1),
}


class ArcshiftImageProcessing:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",), **{
            key: ("FLOAT", {"default": default, "min": low, "max": high, "step": step, "display": "slider"})
            for key, (default, low, high, step) in COLOR_FIELDS.items()
        }}}

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "process"
    CATEGORY = "Arcshift/Image"

    def process(self, image, **settings):
        values = {key: settings.get(key, field[0]) for key, field in COLOR_FIELDS.items()}
        for key, value in values.items():
            if not isinstance(value, (int, float)) or not math.isfinite(value) or not COLOR_FIELDS[key][1] <= value <= COLOR_FIELDS[key][2]:
                raise ValueError(f"Invalid image processing value: {key}.")
        if (not isinstance(image, torch.Tensor) or image.ndim != 4 or image.shape[-1] not in (3, 4)
                or not image.is_floating_point() or any(size == 0 for size in image.shape)):
            raise ValueError("Image Processing requires non-empty RGB or RGBA frames.")
        if all(values[key] == field[0] for key, field in COLOR_FIELDS.items()):
            return (image,)
        result = image.clone()
        for index, frame in enumerate(image):
            from comfy.model_management import throw_exception_if_processing_interrupted
            throw_exception_if_processing_interrupted()
            rgb = frame[..., :3].float() * (2 ** values["exposure"]) + values["brightness"] / 100
            rgb = (rgb - 0.5) * (1 + values["contrast"] / 100) + 0.5
            warmth, tint = values["warmth"] / 100, values["tint"] / 100
            rgb = rgb * rgb.new_tensor([1 + 0.2 * warmth + 0.1 * tint, 1 - 0.15 * tint, 1 - 0.2 * warmth + 0.1 * tint])
            luma = (rgb * rgb.new_tensor([0.2126, 0.7152, 0.0722])).sum(-1, keepdim=True)
            rgb = luma + (rgb - luma) * (1 + values["saturation"] / 100)
            chroma = rgb.amax(-1, keepdim=True) - rgb.amin(-1, keepdim=True)
            rgb = luma + (rgb - luma) * (1 + values["vibrance"] / 100 * (1 - chroma.clamp(0, 1)))
            light = luma.clamp(0, 1)
            rgb = rgb + 0.3 * (values["highlights"] / 100 * light.square() + values["shadows"] / 100 * (1 - light).square())
            rgb = rgb.clamp(0, 1).pow(1 / values["gamma"])
            if values["sharpness"]:
                chw = rgb.permute(2, 0, 1)[None]
                blurred = F.avg_pool2d(F.pad(chw, (1, 1, 1, 1), mode="replicate"), 3, 1)[0].permute(1, 2, 0)
                strength = values["sharpness"] / 100
                rgb = rgb + (rgb - blurred) * strength * 2 if strength > 0 else torch.lerp(rgb, blurred, -strength)
            result[index, ..., :3] = rgb.clamp(0, 1).to(image.dtype)
        return (result,)


class ArcshiftLowQualityImage:
    @classmethod
    def INPUT_TYPES(cls):
        required = ArcshiftLowQualityVideo.INPUT_TYPES()["required"]
        del required["video"]
        del required["motion_smearing"]
        return {"required": {"image": ("IMAGE",), **required}}

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "process"
    CATEGORY = "Arcshift/Image"

    def process(self, image, **settings):
        from comfy_api.latest import InputImpl, Types
        video = InputImpl.VideoFromComponents(Types.VideoComponents(images=image, frame_rate=Fraction(1)))
        result = ArcshiftLowQualityVideo().apply_effect(video, motion_smearing=0, **settings)[0]
        return (result.get_components().images,)


NODE_CLASS_MAPPINGS = {cls.__name__: cls for cls in (ArcshiftImageProcessing, ArcshiftLowQualityImage)}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftImageProcessing": "Arcshift · Image Processing",
    "ArcshiftLowQualityImage": "Arcshift · Low Quality Image",
}
