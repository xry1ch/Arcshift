import json
import logging
import math
import os
import re
import stat
import tempfile
import uuid
from contextlib import contextmanager
from copy import copy
from datetime import datetime
from fractions import Fraction
from itertools import chain
from pathlib import Path

import av
import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image, ImageOps
from safetensors import safe_open
from safetensors.torch import save_file
import node_helpers
import comfy.audio
import comfy.model_management as model_management
from comfy.nested_tensor import NestedTensor
from comfy.ldm.minimax.model import FRAME_PER_TOKEN, FRAME_RESCALE
from comfy_extras.nodes_minimax_h3 import FPS, AUDIO_LATENT_FPS, adapt_canvas, video_latent_t, temporal_shape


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


def protected_context(frames):
    # Keep whole H3 tokens up to the binary threshold of an ease-in (t²) mask.
    end = 0
    for i in range(video_latent_t(frames)):
        step = FRAME_PER_TOKEN[i % 5]
        if end + step > frames / math.sqrt(2):
            return i, end
        end += step
    return video_latent_t(frames), end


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

    def prepare(self, positive, target_latent, context_frames=39, previous_latent=None, model_id="", transition="native"):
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
        tail = previous_video[:, :, -count:]
        anchors = []
        if transition == "native":
            anchors.append({"resolved_frame_index": 0, "latent": tail.clone()})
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
        if transition != "native":
            protected = protected_context(context_frames)[0] if transition == "blend" else count
            video = target_video.clone()
            video[:, :, :count] = tail
            audio = target_latent["samples"].unbind()[1]
            mask = torch.ones_like(video[:, :1])
            mask[:, :, :protected] = 0
            target = {**target_latent, "samples": NestedTensor((video, audio)),
                      "noise_mask": NestedTensor((mask, torch.ones_like(audio[:, :1])))}
            return result, timing, target
        return result, timing


class ArcshiftH3MaskedContext(ArcshiftH3ContinueAV):
    @classmethod
    def INPUT_TYPES(cls):
        inputs = super().INPUT_TYPES()
        inputs["required"]["previous_latent"] = inputs["optional"].pop("previous_latent")
        inputs["required"]["transition"] = (["lock", "blend"],)
        return inputs

    RETURN_TYPES = ("CONDITIONING", TIMING_TYPE, "LATENT")
    RETURN_NAMES = ("positive", "timing", "target")
    DESCRIPTION = "Protect the previous H3 video tokens in the sampler and use their soundtrack as an audio guide."


def _reference_length(count):
    if count < 5:
        raise ValueError("Choose a longer H3 video reference (at least five frames at 24 fps).")
    return count - (count - 5) % 17


def _sample_frames(container, begin, count, fps=FPS):
    # Keep only the two source frames bracketing each requested timestamp.
    stream = container.streams.video[0]
    stream.thread_type = "SLICE"
    interval = 1 / float(stream.average_rate or stream.guessed_rate or FPS)
    frames = container.decode(stream)
    current = next(frames, None)
    if current is None:
        return
    time = current.time if current.time is not None else begin
    index = 0
    for following in chain(frames, (None,)):
        model_management.throw_exception_if_processing_interrupted()
        if following is None:
            duration = getattr(current, "duration", 0)
            boundary = time + (float(duration * current.time_base) if duration else interval)
        else:
            # At the midpoint the next frame becomes closer, even for variable frame rates.
            next_time = following.time if following.time is not None else time + interval
            boundary = (time + next_time) / 2
        while begin + index / fps < boundary:
            yield current
            index += 1
            if index == count:
                return
        if following is not None:
            current, time = following, next_time


