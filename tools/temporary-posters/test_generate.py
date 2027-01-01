"""Offline regression checks. Run in the generator's Pillow environment."""

import contextlib
import io
import json
import os
import unicodedata
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

import generate


class GeneratorTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.root = Path(sandbox.name)
        self.job = self.root / "request.json"
        self.job.write_text(json.dumps({"schema": 1, "projectId": 7, "title": "새벽 정원"}))
        self.output = self.root / "posters"
        self.cli = self.root / "sd-cli"
        self.cli.touch(mode=0o700)
        self.options = ["--output", str(self.output), "--sd-cli", str(self.cli),
                        "--model", str(self.cli), "--font", str(self.cli)]

    def run_jobs(self, *jobs):
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            return generate.main([*map(str, jobs), *self.options])

    def test_failure_retry_and_existing_file(self):
        def render(_cli, _model, _seed, raw, *, lock_fd=None):
            bg = Image.new("RGB", (512, 768), "steelblue")
            bg.paste("gold", (32, 48, 400, 640))
            bg.save(raw)

        bad = self.root / "bad.json"
        bad.write_bytes(b"{" * 9000)
        with patch.object(generate, "validate_font_glyphs", return_value=None), patch.object(generate, "run_sd_cli", side_effect=generate.PosterError("GPU busy")):
            self.assertNotEqual(self.run_jobs(self.job), 0)
            self.assertEqual(list(self.output.glob("*.png")), [])
        with patch.object(generate, "validate_font_glyphs", return_value=None), patch.object(generate, "run_sd_cli", side_effect=render) as sd, \
                patch.object(generate, "compose", side_effect=lambda bg, *_: bg):
            self.assertNotEqual(self.run_jobs(bad, self.job), 0)
            poster, = self.output.glob("*.png")
            original = poster.read_bytes()
            self.assertEqual(self.run_jobs(self.job), 0)
            self.assertEqual(poster.read_bytes(), original)
            self.assertEqual(sd.call_count, 1)

    def _split_idat_png(self, path, remove_middle=False):
        import binascii
        import struct

        Image.new("RGB", (512, 768), "steelblue").save(path)
        data = path.read_bytes()
        chunks = []
        offset = 8
        while offset < len(data):
            (length,) = struct.unpack(">I", data[offset:offset + 4])
            chunks.append(data[offset:offset + 8 + length + 4])
            offset += 8 + length + 4
        out = [data[:8]]
        for chunk in chunks:
            (length,) = struct.unpack(">I", chunk[:4])
            ctype, payload = chunk[4:8], chunk[8:8 + length]
            if ctype == b"IDAT":
                third = max(1, len(payload) // 3)
                parts = [payload[:third], payload[third:2 * third], payload[2 * third:]]
                if remove_middle:
                    parts = [parts[0], parts[2]]
                for part in parts:
                    out.append(struct.pack(">I", len(part)) + ctype + part + struct.pack(">I", binascii.crc32(ctype + part) & 0xFFFFFFFF))
            else:
                out.append(chunk)
        path.write_bytes(b"".join(out))
        return path

    def test_split_idat_missing_middle_chunk_is_invalid_cache(self):
        path = self.root / "split.png"
        self._split_idat_png(path, remove_middle=False)
        self.assertTrue(generate._is_intact_png(path))
        self._split_idat_png(path, remove_middle=True)
        self.assertFalse(generate._is_intact_png(path))
        with self.assertRaises(generate.PosterError):
            generate.validate_generated_image(path)

    def test_oversized_ihdr_is_decompression_bomb(self):
        import binascii
        import struct
        import zlib

        def chunk(ctype, payload):
            return struct.pack(">I", len(payload)) + ctype + payload + struct.pack(">I", binascii.crc32(ctype + payload) & 0xFFFFFFFF)

        ihdr = struct.pack(">IIBBBBB", 16000, 16000, 8, 2, 0, 0, 0)
        path = self.root / "huge.png"
        path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"")) + chunk(b"IEND", b""))
        self.assertFalse(generate._is_intact_png(path))
        with self.assertRaises(generate.PosterError):
            generate.validate_generated_image(path)

    def test_corrupt_cache_untouched_and_next_job_succeeds(self):
        self.output.mkdir(parents=True, exist_ok=True)
        corrupt = self.output / generate.artifact_name(7, "새벽 정원")
        self._split_idat_png(corrupt, remove_middle=True)
        original = corrupt.read_bytes()
        next_job = self.root / "next.json"
        next_job.write_text(json.dumps({"schema": 1, "projectId": 8, "title": "다음 작품"}))

        def render(_cli, _model, _seed, raw, *, lock_fd=None):
            bg = Image.new("RGB", (512, 768), "steelblue")
            bg.paste("gold", (32, 48, 400, 640))
            bg.save(raw)

        with patch.object(generate, "validate_font_glyphs", return_value=None), patch.object(generate, "run_sd_cli", side_effect=render), patch.object(generate, "compose", side_effect=lambda bg, *_: bg):
            self.assertNotEqual(self.run_jobs(self.job, next_job), 0)
        self.assertEqual(corrupt.read_bytes(), original)
        self.assertTrue((self.output / generate.artifact_name(8, "다음 작품")).is_file())

    def test_truncated_png(self):
        path = self.root / "raw.png"
        Image.new("RGB", (512, 768), "white").save(path)
        path.write_bytes(path.read_bytes()[:-12])  # Remove IEND after complete pixel data.
        with self.assertRaises(generate.PosterError):
            generate.validate_generated_image(path)

    def test_no_badge_and_deterministic_naming(self):
        from PIL import ImageFont

        self.assertEqual(generate.deterministic_seed(27001, "구름 정원 야간열차"), 472378934)
        self.assertEqual(generate.artifact_name(27001, "구름 정원 야간열차"), "pcu-temporary-27001-c3886a5abac7fed5-v2.png")
        base = Image.new("RGB", (generate.WIDTH, generate.HEIGHT), (120, 80, 40))
        default_font = ImageFont.load_default()
        with patch.object(generate, "fit_title", return_value=(default_font, ["Night Train"])):
            result = generate.compose(base, "Night Train", self.cli)
        self.assertEqual(result.crop((20, 240, 145, 266)).tobytes(), base.crop((20, 240, 145, 266)).tobytes())

    def test_decomposed_nfd_title_normalizes_to_nfc_seed_and_name(self):
        nfd = unicodedata.normalize("NFD", "새벽 정원")
        self.assertNotEqual(nfd, "새벽 정원")
        self.job.write_text(json.dumps({"schema": 1, "projectId": 7, "title": nfd}, ensure_ascii=False))
        project_id, title = generate.load_job(self.job)
        self.assertEqual((project_id, title), (7, "새벽 정원"))
        self.assertEqual(generate.deterministic_seed(project_id, title), generate.deterministic_seed(7, "새벽 정원"))
        self.assertEqual(generate.artifact_name(project_id, title), generate.artifact_name(7, "새벽 정원"))
        dejavu = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
        if dejavu.is_file():
            with self.assertRaises(generate.PosterError):
                generate.validate_font_glyphs(dejavu, nfd)
            with self.assertRaises(generate.PosterError):
                generate.validate_font_glyphs(dejavu, "새벽 정원")

    def test_missing_glyph_rejected_before_inference(self):
        dejavu = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
        if not dejavu.is_file():
            self.skipTest("DejaVuSans.ttf not available for missing-glyph check")
        with self.assertRaises(generate.PosterError):
            generate.validate_font_glyphs(dejavu, "새벽 정원")
        with self.assertRaises(generate.PosterError):
            generate.validate_font_glyphs(dejavu, chr(0x10FFFF))

    @unittest.skipUnless(os.environ.get("POSTER_TEST_BLACK_HAN_SANS"), "set POSTER_TEST_BLACK_HAN_SANS to a Black Han Sans TTF")
    def test_black_han_sans_covers_korean_title(self):
        font = Path(os.environ["POSTER_TEST_BLACK_HAN_SANS"])
        generate.validate_font_glyphs(font, unicodedata.normalize("NFD", "새벽 정원"))
        generate.validate_font_glyphs(font, "새벽 정원")
        with self.assertRaises(generate.PosterError):
            generate.validate_font_glyphs(font, chr(0x10FFFF))

    @unittest.skipUnless(os.environ.get("POSTER_TEST_PRETENDARD"), "set POSTER_TEST_PRETENDARD to a Pretendard TTF")
    def test_pretendard_covers_korean_title(self):
        font = Path(os.environ["POSTER_TEST_PRETENDARD"])
        generate.validate_font_glyphs(font, unicodedata.normalize("NFD", "새벽 정원"))
        generate.validate_font_glyphs(font, "새벽 정원")
        with self.assertRaises(generate.PosterError):
            generate.validate_font_glyphs(font, chr(0x10FFFF))

    def test_flat_and_black_frames(self):
        path = self.root / "raw.png"
        for color in ("black", "silver"):
            with self.subTest(color=color):
                Image.new("RGB", (512, 768), color).save(path)
                with self.assertRaises(generate.PosterError):
                    generate.validate_generated_image(path)

    def test_untrusted_requests(self):
        for field, value in (("projectId", True), ("projectId", "../7"), ("title", "x" * 201),
                             ("title", "\u202etxt"), ("title", "\ud800"), ("schema", True)):
            with self.subTest(field=field, value=repr(value)):
                job = {"schema": 1, "projectId": 7, "title": "테스트"}
                job[field] = value
                self.job.write_text(json.dumps(job))
                with self.assertRaises(generate.PosterError):
                    generate.load_job(self.job)
        self.assertFalse(list(self.output.glob("*.png")))


if __name__ == "__main__":
    unittest.main()
