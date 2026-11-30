"""Test helper: make voice/words.json from an audio file with free, local faster-whisper.

The real words.json comes from the voice part (src/voice/). This helper only exists so the
render test can run on the sample job, which has no words.json.

    python whisper-words.py <audio.mp3> <out/words.json> [--model small.en]

Needs: pip install faster-whisper   (the model is downloaded once by faster-whisper itself)
"""
import json
import sys


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    audio, out = sys.argv[1], sys.argv[2]
    model_name = sys.argv[sys.argv.index("--model") + 1] if "--model" in sys.argv else "small.en"
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments, _ = model.transcribe(audio, word_timestamps=True, vad_filter=False, beam_size=5)
    words = []
    for seg in segments:
        for w in seg.words or []:
            text = w.word.strip()
            if text:
                words.append({"w": text, "start": round(w.start, 3), "end": round(w.end, 3)})
    with open(out, "w", encoding="utf-8") as f:
        json.dump(words, f, ensure_ascii=False, indent=0)
    print(f"{len(words)} words -> {out}")


if __name__ == "__main__":
    main()