def _clip_audio(container, begin, duration):
    stream = next((s for s in reversed(container.streams.audio) if s.codec_context is not None), None)
    if stream is None:
        return None
    container.seek(round(begin * av.time_base), backward=True)
    resampler = av.AudioResampler(format="fltp")
    waveform = None
    pos = 0
    for frame in container.decode(stream):
        if frame.time is not None and frame.time >= begin + duration:
            break
        for block in resampler.resample(frame):
            rate = block.sample_rate
            if block.time is not None:
                pos = round((block.time - begin) * rate)
            first, last = max(0, pos), min(round(duration * rate), pos + block.samples)
            if first < last:
                data = torch.from_numpy(block.to_ndarray())
                if waveform is None:
                    waveform = data.new_zeros((1, data.shape[0], round(duration * rate)))
                waveform[0, :, first:last] = data[:, first - pos:last - pos]
            pos += block.samples
    return {"waveform": waveform, "sample_rate": rate} if waveform is not None else None


REFERENCE_SIZES = {"fast": (320, 576), "balanced": (448, 800), "quality": (576, 1024)}


def _reference_canvas(w, h, quality):
    if quality == "native":
        width, height = adapt_canvas(w, h)
        return (w, h) if width * height > w * h else (width, height)
    short, long = REFERENCE_SIZES[quality]
    scale = min(short / min(w, h), math.sqrt(short * long / (w * h)))
    if scale >= 1:
        return w, h
    return tuple(min(side, max(32, round(side * scale / 32) * 32)) for side in (w, h))


def _read_clip(video, start, duration, length=None, *, canvas=None, soundtrack=True, quality="native"):
    offset, _ = video.get_active_trim_window()
    count = length or _reference_length(round(min(duration, video.get_duration() - start) * FPS))
    with av.open(video.get_stream_source()) as container:
        begin = (container.start_time or 0) / av.time_base + offset + start
        if offset + start > 0:
            container.seek(round(begin * av.time_base))
        written = 0
        for frame in _sample_frames(container, begin, count):
            if written == 0:
                rotation = round(getattr(frame, "rotation", 0) / 90) % 4
                w, h = (frame.height, frame.width) if rotation % 2 else (frame.width, frame.height)
                # Resize references during decode. Imports fill the chosen output by center cropping.
                width, height = canvas or _reference_canvas(w, h, quality)
                if width * height * count > 450_000_000:
                    raise ValueError("Choose a smaller H3 output resolution for this clip length.")
                size = (height, width) if rotation % 2 else (width, height)
                frames = torch.empty((count, height, width, 3), dtype=torch.float32, device="cpu")
            if canvas:
                image = np.asarray(ImageOps.fit(frame.to_image(), size, method=Image.Resampling.LANCZOS))
            else:
                image = frame.to_ndarray(width=size[0], height=size[1], format="rgb24", interpolation="LANCZOS")
            np.multiply(np.rot90(image, rotation), 1 / 255, out=frames[written].numpy(), dtype=np.float32)
            written += 1
        if length and written < length:
            raise ValueError("The clip ends before the selected cut. Select an earlier end time.")
        count = length or _reference_length(written)
        audio = _clip_audio(container, begin, count / FPS) if soundtrack else None
        return frames[:count], audio


class ArcshiftH3ImportClip:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",), "vae": ("VAE",), "audio_vae": ("VAE",), "model_id": ("STRING",),
            "width": ("INT", {"min": 32, "max": 4096}), "height": ("INT", {"min": 32, "max": 4096}),
            "length": ("INT", {"min": 39, "max": 379}), "end": ("FLOAT", {"min": 0, "max": 86400}),
        }}

    RETURN_TYPES = ("LATENT", TIMING_TYPE)
    FUNCTION = "prepare"
    CATEGORY = CATEGORY

    def prepare(self, video, vae, audio_vae, model_id, width, height, length, end):
        duration = length / FPS
        if length % 17 != 5 or end < duration:
            raise ValueError("Choose a valid H3 frame range.")
        frames, audio = _read_clip(video, end - duration, duration, length, canvas=(width, height))
        picture = vae.encode(frames)
        steps = temporal_shape(length)[2]
        if audio is None:
            sound = picture.new_zeros((1, 32, 2, steps))
        else:
            waveform = audio["waveform"][:1, :2]
            if waveform.shape[1] == 1:
                waveform = waveform.expand(-1, 2, -1)
            rate = audio["sample_rate"]
            if rate != 32000:
                waveform = comfy.audio.resample(waveform, rate, 32000)
            waveform = F.pad(waveform, (0, steps * 800 - waveform.shape[-1]))
            sound = audio_vae.encode(waveform.movedim(1, -1))
        latent = {"samples": NestedTensor((picture, sound))}
        meta = _metadata(latent)
        meta.update(model_id=model_id, has_audio=audio is not None)
        latent[STATE_KEY] = meta
        return latent, {**meta, "trim_frames": 0, "timeline_start": 0, "timeline_end": length}


