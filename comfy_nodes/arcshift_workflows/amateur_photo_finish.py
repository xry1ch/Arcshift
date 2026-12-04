"""Subtle, deterministic photo finishing for ComfyUI images."""

import math

import torch
import torch.nn.functional as torch_functional


def _validate_image(image):
    if not isinstance(image, torch.Tensor):
        raise TypeError("Expected image to be a ComfyUI IMAGE tensor.")
    if image.ndim != 4 or image.shape[-1] not in (1, 3, 4):
        raise ValueError(
            "Expected a batched ComfyUI IMAGE in BHWC layout with 1, 3, or 4 channels."
        )
    if image.shape[0] == 0 or image.shape[1] == 0 or image.shape[2] == 0:
        raise ValueError("The input image batch must not be empty.")


def _gaussian_blur(image):
    """Apply a small, channel-independent Gaussian blur to a BCHW tensor."""
    channels = image.shape[1]
    kernel_1d = image.new_tensor((1.0, 4.0, 6.0, 4.0, 1.0)) / 16.0
    horizontal = kernel_1d.view(1, 1, 1, 5).expand(channels, 1, 1, 5)
    vertical = kernel_1d.view(1, 1, 5, 1).expand(channels, 1, 5, 1)
    blurred = torch_functional.conv2d(
        torch_functional.pad(image, (2, 2, 0, 0), mode="replicate"),
        horizontal,
        groups=channels,
    )
    return torch_functional.conv2d(
        torch_functional.pad(blurred, (0, 0, 2, 2), mode="replicate"),
        vertical,
        groups=channels,
    )


def _luminance(image):
    if image.shape[-1] == 1:
        return image
    weights = image.new_tensor((0.2126, 0.7152, 0.0722))
    return (image * weights).sum(dim=-1, keepdim=True)


def _apply_vibrance(image, amount):
    if image.shape[-1] != 3 or amount == 0.0:
        return image

    luminance = _luminance(image)
    if amount < 0.0:
        saturation_scale = 1.0 + amount
    else:
        saturation = image.amax(dim=-1, keepdim=True) - image.amin(
            dim=-1, keepdim=True
        )
        saturation_scale = 1.0 + amount * (1.0 - saturation.clamp(0.0, 1.0)) * 0.8
    return luminance + (image - luminance) * saturation_scale


def _apply_warmth(image, amount):
    if image.shape[-1] != 3 or amount == 0.0:
        return image
    shift = amount * 0.12
    channel_shift = image.new_tensor((shift, shift * 0.12, -shift))
    return image + channel_shift


def _apply_sharpness(image, amount):
    if amount == 0.0:
        return image
    channels_first = image.permute(0, 3, 1, 2)
    blurred = _gaussian_blur(channels_first).permute(0, 2, 3, 1)
    if amount < 0.0:
        return torch.lerp(image, blurred, -amount)
    return image + (image - blurred) * (amount * 1.5)


def _apply_social_compression(image, amount):
    """Approximate social-media quantization and chroma subsampling on-device."""
    if amount <= 0.0:
        return image

    compressed = image
    height, width = image.shape[1:3]
    if image.shape[-1] == 3 and min(height, width) >= 2:
        luminance = _luminance(image)
        chroma = (image - luminance).permute(0, 3, 1, 2)
        block_size = 4 if amount >= 0.65 and min(height, width) >= 4 else 2
        reduced = torch_functional.avg_pool2d(
            chroma, block_size, stride=block_size, ceil_mode=True
        )
        blocky_chroma = torch_functional.interpolate(
            reduced, size=(height, width), mode="nearest"
        ).permute(0, 2, 3, 1)
        compressed = luminance + blocky_chroma

    levels = max(48, round(256 - 208 * amount))
    compressed = torch.round(compressed * (levels - 1)) / (levels - 1)
    return torch.lerp(image, compressed, amount)


def _make_generator(device, seed):
    generator_device = device if device.type in ("cpu", "cuda") else torch.device("cpu")
    generator = torch.Generator(device=generator_device)
    generator.manual_seed(int(seed) % (2**63 - 1))
    return generator, generator_device


def _random_noise(shape, target_device, generator, generator_device):
    noise = torch.randn(
        shape,
        dtype=torch.float32,
        device=generator_device,
        generator=generator,
    )
    return noise.to(device=target_device) if generator_device != target_device else noise


