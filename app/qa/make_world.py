"""Build a synthetic file world for Tracer QA (fake names only, nothing real).

    engine\\.venv\\Scripts\\python app\\qa\\make_world.py <out-dir>

Creates <out-dir>\\Laptop, <out-dir>\\D_drive and <out-dir>\\Repos with ~3k generated files:
gradient photos with EXIF, screenshots with big text (OCR), docx/xlsx/pptx, PDFs, notes, code,
duplicates, a Telegram Desktop folder, keys, installers and archives. Dates span 2019-2026.
"""
from __future__ import annotations

import io
import math
import os
import random
import shutil
import sys
import time
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

R = random.Random(42)

FIRST = ["Aarav", "Maya", "Liam", "Zara", "Noah", "Isla", "Kabir", "Elena", "Omar", "Priya", "Lucas", "Anya",
         "Rohan", "Sofia", "Ethan", "Meera", "Jonas", "Leila", "Arjun", "Hana", "Felix", "Tara", "Dev", "Nora"]
LAST = ["Sharma", "Okafor", "Lindqvist", "Moreau", "Tanaka", "Kowalski", "Mehta", "Silva", "Novak", "Haddad",
        "Fischer", "Reyes", "Iyer", "Brennan", "Castillo", "Varga"]
PROJECTS = ["Nimbus", "Orchard", "Kestrel", "Lumen", "Quarry"]
PROJECT_WORDS = {
    "Nimbus": "cloud weather forecasting radar nowcast",
    "Orchard": "farm yield irrigation drone survey",
    "Kestrel": "flight telemetry autopilot gimbal",
    "Lumen": "lighting dashboard energy sensors",
    "Quarry": "mining logistics haul truck dispatch",
}
TRIPS = [("2019-12-24", "Manali winter"), ("2021-08-14", "Kerala backwaters"), ("2022-05-03", "Jaipur weekend"),
         ("2023-03-18", "Lisbon conference"), ("2023-10-21", "Rishikesh rafting"), ("2024-02-10", "Goa trip"),
         ("2024-07-06", "Ladakh road trip"), ("2025-01-26", "Coorg coffee estate"), ("2025-11-08", "Kyoto autumn"),
         ("2026-04-12", "Andaman diving")]
CAMERAS = [("Apple", "iPhone 13"), ("Samsung", "SM-S918B"), ("Canon", "EOS R6"), ("Google", "Pixel 8"), (None, None)]
LOREM = ("the quick review of quarterly numbers shows steady growth across regions while the team focused on "
         "delivery onboarding hiring budget planning roadmap milestones risk register vendor contract renewal "
         "kubernetes deployment staging production rollout customer feedback design system accessibility").split()

FONT_CACHE: dict = {}


def font(size: int, bold: bool = True):
    k = (size, bold)
    if k not in FONT_CACHE:
        for f in (("segoeuib.ttf", "arialbd.ttf") if bold else ("segoeui.ttf", "arial.ttf")) + ("DejaVuSans.ttf",):
            try:
                FONT_CACHE[k] = ImageFont.truetype(f, size)
                break
            except OSError:
                continue
        else:
            FONT_CACHE[k] = ImageFont.load_default(size=size)
    return FONT_CACHE[k]


def ts(d: datetime) -> float:
    return time.mktime(d.timetuple())


def rand_date(y0=2019, y1=2026) -> datetime:
    a, b = datetime(y0, 1, 1), datetime(y1, 11, 30)
    return a + timedelta(seconds=R.randrange(int((b - a).total_seconds())))


def touch(p: Path, d: datetime) -> None:
    os.utime(p, (ts(d), ts(d)))


def mk(p: Path) -> Path:
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def sentence(n=12, extra: str = "") -> str:
    w = [R.choice(LOREM) for _ in range(n)] + extra.split()
    R.shuffle(w)
    return " ".join(w).capitalize() + "."


