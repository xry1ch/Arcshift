"""Video effects with bounded interpolation batches, watermarking and transitions."""

import json
import math
import tempfile
from collections import deque
from dataclasses import replace
from fractions import Fraction
from pathlib import Path

import numpy as np
import torch


def _shots(frames, strength):
    """Smooth global exposure over five frames, stopping at scene boundaries."""
    import cv2

    pending = deque()
    history = deque(maxlen=2)
    last = None

    def emit():
        frame, level, cut = pending.popleft()
        if strength:
            levels = [*history, level, *(item[1] for item in pending)]
            weights = (1, 2, 2, 2, 1)[2 - len(history):3 + len(pending)]
            change = np.clip(np.average(levels, weights=weights) - level, -0.12, 0.12)
            gain = 1 + np.clip(change / max(level, 0.08), -0.3, 0.3) * strength / 100
            frame = np.clip(frame * np.float32(gain), 0, 1)
            history.append(level)
        return frame, cut

    for frame in frames:
        thumb = cv2.resize(frame, (48, 32), interpolation=cv2.INTER_AREA)
        level = float(cv2.cvtColor(thumb, cv2.COLOR_RGB2GRAY).mean())
        cut = last is None or float(np.abs(thumb - last).mean()) > 0.23
        if cut:
            while pending:
                yield emit()
            history.clear()
        last = thumb
        pending.append((frame, level, cut))
        if not strength or len(pending) == 3:
            yield emit()
    while pending:
        yield emit()


def _rife(frames, multiplier):
    import nodes

    node = nodes.NODE_CLASS_MAPPINGS.get("RIFE VFI")
    if node is None:
        raise RuntimeError("Install ComfyUI Frame Interpolation with RIFE VFI and rife49.pth.")
    result, = getattr(node(), node.FUNCTION)(
        frames=torch.from_numpy(np.stack(frames)), ckpt_name="rife49.pth", multiplier=multiplier,
        clear_cache_after_n_frames=100, fast_mode=True, ensemble=False, scale_factor=1.0,
    )
    if len(result) != (len(frames) - 1) * multiplier + 1:
        raise RuntimeError("RIFE returned an unexpected number of frames.")
    return result.cpu().numpy()


