import base64
import io
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

from PIL import Image, ImageOps


output = Lock()


def thumbnail(request):
    encoded = None
    try:
        cover = request.get("coverData")
        src = io.BytesIO(base64.b64decode(cover)) if cover else request["path"]
        with Image.open(src, formats=["JPEG", "WEBP", "PNG", "AVIF"] if cover else None) as source:
            if cover and source.width * source.height > 24000000:
                raise ValueError("Cover too large")
            source.thumbnail((640, 640) if cover else (384, 384), Image.Resampling.LANCZOS)
            image = ImageOps.exif_transpose(source)
            if cover:
                image = image.convert("RGB")
                for quality in (85, 70, 50, 35):
                    data = io.BytesIO()
                    image.save(data, "JPEG", quality=quality)
                    if data.tell() <= 96 * 1024:
                        break
            else:
                has_alpha = "A" in image.getbands() or "transparency" in image.info
                data = io.BytesIO()
                image.convert("RGBA" if has_alpha else "RGB").save(data, "WEBP", quality=75, method=0)
            encoded = base64.b64encode(data.getvalue()).decode("ascii")
    except (OSError, ValueError, KeyError, Image.DecompressionBombError):
        pass
    with output:
        print(json.dumps({"id": request["id"], "image": encoded}), flush=True)


with ThreadPoolExecutor(max_workers=4) as pool:
    for line in sys.stdin:
        pool.submit(thumbnail, json.loads(line))
