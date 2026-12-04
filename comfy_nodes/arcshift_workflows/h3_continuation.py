import json
import math
import os
import re
import stat
import tempfile
import uuid
from datetime import datetime
from fractions import Fraction
from pathlib import Path
import torch.nn.functional as F
from safetensors import safe_open
from safetensors.torch import save_file
import node_helpers
from comfy.nested_tensor import NestedTensor
from comfy.ldm.minimax.model import FRAME_PER_TOKEN, FRAME_RESCALE
from comfy_extras.nodes_minimax_h3 import FPS, AUDIO_LATENT_FPS, video_latent_t, temporal_shape


CATEGORY = "Arcshift/H3 Continuation"


CONTEXT_LENGTHS = [22, 39, 56, 73, 90]


STATE_KEY = "h3_continuation"


TIMING_TYPE = "LMSTUDIO_H3_TIMING"


VERSION = 1


def _layout(latent):
    samples = latent.get("samples")
    if not isinstance(samples, NestedTensor) or len(samples.tensors) != 2:
        raise ValueError("Connect a native H3 audiovisual LATENT, containing both video and audio.")
    video, audio = samples.unbind()
    if (video.ndim != 5 or video.shape[:2] != (1, 24)
            or video.shape[2] < 2 or video.shape[2] % 5 != 2
            or min(video.shape[3:]) < 2 or any(n % 2 for n in video.shape[3:])):
        raise ValueError("H3 video state needs batch 1, 24 channels, a 5k+2 temporal grid and a canvas divisible by 32.")
    if tuple(FRAME_PER_TOKEN) != (1, 4, 4, 4, 4) or FRAME_RESCALE != 5 / 3 or FPS != 24 or AUDIO_LATENT_FPS != 40:
        raise ValueError("The installed H3 temporal layout changed; update these continuation nodes before use.")
    frames = sum(FRAME_PER_TOKEN[i % 5] for i in range(video.shape[2]))
    audio_steps = round(Fraction(frames * AUDIO_LATENT_FPS, FPS))
    if audio.ndim != 4 or tuple(audio.shape) != (1, 32, 2, audio_steps):
        raise ValueError(f"H3 audio state must have shape (1, 32, 2, {audio_steps}) for {frames} video frames.")
    if not video.is_floating_point() or not audio.is_floating_point():
        raise ValueError("H3 state tensors must use floating-point dtypes.")
    return video, audio, frames


def _metadata(latent):
    video, _, frames = _layout(latent)
    expected = {"version": VERSION, "fps": FPS, "sample_rate": 32000,
                "frame_count": frames, "width": video.shape[4] * 16, "height": video.shape[3] * 16}
    meta = latent.get(STATE_KEY)
    if meta is None:
        return {**expected, "timeline_frames": frames, "has_audio": True, "model_id": ""}
    if not isinstance(meta, dict) or any(type(meta.get(k)) is not int or meta[k] != v for k, v in expected.items()):
        raise ValueError("H3 state metadata does not match its tensors, frame rate, or supported format version.")
    if (type(meta.get("timeline_frames")) is not int or meta["timeline_frames"] < frames
            or type(meta.get("has_audio")) is not bool or not isinstance(meta.get("model_id"), str)):
        raise ValueError("H3 state contains invalid timeline, audio, or model metadata.")
    return dict(meta)


def _validate_timing(timing):
    if not isinstance(timing, dict) or timing.get("version") != VERSION or timing.get("fps") != FPS:
        raise ValueError("Connect timing from H3 Continue AV.")
    keys = ("frame_count", "trim_frames", "timeline_start", "timeline_end", "width", "height")
    if any(type(timing.get(k)) is not int or timing[k] < 0 for k in keys):
        raise ValueError("Invalid H3 continuation timing.")
    if (timing["frame_count"] % 17 != 5 or timing["frame_count"] < 5
            or timing["trim_frames"] not in [0] + CONTEXT_LENGTHS
            or timing["trim_frames"] >= timing["frame_count"]
            or timing["timeline_end"] - timing["timeline_start"] != timing["frame_count"] - timing["trim_frames"]
            or not isinstance(timing.get("model_id"), str)):
        raise ValueError("H3 timing has inconsistent frame counts.")


def _redirected(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _permitted_path(path, depth=0):
    path = Path(os.path.normpath(path))
    if not path.is_absolute() or path.drive.upper() == "Z:":
        raise ValueError("H3 storage requires a permitted absolute directory.")
    if depth > 16:
        raise ValueError("Too many redirected folders in the H3 storage path.")
    # Read link metadata before visiting its destination, including for Windows junctions.
    for part in [*reversed(path.parents), path]:
        if _redirected(part):
            target = os.readlink(part)
            for prefix in ("\\\\?\\", "\\??\\"):
                if target.startswith(prefix):
                    target = target[len(prefix):]
                    break
            target = Path(target)
            if not target.is_absolute():
                target = part.parent / target
            return _permitted_path(target / path.relative_to(part), depth + 1)
    return path


def _state_root():
    return _permitted_path(Path(__file__).parent / "h3_states")


def _legacy_state_root():
    return _permitted_path(Path(__file__).parent.parent / "framefield_workflows" / "h3_states")


def _state_path(name, *, allow_legacy=True):
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]+\.safetensors", name):
        raise ValueError("Select an H3 state filename from this custom node's h3_states folder.")
    path = _state_root() / name
    if _redirected(path):
        raise ValueError("H3 state files cannot be links or redirected files.")
    if allow_legacy and not path.exists():
        legacy = _legacy_state_root() / name
        if _redirected(legacy):
            raise ValueError("H3 state files cannot be links or redirected files.")
        if legacy.exists():
            return legacy
    return path


