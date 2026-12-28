#!/usr/bin/env python3
"""OCR the 14 image-only SAFE PDFs on a machine with more than 1 GB of RAM.

The production VM kills pdftoppm. This script downloads each PDF, renders one
page at a time, and writes a UTF-8 text file. It does not embed or write the corpus.

Requires: pdftoppm, pdfinfo, tesseract with eng, sin and tam.

  python3 scripts/ocr-safe-pending.py --out ./safe-ocr
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

DOCS = [
    ("si", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/StickyTrapsTomato-Sin.pdf"),
    ("si", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/StickyTrapsBrinjal-Sin.pdf"),
    ("si", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/StickyTrapsCabbage-Sin.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/Areaseocfictomato-English-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/fieldhyginebrinjal-English-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/fieldhygineguvava-English-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/cabbageyellowbulb-english-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/yellowbuldbrinjal-english-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/cabbageColourStickyTraps-English-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/StickyTrapsbrinjalEnglish-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/tomatoColourStickyTraps-English-1.pdf"),
    ("ta", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/18-2_Information-sheet_Growing-media-and-nutrition-management-in-protected-agriculture_Tamil.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/AreaSpecificNutrientManagementcabbage-English-1.pdf"),
    ("en", "https://safe.doa.gov.lk/wp-content/uploads/2026/02/AreaSpecificCapsicum-English-1.pdf"),
]

LANG = {"si": "sin+eng", "ta": "tam+eng", "en": "eng"}


def run(command: list[str]) -> str:
    result = subprocess.run(command, check=False, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"{command[0]} exited {result.returncode}: {result.stderr.strip()[:300]}")
    return result.stdout


def page_count(pdf: Path) -> int:
    for line in run(["pdfinfo", str(pdf)]).splitlines():
        if line.startswith("Pages:"):
            return int(line.split(":", 1)[1].strip())
    raise RuntimeError(f"pdfinfo did not report a page count for {pdf.name}")


def ocr_pdf(pdf: Path, language: str, work: Path, dpi: int) -> str:
    pages: list[str] = []
    for page in range(1, page_count(pdf) + 1):
        prefix = work / f"page-{page}"
        run(["pdftoppm", "-f", str(page), "-l", str(page), "-r", str(dpi), "-png", str(pdf), str(prefix)])
        images = sorted(work.glob(f"page-{page}*.png"))
        if not images:
            raise RuntimeError(f"pdftoppm wrote no image for page {page} of {pdf.name}")
        text = run(["tesseract", str(images[0]), "stdout", "-l", LANG[language], "--psm", "6"])
        pages.append(f"--- page {page} ---\n{text.strip()}")
        for image in images:
            image.unlink()
        print(f"  page {page}", flush=True)
    return "\n\n".join(pages).strip() + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default="safe-ocr", help="directory for the text files")
    parser.add_argument("--dpi", type=int, default=200)
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for language, url in DOCS:
        name = url.rsplit("/", 1)[-1].removesuffix(".pdf")
        target = out / f"{name}.txt"
        if target.exists() and target.stat().st_size > 40:
            print(f"skip {name}", flush=True)
            continue
        print(f"ocr {name} ({language})", flush=True)
        with tempfile.TemporaryDirectory(prefix="safe-ocr-") as tmp:
            work = Path(tmp)
            pdf = work / f"{name}.pdf"
            request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(request, timeout=120) as response:
                pdf.write_bytes(response.read())
            target.write_text(ocr_pdf(pdf, language, work, args.dpi), encoding="utf-8")
        print(f"  wrote {target}", flush=True)
    print(f"done: {len(DOCS)} documents in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