def _interpolate(frames, ratio):
    # Keep one shared endpoint between batches. Work on one global timeline
    # so fractional rates, short shots and cuts never accumulate rounding error.
    if ratio == 1:
        yield from frames
        return
    multiplier = ratio.numerator if ratio.numerator <= 12 else max(6, math.ceil(ratio))
    start = index = 0
    batch = []
    first = True

    def flush(ending):
        nonlocal start, index, first
        pairs = len(batch) - 1
        samples = _rife(batch, multiplier) if pairs else batch
        until = round((start + pairs + 1) * ratio) if ending else math.ceil((start + pairs) * ratio)
        while index < until:
            offset = round((index / ratio - start) * multiplier)
            yield samples[min(offset, len(samples) - 1)], first
            first = False
            index += 1
        start += pairs + int(ending)

    for frame, cut in frames:
        if cut and batch:
            yield from flush(True)
            batch.clear()
            first = True
        batch.append(frame)
        # Bound intermediate RGB tensors even for high-resolution clips.
        limit = max(1, min(24, 24_000_000 // (frame.shape[0] * frame.shape[1] * multiplier)))
        if len(batch) > limit:
            yield from flush(False)
            batch = [frame]
    if batch:
        yield from flush(True)


def _blur(frame, previous, shutter):
    """Integrate a centered shutter along local motion vectors."""
    import cv2

    h, w = frame.shape[:2]
    scale = min(1.0, 640 / max(w, h))
    size = (max(1, round(w * scale)), max(1, round(h * scale)))
    gray = cv2.cvtColor(cv2.resize(frame, size, interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY) * 255
    if previous is None:
        return frame, gray
    flow = cv2.calcOpticalFlowFarneback(gray, previous, None, 0.5, 3, 15, 3, 5, 1.2, 0)
    flow = cv2.resize(flow, (w, h)) * (shutter / (360 * scale))
    y, x = np.indices((h, w), dtype=np.float32)
    result = frame.copy()
    for t in (-0.5, -0.25, 0.25, 0.5):
        result += cv2.remap(frame, x + flow[:, :, 0] * t, y + flow[:, :, 1] * t,
                            cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return result * 0.2, gray


def _color_grade(recipe, eight_bit):
    import cv2

    if len(recipe) > 16384:
        raise ValueError("Invalid Color Suite settings.")
    settings = json.loads(recipe)
    curves = np.asarray(settings["curves"], dtype=np.float32) / 65535
    matrix = np.asarray(settings["matrix"], dtype=np.float32)
    vibrance, mix, vignette = (float(settings[key]) for key in ("vibrance", "mix", "vignette"))
    if (curves.shape != (768,) or not np.all((curves >= 0) & (curves <= 1))
            or matrix.shape != (3, 3) or not np.all(np.abs(matrix) <= 5)
            or not -1 <= vibrance <= 1 or not 0 <= mix <= 1 or not 0 <= vignette <= 1):
        raise ValueError("Invalid Color Suite settings.")
    curves = curves.reshape(256, 1, 3)
    levels = np.linspace(0, 1, 256)
    gain = None

    def apply(frame):
        nonlocal gain
        rgb = frame[..., :3]
        if eight_bit:
            mapped = cv2.LUT(np.rint(rgb * 255).clip(0, 255).astype(np.uint8), curves)
        else:
            mapped = np.empty_like(rgb)
            for channel in range(3):
                mapped[..., channel] = np.interp(rgb[..., channel], levels, curves[:, 0, channel])
        result = cv2.transform(mapped, matrix)
        if vibrance:
            r, g, b = cv2.split(result)
            luma = r * 0.2126 + g * 0.7152 + b * 0.0722
            chroma = cv2.max(cv2.max(r, g), b) - cv2.min(cv2.min(r, g), b)
            boost = vibrance * np.maximum(0, 1 - chroma)
            result += (result - luma[..., None]) * boost[..., None]
        if vignette:
            if gain is None:
                h, w = rgb.shape[:2]
                x = (np.arange(w, dtype=np.float32) + 0.5) / w - 0.5
                y = (np.arange(h, dtype=np.float32) + 0.5) / h - 0.5
                gain = 1 - vignette * 4 * (y[:, None] ** 2 + x ** 2) ** 2
            result *= gain[..., None]
        np.clip(result, 0, 1, out=result)
        if mix != 1:
            result = cv2.addWeighted(rgb, 1 - mix, result, mix, 0)
        if frame.shape[-1] == 4:
            return np.concatenate((result, frame[..., 3:]), axis=-1)
        return result

    return apply


def _process(frames, ratio, deflicker, shutter, grain, seed, grade=None):
    rng = np.random.default_rng(seed)
    previous = None
    shots = _shots(frames, deflicker) if deflicker or shutter or ratio != 1 else ((frame, False) for frame in frames)
    for frame, cut in _interpolate(shots, ratio):
        if shutter:
            frame, previous = _blur(frame, None if cut else previous, shutter)
        if grade:
            frame = grade(frame)
        if grain:
            noise = rng.standard_normal((*frame.shape[:2], 1), dtype=np.float32)
            frame = np.clip(frame + noise * (grain * 0.0007), 0, 1)
        yield frame


def _stream(source, rate, process, optimize_crf, output_size=None):
    """Process RGB24 frames one at a time and remux the original AAC packets."""
    import av
    from comfy_api.latest import InputImpl

    picture = source.streams.video[0]
    sound = next(iter(source.streams.audio), None)
    temp = tempfile.TemporaryDirectory(prefix="arcshift-effects-")
    path = str(Path(temp.name) / "video.mp4")
    try:
        with av.open(path, "w") as output:
            encoder = output.add_stream("libx264", rate=rate)
            encoder.width, encoder.height = output_size or (picture.width, picture.height)
            encoder.pix_fmt = "yuv420p" if not (encoder.width % 2 or encoder.height % 2) else "yuv444p"
            encoder.options = {"crf": str(optimize_crf or 15), "preset": "slow" if optimize_crf else "veryfast"}
            audio = output.add_stream_from_template(sound) if sound else None

            def read():
                for packet in source.demux():
                    if packet.stream == picture:
                        for item in packet.decode():
                            yield item.to_ndarray(format="rgb24")
                    elif sound and packet.stream == sound and packet.dts is not None:
                        packet.stream = audio
                        output.mux(packet)

            for index, rgb in enumerate(process(read())):
                frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
                frame.pts = index
                frame.time_base = 1 / rate
                output.mux(encoder.encode(frame))
            output.mux(encoder.encode())
        result = InputImpl.VideoFromFile(path)
        result._arcshift_temp = temp
        result._arcshift_optimized_crf = optimize_crf
        return result
    except BaseException:
        temp.cleanup()
        raise


POSITIONS = ["top-left", "top-center", "top-right", "middle-left", "center",
             "middle-right", "bottom-left", "bottom-center", "bottom-right"]
MARK_INPUTS = {"logo": ("IMAGE",), "position": (POSITIONS, {"default": "bottom-right"}),
               "size": ("INT", {"min": 1, "max": 100, "default": 15})}


def _watermark(logo, position, size, height, width, offset=0):
    # Resize premultiplied colors once, so transparent borders don't bleed.
    mark = logo[0].float().clone()
    mark[..., :3] *= mark[..., 3:4]
    h, w = mark.shape[:2]
    scale = min(width * size / 100 / w, height / h)
    w, h = max(1, round(w * scale)), max(1, round(h * scale))
    mark = torch.nn.functional.interpolate(mark.movedim(-1, 0)[None], (h, w),
                                            mode="bilinear", antialias=True)[0].movedim(0, -1)
    row, col = divmod(POSITIONS.index(position), 3)
    pad = round(min(height, width) * 0.02)

    def coordinate(space, anchor):
        center = space // 2
        gap = min(pad, center)
        start = (gap, center, space - gap)[anchor]
        return (start * (100 - offset) + center * offset + 50) // 100

    x, y = coordinate(width - w, col), coordinate(height - h, row)
    rgb, alpha = mark[..., :3], mark[..., 3:4]

    def apply(image):
        area = image[..., y:y+h, x:x+w, :]
        if area.shape[-1] == 4:
            background = area[..., 3:] * (1 - alpha)
            opacity = alpha + background
            area[..., :3] = (rgb + area[..., :3] * background) / opacity.clamp_min(1e-8)
            area[..., 3:] = opacity
        else:
            area.copy_(rgb + area * (1 - alpha))

    return apply


OFFSET_INPUT = {"offset": ("INT", {"min": 0, "max": 100, "default": 0})}
TRANSITION_INPUTS = {
    f"{edge}_{key}": spec
    for edge in ("start", "end")
    for key, spec in {
        "seconds": ("FLOAT", {"min": 0, "max": 30, "step": 0.1, "default": 0}),
        "black": ("INT", {"min": 0, "max": 100, "default": 0}),
        "blur": ("INT", {"min": 0, "max": 100, "default": 0}),
    }.items()
}


def _transition(frame, distance, duration, black, blur):
    t = 1 - distance / duration
    strength = t * t * (3 - 2 * t) / 100
    if black == 100 and distance == 0:
        return np.zeros_like(frame)
    if blur:
        import cv2

        h, w = frame.shape[:2]
        sigma = min(h, w) * 0.02 * blur * strength
        # Bound the Gaussian kernel even for 4K footage.
        if sigma > 3:
            size = (max(1, round(w * 3 / sigma)), max(1, round(h * 3 / sigma)))
            small = cv2.resize(frame, size, interpolation=cv2.INTER_AREA)
            frame = cv2.resize(cv2.GaussianBlur(small, (0, 0), 3), (w, h))
        elif sigma > 0.1:
            frame = cv2.GaussianBlur(frame, (0, 0), sigma)
    return frame * (1 - black * strength) if black else frame


class ArcshiftImageWatermark:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",), **MARK_INPUTS}, "optional": OFFSET_INPUT}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "apply"
    CATEGORY = "Arcshift/Image"

    def apply(self, image, logo, position, size, offset=0):
        output = image.clone()
        _watermark(logo.to(image.device), position, size, *image.shape[1:3], offset)(output)
        return (output,)


class ArcshiftVideoEffects:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",), "deflicker": ("INT", {"min": 0, "max": 100}),
            "fps": ([0, 30, 48, 60],), "shutter": ("INT", {"min": 0, "max": 360}),
            "grain": ("INT", {"min": 0, "max": 100}), "seed": ("INT", {"min": 0, "max": 2**53 - 1}),
        }, "optional": {**MARK_INPUTS, **OFFSET_INPUT, **TRANSITION_INPUTS, "color_grade": ("STRING", {"default": ""}),
                        "optimize_crf": ("INT", {"default": 0, "min": 0, "max": 51})}}

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "apply"
    CATEGORY = "Arcshift/Video"

    def apply(self, video, deflicker, fps, shutter, grain, seed, logo=None, position="bottom-right", size=15, offset=0,
              start_seconds=0, start_black=0, start_blur=0, end_seconds=0, end_black=0, end_blur=0, color_grade="",
              optimize_crf=0):
        import av
        from comfy_api.latest import InputImpl
        from comfy.model_management import throw_exception_if_processing_interrupted
        from comfy.utils import ProgressBar

        original = Fraction(video.get_frame_rate())
        rate = Fraction(fps) if fps else original
        if original <= 0 or rate < original:
            raise ValueError(f"Choose a frame rate above {float(original):g} fps or turn off Frame Interpolation.")
        ratio = rate / original

        def process(frames):
            count = max(1, round(frame_count * ratio))
            progress = ProgressBar(count)
            start = start_seconds * float(rate)
            end = end_seconds * float(rate)
            # Fit overlapping transitions proportionally, leaving a clear frame between them.
            if count > 1 and start + end > count - 1:
                split = round((count - 1) * start / (start + end))
                start = max(1, split) if start else 0
                end = max(1, count - 1 - split) if end else 0
            stamp = None
            if deflicker or fps or shutter or grain or color_grade:
                grade = _color_grade(color_grade, video.get_bit_depth() == 8) if color_grade else None
                frames = _process(frames, ratio, deflicker, shutter, grain, seed, grade)
            for index, frame in enumerate(frames):
                throw_exception_if_processing_interrupted()
                if logo is not None:
                    if stamp is None:
                        stamp = _watermark(logo.cpu(), position, size, *frame.shape[:2], offset)
                    frame = frame.copy()
                    stamp(torch.from_numpy(frame))
                if index < start:
                    frame = _transition(frame, index, start, start_black, start_blur)
                elif 0 <= count - 1 - index < end:
                    frame = _transition(frame, count - 1 - index, end, end_black, end_blur)
                yield frame
                progress.update(1)

        if (isinstance(video, InputImpl.VideoFromFile) and video.get_bit_depth() == 8
                and not any(video.get_active_trim_window())):
            with av.open(video.get_stream_source()) as source:
                sound = next(iter(source.streams.audio), None)
                decoded = source.decode(video=0)
                first = next(decoded, None)
                if first is None:
                    raise ValueError("This video has no decodable frames.")
                streamable = (not sound or sound.codec_context.name == "aac") and not first.rotation
                frame_count = source.streams.video[0].frames
                if streamable and not frame_count and (start_seconds or end_seconds):
                    # Containers without a frame index can report an estimated duration.
                    frame_count = 1
                    for _ in decoded:
                        throw_exception_if_processing_interrupted()
                        frame_count += 1
                elif not frame_count:
                    frame_count = video.get_frame_count()
            if streamable:
                def process_bytes(frames):
                    for rgb in process(frame.astype(np.float32) / 255 for frame in frames):
                        yield (rgb * 255).round().clip(0, 255).astype(np.uint8)

                with av.open(video.get_stream_source()) as source:
                    return (_stream(source, rate, process_bytes, optimize_crf),)

        # Upscalers return decoded components. Keep their precision and audio.
        components = video.get_components()
        images = components.images
        frame_count = len(images)
        output = images.new_empty((round(len(images) * ratio), *images.shape[1:]), device="cpu")
        for i, frame in enumerate(process(image.cpu().float().numpy() for image in images)):
            output[i].copy_(torch.from_numpy(frame))
        result = replace(components, images=output, frame_rate=rate)
        return (InputImpl.VideoFromComponents(result, bit_depth=video.get_bit_depth(), color_space=video.get_color_space()),)


NODE_CLASS_MAPPINGS = {"ArcshiftVideoEffects": ArcshiftVideoEffects, "ArcshiftImageWatermark": ArcshiftImageWatermark}
NODE_DISPLAY_NAME_MAPPINGS = {"ArcshiftVideoEffects": "Arcshift · Video Effects", "ArcshiftImageWatermark": "Arcshift · Image Watermark"}
