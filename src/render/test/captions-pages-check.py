"""Self-check for caption paging (no media needed):  python src/render/test/captions-pages-check.py"""
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "py"))
import captions as c  # noqa: E402

FONT = os.path.join(HERE, "..", "fonts", "Poppins-ExtraBold.ttf")
spec = {"W": 1920, "H": 1080, "style": {"style": "line", "px": 80, "font": FONT, "uppercase": True}}
lay = c.Layout(spec)
text = "He swung the great lamp toward the boat and flashed it again and again."
words = [{"w": w, "start": k * 0.3, "end": k * 0.3 + 0.25} for k, w in enumerate(text.split())]
pages = [" ".join(w["w"] for w in p) for p in c.make_pages(c.clean_words(words, 99), lay)]
print(pages)
assert pages == ["He swung the great lamp toward the boat", "and flashed it again and again."], pages
assert not any(p.split()[-1].lower() in c.WEAK for p in pages)
print("ok")
