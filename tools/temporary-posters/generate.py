#!/usr/bin/env python3
"""Offline temporary-poster generator.

Reads a minimal JSON job, runs a local stable-diffusion.cpp ``sd-cli``
binary, and composes a Korean title onto the generated image with Pillow.

No network access is performed and no files are written outside the
operator-supplied ``--output`` directory. The final artifact is immutable:
it is published atomically with create-if-absent semantics and is never
overwritten.

Usage:
    python3 generate.py JOB.json --output DIR --sd-cli PATH \
        --model MODEL.safetensors --font FONT.ttf
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import stat
import subprocess
import sys
import tempfile
import unicodedata
from contextlib import contextmanager
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageStat

GENERATOR_VERSION = "1"
SCHEMA_VERSION = 1
MAX_SAFE_INTEGER = 2**53 - 1
MAX_TITLE_LENGTH = 200
MAX_JOB_BYTES = 8192
WIDTH = 512
HEIGHT = 768
# Source rows visible in the centered 16:10 archive card.
CROP_TOP, CROP_BOTTOM = 224, 544
STEPS = 18
CFG_SCALE = "7"
TIMEOUT_SECONDS = 300

POSITIVE_PROMPT = (
    "sophisticated colorful isometric fantasy game environmental key art, "
    "upper focal point, richly detailed magical landscape, vibrant colors, "
    "cinematic lighting, high quality digital painting"
)
NEGATIVE_PROMPT = (
    "text, letters, words, watermark, logo, signature, blurry, low quality, "
    "flat, monochrome, black, dark, deformed, duplicate, cropped, "
    "photograph, 3d render, low detail"
)
TEMPORARY_LABEL_KO = "임시 포스터"


class PosterError(Exception):
    """User-facing, actionable failure."""


def _object_no_duplicates(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key!r}")
        result[key] = value
    return result


def load_job(path: Path) -> tuple[int, str]:
    """Read a bounded regular UTF-8 file and validate the request schema."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), "rb") as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise PosterError("Expected a regular job file.")
        raw = source.read(MAX_JOB_BYTES + 1)
    if len(raw) > MAX_JOB_BYTES:
        raise PosterError(f"Job file exceeds {MAX_JOB_BYTES} bytes.")
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_object_no_duplicates)
    except (ValueError, RecursionError) as exc:
        raise PosterError("Invalid job JSON or UTF-8.") from exc

    if not isinstance(data, dict):
        raise PosterError("Job JSON must be an object.")
    if set(data) != {"schema", "projectId", "title"}:
        raise PosterError("Job JSON must contain exactly: schema, projectId, title.")

    schema = data["schema"]
    if type(schema) is not int or schema != SCHEMA_VERSION:
        raise PosterError("Unsupported job schema.")

    project_id = data["projectId"]
    if type(project_id) is not int or not 1 <= project_id <= MAX_SAFE_INTEGER:
        raise PosterError("projectId must be a positive safe integer.")

    title = data["title"]
    if not isinstance(title, str) or not title.strip():
        raise PosterError("title must be a non-empty string.")
    if len(title) > MAX_TITLE_LENGTH:
        raise PosterError(f"title must be at most {MAX_TITLE_LENGTH} characters.")
    if any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for ch in title):
        raise PosterError("title contains control or surrogate characters.")

    return project_id, title.strip()


def deterministic_seed(project_id: int, title: str) -> int:
    digest = hashlib.sha256(
        f"{GENERATOR_VERSION}:{project_id}:{title}".encode("utf-8")
    ).hexdigest()
    return int(digest[:8], 16) % (2**31)


def title_hash(title: str) -> str:
    return hashlib.sha256(title.encode("utf-8")).hexdigest()[:16]


def artifact_name(project_id: int, title: str) -> str:
    return f"poster-{project_id}-{title_hash(title)}-v{GENERATOR_VERSION}.png"


def validate_generated_image(path: Path) -> Image.Image:
    try:
        with Image.open(path, formats=["PNG"]) as image:
            if image.size != (WIDTH, HEIGHT):
                raise PosterError(f"Expected a {WIDTH}x{HEIGHT} background, got {image.size}.")
            image.verify()
        with Image.open(path, formats=["PNG"]) as image:
            rgb = image.convert("RGB")
    except (ValueError, OSError, SyntaxError) as exc:
        raise PosterError(f"Unreadable generated PNG: {exc}") from exc

    sample = ImageStat.Stat(rgb.resize((32, 48)))
    if max(sample.mean) < 12:
        raise PosterError("Generated image is near-black.")
    if max(sample.var) < 25:
        raise PosterError("Generated image has insufficient variation.")
    return rgb