# --------------------------------------------------------------- images ---
def gradient_photo(seed: int, size=(720, 540)) -> Image.Image:
    rnd = random.Random(seed)
    w, h = size
    c1 = np.array([rnd.randrange(256) for _ in range(3)], dtype=np.float32)
    c2 = np.array([rnd.randrange(256) for _ in range(3)], dtype=np.float32)
    ang = rnd.random() * math.pi
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    t = (xx * math.cos(ang) + yy * math.sin(ang))
    t = (t - t.min()) / (t.max() - t.min() + 1e-6)
    arr = c1[None, None, :] * (1 - t[..., None]) + c2[None, None, :] * t[..., None]
    arr += np.random.default_rng(seed).normal(0, 6, arr.shape)  # a little grain: makes real-sized jpegs
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(im, "RGBA")
    for _ in range(rnd.randrange(3, 9)):
        col = tuple(rnd.randrange(256) for _ in range(3)) + (rnd.randrange(90, 200),)
        x, y = rnd.randrange(w), rnd.randrange(h)
        r = rnd.randrange(20, 160)
        if rnd.random() < 0.5:
            d.ellipse((x - r, y - r, x + r, y + r), fill=col)
        else:
            d.rectangle((x - r, y - r // 2, x + r, y + r // 2), fill=col)
    if rnd.random() < 0.4:  # a "horizon"
        hy = rnd.randrange(h // 3, h * 2 // 3)
        d.rectangle((0, hy, w, h), fill=tuple(rnd.randrange(60, 160) for _ in range(3)) + (110,))
    return im


def save_photo(p: Path, seed: int, d: datetime | None, cam=None, size=(720, 540)) -> Path:
    im = gradient_photo(seed, size)
    exif = Image.Exif()
    make, model = cam or (None, None)
    if make:
        exif[0x010F] = make
        exif[0x0110] = model
    if d is not None and make:
        exif.get_ifd(0x8769)[0x9003] = d.strftime("%Y:%m:%d %H:%M:%S")
    im.save(mk(p), "JPEG", quality=85, exif=exif.tobytes())
    if d is not None:
        touch(p, d)
    return p


def screenshot(p: Path, title: str, lines: list[str], d: datetime) -> Path:
    im = Image.new("RGB", (1280, 720), (248, 249, 251))
    dr = ImageDraw.Draw(im)
    dr.rectangle((0, 0, 1280, 56), fill=(32, 36, 48))
    dr.text((24, 12), "Window - " + title[:30], fill=(230, 230, 240), font=font(26, False))
    dr.text((60, 110), title, fill=(15, 15, 20), font=font(64))
    y = 230
    for ln in lines:
        dr.text((60, y), ln, fill=(40, 40, 50), font=font(40, False))
        y += 70
    im.save(mk(p), "PNG")
    touch(p, d)
    return p


def logo(p: Path, text: str, seed: int) -> Path:
    rnd = random.Random(seed)
    im = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    col = tuple(rnd.randrange(40, 230) for _ in range(3))
    d.rounded_rectangle((40, 40, 472, 472), radius=96, fill=col + (255,))
    d.ellipse((150, 120, 362, 332), fill=(255, 255, 255, 230))
    d.text((256, 400), text[:10], fill=(255, 255, 255, 255), font=font(54), anchor="mm")
    im.save(mk(p), "PNG")
    return p


# ------------------------------------------------------------ documents ---
def pdf(p: Path, lines: list[str], d: datetime) -> Path:
    body = ["BT /F1 22 Tf 72 740 Td 28 TL"]
    for ln in lines:
        safe = ln.replace("\\", "").replace("(", "").replace(")", "")[:90]
        body.append(f"({safe}) Tj T*")
    body.append("ET")
    stream = "\n".join(body).encode("latin-1", "replace")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(out.tell())
        out.write(b"%d 0 obj\n" % i + o + b"\nendobj\n")
    x = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for o in offs:
        out.write(b"%010d 00000 n \n" % o)
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x))
    mk(p).write_bytes(out.getvalue())
    touch(p, d)
    return p


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def docx(p: Path, paras: list[str], d: datetime) -> Path:
    body = "".join(f"<w:p><w:r><w:t>{esc(t)}</w:t></w:r></w:p>" for t in paras)
    doc = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.'
           f'openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>')
    with zipfile.ZipFile(mk(p), "w") as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/'
                   'package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
        z.writestr("word/document.xml", doc)
    touch(p, d)
    return p


def xlsx(p: Path, cells: list[str], d: datetime) -> Path:
    ss = "".join(f"<si><t>{esc(c)}</t></si>" for c in cells)
    with zipfile.ZipFile(mk(p), "w") as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/'
                   'package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
        z.writestr("xl/sharedStrings.xml", '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/'
                   f'spreadsheetml/2006/main">{ss}</sst>')
        z.writestr("xl/workbook.xml", '<?xml version="1.0"?><workbook/>')
    touch(p, d)
    return p