class ArcshiftH3Identity:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",), "masks": ("MASK",), "model": ("MODEL",), "clip": ("CLIP",)}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "isolate"
    CATEGORY = CATEGORY

    def isolate(self, image, masks, model, clip):
        _unload_weights(model, "SAM3")
        _unload_weights(clip.patcher, "SAM3 text encoder")
        areas = masks.flatten(1).sum(dim=1)
        if not areas.numel() or areas.max() == 0:
            raise ValueError("No person detected. Try a clearer portrait or turn off Identity only.")
        mask = masks[areas.argmax()].to(image)
        rows = mask.any(dim=1).nonzero().flatten()
        cols = mask.any(dim=0).nonzero().flatten()
        top, bottom = int(rows[0]), int(rows[-1]) + 1
        left, right = int(cols[0]), int(cols[-1]) + 1
        pad = max(2, round(max(bottom - top, right - left) * 0.06))
        y = slice(max(0, top - pad), bottom + pad)
        x = slice(max(0, left - pad), right + pad)
        # H3 accepts RGB. Feather the cutout over neutral gray instead of passing the scene.
        alpha = F.avg_pool2d(mask[None, None, y, x], 3, 1, 1, count_include_pad=False).movedim(1, -1)
        return ((image[:1, y, x, :3] - 0.5) * alpha + 0.5,)


class ArcshiftH3VideoReference:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",), "length": ("INT", {"min": 5, "max": 379}),
                             "soundtrack": ("BOOLEAN", {"default": False})},
                "optional": {"quality": (["native", *REFERENCE_SIZES], {"default": "native"})}}

    RETURN_TYPES = ("IMAGE", "AUDIO")
    FUNCTION = "prepare"
    CATEGORY = CATEGORY

    def prepare(self, video, length, soundtrack, quality="native"):
        frames, audio = _read_clip(video, 0, min(15, length / FPS), soundtrack=soundtrack, quality=quality)
        if soundtrack and audio is None:
            raise ValueError("This video has no audio. Turn off Use soundtrack or choose a video with sound.")
        return frames, audio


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
            meta.update(timeline_frames=timing["timeline_end"], model_id=timing["model_id"])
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


