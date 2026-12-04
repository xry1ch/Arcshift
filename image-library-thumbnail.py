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
        with Image.open(request["path"]) as source:
            source.thumbnail((384, 384), Image.Resampling.LANCZOS)
            image = ImageOps.exif_transpose(source)
            has_alpha = "A" in image.getbands() or "transparency" in image.info
            data = io.BytesIO()
            image.convert("RGBA" if has_alpha else "RGB").save(data, "WEBP", quality=75, method=0)
            encoded = base64.b64encode(data.getvalue()).decode("ascii")
    except (OSError, ValueError, Image.DecompressionBombError):
        pass
    with output:
        print(json.dumps({"id": request["id"], "image": encoded}), flush=True)


with ThreadPoolExecutor(max_workers=4) as pool:
    for line in sys.stdin:
        pool.submit(thumbnail, json.loads(line))
