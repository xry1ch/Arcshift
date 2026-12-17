"""Enhance an approved H3 clip or Director render, copying the original video packets."""
import json
import math
import os
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import av
import folder_paths
import nodes
import torch
from comfy import model_management as mm
from comfy.utils import ProgressBar
from torchaudio.functional import resample

from .h3_continuation import _clip_audio, _sample_frames

RATE = 48000
OVERLAP = RATE // 2


def windows(length):
    # Balance the windows so even a short final section has context on both sides.
    count = max(1, math.ceil((length - OVERLAP) / (8 * RATE - OVERLAP)))
    for i in range(count):
        start = i * (length - OVERLAP) // count
        yield start, (i + 1) * (length - OVERLAP) // count + OVERLAP


def clearvoice():
    try:
        from clearvoice.models.mossformer2_se.mossformer2_se_wrapper import MossFormer2_SE_48K
        from clearvoice.utils.decode import decode_one_audio_mossformer2_se_48k
    except ImportError as error:
        raise RuntimeError(f"Install ClearVoice in ComfyUI's Python environment. {error}") from error
    weights = Path(folder_paths.models_dir) / "clearvoice" / "MossFormer2_SE_48K" / "last_best_checkpoint.pt"
    if not weights.is_file():
        raise ValueError("Install MossFormer2_SE_48K in ComfyUI/models/clearvoice.")
    args = SimpleNamespace(sampling_rate=RATE, win_type="hamming", win_len=1920, win_inc=384,
                           fft_len=1920, num_mels=60, one_time_decode_length=20)
    device = mm.get_torch_device()
    model = MossFormer2_SE_48K(args).model
    state = torch.load(weights, map_location="cpu", weights_only=True)
    model.load_state_dict({k.removeprefix("module."): v for k, v in state.get("model", state).items()})
    model.eval().to(device)

    def enhance(audio):
        mono = audio["waveform"][0].mean(0, keepdim=True)
        samples = resample(mono, audio["sample_rate"], RATE).numpy()
        return torch.from_numpy(decode_one_audio_mossformer2_se_48k(model, device, samples, args)).flatten()

    return enhance


def frames(path, begin, duration):
    # MMAudio's sync encoder consumes 25 fps, regardless of the H3 frame rate.
    with av.open(str(path)) as source:
        if begin:
            source.seek(round(begin * av.time_base))
        count = math.ceil(duration * 25)
        images = [torch.from_numpy(frame.to_ndarray(width=384, height=384, format="rgb24"))
                  for frame in _sample_frames(source, begin, count, fps=25)]
    if not images:
        raise ValueError("Could not read the approved video.")
    images.extend([images[-1]] * (count - len(images)))
    return torch.stack(images).float().div_(255)


def fit(samples, length):
    return torch.nn.functional.pad(samples[:length], (0, max(0, length - samples.numel())))