def _add_noise(image, film_grain, color_noise, seed):
    if film_grain <= 0.0 and (color_noise <= 0.0 or image.shape[-1] != 3):
        return image

    batch, height, width, _channels = image.shape
    generator, generator_device = _make_generator(image.device, seed)
    result = image

    if film_grain > 0.0:
        fine = _random_noise(
            (batch, 1, height, width), image.device, generator, generator_device
        )
        coarse = torch_functional.avg_pool2d(fine, 3, stride=1, padding=1)
        grain = (fine * 0.82 + coarse * 0.18).permute(0, 2, 3, 1)
        luminance = _luminance(result).clamp(0.0, 1.0)
        midtone_weight = 0.3 + 0.7 * (4.0 * luminance * (1.0 - luminance))
        result = result + grain * midtone_weight * (film_grain * 0.075)

    if color_noise > 0.0 and image.shape[-1] == 3:
        sensor_noise = _random_noise(
            (batch, 3, height, width), image.device, generator, generator_device
        )
        sensor_noise = torch_functional.avg_pool2d(
            sensor_noise, 3, stride=1, padding=1
        ).permute(0, 2, 3, 1)
        sensor_noise = sensor_noise - sensor_noise.mean(dim=-1, keepdim=True)
        result = result + sensor_noise * (color_noise * 0.055)

    return result


def _apply_vignette(image, amount):
    if amount <= 0.0:
        return image

    height, width = image.shape[1:3]
    y_axis = torch.linspace(-1.0, 1.0, height, device=image.device)
    x_axis = torch.linspace(-1.0, 1.0, width, device=image.device)
    y_grid, x_grid = torch.meshgrid(y_axis, x_axis, indexing="ij")
    radius = torch.sqrt(x_grid.square() + y_grid.square()) / math.sqrt(2.0)
    edge = ((radius - 0.28) / 0.72).clamp(0.0, 1.0)
    edge = edge.square() * (3.0 - 2.0 * edge)
    vignette = (1.0 - edge * (amount * 0.4)).view(1, height, width, 1)
    return image * vignette


