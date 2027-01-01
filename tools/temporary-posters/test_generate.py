"""Offline regression checks. Run in the generator's Pillow environment."""

import contextlib
import io
import json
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
        def render(_cli, _model, _seed, raw):
            bg = Image.new("RGB", (512, 768), "steelblue")
            bg.paste("gold", (32, 48, 400, 640))
            bg.save(raw)

        bad = self.root / "bad.json"
        bad.write_bytes(b"{" * 9000)
        with patch.object(generate, "run_sd_cli", side_effect=generate.PosterError("GPU busy")):
            self.assertNotEqual(self.run_jobs(self.job), 0)
            self.assertEqual(list(self.output.glob("*.png")), [])
        with patch.object(generate, "run_sd_cli", side_effect=render) as sd, \
                patch.object(generate, "compose", side_effect=lambda bg, *_: bg):
            self.assertNotEqual(self.run_jobs(bad, self.job), 0)
            poster, = self.output.glob("*.png")
            original = poster.read_bytes()
            self.assertEqual(self.run_jobs(self.job), 0)
            self.assertEqual(poster.read_bytes(), original)
            self.assertEqual(sd.call_count, 1)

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