class ArcshiftH3ContinueAV:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "positive": ("CONDITIONING",), "target_latent": ("LATENT",),
            "context_frames": (CONTEXT_LENGTHS, {"default": 39}),
        }, "optional": {
            "previous_latent": ("LATENT",),
            "model_id": ("STRING", {"default": "", "tooltip": "Optional exact checkpoint/LoRA configuration label. Keep it identical across the chain; state labels are checked, not model weights."}),
        }}

    RETURN_TYPES = ("CONDITIONING", TIMING_TYPE)
    RETURN_NAMES = ("positive", "timing")
    FUNCTION = "prepare"
    CATEGORY = CATEGORY
    DESCRIPTION = "Continue from a previous H3 AV latent using native context anchors. Keep your sampler separate; wire timing to both Trim Continuation and Save AV State."

    def prepare(self, positive, target_latent, context_frames=39, previous_latent=None, model_id=""):
        target_video, _, frame_count = _layout(target_latent)
        if context_frames not in CONTEXT_LENGTHS:
            raise ValueError("Choose an offered H3 context length.")
        timing = {"version": VERSION, "fps": FPS, "frame_count": frame_count, "trim_frames": 0,
                  "timeline_start": 0, "timeline_end": frame_count, "model_id": model_id.strip(),
                  "width": target_video.shape[4] * 16, "height": target_video.shape[3] * 16}
        if previous_latent is None:
            return positive, timing
        previous_video, previous_audio, previous_frames = _layout(previous_latent)
        meta = _metadata(previous_latent)
        if previous_video.shape[3:] != target_video.shape[3:]:
            raise ValueError("Previous and target H3 canvases must match. Import video context once to change resolution.")
        if meta["model_id"] and meta["model_id"] != timing["model_id"]:
            raise ValueError("The previous state uses a different model_id. Use the same checkpoint/LoRAs and matching label.")
        if context_frames > previous_frames or context_frames >= frame_count:
            raise ValueError("The source must contain the full context window and the target must leave room for new frames.")

        count = video_latent_t(context_frames)
        source_start = previous_frames - context_frames
        head = {"resolved_frame_index": 0, "latent": previous_video[:, :, -count:].clone()}
        anchors = [head]
        if meta["has_audio"]:
            # Keep whole audio tokens, but position their start relative to the exact video boundary.
            audio_start = math.floor(Fraction(source_start * AUDIO_LATENT_FPS, FPS))
            offset = Fraction(audio_start * FPS, AUDIO_LATENT_FPS) - source_start
            anchors.append({"resolved_frame_index": float(offset),
                            "audio_latent": previous_audio[..., audio_start:].clone()})

        result = []
        for embedding, values in positive:
            guides = list(values.get("minimax_keyframes", []))
            for guide in guides:
                start = guide["resolved_frame_index"]
                end = start
                if guide.get("latent") is not None:
                    end = max(end, start + sum(FRAME_PER_TOKEN[i % 5] for i in range(guide["latent"].shape[2])))
                if guide.get("audio_latent") is not None:
                    end = max(end, start + guide["audio_latent"].shape[-1] * FPS / AUDIO_LATENT_FPS)
                if start < context_frames and end > 0:
                    raise ValueError("A guide overlaps the continuation prefix. Disconnect the first-frame image or move the guide after the context window.")
            result.extend(node_helpers.conditioning_set_values([[embedding, values]],
                          {"minimax_keyframes": guides + anchors}))
        timing.update(trim_frames=context_frames, timeline_start=meta["timeline_frames"],
                      timeline_end=meta["timeline_frames"] + frame_count - context_frames)
        return result, timing