def mix_audio(voice, effects, level):
    # Short windows keep the background below speech even after a long pause.
    def loudness(track):
        return track.unfold(0, RATE // 5, RATE // 10).square().mean(-1).max().sqrt().item()

    gain = level * max(loudness(voice), 0.015) / max(loudness(effects), 0.001)
    return voice.add(effects, alpha=min(gain, 4))


def soundtrack(path, length, level, follow_motion, description, seed, model, features):
    enhance = clearvoice()
    sampler = nodes.NODE_CLASS_MAPPINGS["MMAudioSampler"]() if level else None
    sections = list(windows(length))
    progress = ProgressBar(len(sections))
    tail = None
    fade = torch.linspace(0, 1, OVERLAP)
    with av.open(str(path)) as source:
        for i, (start, end) in enumerate(sections):
            mm.throw_exception_if_processing_interrupted()
            begin, duration = start / RATE, (end - start) / RATE
            audio = _clip_audio(source, begin, duration)
            if audio is None:
                raise ValueError("The saved video has no audio to enhance.")
            samples = fit(enhance(audio), end - start)
            if sampler:
                effects, = sampler.sample(mmaudio_model=model, feature_utils=features, seed=seed + i,
                    duration=duration, steps=25, cfg=4.5, prompt=description,
                    negative_prompt="speech, voices, talking, music, singing", mask_away_clip=False,
                    force_offload=True, images=frames(path, begin, duration) if follow_motion else None)
                background = resample(effects["waveform"].cpu().flatten(), effects["sample_rate"], RATE)
                samples = mix_audio(samples, fit(background, end - start), level)
            peak = samples.abs().max().item()
            if not math.isfinite(peak):
                raise ValueError("Could not produce a usable audio track.")
            samples.div_(max(1, peak / 0.96))
            if tail is not None:
                samples[:OVERLAP] = torch.lerp(tail, samples[:OVERLAP], fade)
            tail = samples[-OVERLAP:] if end < length else None
            yield start, samples[:-OVERLAP] if tail is not None else samples
            progress.update(1)


def remux(path, output, options):
    with av.open(str(path)) as source:
        stream = source.streams.video[0]
        length = round(stream.duration * stream.time_base * RATE)
        if length < RATE // 2 or length > 256 * 16 * RATE:
            raise ValueError("Choose a saved H3 clip or Director sequence.")
        picture = output.add_stream_from_template(stream)
        sound = output.add_stream("aac", rate=RATE)
        sound.layout = "stereo"
        sound.bit_rate = 192000
        packets = source.demux(stream)
        for start, samples in soundtrack(path, length, **options):
            frame = av.AudioFrame.from_ndarray(samples.repeat(2, 1).numpy(), format="fltp", layout="stereo")
            frame.sample_rate, frame.pts, frame.time_base = RATE, start, Fraction(1, RATE)
            output.mux(sound.encode(frame))
            for packet in packets:
                if packet.dts is None:
                    continue
                time = packet.dts * packet.time_base
                packet.stream = picture
                output.mux(packet)
                if start + len(samples) < length and time * RATE >= start + len(samples):
                    break
        output.mux(sound.encode())


class ArcshiftEnhanceAudio:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"filename": ("STRING",), "subfolder": ("STRING", {"default": ""}),
                             "level": ("FLOAT", {"min": 0, "max": 1}), "follow_motion": ("BOOLEAN",),
                             "description": ("STRING",), "seed": ("INT", {"min": 0, "max": 2**53 - 1}),
                             "filename_prefix": ("STRING", {"default": "EnhancedAudio"}),
                             "metadata": ("BOOLEAN", {"default": True})},
                "optional": {"model": ("MMAUDIO_MODEL",), "features": ("MMAUDIO_FEATUREUTILS",)},
                "hidden": {"prompt": "PROMPT"}}

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "save"
    CATEGORY = "Arcshift/Video"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def save(self, filename, subfolder, level, follow_motion, description, seed, filename_prefix,
             metadata, model=None, features=None, prompt=None):
        root = Path(folder_paths.get_output_directory()).resolve()
        relative = Path(subfolder) / filename
        if relative.anchor or ".." in relative.parts or ":" in str(relative) or relative.suffix.lower() != ".mp4":
            raise ValueError("Choose a saved MP4 clip.")
        path = (root / relative).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError("The original video is no longer available.")
        folder, name, counter, output_folder, _ = folder_paths.get_save_image_path(filename_prefix, str(root))
        result = f"{name}_{counter:05}_.mp4"
        temporary = Path(folder) / f".arcshift-{uuid4().hex}.tmp"
        try:
            with av.open(str(temporary), mode="w", format="mp4") as output:
                if metadata and prompt:
                    output.metadata["comment"] = json.dumps(prompt)
                remux(path, output, dict(level=level, follow_motion=follow_motion, description=description,
                                         seed=seed, model=model, features=features))
            os.replace(temporary, Path(folder) / result)
        finally:
            temporary.unlink(missing_ok=True)
        return {"ui": {"images": [{"filename": result, "subfolder": output_folder, "type": "output"}]}}


NODE_CLASS_MAPPINGS = {"ArcshiftEnhanceAudio": ArcshiftEnhanceAudio}
