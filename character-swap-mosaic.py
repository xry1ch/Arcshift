import io
import sys

from PIL import Image


def read_exact(source, length):
    data = source.read(length)
    if len(data) != length:
        raise ValueError("Incomplete identity photo data")
    return data


def read_photos(source):
    count = int.from_bytes(read_exact(source, 4), "big")
    if not 2 <= count <= 6:
        raise ValueError("Expected two to six identity photos")
    lengths = [int.from_bytes(read_exact(source, 4), "big") for _ in range(count)]
    photos = []
    for length in lengths:
        if not 0 < length <= 5 * 1024 * 1024:
            raise ValueError("Invalid identity photo length")
        with Image.open(io.BytesIO(read_exact(source, length)), formats=["PNG"]) as image:
            if not (16 <= image.width <= 1024 and 16 <= image.height <= 1024):
                raise ValueError("Invalid identity photo dimensions")
            photos.append(image.convert("RGBA"))
    return photos


def build_mosaic(photos):
    columns = 2 if len(photos) in (2, 4) else 3
    rows = [photos[start:start + columns] for start in range(0, len(photos), columns)]
    width = sum(max(photo.width for photo in photos[column::columns]) for column in range(columns))
    heights = [max(photo.height for photo in row) for row in rows]
    mosaic = Image.new("RGB", (width, sum(heights)), (238, 238, 238))
    top = 0
    for row, height in zip(rows, heights):
        # Share the spare width between photos that can grow within the row height.
        extra_widths = [photo.width * height // photo.height - photo.width for photo in row]
        spare_width = width - sum(photo.width for photo in row)
        growth = min(1, spare_width / max(1, sum(extra_widths)))
        widths = [photo.width + int(extra * growth) for photo, extra in zip(row, extra_widths)]

        x = (width - sum(widths)) // 2
        for photo, tile_width in zip(row, widths):
            tile_height = round(photo.height * tile_width / photo.width)
            if tile_width != photo.width:
                photo = photo.resize((tile_width, tile_height), Image.Resampling.LANCZOS)
            y = top + (height - tile_height) // 2
            mosaic.paste(photo, (x, y), photo.getchannel("A"))
            x += tile_width
        top += height
    return mosaic


def main():
    try:
        photos = read_photos(sys.stdin.buffer)
    except (OSError, ValueError, Image.DecompressionBombError):
        return 2
    build_mosaic(photos).save(sys.stdout.buffer, format="PNG")
    return 0


if __name__ == "__main__":
    sys.exit(main())
