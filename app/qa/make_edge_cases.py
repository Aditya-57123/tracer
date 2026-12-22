"""Add edge-case synthetic files to the QA world."""
import math, os, struct, subprocess, sys, wave, time
from pathlib import Path
from PIL import Image, ImageDraw
W = Path(sys.argv[1])
E = W / "Laptop" / "Documents" / "Edge cases"
E.mkdir(parents=True, exist_ok=True)
def img(p, color):
    im = Image.new("RGB", (640, 480), color); d = ImageDraw.Draw(im); d.ellipse((200,120,440,360), fill=(255,255,255)); im.save(p)
long = "Quarterly business review final FINAL v7 (approved by finance and legal) - extremely long file name that keeps going and going to test truncation behaviour.pdf"
src_pdf = next((W / "Laptop" / "Documents").rglob("*.pdf"))
(E / long).write_bytes(src_pdf.read_bytes())
img(E / "تقرير الرحلة العائلية ٢٠٢٤.jpg", (40, 120, 200))
img(E / "🎉 Party pics 🎂🥳 — birthday.jpg", (220, 80, 140))
img(E / "東京の夜景 写真.png", (30, 30, 70))
(E / "שלום עולם notes.txt").write_text("Hebrew name test\nשלום עולם\nSecond line.", encoding="utf8")
deep = E.joinpath(*[f"level {i} with a fairly long folder name" for i in range(1, 9)])
deep.mkdir(parents=True, exist_ok=True)
(deep / "deeply nested note.md").write_text("# Deep\nA file buried eight levels down.", encoding="utf8")
# audio: 3 s sine wav
with wave.open(str(E / "tone sample.wav"), "w") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050)
    w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 22050))) for i in range(22050 * 3)))
# video: 3 s test pattern
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=640x360:rate=24",
                "-pix_fmt", "yuv420p", str(E / "test pattern clip.mp4")], check=True)
# a file that will be deleted after indexing (viewer 404)
(E / "will be deleted.txt").write_text("This file is removed after indexing to test the missing-file state.", encoding="utf8")
# zero-byte file and a file with an old date
(E / "empty file.txt").write_bytes(b"")
old = E / "ancient scan 1999.txt"; old.write_text("old", encoding="utf8"); t = time.mktime((1999, 3, 4, 12, 0, 0, 0, 0, -1)); os.utime(old, (t, t))
print("ok", E)
