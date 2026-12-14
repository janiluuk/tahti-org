# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Tahti ry <https://tahti.live>
#
# Reference mastering as a small internal HTTP service, so the (Node) worker
# needs no Python runtime of its own. Stateless: takes the track and a
# reference, returns the mastered track as 24-bit WAV.

import shutil
import subprocess
import tempfile
from pathlib import Path

import matchering as mg
from matchering.log import ModuleError
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

app = FastAPI(title="tahti-mastering")


@app.get("/health")
def health():
    return {"ok": True}


def _save(upload: UploadFile, path: Path) -> None:
    with open(path, "wb") as f:
        shutil.copyfileobj(upload.file, f)


def _to_wav(src: Path, dst: Path) -> None:
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-c:a", "pcm_f32le", str(dst)],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise HTTPException(422, f"could not read audio: {result.stderr.strip()[:300]}")


@app.post("/master")
def master(target: UploadFile = File(...), reference: UploadFile = File(...)):
    work_dir = Path(tempfile.mkdtemp(prefix="tahti-master-"))
    try:
        target_in = work_dir / f"target-in{Path(target.filename or '').suffix}"
        reference_in = work_dir / f"reference-in{Path(reference.filename or '').suffix}"
        _save(target, target_in)
        _save(reference, reference_in)
        target_wav = work_dir / "target.wav"
        reference_wav = work_dir / "reference.wav"
        _to_wav(target_in, target_wav)
        _to_wav(reference_in, reference_wav)

        output = work_dir / "mastered.wav"
        try:
            mg.process(
                target=str(target_wav),
                reference=str(reference_wav),
                results=[mg.pcm24(str(output))],
            )
        except ModuleError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - report to caller, don't crash the service
            raise HTTPException(500, f"mastering failed: {exc}") from exc

        if not output.exists():
            raise HTTPException(500, "mastering produced no output")
        return FileResponse(
            output,
            media_type="audio/wav",
            filename="mastered.wav",
            background=BackgroundTask(shutil.rmtree, work_dir, ignore_errors=True),
        )
    except HTTPException:
        shutil.rmtree(work_dir, ignore_errors=True)
        raise
