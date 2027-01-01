import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
GENERATE = HERE / "generate.py"

FAKE = r'''
import os
import sys
import time
from pathlib import Path

from PIL import Image, ImageDraw

argv = sys.argv[1:]


def option(name, default=None):
    try:
        return argv[argv.index(name) + 1]
    except (ValueError, IndexError):
        return default


raw = Path(option("-o"))
width = int(option("-W", "512"))
height = int(option("-H", "768"))
log = Path(os.environ["FAKE_LOG"])
ready = Path(os.environ["FAKE_READY"])
release = Path(os.environ["FAKE_RELEASE"])

with log.open("a", encoding="utf-8") as handle:
    handle.write("start\n")
    handle.flush()

# Write the raw frame before waiting, so a killed parent leaves a
# real orphan-owned scratch file for the next run to reclaim.
image = Image.new("RGB", (width, height), "steelblue")
draw = ImageDraw.Draw(image)
draw.rectangle((width // 4, height // 4, 3 * width // 4, 3 * height // 4), fill="tomato")
raw.parent.mkdir(parents=True, exist_ok=True)
image.save(raw)

ready.write_text("ready", encoding="utf-8")
deadline = time.monotonic() + 15
while not release.exists() and time.monotonic() < deadline:
    time.sleep(0.05)

with log.open("a", encoding="utf-8") as handle:
    handle.write("end\n")
    handle.flush()
'''


def wait_for(path, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            return True
        time.sleep(0.05)
    return False


def wait_for_log(log, expected, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if log.exists() and log.read_text(encoding="utf-8") == expected:
            return True
        time.sleep(0.05)
    return False


def find_font():
    env_font = os.environ.get("POSTER_TEST_PRETENDARD")
    if env_font:
        path = Path(env_font)
        if path.is_file():
            return path
        raise AssertionError(f"POSTER_TEST_PRETENDARD is not a file: {path}")

    candidates = [
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/TTF/DejaVuSans.ttf"),
        Path("/Library/Fonts/DejaVuSans.ttf"),
        Path.home() / "Library" / "Fonts" / "DejaVuSans.ttf",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate

    # Last resort: ask fontTools-free system fontconfig via fc-match.
    try:
        result = subprocess.run(
            ["fc-match", "-f", "%{file}", "DejaVu Sans"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except OSError:
        result = None
    if result is not None and result.returncode == 0 and result.stdout.strip():
        path = Path(result.stdout.strip())
        if path.is_file():
            return path

    raise AssertionError("DejaVuSans.ttf not found; set POSTER_TEST_PRETENDARD")


class SubprocessLockTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.output = self.root / "posters"
        self.output.mkdir()
        self.job = self.root / "job.json"
        self.job.write_text(
            json.dumps({"schema": 1, "projectId": 7, "title": "Test"}),
            encoding="utf-8",
        )
        self.cli = self.root / "fake-cli.py"
        self.cli.write_text("#!" + sys.executable + "\n" + FAKE, encoding="utf-8")
        self.cli.chmod(0o700)
        self.log = self.root / "log"
        self.ready = self.root / "ready"
        self.release = self.root / "release"
        self.env = {
            **os.environ,
            "FAKE_LOG": str(self.log),
            "FAKE_READY": str(self.ready),
            "FAKE_RELEASE": str(self.release),
        }
        self.procs = []
        self.addCleanup(self._teardown)

    def _teardown(self):
        # Release any orphaned fake child first, then bound-kill parents.
        self.release.touch(exist_ok=True)
        for proc in self.procs:
            try:
                if proc.poll() is None:
                    proc.kill()
            except OSError:
                pass
        for proc in self.procs:
            try:
                proc.wait(timeout=5)
            except Exception:
                pass

    def _launch(self):
        proc = subprocess.Popen(
            [
                sys.executable,
                str(GENERATE),
                str(self.job),
                "--output",
                str(self.output),
                "--sd-cli",
                str(self.cli),
                "--model",
                str(self.cli),
                "--font",
                str(find_font()),
            ],
            env=self.env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.procs.append(proc)
        return proc

    def test_parent_kill_leaves_orphan_lock_until_child_exit(self):
        for sig in (signal.SIGTERM, signal.SIGKILL):
            with self.subTest(signal=sig):
                # Reset per-signal state inside the same tmp root.
                for path in (self.log, self.ready, self.release):
                    try:
                        path.unlink()
                    except FileNotFoundError:
                        pass
                for png in self.output.glob("*.png"):
                    png.unlink()
                self.procs.clear()

                # Unrelated scratch (no .owner marker) and unrelated file.
                keep = self.output / ".raw-keep"
                keep.mkdir(exist_ok=True)
                (keep / "unexpected.txt").write_text("keep", encoding="utf-8")
                unrelated = self.output / "unrelated.txt"
                unrelated.write_text("untouched", encoding="utf-8")

                first = self._launch()
                self.assertTrue(wait_for(self.ready), "fake render did not signal readiness")
                self.assertTrue(wait_for_log(self.log, "start\n"), "fake render did not log start")

                # Kill only the generator PID, not its process group.
                first.send_signal(sig)
                first.wait(timeout=10)

                # Orphan still live (release absent): second run must block
                # on the inherited lock and must not start a render.
                second = self._launch()
                time.sleep(1.0)
                self.assertIsNone(second.poll(), "second run proceeded while orphan held lock")
                self.assertEqual(self.log.read_text(encoding="utf-8"), "start\n")

                self.release.touch()
                self.assertEqual(second.wait(timeout=15), 0)
                self.assertTrue(
                    wait_for_log(self.log, "start\nend\nstart\nend\n", timeout=5),
                    "expected second render only after first orphan exited",
                )
                self.assertEqual(
                    self.log.read_text(encoding="utf-8"),
                    "start\nend\nstart\nend\n",
                )

                pngs = list(self.output.glob("*.png"))
                self.assertEqual(len(pngs), 1, "expected exactly one published poster")
                self.assertGreater(pngs[0].stat().st_size, 0)

                self.assertEqual((keep / "unexpected.txt").read_text(encoding="utf-8"), "keep")
                self.assertEqual(unrelated.read_text(encoding="utf-8"), "untouched")
                self.assertTrue(keep.is_dir())

                # Repeat: intact artifact short-circuits, no extra render.
                repeat = self._launch()
                self.assertEqual(repeat.wait(timeout=15), 0)
                self.assertEqual(
                    self.log.read_text(encoding="utf-8"),
                    "start\nend\nstart\nend\n",
                )


if __name__ == "__main__":
    unittest.main()