def _headroom(patcher):
    if os.name != "nt" or not torch.version.cuda or not patcher.is_dynamic() or patcher.load_device.type != "cuda":
        return None
    from comfy_aimdo import control

    if not hasattr(control, "get_simple_vram_headroom") or not hasattr(control, "set_simple_vram_headroom"):
        return None
    return control, min(5 * 1024**3, model_management.get_total_memory(patcher.load_device) // 4)


@contextmanager
def _reserve_vram(budget, label):
    # DynamicVRAM's budget is process-wide. Always restore it, including on interruption.
    control, headroom = budget
    previous = control.get_simple_vram_headroom()
    if previous >= headroom:
        yield
        return
    control.set_simple_vram_headroom(headroom)
    try:
        logging.info("[Arcshift H3] %s headroom %d -> %d MiB", label, previous >> 20, headroom >> 20)
        yield
    finally:
        control.set_simple_vram_headroom(previous)
        logging.info("[Arcshift H3] Restored headroom %d MiB", previous >> 20)


class ArcshiftH3EncoderHeadroom:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip": ("CLIP",), "vae": ("VAE",), "audio_vae": ("VAE",)}}

    RETURN_TYPES = ("CLIP",)
    FUNCTION = "apply"
    CATEGORY = CATEGORY

    def apply(self, clip, vae, audio_vae):
        budget = _headroom(clip.patcher)
        if not budget:
            return (clip,)

        # Native REF2VA encodes the references with both VAEs inside the same node as Qwen.
        # Only the local CLIP copy should release them, after the reference latents are ready.
        def encode(*args, **kwargs):
            _unload_weights(vae.patcher, "Reference video VAE")
            _unload_weights(audio_vae.patcher, "Reference audio VAE")
            with _reserve_vram(budget, "Qwen"):
                return clip.encode_from_tokens_scheduled(*args, **kwargs)

        wrapped = copy(clip)
        wrapped.encode_from_tokens_scheduled = encode
        return (wrapped,)


class ArcshiftH3SamplingHeadroom:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",)}}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "apply"
    CATEGORY = CATEGORY

    def apply(self, model):
        budget = _headroom(model)
        if not budget:
            return (model,)
        from comfy.patcher_extension import WrappersMP

        def sample(executor, *args, **kwargs):
            with _reserve_vram(budget, "Sampling"):
                return executor(*args, **kwargs)

        patched = model.clone()
        patched.add_wrapper(WrappersMP.OUTER_SAMPLE, sample)
        return (patched,)


def _unload_weights(patcher, label):
    device = patcher.load_device
    if device.type == "cpu":
        return
    before = model_management.get_free_memory(device)
    model_management.unload_model_and_clones(patcher, unload_additional_models=False)
    after = model_management.get_free_memory(device)
    logging.info("[Arcshift H3] %s unloaded on %s. Free VRAM %.0f -> %.0f MiB",
                 label, device, before / 2**20, after / 2**20)


class ArcshiftH3UnloadTextEncoder:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip": ("CLIP",), "conditioning": ("CONDITIONING",)}}

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "unload"
    CATEGORY = CATEGORY

    def unload(self, clip, conditioning):
        # The sampler needs the encoded conditioning, not the encoder weights.
        _unload_weights(clip.patcher, "Text encoder")
        return (conditioning,)


class ArcshiftH3UnloadModel:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",), "samples": ("LATENT",)},
                "optional": {"original_audio": ("LATENT",)}}

    RETURN_TYPES = ("LATENT", "LATENT")
    RETURN_NAMES = ("video_samples", "audio_samples")
    FUNCTION = "unload"
    CATEGORY = CATEGORY

    def unload(self, model, samples, original_audio=None):
        # Both decoders wait for the sampler, even when an upscale keeps the source audio.
        _unload_weights(model, "H3 model")
        return samples, samples if original_audio is None else original_audio


class ArcshiftH3RifeTiming:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "timing": (TIMING_TYPE,), "fps": ([48, 60],)}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "retime"
    CATEGORY = CATEGORY

    def retime(self, images, timing, fps):
        _validate_timing(timing)
        frames = timing["frame_count"] - timing["trim_frames"]
        factor, stride = (2, 1) if fps == 48 else (5, 2)
        if images.shape[0] != (frames - 1) * factor + 1:
            raise ValueError("Unexpected frame count from RIFE VFI.")
        # RIFE interpolates pairs. Hold the final frame through its full interval.
        # At 60 fps take every second sample of the 120 fps grid.
        length = math.ceil(frames * fps / FPS)
        indices = torch.arange(length, device=images.device).mul_(stride).clamp_max_(len(images) - 1)
        return (images.index_select(0, indices),)


class ArcshiftH3DialoguePreview:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",)}}

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "preview"
    CATEGORY = CATEGORY

    def preview(self, audio):
        from comfy_api.latest import UI
        # A temporary FLAC with no embedded prompt or reference filenames.
        return {"ui": UI.PreviewAudio(audio).as_dict()}


