"""Visual sources are selected bytes only. Never resolve a path or URL from a learner."""
import base64
from hashlib import sha256
from io import BytesIO
import re
import subprocess
import tempfile
from threading import Timer

from PIL import Image, ImageOps


def _poppler(tool, data, *args):
    try:
        # Bound expansion of compressed text streams before collecting stdout.
        limit = 10 * 1024 * 1024 if tool == "pdftoppm" else 2 * 1024 * 1024
        with tempfile.TemporaryFile() as source:
            source.write(data)
            source.seek(0)
            with subprocess.Popen([tool, *map(str, args)], stdin=source, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, env={"LANG": "C"}) as process:
                timer = Timer(6, process.kill)
                timer.start()
                try:
                    output = process.stdout.read(limit + 1)
                    if len(output) > limit:
                        process.kill()
                        raise ValueError("PDF page exceeds the rendering limit")
                    if process.wait():
                        raise ValueError("PDF page unavailable, protected or timed out")
                    return output
                finally:
                    timer.cancel()
    except FileNotFoundError as exc:
        raise ValueError("PDF preview needs Poppler tools installed on the host") from exc
    except (subprocess.SubprocessError, OSError) as exc:
        raise ValueError("PDF page unavailable, protected or timed out") from exc


def render_source(data, *, page, query, current):
    if not current():
        raise PermissionError
    source = sha256(data).hexdigest()
    pages, text, hits, rotation = 1, "", [], 0
    if data.startswith(b"%PDF-"):
        meta = _poppler("pdfinfo", data, "-f", page, "-l", page, "-").decode(errors="replace")
        count = re.search(r"^Pages:\s+(\d+)", meta, re.M)
        angle = re.search(r"^Page\s+\d+ rot:\s+(\d+)", meta, re.M)
        if not count or not angle or page > int(count[1]):
            raise ValueError("Invalid PDF page")
        pages, rotation = int(count[1]), int(angle[1])
        start = page if not query else (page - 1) // 25 * 25 + 1
        end = page if not query else min(pages, start + 24)
        raw = _poppler("pdftotext", data, "-f", start, "-l", end, "-enc", "UTF-8", "-", "-")
        parts = raw.decode(errors="replace").split("\f")
        text = parts[page - start][:16000] if len(parts) > page - start else ""
        if query:
            hits = [start + i for i, part in enumerate(parts[:end-start+1]) if query.casefold() in part.casefold()]
        if not current():
            raise PermissionError
        data = _poppler("pdftoppm", data, "-f", page, "-l", page, "-singlefile", "-scale-to", 1400, "-png", "-")
    elif page != 1:
        raise ValueError("Images have one page")
    try:
        with Image.open(BytesIO(data), formats=("PNG", "JPEG", "WEBP")) as image:
            if image.width * image.height > 16000000:
                raise ValueError("Source exceeds 16 megapixels")
            image.thumbnail((1400, 1400))
            rendered = ImageOps.exif_transpose(image).convert("RGBA")
            rendered.info.clear()
            output = BytesIO()
            rendered.save(output, format="PNG")
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError("Cannot read the selected image") from exc
    if not current():
        raise PermissionError
    return dict(page=page, pages=pages, text=text, hits=hits, rotation=rotation,
                sourceSha256=source, width=rendered.width, height=rendered.height,
                src="data:image/png;base64," + base64.b64encode(output.getvalue()).decode())
