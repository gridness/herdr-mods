"""Build the macOS helper included in the installable mod."""
from pathlib import Path
import os
import subprocess
import tempfile

source = Path(__file__).resolve().parent
destination = source.parent / "mods/terminal-background/video-player"
with tempfile.TemporaryDirectory(prefix="herdr-video-build-") as scratch:
    build = Path(scratch)
    slices = []
    for arch in ("arm64", "x86_64"):
        binary = build / arch
        subprocess.run([
            "xcrun", "swiftc", "-O", "-target", f"{arch}-apple-macos13.0",
            "-module-cache-path", str(build / "modules"), *sorted(source.glob("*.swift")),
            "-o", binary,
        ], check=True)
        slices.append(binary)
    universal = build / "video-player"
    subprocess.run(["lipo", "-create", *slices, "-output", universal], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", "--identifier", "herdr.terminal-background.player", universal], check=True)
    subprocess.run(["codesign", "--verify", "--strict", "--all-architectures", universal], check=True)
    # Publish only a complete build. The scratch directory may be on another volume.
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as out:
        staged = Path(out.name)
        try:
            out.write(universal.read_bytes())
            out.flush()
            os.chmod(staged, 0o755)
            os.replace(staged, destination)
        finally:
            staged.unlink(missing_ok=True)