def pptx(p: Path, slides: list[str], d: datetime) -> Path:
    with zipfile.ZipFile(mk(p), "w") as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/'
                   'package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
        for i, s in enumerate(slides, 1):
            z.writestr(f"ppt/slides/slide{i}.xml", '<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxml'
                       'formats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/'
                       f'2006/main"><a:t>{esc(s)}</a:t></p:sld>')
    touch(p, d)
    return p


def text(p: Path, s: str, d: datetime) -> Path:
    mk(p).write_text(s, encoding="utf-8")
    touch(p, d)
    return p


def blob(p: Path, n: int, d: datetime, head: bytes = b"") -> Path:
    mk(p).write_bytes(head + os.urandom(max(0, n - len(head))))
    touch(p, d)
    return p


def zipf(p: Path, names: list[str], d: datetime) -> Path:
    with zipfile.ZipFile(mk(p), "w") as z:
        for n in names:
            z.writestr(n, sentence(40))
    touch(p, d)
    return p


def person() -> str:
    return f"{R.choice(FIRST)} {R.choice(LAST)}"


# ---------------------------------------------------------------- world ---
def build(out: Path) -> dict:
    if out.exists():
        shutil.rmtree(out)
    lap, dd, rep = out / "Laptop", out / "D_drive", out / "Repos"
    seed = 1000
    n = 0

    # ---- Laptop: Documents / Office
    office = lap / "Documents" / "Office"
    for i in range(36):
        who = person()
        d = rand_date(2021, 2026)
        f = office / "Hiring & resumes" / f"resume_{who.replace(' ', '_').lower()}.{R.choice(['docx', 'pdf'])}"
        lines = [who, "Senior software engineer", "Skills: python react kubernetes data pipelines",
                 sentence(14), f"Applied for role {R.choice(['Backend', 'Frontend', 'ML', 'DevOps'])} engineer"]
        (docx if f.suffix == ".docx" else pdf)(f, lines, d)
    xlsx(office / "Hiring & resumes" / "candidate_tracker_2024.xlsx",
         ["Candidate", "Stage", "Interview date"] + [person() for _ in range(20)], datetime(2024, 3, 2))
    pdf(office / "Hiring & resumes" / "interview_questions_backend.pdf",
        ["Interview questions", "1. Explain database indexing", "2. Design a rate limiter"], datetime(2024, 1, 9))
    for i in range(48):
        d = rand_date(2020, 2026)
        pdf(office / "Finance" / f"invoice_{d:%Y}_{i + 101:04d}.pdf",
            [f"TAX INVOICE #{i + 101}", f"Date {d:%d %b %Y}", f"Vendor {R.choice(LAST)} Supplies",
             f"Amount INR {R.randrange(2000, 250000):,}", "GST 18 percent"], d)
    for y in range(2020, 2027):
        xlsx(office / "Finance" / f"budget_{y}.xlsx", ["Budget", str(y), "Travel", "Hardware", "Salaries"],
             datetime(y, 1, 15))
        xlsx(office / "Finance" / f"expense_report_{y}_q{R.randrange(1, 5)}.xlsx", ["Expense", "Taxi", "Hotel"],
             datetime(y, R.randrange(2, 12), 3))
    for i in range(40):
        d = rand_date(2022, 2026)
        docx(office / "Meetings & reports" / f"weekly_report_{d:%Y-%m-%d}.docx",
             ["Weekly report", sentence(20), sentence(18, "roadmap")], d)
    for i in range(10):
        d = rand_date(2022, 2026)
        pptx(office / "Meetings & reports" / f"roadmap_deck_{d:%Y}_v{i + 1}.pptx",
             ["Product roadmap", sentence(10), "Milestones and risks"], d)
    for nm in ["NDA_Acme_Fabrication", "Vendor_agreement_Bluepeak", "Office_lease_2023", "MOU_university_lab"]:
        pdf(office / "Legal & contracts" / f"{nm}.pdf", [nm.replace("_", " "), "This agreement is made",
                                                         sentence(16)], rand_date(2020, 2025))
    for i in range(12):
        d = rand_date(2021, 2026)
        pdf(office / "HR & appraisal" / f"payslip_{d:%Y_%m}.pdf", ["Payslip", f"{d:%B %Y}", "Net pay"], d)

    # ---- Laptop: personal docs
    pers = lap / "Documents" / "Personal"
    for nm, lines in [("passport_scan_copy.pdf", ["Passport", "Republic", "Type P"]),
                      ("boarding_pass_BLR_GOI.pdf", ["Boarding pass", "BLR to GOI", "Seat 14C"]),
                      ("insurance_policy_2025.pdf", ["Health insurance policy", "Sum insured"]),
                      ("bank_statement_2024_06.pdf", ["Bank statement", "June 2024"]),
                      ("wedding_invitation_Meera_Arjun.pdf", ["You are invited", "Meera and Arjun"]),
                      ("medical_report_2023.pdf", ["Medical report", "All values normal"])]:
        pdf(pers / nm, lines, rand_date(2019, 2026))
    text(pers / "grocery list.txt", "milk eggs bread coffee beans", datetime(2025, 9, 1))
    text(pers / "Birthday ideas for mom.md", "# Ideas\n- pottery class\n- photo book of the Goa trip\n",
         datetime(2024, 11, 2))
    text(lap / "Documents" / "passwords old.txt", "email: hunter2", datetime(2020, 5, 5))  # secret: name only
    text(lap / "Documents" / "recovery codes github.txt", "1234-5678", datetime(2023, 5, 5))

    # ---- Laptop: Pictures
    for i in range(220):
        d = rand_date(2019, 2026)
        save_photo(lap / "Pictures" / "Camera Roll" / f"IMG_{d:%Y%m%d_%H%M%S}.jpg", seed, d, R.choice(CAMERAS))
        seed += 1
    shots = [("Quarterly revenue dashboard", ["Revenue up 18 percent", "Churn 2.1 percent"]),
             ("Flight booking confirmed", ["PNR QX7Z2K", "Bengaluru to Goa", "10 Feb 2024"]),
             ("Kubernetes cluster status", ["pods running 42", "node pool healthy"]),
             ("Error: connection refused", ["port 5432", "retry in 30 seconds"]),
             ("Meeting notes Nimbus", ["radar nowcast demo", "ship beta in March"]),
             ("WiFi password for guests", ["network Orchard-Guest"]),
             ("Invoice paid successfully", ["Amount 12,400", "Thank you"]),
             ("Weather radar Nimbus", ["storm cell tracking", "lead time 45 min"])]
    for i in range(36):
        t, ls = shots[i % len(shots)]
        d = rand_date(2021, 2026)
        screenshot(lap / "Pictures" / "Screenshots" / f"Screenshot {d:%Y-%m-%d %H%M%S}.png", t, ls, d)
    for i in range(30):  # wallpapers: bigger
        d = rand_date(2019, 2025)
        save_photo(lap / "Pictures" / "Wallpapers" / f"wallpaper_{i:02d}.jpg", seed, d, None, (1280, 800))
        seed += 1

    # ---- Laptop: Downloads incl. Telegram
    tg = lap / "Downloads" / "Telegram Desktop"
    for i in range(70):
        d = rand_date(2020, 2026)
        r = R.random()
        if r < 0.55:
            save_photo(tg / f"photo_{d:%Y-%m-%d_%H-%M-%S}.jpg", seed, d, None, (600, 800))
            seed += 1
        elif r < 0.75:
            blob(tg / f"video_{d:%Y-%m-%d_%H-%M-%S}.mp4", R.randrange(200_000, 2_000_000), d)
        elif r < 0.9:
            pdf(tg / f"{R.choice(['Train ticket', 'Menu', 'Brochure', 'Rent receipt'])} {i}.pdf",
                ["Shared on Telegram", sentence(8)], d)
        else:
            blob(tg / f"voice_{i}.ogg", 40_000, d)
    for nm in ["VSCodeUserSetup-x64.exe", "python-3.12.4-amd64.exe", "Figma Setup.exe", "7z2301-x64.msi",
               "node-v20.11.0-x64.msi", "Zoom_installer.exe"]:
        blob(lap / "Downloads" / nm, R.randrange(500_000, 3_000_000), rand_date(2021, 2026), b"MZ")
    for i in range(12):
        zipf(lap / "Downloads" / f"{R.choice(['assets', 'export', 'photos', 'logs', 'backup'])}_{i}.zip",
             ["a.txt", "b.txt"], rand_date(2020, 2026))
    for i in range(10):
        d = rand_date(2022, 2026)
        pdf(lap / "Downloads" / f"{R.choice(['statement', 'ticket', 'receipt', 'manual', 'whitepaper'])}_{i}.pdf",
            ["Downloaded file", sentence(10)], d)

    # ---- Laptop: media
    for i in range(30):
        d = rand_date(2019, 2026)
        blob(lap / "Music" / f"{R.choice(['Morning', 'Ocean', 'City', 'Neon', 'Slow'])} {R.choice(['Drive', 'Waves', 'Lights', 'Dreams'])} {i}.mp3",
             R.randrange(2_000_000, 6_000_000), d, b"ID3")
    for i in range(16):
        d = rand_date(2019, 2026)
        blob(lap / "Videos" / f"VID_{d:%Y%m%d_%H%M%S}.mp4", R.randrange(3_000_000, 9_000_000), d)
    for i in range(14):
        d = rand_date(2023, 2026)
        text(lap / "Desktop" / f"{R.choice(['todo', 'notes', 'ideas', 'scratch'])}_{i}.md",
             "# Notes\n" + sentence(30), d)

    # ---- Laptop: work OneDrive
    od = lap / "OneDrive - Contoso"
    for i in range(14):
        d = rand_date(2023, 2026)
        docx(od / "Microsoft Teams" / f"sprint_plan_{i}.docx", ["Sprint plan", sentence(14)], d)
    for i in range(10):
        d = rand_date(2023, 2026)
        screenshot(od / "Screenshots" / f"Screenshot {d:%Y-%m-%d %H%M%S}.png", "Teams call notes",
                   ["Action items", "Review design mockups"], d)

    # ---- D: drive  Sorted / Personal / Photos
    sorted_ = dd / "Sorted"
    for day, event in TRIPS:
        d0 = datetime.fromisoformat(day)
        folder = sorted_ / "Personal" / "Photos" / f"{d0:%Y}" / f"{d0:%Y-%m}" / f"{day} {event}"
        cam = R.choice(CAMERAS[:4])
        for i in range(R.randrange(28, 60)):
            d = d0 + timedelta(hours=8 + i // 6, minutes=R.randrange(60))
            save_photo(folder / f"IMG_{d:%Y%m%d_%H%M%S}.jpg", seed, d, cam)
            seed += 1
    for i in range(160):
        d = rand_date(2019, 2026)
        save_photo(sorted_ / "Personal" / "Photos" / f"{d:%Y}" / f"{d:%Y-%m}" / f"PXL_{d:%Y%m%d_%H%M%S}.jpg",
                   seed, d, ("Google", "Pixel 8"))
        seed += 1
    for i in range(18):
        d = rand_date(2019, 2026)
        save_photo(sorted_ / "Personal" / "Family" / f"family_dinner_{d:%Y}_{i}.jpg", seed, d, CAMERAS[0])
        seed += 1

    # ---- D: Projects
    for pi, proj in enumerate(PROJECTS):
        base = sorted_ / "Projects" / proj
        words = PROJECT_WORDS[proj]
        for i in range(R.randrange(30, 55)):
            d = rand_date(2020 + pi % 3, 2026)
            kind = R.choice(["pdf", "docx", "xlsx", "pptx", "md"])
            nm = f"{proj}_{R.choice(['spec', 'design_review', 'test_report', 'architecture', 'requirements', 'meeting_notes', 'user_study', 'release_notes'])}_v{i}"
            lines = [f"{proj} project", sentence(14, words), sentence(10, words)]
            p = base / "Documents" / f"{nm}.{kind}"
            {"pdf": pdf, "docx": docx, "xlsx": xlsx, "pptx": pptx}.get(kind, lambda p, l, d: text(p, "\n".join(l), d))(p, lines, d)
        for i in range(R.randrange(12, 25)):
            d = rand_date(2021, 2026)
            save_photo(base / "Images" / f"{proj.lower()}_field_{i:03d}.jpg", seed, d, None, (800, 600))
            seed += 1
        for i in range(R.randrange(5, 12)):
            d = rand_date(2021, 2026)
            text(base / "Data" / f"{proj.lower()}_measurements_{d:%Y%m}.csv",
                 "ts,value\n" + "\n".join(f"{j},{R.random():.3f}" for j in range(200)), d)
        logo(base / "Design" / f"{proj}_logo.png", proj, pi)
        blob(base / "Design" / f"{proj}_brand.psd", 900_000, rand_date(2022, 2025), b"8BPS")
        text(base / "Design" / f"{proj}_icon.svg", f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
             f'<circle cx="5" cy="5" r="4" fill="#{R.randrange(0xffffff):06x}"/></svg>', rand_date(2022, 2025))

    # ---- D: Deployment / Design & logos / Software
    dep = sorted_ / "Deployment" / "General"
    text(dep / "Keys & certificates" / "dev.pem", "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n",
         datetime(2024, 4, 1))
    text(dep / "Keys & certificates" / "prod.key", "FAKEKEY", datetime(2024, 4, 1))
    text(dep / "Keys & certificates" / "staging.crt", "FAKECERT", datetime(2024, 4, 1))
    text(dep / "Config" / ".env", "API_KEY=fake", datetime(2024, 4, 1))
    for nm in ["deployment_guide", "kubernetes_rollout_checklist", "terraform_notes", "server_setup",
               "release_notes_v2", "aws_cost_explorer_summary"]:
        text(dep / "Documents" / f"{nm}.md", f"# {nm.replace('_', ' ').title()}\n\n" + sentence(40, "kubernetes deploy"),
             rand_date(2022, 2026))
    for i, nm in enumerate(["Acme", "Bluepeak", "Northwind", "Solace", "Verve", "Halcyon"]):
        logo(sorted_ / "Design & logos" / nm / f"{nm}_logo_primary.png", nm, 10 + i)
        logo(sorted_ / "Design & logos" / nm / f"{nm}_logo_dark.png", nm, 20 + i)
        blob(sorted_ / "Design & logos" / nm / f"{nm}_identity.ai", 400_000, rand_date(2021, 2025), b"%PDF")
    for nm in ["Blender-4.1-windows.msi", "OBS-Studio-30-Installer.exe", "GIMP-2.10-setup.exe"]:
        blob(sorted_ / "Software & installers" / nm, 4_000_000, rand_date(2022, 2025), b"MZ")

    # ---- D: Old backups with duplicates
    cam_roll = sorted((lap / "Pictures" / "Camera Roll").glob("*.jpg"))
    for p in cam_roll[:60]:
        q = mk(dd / "Old Backup" / "Phone Backup" / "DCIM" / p.name)
        shutil.copy2(p, q)
    goa = sorted((sorted_ / "Personal" / "Photos").rglob("*Goa trip/*.jpg"))
    for p in goa[:20]:
        shutil.copy2(p, mk(lap / "Desktop" / "Goa picks" / p.name))
    for p in sorted((office / "Finance").glob("invoice_*.pdf"))[:15]:
        shutil.copy2(p, mk(dd / "Old Backup" / "Old Laptop" / "Invoices" / p.name))
    for i in range(30):
        d = rand_date(2019, 2021)
        docx(dd / "Old Backup" / "Old Laptop" / "Documents" / f"old_document_{i}.docx", [sentence(20)], d)

    # ---- Repos (code root)
    for repo in ["tracer-demo", "nimbus-radar", "orchard-api", "kestrel-fw", "lumen-dashboard"]:
        r = rep / repo
        text(r / "README.md", f"# {repo}\n\n" + sentence(30), rand_date(2023, 2026))
        text(r / "package.json", '{"name": "%s", "version": "1.0.0"}' % repo, rand_date(2023, 2026))
        for i in range(R.randrange(20, 45)):
            ext = R.choice([".py", ".ts", ".tsx", ".json", ".css", ".rs"])
            text(r / "src" / R.choice(["", "lib", "components", "utils"]) / f"module_{i}{ext}",
                 f"// {repo} module {i}\n" + "\n".join(f"const v{j} = {j};" for j in range(30)), rand_date(2023, 2026))
        pdf(r / "docs" / "architecture.pdf", [f"{repo} architecture", sentence(14)], rand_date(2023, 2026))
        save_photo(r / "docs" / "screenshot_hero.jpg", seed, rand_date(2024, 2026), None, (1200, 700))
        seed += 1
        text(r / "node_modules" / "left-pad" / "index.js", "module.exports=1", rand_date(2024, 2025))

    count = sum(1 for _ in out.rglob("*") if _.is_file())
    return {"laptop": str(lap), "d": str(dd), "repos": str(rep), "files": count}


if __name__ == "__main__":
    out = Path(sys.argv[1] if len(sys.argv) > 1 else Path(os.environ["TEMP"]) / "tracer-qa" / "world")
    info = build(out)
    print(info)