def wrap_text(draw: ImageDraw.ImageDraw, text: str, font, max_width: int) -> list[str]:
    """Word-aware wrapping, with character fallback for unbroken runs.

    Whitespace is the primary break opportunity. A single word (common
    for Korean titles without spaces) longer than ``max_width`` is
    broken character-by-character so it can never overflow.
    """
    if not text:
        return []
    if max_width <= 0:
        return [text]

    lines: list[str] = []
    words = text.split()

    def break_long_word(word: str) -> list[str]:
        parts: list[str] = []
        current = ""
        for ch in word:
            candidate = current + ch
            if draw.textlength(candidate, font=font) <= max_width or not current:
                current = candidate
            else:
                parts.append(current)
                current = ch
        if current:
            parts.append(current)
        return parts

    current = ""
    for word in words:
        if draw.textlength(word, font=font) > max_width:
            # Flush the pending line, then emit the long word in pieces.
            if current:
                lines.append(current)
                current = ""
            parts = break_long_word(word)
            lines.extend(parts[:-1])
            current = parts[-1] if parts else ""
            continue

        candidate = word if not current else f"{current} {word}"
        if draw.textlength(candidate, font=font) <= max_width:
            current = candidate
        else:
            if current:
                lines.append(current)
            current = word

    if current:
        lines.append(current)
    return lines


def fit_title(
    draw: ImageDraw.ImageDraw,
    title: str,
    font_path: Path,
    max_width: int,
    max_lines: int = 4,
    max_height: int | None = None,
    max_size: int = 44,
    min_size: int = 18,
) -> tuple[ImageFont.FreeTypeFont, list[str]]:
    """Return the largest font (<=44px) whose wrapped title fits.

    Fits both the line count and, when given, the vertical budget so
    the block can never spill above the retained crop band.
    """
    for size in range(max_size, min_size - 1, -1):
        font = ImageFont.truetype(str(font_path), size)
        lines = wrap_text(draw, title, font, max_width)
        if len(lines) > max_lines:
            continue
        if max_height is not None and int(font.size * 1.28) * len(lines) > max_height:
            continue
        return font, lines

    # Smallest size: truncate to max_lines with an ellipsis.
    font = ImageFont.truetype(str(font_path), min_size)
    lines = wrap_text(draw, title, font, max_width)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        last = lines[-1]
        while last and draw.textlength(last + "…", font=font) > max_width:
            last = last[:-1]
        lines[-1] = last.rstrip() + "…"
    return font, lines


def compose(base: Image.Image, title: str, font_path: Path) -> Image.Image:
    canvas = base.convert("RGBA")
    # A soft veil behind the title fades away in both directions on the full poster.
    grad_top, grad_peak, grad_end = CROP_TOP + 45, CROP_BOTTOM - 54, HEIGHT - 24
    overlay = Image.new("RGBA", canvas.size)
    grad_draw = ImageDraw.Draw(overlay)
    for y in range(grad_top, grad_end):
        t = min((y - grad_top) / (grad_peak - grad_top), (grad_end - y) / (grad_end - grad_peak))
        eased = t * t * (3.0 - 2.0 * t)
        grad_draw.line([(0, y), (WIDTH, y)], fill=(0, 0, 0, round(188 * eased)))

    canvas = Image.alpha_composite(canvas, overlay)
    draw = ImageDraw.Draw(canvas, "RGBA")

    # --- Temporary label: inside the retained crop, top-left ---
    label_font = ImageFont.truetype(str(font_path), 18)

    label_text = TEMPORARY_LABEL_KO
    label_w = draw.textlength(label_text, font=label_font)
    pad_x, pad_y = 12, 6
    x0, y0 = 20, CROP_TOP + 16
    x1 = int(x0 + label_w + 2 * pad_x)
    y1 = y0 + 18 + 2 * pad_y
    draw.rounded_rectangle([x0, y0, x1, y1], radius=9, fill=(0, 0, 0, 150))
    draw.text(
        (x0 + pad_x, y0 + pad_y),
        label_text,
        font=label_font,
        fill=(255, 255, 255, 235),
    )

    # --- Title: bottom-centred, inside the retained crop ---
    margin_x = 40
    margin_bottom = 24
    max_width = WIDTH - 2 * margin_x
    # Vertical budget: from just below the label to the crop bottom.
    max_height = (CROP_BOTTOM - margin_bottom) - (y1 + 18)
    font, lines = fit_title(
        draw, title, font_path, max_width,
        max_lines=4, max_height=max_height, max_size=44,
    )
    if lines:
        line_height = int(font.size * 1.28)
        total_h = line_height * len(lines)
        y = CROP_BOTTOM - margin_bottom - total_h
        for line in lines:
            w = draw.textlength(line, font=font)
            x = (WIDTH - w) / 2
            # Soft, offset shadow for legibility without a hard outline.
            draw.text((x + 1.5, y + 2), line, font=font, fill=(0, 0, 0, 170))
            draw.text((x, y), line, font=font, fill=(255, 255, 255, 255))
            y += line_height

    return canvas.convert("RGB")