class ArcshiftH3TakeTiming:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"latent": ("LATENT",), "trim": ([0] + CONTEXT_LENGTHS,),
                             "width": ("INT", {"min": 32, "step": 32}),
                             "height": ("INT", {"min": 32, "step": 32})}}

    RETURN_TYPES = (TIMING_TYPE,)
    FUNCTION = "timing"
    CATEGORY = CATEGORY

    def timing(self, latent, trim, width, height):
        meta = _metadata(latent)
        end = meta["timeline_frames"]
        timing = {**meta, "width": width, "height": height, "trim_frames": trim,
                  "timeline_start": end - meta["frame_count"] + trim, "timeline_end": end}
        _validate_timing(timing)
        return (timing,)


class ArcshiftH3TrimContinuation:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "timing": (TIMING_TYPE,)}, "optional": {"audio": ("AUDIO",)}}

    RETURN_TYPES = ("IMAGE", "AUDIO")
    RETURN_NAMES = ("images", "audio")
    FUNCTION = "trim"
    CATEGORY = CATEGORY

    def trim(self, images, timing, audio=None, copy_images=True):
        _validate_timing(timing)
        if (images.ndim != 4 or images.shape[0] != timing["frame_count"]
                or tuple(images.shape[1:3]) != (timing["height"], timing["width"])):
            raise ValueError("Decoded frames do not match this continuation's timing and canvas.")
        frames = images[timing["trim_frames"]:].clone() if copy_images else None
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
    "ArcshiftH3SamplingHeadroom": ArcshiftH3SamplingHeadroom,
    "ArcshiftH3EncoderHeadroom": ArcshiftH3EncoderHeadroom,
    "ArcshiftH3UnloadTextEncoder": ArcshiftH3UnloadTextEncoder,
    "ArcshiftH3UnloadModel": ArcshiftH3UnloadModel,
    "ArcshiftH3RifeTiming": ArcshiftH3RifeTiming,
    "ArcshiftH3DialoguePreview": ArcshiftH3DialoguePreview,
    "ArcshiftH3TakeTiming": ArcshiftH3TakeTiming,
    "ArcshiftH3ImportClip": ArcshiftH3ImportClip,
    "ArcshiftH3MaskedContext": ArcshiftH3MaskedContext,
    "ArcshiftH3VideoReference": ArcshiftH3VideoReference,
    "ArcshiftH3Identity": ArcshiftH3Identity,
    "ArcshiftH3ContinueAV": ArcshiftH3ContinueAV,
    "ArcshiftH3SaveAVState": ArcshiftH3SaveAVState,
    "ArcshiftH3LoadAVState": ArcshiftH3LoadAVState,
    "ArcshiftH3TrimContinuation": ArcshiftH3TrimContinuation,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftH3SamplingHeadroom": "Arcshift · H3 Sampling Headroom",
    "ArcshiftH3EncoderHeadroom": "Arcshift · H3 Encoder Headroom",
    "ArcshiftH3UnloadTextEncoder": "Arcshift · H3 Unload Text Encoder",
    "ArcshiftH3UnloadModel": "Arcshift · H3 Unload Model",
    "ArcshiftH3RifeTiming": "Arcshift · H3 RIFE Timing",
    "ArcshiftH3DialoguePreview": "Arcshift · H3 Dialogue Preview",
    "ArcshiftH3TakeTiming": "Arcshift · H3 Take Timing",
    "ArcshiftH3ImportClip": "Arcshift · H3 Import Clip",
    "ArcshiftH3MaskedContext": "Arcshift · H3 Masked Context",
    "ArcshiftH3VideoReference": "Arcshift · H3 Video Reference",
    "ArcshiftH3Identity": "Arcshift · H3 Identity Only",
    "ArcshiftH3ContinueAV": "Arcshift · H3 Continue AV",
    "ArcshiftH3SaveAVState": "Arcshift · H3 Save AV State",
    "ArcshiftH3LoadAVState": "Arcshift · H3 Load AV State",
    "ArcshiftH3TrimContinuation": "Arcshift · H3 Trim Continuation",
}
