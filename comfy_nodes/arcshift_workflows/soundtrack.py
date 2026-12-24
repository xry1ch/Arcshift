"""Enhance speech and optionally replace the background before video approval."""
import json
import math
import os
import shutil
import tempfile
from dataclasses import replace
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
from comfy_api.latest import InputImpl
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
        raise ValueError("Could not read the video.")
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
                raise ValueError("The video has no audio to enhance.")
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
        length = audio_length(source)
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


def audio_length(source):
    stream = source.streams.video[0]
    duration = stream.duration * stream.time_base if stream.duration else (source.duration or 0) / av.time_base
    length = round(duration * RATE)
    if not RATE // 2 <= length <= 256 * 16 * RATE:
        raise ValueError("Choose a video between 0.5 and 4096 seconds long.")
    if not source.streams.audio:
        raise ValueError("The video has no audio to enhance.")
    return length


def _saved_video_path(filename, subfolder):
    root = Path(folder_paths.get_output_directory()).resolve()
    relative = Path(subfolder) / filename
    if relative.anchor or ".." in relative.parts or ":" in str(relative) or relative.suffix.lower() != ".mp4":
        raise ValueError("Choose a saved MP4 clip.")
    path = (root / relative).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("The original video is no longer available.")
    return path


class ArcshiftLastVideoFrame:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"filename": ("STRING",), "subfolder": ("STRING", {"default": ""})}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "load"
    CATEGORY = "Arcshift/Video"

    def load(self, filename, subfolder):
        with av.open(str(_saved_video_path(filename, subfolder))) as clip:
            stream = clip.streams.video[0]
            if stream.duration:
                # Seek to the preceding keyframe, then decode through the final displayed frame.
                clip.seek((stream.start_time or 0) + stream.duration - 1, stream=stream, backward=True)
            last = None
            for frame in clip.decode(stream):
                mm.throw_exception_if_processing_interrupted()
                last = frame
            if last is None:
                raise ValueError("The selected video has no readable frames.")
            return (torch.from_numpy(last.to_ndarray(format="rgb24")).float().div_(255).unsqueeze(0),)


class ArcshiftEnhanceVideoAudio:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"level": ("FLOAT", {"min": 0, "max": 1}), "follow_motion": ("BOOLEAN",),
                             "description": ("STRING",), "seed": ("INT", {"min": 0, "max": 2**53 - 1})},
                "optional": {"video": ("VIDEO",), "filename": ("STRING",), "subfolder": ("STRING",),
                             "model": ("MMAUDIO_MODEL",), "features": ("MMAUDIO_FEATUREUTILS",)}}

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "enhance"
    CATEGORY = "Arcshift/Video"

    def enhance(self, level, follow_motion, description, seed, video=None, filename="", subfolder="",
                model=None, features=None):
        options = dict(level=level, follow_motion=follow_motion, description=description,
                       seed=seed, model=model, features=features)
        if video is not None:
            path = video.get_stream_source()
            # Uploaded containers may have video codecs that MP4 cannot remux.
            with av.open(path) as source:
                length = audio_length(source)
                passthrough = source.streams.video[0].codec_context.name == "h264"
            if not passthrough:
                track = torch.cat([chunk for _, chunk in soundtrack(path, length, **options)])
                audio = {"waveform": track.repeat(1, 2, 1), "sample_rate": RATE}
                return (InputImpl.VideoFromComponents(replace(video.get_components(), audio=audio),
                        bit_depth=video.get_bit_depth(), color_space=video.get_color_space()),)
        else:
            path = _saved_video_path(filename, subfolder)
        temp = tempfile.TemporaryDirectory(prefix="arcshift-audio-")
        try:
            preview = str(Path(temp.name) / "enhanced.mp4")
            with av.open(preview, "w") as output:
                remux(path, output, options)
            result = InputImpl.VideoFromFile(preview)
            result._arcshift_audio = temp
            return (result,)
        except Exception:
            temp.cleanup()
            raise


class ArcshiftSaveEnhancedAudio:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",), "filename_prefix": ("STRING", {"default": "EnhancedAudio"}),
                             "metadata": ("BOOLEAN", {"default": True})},
                "hidden": {"prompt": "PROMPT"}}

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "save"
    CATEGORY = "Arcshift/Video"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def save(self, video, filename_prefix, metadata, prompt=None):
        path = Path(video._arcshift_audio.name) / "enhanced.mp4"
        root = folder_paths.get_output_directory()
        folder, name, counter, output_folder, _ = folder_paths.get_save_image_path(filename_prefix, root)
        result = f"{name}_{counter:05}_.mp4"
        temporary = Path(folder) / f".arcshift-{uuid4().hex}.tmp"
        try:
            if metadata and prompt:
                with av.open(str(path)) as source, av.open(str(temporary), "w", format="mp4") as output:
                    output.metadata["comment"] = json.dumps(prompt)
                    streams = [output.add_stream_from_template(stream) for stream in source.streams]
                    for packet in source.demux():
                        if packet.dts is not None:
                            packet.stream = streams[packet.stream.index]
                            output.mux(packet)
            else:
                shutil.copyfile(path, temporary)
            os.replace(temporary, Path(folder) / result)
        finally:
            temporary.unlink(missing_ok=True)
        return {"ui": {"images": [{"filename": result, "subfolder": output_folder, "type": "output"}]}}


NODE_CLASS_MAPPINGS = {"ArcshiftLastVideoFrame": ArcshiftLastVideoFrame,
                       "ArcshiftEnhanceVideoAudio": ArcshiftEnhanceVideoAudio,
                       "ArcshiftSaveEnhancedAudio": ArcshiftSaveEnhancedAudio}