class ArcshiftH3SaveAVState:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"latent": ("LATENT",), "filename_prefix": ("STRING", {"default": "clip"})},
                "optional": {"timing": (TIMING_TYPE,)}}

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("state_filename",)
    FUNCTION = "save"
    CATEGORY = CATEGORY
    OUTPUT_NODE = True
    DESCRIPTION = "Save the fully denoised sampler output before decoding/upscaling. Every execution creates a distinct candidate. Connect timing to preserve cumulative audio timing."

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def save(self, latent, filename_prefix="clip", timing=None):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", filename_prefix):
            raise ValueError("Use 1–80 letters, digits, underscores or hyphens for the state prefix.")
        video, audio, frames = _layout(latent)
        meta = _metadata(latent)
        if timing is not None:
            _validate_timing(timing)
            if any(meta[k] != timing[k] for k in ("frame_count", "width", "height")):
                raise ValueError("Save AV State timing belongs to a different sampled clip.")
            meta.update(timeline_frames=timing["timeline_end"], model_id=timing["model_id"], has_audio=True)
        root = _state_root()
        root.mkdir(parents=True, exist_ok=True)
        name = f"{filename_prefix}_{datetime.now():%Y%m%d_%H%M%S}_{uuid.uuid4().hex}.safetensors"
        destination = _state_path(name, allow_legacy=False)
        fd, temporary = tempfile.mkstemp(prefix=".h3_", suffix=".tmp", dir=root)
        os.close(fd)
        try:
            save_file({"video": video.detach().cpu().contiguous(), "audio": audio.detach().cpu().contiguous()},
                      temporary, metadata={STATE_KEY: json.dumps(meta)})
            os.replace(temporary, destination)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        return {"ui": {"text": [f"Saved H3 candidate: {name}"]}, "result": (name,)}


class ArcshiftH3LoadAVState:
    @classmethod
    def INPUT_TYPES(cls):
        names = sorted({p.name for root in (_state_root(), _legacy_state_root()) if root.exists()
                        for p in root.iterdir() if re.fullmatch(r"[A-Za-z0-9_-]+\.safetensors", p.name)
                        and not _redirected(p) and p.is_file()}, reverse=True)
        return {"required": {"state_filename": (names or ["(no saved H3 states)"],)}}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "load"
    CATEGORY = CATEGORY

    @classmethod
    def IS_CHANGED(cls, state_filename):
        if state_filename is None:
            return float("nan")  # A linked filename is not available during the core's cache check.
        path = _state_path(state_filename)
        info = path.stat()
        return info.st_mtime_ns, info.st_size

    def load(self, state_filename):
        path = _state_path(state_filename)
        if not path.is_file():
            raise ValueError("H3 state is missing. Save a candidate, refresh node definitions, and select its filename.")
        with safe_open(path, framework="pt", device="cpu") as handle:
            if set(handle.keys()) != {"video", "audio"} or STATE_KEY not in (handle.metadata() or {}):
                raise ValueError("This is not a state saved by H3 Save AV State.")
            meta = json.loads(handle.metadata()[STATE_KEY])
            latent = {"samples": NestedTensor((handle.get_tensor("video"), handle.get_tensor("audio"))), STATE_KEY: meta}
        _metadata(latent)
        return (latent,)


class ArcshiftH3TrimContinuation:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "timing": (TIMING_TYPE,)}, "optional": {"audio": ("AUDIO",)}}

    RETURN_TYPES = ("IMAGE", "AUDIO")
    RETURN_NAMES = ("images", "audio")
    FUNCTION = "trim"
    CATEGORY = CATEGORY

    def trim(self, images, timing, audio=None):
        _validate_timing(timing)
        if (images.ndim != 4 or images.shape[0] != timing["frame_count"]
                or tuple(images.shape[1:3]) != (timing["height"], timing["width"])):
            raise ValueError("Decoded frames do not match this continuation's timing and canvas.")
        frames = images[timing["trim_frames"]:].clone()
        result_audio = None
        if audio is not None:
            waveform, sr = audio["waveform"], audio["sample_rate"]
            if type(sr) is not int or sr <= 0 or waveform.ndim != 3 or waveform.shape[:2] != (1, 2):
                raise ValueError("H3 trimming expects stereo audio with batch size 1 and an integer sample rate.")
            start = round(Fraction(timing["trim_frames"] * sr, FPS))
            # Global boundaries avoid adding a rounded fraction of a sample at every join.
            length = round(Fraction(timing["timeline_end"] * sr, FPS)) - round(Fraction(timing["timeline_start"] * sr, FPS))
            sliced = waveform[..., start:start + length].clone()
            shortfall = length - sliced.shape[-1]
            if shortfall > math.ceil(sr / (2 * AUDIO_LATENT_FPS)) + 1:
                raise ValueError("Decoded audio is too short for this clip. Connect audio from the same sampler output.")
            if shortfall:
                sliced = F.pad(sliced, (0, shortfall))
            result_audio = {**audio, "waveform": sliced}
        return frames, result_audio


NODE_CLASS_MAPPINGS = {
    "ArcshiftH3ContinueAV": ArcshiftH3ContinueAV,
    "ArcshiftH3SaveAVState": ArcshiftH3SaveAVState,
    "ArcshiftH3LoadAVState": ArcshiftH3LoadAVState,
    "ArcshiftH3TrimContinuation": ArcshiftH3TrimContinuation,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftH3ContinueAV": "Arcshift · H3 Continue AV",
    "ArcshiftH3SaveAVState": "Arcshift · H3 Save AV State",
    "ArcshiftH3LoadAVState": "Arcshift · H3 Load AV State",
    "ArcshiftH3TrimContinuation": "Arcshift · H3 Trim Continuation",
}
