"""Render a cut from saved H3 states with one H.264/AAC encode."""
import json
import os
from fractions import Fraction
from pathlib import Path
from uuid import uuid4

import av
import folder_paths
import comfy.model_management
import nodes
from comfy_extras.nodes_audio import VAEDecodeAudio

from .h3_continuation import (ArcshiftH3LoadAVState, ArcshiftH3TrimContinuation, CATEGORY,
                              CONTEXT_LENGTHS, FPS, STATE_KEY, protected_context)


class ArcshiftH3RenderSequence:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"vae": ("VAE",), "audio_vae": ("VAE",), "clips": ("STRING",),
                             "filename_prefix": ("STRING", {"default": "VideoSequence"}),
                             "metadata": ("BOOLEAN", {"default": True})},
                "hidden": {"prompt": "PROMPT"}}

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "render"
    CATEGORY = CATEGORY

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def render(self, vae, audio_vae, clips, filename_prefix, metadata, prompt=None):
        clips = json.loads(clips)
        if not isinstance(clips, list) or not 2 <= len(clips) <= 256:
            raise ValueError("Select a sequence of 2 to 256 approved clips.")
        replace = []
        for i, clip in enumerate(clips):
            trim = clip["trim"]
            if trim not in CONTEXT_LENGTHS and (i or trim != 0):
                raise ValueError("Invalid H3 context length.")
            # Keep original audio through the cut. For Blend, use the new
            # sampler's picture from the first unlocked token onwards.
            replace.append(trim - protected_context(trim)[1] if i and clip["blend"] else 0)
        replace.append(0)
        folder, name, counter, subfolder, _ = folder_paths.get_save_image_path(
            filename_prefix, folder_paths.get_output_directory())
        filename = f"{name}_{counter:05}_.mp4"
        temporary = Path(folder) / f".arcshift-{uuid4().hex}.tmp"
        try:
            with av.open(str(temporary), mode="w", format="mp4") as output:
                if metadata and prompt:
                    output.metadata["comment"] = json.dumps(prompt)
                self._encode(output, vae, audio_vae, clips, replace)
            os.replace(temporary, Path(folder) / filename)
        finally:
            temporary.unlink(missing_ok=True)
        return {"ui": {"images": [{"filename": filename, "subfolder": subfolder, "type": "output"}]}}

    def _encode(self, output, vae, audio_vae, clips, replace):
        video = output.add_stream("libx264", rate=FPS)
        video.pix_fmt = "yuv420p"
        video.options = {"crf": "10"}
        audio = output.add_stream("aac", rate=32000)
        audio.layout = "stereo"
        frame_pts = sample_pts = 0
        for i, clip in enumerate(clips):
            comfy.model_management.throw_exception_if_processing_interrupted()
            latent, = ArcshiftH3LoadAVState().load(clip["checkpoint"])
            meta, trim = latent[STATE_KEY], clip["trim"]
            if not i:
                video.width, video.height = meta["width"], meta["height"]
                profile = meta["model_id"]
                end = meta["timeline_frames"] - meta["frame_count"] + trim
            if (meta["model_id"] != profile or (meta["width"], meta["height"]) != (video.width, video.height)
                    or end + meta["frame_count"] - trim != meta["timeline_frames"]):
                raise ValueError("These H3 clips do not share the same canvas, model and timeline.")
            timing = {**meta, "trim_frames": trim, "timeline_start": end, "timeline_end": meta["timeline_frames"]}
            end = timing["timeline_end"]
            images, = nodes.VAEDecode().decode(vae, latent)
            sound = VAEDecodeAudio.execute(audio_vae, latent).result[0]
            _, sound = ArcshiftH3TrimContinuation().trim(images, timing, sound, copy_images=False)
            if sound["sample_rate"] != 32000:
                raise ValueError("Select the original 32 kHz H3 audio VAE.")
            samples = sound["waveform"][0].float().cpu().contiguous().numpy()
            start = trim - replace[i]
            # A one-second extension can be shorter than the next Blend tail.
            replace[i + 1] = min(replace[i + 1], len(images) - start)
            stop = len(images) - replace[i + 1]
            for index in range(start, stop):
                if frame_pts % FPS == 0:
                    comfy.model_management.throw_exception_if_processing_interrupted()
                frame = av.VideoFrame.from_ndarray((images[index, ..., :3] * 255).clamp(0, 255).byte().cpu().numpy(), format="rgb24")
                frame.pts = frame_pts
                frame_pts += 1
                output.mux(video.encode(frame))
            del images
            block = av.AudioFrame.from_ndarray(samples, format="fltp", layout="stereo")
            block.sample_rate, block.pts, block.time_base = 32000, sample_pts, Fraction(1, 32000)
            sample_pts += block.samples
            output.mux(audio.encode(block))
        output.mux(video.encode())
        output.mux(audio.encode())


NODE_CLASS_MAPPINGS = {"ArcshiftH3RenderSequence": ArcshiftH3RenderSequence}
NODE_DISPLAY_NAME_MAPPINGS = {"ArcshiftH3RenderSequence": "Arcshift · H3 Render Sequence"}
