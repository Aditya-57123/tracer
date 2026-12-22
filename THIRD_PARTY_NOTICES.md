# Third-party notices

Tracer itself is MIT-licensed (see [LICENSE](LICENSE)). The Windows installer also ships the third-party
components below. Each one keeps its own licence. Full licence texts for the Python packages are inside
the installed app (`engine\_internal\<package>.dist-info\`), and FFmpeg's is at `engine\bin\FFMPEG-LICENSE.txt`.

Everything here is open source. Nothing proprietary is bundled.

## AI models (downloaded at build time, bundled in the installer)

| Model | Used for | Licence | Source |
|---|---|---|---|
| `Qdrant/clip-ViT-B-32-vision` (ONNX) | Turning photos into vectors for "search photos by meaning" | MIT | [Hugging Face](https://huggingface.co/Qdrant/clip-ViT-B-32-vision), ONNX export of [OpenAI CLIP ViT-B/32](https://github.com/openai/CLIP) (MIT) |
| `Qdrant/clip-ViT-B-32-text` (ONNX) | Turning your search words into the same vectors | Apache-2.0 | [Hugging Face](https://huggingface.co/Qdrant/clip-ViT-B-32-text) |
| RapidOCR / PaddleOCR detection, classification and recognition models | Reading text in screenshots and scans (OCR) | Apache-2.0 (weights © Baidu / PaddleOCR authors) | Shipped inside the [`rapidocr-onnxruntime`](https://github.com/RapidAI/RapidOCR) package |

The models run only on the user's computer. No image, text or query is sent anywhere.

CLIP was trained on public internet image–text pairs and can reflect the biases of that data. OpenAI's
[model card](https://github.com/openai/CLIP/blob/main/model-card.md) describes its limits. Tracer uses it only
to rank the user's own photos for the user's own searches.

## FFmpeg (bundled program)

`engine\bin\ffmpeg.exe` and `ffprobe.exe` make video thumbnails and read video metadata. Tracer starts them as
separate programs and does not link them.

- **Release builds** use an **LGPL v3** build (`--enable-version3`, no `--enable-gpl`) from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)
  (`*-win64-lgpl-*.zip`). It has no GPL-only parts such as x264 or x265.
- **Source code:** [ffmpeg.org/download.html](https://ffmpeg.org/download.html), and the exact build recipe at
  [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds).
- If you build the installer yourself with a different FFmpeg, check its licence with `ffmpeg -L`. A GPL build
  adds GPL obligations to the installer you hand out.

## Python engine (frozen with PyInstaller)

| Package | Licence |
|---|---|
| Python runtime | PSF-2.0 |
| FastAPI, Pydantic, annotated-types, anyio | MIT |
| Starlette, Uvicorn, click, h11, idna, httpcore | BSD-3-Clause |
| Pillow | MIT-CMU (HPND) |
| pi-heif (HEIC/HEIF decoding) | BSD-3-Clause. Bundles **libheif** and **libde265**, which are **LGPL-3.0**, as separate DLLs |
| NumPy | BSD-3-Clause (plus bundled 0BSD, MIT, Zlib, CC0 parts) |
| pypdfium2 / PDFium | Apache-2.0 / BSD-3-Clause |
| fastembed, huggingface_hub, hf-xet, tokenizers, requests, tzdata, flatbuffers, opentelemetry-api | Apache-2.0 |
| onnxruntime | MIT |
| rapidocr-onnxruntime | Apache-2.0 |
| opencv-python | Apache-2.0 (its wheel bundles LGPL FFmpeg libraries for video I/O) |
| shapely | BSD-3-Clause (bundles GEOS, LGPL-2.1) |
| pyclipper, loguru, mmh3, py_rust_stemmers, six, PyYAML, urllib3, filelock, charset-normalizer, win32_setctime | MIT |
| exifread, send2trash, fsspec, protobuf | BSD-3-Clause |
| certifi | MPL-2.0 |
| tqdm | MPL-2.0 AND MIT |
| typing_extensions | PSF-2.0 |
| PyInstaller bootloader | GPL-2.0 **with the PyInstaller bootloader exception**, which allows bundling apps under any licence |

## App (Tauri + React)

| Component | Licence |
|---|---|
| Tauri and its plugins (dialog, opener, single-instance, window-state), serde, rand, windows-sys | MIT OR Apache-2.0 |
| Microsoft Edge WebView2 (provided by Windows) | Microsoft software licence, not redistributed |
| React, React DOM, TanStack Query and Virtual, zustand, clsx, cmdk, tailwind-merge, Tailwind CSS | MIT |
| lucide-react icons, d3-hierarchy, d3-scale | ISC |
| Inter and JetBrains Mono fonts (Fontsource) | SIL Open Font License 1.1 |

## LGPL libraries: your rights

libheif, libde265, GEOS and the LGPL v3 FFmpeg build are used unmodified as separate DLLs or programs. You may
replace them with your own builds of the same libraries. Their source code is available from the projects
linked above.