class ArcshiftPhotoFinish:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": (
                    "IMAGE",
                    {
                        "tooltip": "Image or image batch to finish. Alpha is preserved.",
                    },
                ),
                "effect_strength": (
                    "FLOAT",
                    {
                        "default": 75.0,
                        "min": 0.0,
                        "max": 100.0,
                        "step": 1.0,
                        "display_name": "Overall effect strength",
                        "tooltip": (
                            "Blends all adjustments with the original. Use 0 to bypass "
                            "the look and 100 for the full settings below."
                        ),
                    },
                ),
                "exposure": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": -2.0,
                        "max": 2.0,
                        "step": 0.05,
                        "display_name": "Exposure (stops)",
                        "tooltip": "Negative darkens; positive brightens.",
                    },
                ),
                "contrast": (
                    "FLOAT",
                    {
                        "default": -6.0,
                        "min": -100.0,
                        "max": 100.0,
                        "step": 1.0,
                        "tooltip": (
                            "Negative gives a softer everyday-camera look; positive "
                            "adds punch."
                        ),
                    },
                ),
                "vibrance": (
                    "FLOAT",
                    {
                        "default": -8.0,
                        "min": -100.0,
                        "max": 100.0,
                        "step": 1.0,
                        "tooltip": (
                            "Adjusts color intensity while protecting colors that are "
                            "already strong. Negative is more muted."
                        ),
                    },
                ),
                "warmth": (
                    "FLOAT",
                    {
                        "default": 4.0,
                        "min": -100.0,
                        "max": 100.0,
                        "step": 1.0,
                        "tooltip": "Negative looks cooler/bluer; positive looks warmer.",
                    },
                ),
                "sharpness": (
                    "FLOAT",
                    {
                        "default": 15.0,
                        "min": -100.0,
                        "max": 100.0,
                        "step": 1.0,
                        "tooltip": (
                            "Negative gently softens an overly perfect render; positive "
                            "adds phone-camera crispness."
                        ),
                    },
                ),
                "film_grain": (
                    "FLOAT",
                    {
                        "default": 12.0,
                        "min": 0.0,
                        "max": 100.0,
                        "step": 1.0,
                        "display_name": "Film grain",
                        "tooltip": "Adds fine monochrome texture, mostly in midtones.",
                    },
                ),
                "vignette": (
                    "FLOAT",
                    {
                        "default": 5.0,
                        "min": 0.0,
                        "max": 100.0,
                        "step": 1.0,
                        "tooltip": "Subtly darkens the corners like a small camera lens.",
                    },
                ),
            },
            "optional": {
                "color_noise": (
                    "FLOAT",
                    {
                        "default": 3.0,
                        "min": 0.0,
                        "max": 100.0,
                        "step": 1.0,
                        "display_name": "Colored sensor noise",
                        "advanced": True,
                        "tooltip": (
                            "Adds subtle red/green/blue blotches associated with phone "
                            "photos in imperfect light."
                        ),
                    },
                ),
                "social_compression": (
                    "FLOAT",
                    {
                        "default": 6.0,
                        "min": 0.0,
                        "max": 100.0,
                        "step": 1.0,
                        "display_name": "Social-media compression",
                        "advanced": True,
                        "tooltip": (
                            "Simulates color subsampling and quantization from an uploaded "
                            "phone image. Keep this low for realism."
                        ),
                    },
                ),
                "seed": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 0x7FFFFFFFFFFFFFFF,
                        "control_after_generate": True,
                        "advanced": True,
                        "tooltip": "Controls the repeatable grain and sensor-noise pattern.",
                    },
                ),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "apply_finish"
    CATEGORY = "Arcshift/Image"
    DESCRIPTION = (
        "Gives generated images a subtle casual phone-photo finish using gentle color, "
        "detail, grain, sensor-noise, lens, and social-compression controls."
    )

    def apply_finish(
        self,
        image,
        effect_strength=75.0,
        exposure=0.0,
        contrast=-6.0,
        vibrance=-8.0,
        warmth=4.0,
        sharpness=15.0,
        film_grain=12.0,
        vignette=5.0,
        color_noise=3.0,
        social_compression=6.0,
        seed=0,
    ):
        _validate_image(image)
        strength = max(0.0, min(100.0, float(effect_strength))) / 100.0
        if strength == 0.0:
            return (image,)

        original_dtype = image.dtype
        working = image.detach().to(dtype=torch.float32).clamp(0.0, 1.0)
        alpha = working[..., 3:4] if working.shape[-1] == 4 else None
        original_color = working[..., :3] if working.shape[-1] == 4 else working
        adjusted = original_color

        adjusted = adjusted * (2.0 ** max(-2.0, min(2.0, float(exposure))))
        contrast_amount = max(-100.0, min(100.0, float(contrast))) / 100.0
        contrast_scale = 1.0 + contrast_amount * (
            1.2 if contrast_amount > 0.0 else 1.0
        )
        adjusted = (adjusted - 0.5) * contrast_scale + 0.5
        adjusted = _apply_vibrance(
            adjusted, max(-100.0, min(100.0, float(vibrance))) / 100.0
        )
        adjusted = _apply_warmth(
            adjusted, max(-100.0, min(100.0, float(warmth))) / 100.0
        )
        adjusted = _apply_sharpness(
            adjusted, max(-100.0, min(100.0, float(sharpness))) / 100.0
        )
        adjusted = _apply_social_compression(
            adjusted.clamp(0.0, 1.0),
            max(0.0, min(100.0, float(social_compression))) / 100.0,
        )
        adjusted = _add_noise(
            adjusted,
            max(0.0, min(100.0, float(film_grain))) / 100.0,
            max(0.0, min(100.0, float(color_noise))) / 100.0,
            seed,
        )
        adjusted = _apply_vignette(
            adjusted, max(0.0, min(100.0, float(vignette))) / 100.0
        ).clamp(0.0, 1.0)

        finished = torch.lerp(original_color, adjusted, strength).clamp(0.0, 1.0)
        if alpha is not None:
            finished = torch.cat((finished, alpha), dim=-1)
        return (finished.to(dtype=original_dtype),)


NODE_CLASS_MAPPINGS = {
    "ArcshiftPhotoFinish": ArcshiftPhotoFinish,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftPhotoFinish": "Arcshift · Photo Finish",
}
