"""Exercise dropdown interactions in a real Chromium DOM when Chrome is installed."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


def browser_path():
    candidates = [shutil.which(name) for name in ("google-chrome", "chromium", "chromium-browser")]
    candidates.append("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    for name in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
        if name in os.environ:
            candidates.append(Path(os.environ[name]) / "Google/Chrome/Application/chrome.exe")
    return next((str(path) for path in candidates if path and Path(path).is_file()), None)


class SelectInteractionTests(unittest.TestCase):
    def test_dropdown_lifecycle(self):
        browser = browser_path()
        if not browser:
            self.skipTest("Chrome/Chromium is not installed")
        fixture = Path(__file__).resolve().parent / "fixtures/select-interactions.html"
        with tempfile.TemporaryDirectory() as profile:
            command = [browser, "--headless", "--disable-gpu", "--no-first-run",
                       f"--user-data-dir={profile}", "--dump-dom", fixture.as_uri()]
            if hasattr(os, "geteuid") and os.geteuid() == 0:
                command.insert(1, "--no-sandbox")
            run = subprocess.run(command, capture_output=True, check=True, timeout=30)
        self.assertIn('<output id="result">PASS</output>', run.stdout.decode("utf-8"))