def run_sd_cli(sd_cli: Path, model: Path, seed: int, raw_path: Path) -> None:
    argv = [
        str(sd_cli.resolve()), "--backend", "Vulkan0", "--max-vram", "4.5", "--vae-tiling", "-m", str(model), "-p", POSITIVE_PROMPT,
        "-n", NEGATIVE_PROMPT, "-W", str(WIDTH), "-H", str(HEIGHT),
        "--steps", str(STEPS), "--cfg-scale", CFG_SCALE,
        "-s", str(seed), "-o", str(raw_path),
    ]
    try:
        result = subprocess.run(
            argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, timeout=TIMEOUT_SECONDS, check=False,
        )
    except FileNotFoundError as exc:
        raise PosterError(f"sd-cli not found or not executable: {sd_cli}") from exc
    except subprocess.TimeoutExpired as exc:
        raise PosterError(
            f"sd-cli timed out after {TIMEOUT_SECONDS}s. "
            "Check the model/binary and try again."
        ) from exc
    except OSError as exc:
        raise PosterError(f"Failed to run sd-cli: {exc}") from exc

    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip().splitlines()
        hint = detail[-1] if detail else "no output"
        raise PosterError(
            f"sd-cli failed (exit {result.returncode}): {hint}. "
            "Verify --sd-cli and --model paths and that the model loads."
        )
    if not raw_path.is_file() or raw_path.stat().st_size == 0:
        raise PosterError("sd-cli reported success but produced no output image.")


def publish_atomically(final_path: Path, image: Image.Image) -> bool:
    """Write to a private temp file, then link create-if-absent.

    Returns True if this call created the artifact, False if it already
    existed. The caller must hold the output-wide lock.
    """
    if final_path.exists():
        return False
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{final_path.name}.", suffix=".tmp", dir=str(final_path.parent)
    )
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        image.save(tmp_path, format="PNG")
        with tmp_path.open("rb") as fh:  # fsync before publishing
            os.fsync(fh.fileno())
        try:
            os.link(tmp_path, final_path)
        except FileExistsError:
            return False
        return True
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass


def _fsync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextmanager
def _output_lock(output: Path):
    """One output-wide exclusive flock: serializes GPU work across jobs."""
    try:
        output.mkdir(mode=0o700, parents=True, exist_ok=True)
    except OSError as exc:
        raise PosterError(f"Cannot create output folder {output}: {exc}") from exc
    if not output.is_dir():
        raise PosterError(f"--output is not a directory: {output}")
    with (output / ".generator.lock").open("a+") as lock_fh:
        fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_UN)


def _is_intact_png(path: Path) -> bool:
    try:
        if path.is_symlink() or not path.is_file():
            return False
        with Image.open(path, formats=["PNG"]) as image:
            if image.size != (WIDTH, HEIGHT):
                return False
            image.verify()
        return True
    except (OSError, ValueError, SyntaxError):
        return False


def process_job(
    job: Path,
    output: Path,
    sd_cli: Path,
    model: Path,
    font: Path,
) -> int:
    """Return a per-job status so a failed request does not stop the batch."""
    try:
        project_id, title = load_job(job)
        final_path = output / artifact_name(project_id, title)

        with _output_lock(output):
            if os.path.lexists(final_path):
                if _is_intact_png(final_path):
                    print(f"Already exists (unchanged): {final_path}")
                    return 0
                raise PosterError(f"Existing artifact is corrupt; refusing to touch it: {final_path}")

            seed = deterministic_seed(project_id, title)
            with tempfile.TemporaryDirectory(
                prefix=".raw-", dir=str(output)
            ) as tmp_dir:
                raw_path = Path(tmp_dir) / "raw.png"
                run_sd_cli(sd_cli, model, seed, raw_path)
                base = validate_generated_image(raw_path)
                poster = compose(base, title, font)

            if publish_atomically(final_path, poster):
                _fsync_dir(output)
                print(f"Wrote: {final_path}")
            elif _is_intact_png(final_path):
                print(f"Already exists (unchanged): {final_path}")
            else:
                raise PosterError(f"Existing artifact is corrupt; refusing to touch it: {final_path}")
            return 0
    except (PosterError, OSError) as exc:
        print(f"error: {str(job)!r}: {exc}", file=sys.stderr)
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate a temporary poster offline.")
    parser.add_argument("jobs", nargs="+", type=Path,
                        help="One or more JSON job files (shell glob expanded by operator).")
    parser.add_argument("--output", required=True, type=Path,
                        help="Private output folder (only place files are written).")
    parser.add_argument("--sd-cli", required=True, type=Path, help="Path to sd-cli.")
    parser.add_argument("--model", required=True, type=Path, help="Path to model file.")
    parser.add_argument("--font", required=True, type=Path, help="Path to a TTF font.")
    args = parser.parse_args(argv)

    try:
        for label, path in (("--sd-cli", args.sd_cli), ("--model", args.model),
                            ("--font", args.font)):
            if not path.is_file():
                raise PosterError(f"{label} file does not exist: {path}")
        if not os.access(args.sd_cli, os.X_OK):
            raise PosterError(f"--sd-cli is not executable: {args.sd_cli}")
    except PosterError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    status = 0
    for job in args.jobs:
        if process_job(job, args.output, args.sd_cli, args.model, args.font) != 0:
            status = 1
    return status


if __name__ == "__main__":
    raise SystemExit(main())
