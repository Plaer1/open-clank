"""Validate learner drawings before retaining them in an answer."""
import base64
from io import BytesIO

from PIL import Image


def validate_drawing(value: dict) -> dict:
    prefix = "data:image/png;base64,"
    if not isinstance(value, dict) or value.get("kind") != "drawing":
        raise ValueError("Expected a drawing")
    data, revision = value.get("data_url"), value.get("revision")
    if type(revision) is not int or not 0 < revision < 2**31:
        raise ValueError("Invalid drawing revision")
    if not isinstance(data, str) or len(data) > 1_500_000 or not data.startswith(prefix):
        raise ValueError("Invalid drawing data")
    try:
        raw = base64.b64decode(data[len(prefix):], validate=True)
        if not raw.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82"):
            raise ValueError("Incomplete PNG")
        with Image.open(BytesIO(raw), formats=["PNG"]) as image:
            if image.size != (640, 400) or image.is_animated:
                raise ValueError("Invalid dimensions")
            clean = Image.new("RGBA", image.size)
            clean.paste(image)
            output = BytesIO()
            clean.save(output, format="PNG")
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("Invalid drawing image") from exc
    return {"kind": "drawing", "revision": revision,
            "data_url": prefix + base64.b64encode(output.getvalue()).decode("ascii")}
