"""Native video finishing with a real H.264 round trip."""

import math
import tempfile
from fractions import Fraction

import torch
import torch.nn.functional as F


PRESETS = {
    "Twitter repost": (25, 55, 10, 15),
    "Old phone": (50, 35, 35, 25),
    "Heavily reposted": (45, 85, 20, 35),
}


def _check_interrupt():
    from comfy.model_management import throw_exception_if_processing_interrupted
    throw_exception_if_processing_interrupted()


def _roundtrip(images, rate, blur, blockiness, noise, motion_smearing, seed, strength):
    import av

    if "libx264" not in av.codecs_available:
        raise RuntimeError("Low Quality Video requires PyAV with the libx264 H.264 encoder.")
    count, height, width, channels = images.shape
    scale = 1.0 - 0.8 * blockiness / 100.0
    work_h = max(2, round(height * scale / 2) * 2)
    work_w = max(2, round(width * scale / 2) * 2)
    generator = torch.Generator(device="cpu").manual_seed(int(seed))
    result = torch.empty_like(images)
    previous = None
    # A temporary encoded stream keeps compressed bytes off the Python heap.
    # Both containers close before the file, including on cancellation.
    with tempfile.TemporaryFile(suffix=".mp4") as temporary:
        with av.open(temporary, mode="w", format="mp4") as container:
            stream = container.add_stream("libx264", rate=rate)
            stream.width, stream.height = work_w, work_h
            stream.pix_fmt = "yuv420p"
            stream.options = {
                "crf": str(round(18 + 32 * blockiness / 100)),
                "preset": "medium", "threads": "1",
                "x264-params": "keyint=60:min-keyint=1:scenecut=40",
            }
            for index in range(count):
                _check_interrupt()
                frame = images[index, ..., :3].detach().to(device="cpu", dtype=torch.float32)
                if channels == 1:
                    frame = frame.expand(-1, -1, 3)
                frame = F.interpolate(frame.permute(2, 0, 1)[None],
                                      size=(work_h, work_w), mode="bilinear", align_corners=False,
                                      antialias=True)
                if blur:
                    softened = F.avg_pool2d(F.pad(frame, (1, 1, 1, 1), mode="replicate"), 3, 1)
                    frame = torch.lerp(frame, softened, blur / 100)
                current = frame
                if previous is not None and motion_smearing:
                    frame = torch.lerp(frame, previous, motion_smearing * 0.004)
                previous = current
                if noise:
                    frame = frame + torch.randn(frame.shape, generator=generator) * (noise * 0.0006)
                rgb = (frame[0].permute(1, 2, 0).clamp(0, 1) * 255).round().byte().numpy()
                encoded_frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
                encoded_frame.pts = index
                encoded_frame.time_base = 1 / rate
                for packet in stream.encode(encoded_frame):
                    container.mux(packet)
            for packet in stream.encode():
                container.mux(packet)
        temporary.seek(0)
        decoded_count = 0
        with av.open(temporary, mode="r", format="mp4") as container:
            for index, frame in enumerate(container.decode(video=0)):
                _check_interrupt()
                if index >= count:
                    raise RuntimeError("Low Quality Video encoder returned too many frames.")
                restored = torch.from_numpy(frame.to_ndarray(format="rgb24")).float() / 255
                restored = F.interpolate(restored.permute(2, 0, 1)[None], size=(height, width),
                                         mode="bilinear", align_corners=False)[0].permute(1, 2, 0)
                if channels == 1:
                    restored = (restored * restored.new_tensor([0.2126, 0.7152, 0.0722])).sum(-1, keepdim=True)
                restored = restored.to(device=images.device, dtype=images.dtype)
                color_channels = min(channels, 3)
                result[index, ..., :color_channels] = torch.lerp(
                    images[index, ..., :color_channels], restored, strength / 100).clamp(0, 1)
                if channels == 4:
                    result[index, ..., 3] = images[index, ..., 3]
                decoded_count += 1
        if decoded_count != count:
            raise RuntimeError(f"Low Quality Video encoder returned {decoded_count} of {count} frames.")
    return result


class ArcshiftLowQualityVideo:
    @classmethod
    def INPUT_TYPES(cls):
        def slider(default, label, tooltip):
            return ("FLOAT", {"default": default, "min": 0, "max": 100, "step": 1,
                              "display": "slider", "display_name": label, "tooltip": tooltip})
        return {"required": {
            "video": ("VIDEO",),
            "look": (list(PRESETS), {"tooltip": "Choose a starting look, then fine-tune the sliders."}),
            "effect_strength": slider(75, "Effect strength", "How much of the finished look to mix in. Zero keeps the original."),
            "blur": slider(25, "Blur", "Soften fine details like a cheap phone camera."),
            "blockiness": slider(55, "Blockiness", "Increase real video compression and reduce fine detail."),
            "noise": slider(10, "Noise", "Add moving speckles like a phone recording in low light."),
            "motion_smearing": slider(15, "Motion smearing", "Leave a faint trace of the previous frame during movement."),
            "seed": ("INT", {"default": 0, "min": 0, "max": 2**63 - 1,
                             "tooltip": "The same seed repeats the same noise pattern."}),
        }}

    RETURN_TYPES = ("VIDEO",)
    RETURN_NAMES = ("video",)
    FUNCTION = "apply_effect"
    CATEGORY = "Arcshift/Video"

    def apply_effect(self, video, look="Twitter repost", effect_strength=75,
                     blur=25, blockiness=55, noise=10, motion_smearing=15, seed=0):
        for name, value in (("effect strength", effect_strength), ("blur", blur),
                            ("blockiness", blockiness), ("noise", noise), ("motion smearing", motion_smearing)):
            if not math.isfinite(value) or not 0 <= value <= 100:
                raise ValueError(f"Low Quality Video {name} must be between 0 and 100.")
        if effect_strength == 0:
            return (video,)
        if not callable(getattr(video, "get_components", None)):
            raise ValueError("Low Quality Video expects a native VIDEO input. Use Load Video or Create Video.")
        components = video.get_components()
        images = components.images
        if (not isinstance(images, torch.Tensor) or images.ndim != 4
                or images.shape[-1] not in (1, 3, 4) or any(size == 0 for size in images.shape)
                or not images.is_floating_point()):
            raise ValueError("Low Quality Video expects non-empty floating-point BHWC video frames.")
        rate = Fraction(components.frame_rate)
        if rate <= 0:
            raise ValueError("Low Quality Video requires a positive frame rate.")
        import av
        try:
            frames = _roundtrip(images, rate, blur, blockiness, noise, motion_smearing, seed, effect_strength)
        except av.FFmpegError as exc:
            raise RuntimeError(f"Low Quality Video H.264 processing failed: {exc}") from exc
        from comfy_api.latest import InputImpl
        from dataclasses import replace

        # ComfyUI's base get_components currently drops metadata and alpha.
        class FinishedVideo(InputImpl.VideoFromComponents):
            def get_components(self):
                return replace(self.finished_components)

        finished = replace(components, images=frames)
        output = FinishedVideo(finished, bit_depth=video.get_bit_depth())
        output.finished_components = finished
        return (output,)


NODE_CLASS_MAPPINGS = {"ArcshiftLowQualityVideo": ArcshiftLowQualityVideo}
NODE_DISPLAY_NAME_MAPPINGS = {"ArcshiftLowQualityVideo": "Arcshift · Low Quality Video"}
