"""Free, local speech-to-text with word times (faster-whisper). Called by whisper.js.

Writes JSON to --out:
  {"language": "en", "duration": 117.68, "model": "small",
   "words": [{"w": " Hello", "start": 0.12, "end": 0.40, "p": 0.98}, ...]}
Progress goes to stderr as "PROGRESS <seconds done> <total seconds>" and "STATUS <text>" lines.
"""
import argparse
import json
import multiprocessing
import os
import sys
import time


def log(text):
    print(text, file=sys.stderr, flush=True)


def load_model(name, compute, threads, model_dir):
    from faster_whisper import WhisperModel

    kw = dict(device="cpu", compute_type=compute, cpu_threads=threads, download_root=model_dir or None)
    try:
        return WhisperModel(name, local_files_only=True, **kw)
    except Exception:
        log("STATUS downloading the Whisper model '%s' (first run only, free)" % name)
        return WhisperModel(name, **kw)


def find_pauses(audio, min_pause=0.15):
    """Quiet stretches (10 ms frames below an adaptive loudness threshold), as [[start, end], ...] in seconds.
    Whisper often starts a word too early after a pause; whisper.js moves word edges onto these real pauses."""
    import numpy as np

    hop = 160  # 10 ms at 16 kHz
    n = len(audio) // hop
    if n < 20:
        return []
    db = 10 * np.log10(np.mean(audio[: n * hop].reshape(n, hop) ** 2, axis=1) + 1e-10)
    thr = max(np.percentile(db, 10) + 12, np.percentile(db, 95) - 40)
    quiet = np.concatenate(([False], db < thr, [False]))
    edges = np.flatnonzero(np.diff(quiet.astype(np.int8)))
    starts, ends = edges[0::2], edges[1::2]
    keep = (ends - starts) * 0.01 >= min_pause
    return [[round(s * 0.01, 2), round(e * 0.01, 2)] for s, e in zip(starts[keep], ends[keep])]


def pick_cuts(pauses, duration, n, window=30.0):
    """n-1 cut times for n pieces of about equal length. Each cut is the middle of the longest quiet stretch within
    `window` s of the even split, so no word is cut in two (an even split is used only when there is no pause near)."""
    cuts = []
    for k in range(1, n):
        target = duration * k / n
        near = [p for p in pauses if abs((p[0] + p[1]) / 2 - target) <= window]
        cut = (lambda p: (p[0] + p[1]) / 2)(max(near, key=lambda p: p[1] - p[0])) if near else target
        if cut > (cuts[-1] if cuts else 0) + 5 and cut < duration - 5:
            cuts.append(round(cut, 2))
    return cuts


_W = {}


def _init(a, kw, done, total):
    _W.update(a=a, kw=kw, done=done, total=total)


def _piece(job):
    """One worker process: transcribe one piece and return its words on the whole file's time line."""
    offset, audio, language = job
    a, done = _W["a"], _W["done"]
    model = load_model(a.model, a.compute, a.threads, a.model_dir)
    segments, _ = model.transcribe(audio, language=language, **_W["kw"])
    words, last = [], 0.0
    for seg in segments:
        for w in seg.words or []:
            words.append({"w": w.word, "start": round(w.start + offset, 3), "end": round(w.end + offset, 3),
                          "p": round(w.probability, 3)})
        with done.get_lock():
            done.value += seg.end - last
            now = done.value
        last = seg.end
        log("PROGRESS %.1f %.1f" % (now, _W["total"]))
    return words


def auto_jobs(duration):
    # pieces of at least 90 s, at most 6 at once (this needs ~0.5 GB RAM each with the small model)
    return max(1, min(6, (os.cpu_count() or 2) // 2, int(duration // 90)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", default="small")
    ap.add_argument("--language", default="")
    ap.add_argument("--compute", default="int8")
    ap.add_argument("--threads", type=int, default=0)   # 0 = faster-whisper's default (4); more is often slower
    ap.add_argument("--beam", type=int, default=5)
    ap.add_argument("--vad", type=int, default=1)       # skip long silences (stops made-up words in pauses)
    ap.add_argument("--model-dir", default="")
    ap.add_argument("--jobs", type=int, default=0)      # 0 = auto (long audio in pieces on several processes), 1 = one
    a = ap.parse_args()

    t0 = time.time()
    from faster_whisper import decode_audio

    audio = decode_audio(a.audio, sampling_rate=16000)
    pauses = find_pauses(audio)
    duration = len(audio) / 16000
    jobs = a.jobs if a.jobs > 0 else auto_jobs(duration)
    if jobs > 1 and not a.threads:
        a.threads = max(1, (os.cpu_count() or 2) // jobs)
    model = load_model(a.model, a.compute, a.threads, a.model_dir)
    vad = dict(min_silence_duration_ms=700, speech_pad_ms=300) if a.vad else None
    kw = dict(beam_size=a.beam, word_timestamps=True, vad_filter=bool(a.vad), vad_parameters=vad)
    if jobs > 1:
        language = a.language
        if not language:
            from faster_whisper.vad import VadOptions

            # the same check transcribe() makes (first 30 s of speech); 2 minutes of audio is plenty for it
            language = model.detect_language(audio[: 16000 * 120], vad_filter=bool(a.vad),
                                             vad_parameters=VadOptions(**vad) if vad else None)[0]
            if language == "hi":
                log("STATUS heard Urdu/Hindi: writing it in Urdu script (choose language \"hi\" for Hindi script)")
                language = "ur"
        del model
        bounds = [0.0] + pick_cuts(pauses, duration, jobs) + [duration]
        log("STATUS language %s, %.1f s of audio, %d pieces at once" % (language, duration, len(bounds) - 1))
        pieces = [(s, audio[int(s * 16000): int(e * 16000)], language) for s, e in zip(bounds, bounds[1:])]
        ctx = multiprocessing.get_context("spawn")
        done = ctx.Value("d", 0.0)
        with ctx.Pool(len(pieces), initializer=_init, initargs=(a, kw, done, duration)) as pool:
            words = [w for part in pool.map(_piece, pieces) for w in part]
        out = {"language": language, "duration": round(duration, 3), "model": a.model, "words": words,
               "pauses": pauses, "pieces": len(pieces), "seconds": round(time.time() - t0, 1)}
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False)
        return
    segments, info = model.transcribe(audio, language=a.language or None, **kw)
    if not a.language and info.language == "hi":
        # Whisper hears Urdu as Hindi (one spoken language); this tool's users write Urdu. Choose "hi" for Hindi script.
        log("STATUS heard Urdu/Hindi: writing it in Urdu script (choose language \"hi\" for Hindi script)")
        segments, info = model.transcribe(audio, language="ur", **kw)  # nothing was decoded yet: segments are lazy
    log("STATUS language %s, %.1f s of audio" % (info.language, info.duration))
    words = []
    for seg in segments:
        for w in seg.words or []:
            words.append({"w": w.word, "start": round(w.start, 3), "end": round(w.end, 3), "p": round(w.probability, 3)})
        log("PROGRESS %.1f %.1f" % (seg.end, info.duration))
    out = {"language": info.language, "duration": round(info.duration, 3), "model": a.model, "words": words,
           "pauses": pauses, "seconds": round(time.time() - t0, 1)}
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)


if __name__ == "__main__":
    main()
