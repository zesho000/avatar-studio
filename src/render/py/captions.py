"""Draw caption frames as transparent PNGs (the ffmpeg build may have no text filter).

    python captions.py spec.json

spec.json is written by lib/captions.js. Output, in spec["out"]:
    c00000.png ...       one picture per caption state (a band as wide as the video)
    captions.ffconcat    the pictures with their durations, for ffmpeg's concat demuxer
    band.json            { "y": top of the band in the video, "h": band height, "states": count }

Styles
    word   a few words at a time; each word appears when it is spoken, the spoken word in the
           highlight colour
    line   a whole phrase (up to two lines) at once; the spoken word in the highlight colour

Needs Pillow (pip install Pillow). No other packages.
"""
import json
import math
import os
import re
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

SENTENCE_END = (".", "!", "?", "…", ";", ":")
# pieces a speech-to-text tool splits off a word ("rain" "-soaked", "it" "'s", "word" ","): glue them back
GLUE = re.compile(r"^(?:[-‐‑‒–—'’]|n't$|[.,!?;:%)\]}…\"”]+$)", re.IGNORECASE)


def hex_rgb(value, default):
    s = str(value or "").lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    try:
        return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return default


def clean_words(words, total):
    out = []
    for w in words:
        text = str(w.get("w", "")).strip()
        try:
            a, b = float(w["start"]), float(w.get("end", w["start"]))
        except (KeyError, TypeError, ValueError):
            continue
        if not text:
            continue
        a = max(0.0, min(total, a))
        b = max(a + 0.05, min(total, b))
        if out and GLUE.match(text):
            out[-1]["w"] += text
            out[-1]["end"] = max(out[-1]["end"], b)
            continue
        out.append({"w": text, "start": a, "end": b})
    out.sort(key=lambda x: x["start"])
    for k in range(1, len(out)):  # keep starts in order
        if out[k]["start"] < out[k - 1]["start"]:
            out[k]["start"] = out[k - 1]["start"]
    return out


class Layout:
    def __init__(self, spec):
        self.W, self.H = spec["W"], spec["H"]
        st = spec["style"]
        self.style = st["style"]
        self.px = int(round(st["px"]))
        self.font_path = st["font"]
        self.fonts = {}
        self.color = hex_rgb(st.get("color"), (255, 255, 255))
        self.highlight = hex_rgb(st.get("highlight"), (247, 166, 0))
        self.upper = bool(st.get("uppercase"))
        self.shadow = bool(st.get("shadow", True))
        self.outline = {"none": 0.0, "thin": 0.045, "medium": 0.08}.get(str(st.get("outline", "thin")), 0.045)
        self.position = st.get("position", "bottom")
        self.max_lines = 1 if self.style == "word" else 2
        self.width_share = 0.8 if self.style == "word" else 0.72
        self.margin = int(round(min(self.W, self.H) * 0.05))
        f = self.font(self.px)
        asc, desc = f.getmetrics()
        self.line_h = int(round((asc + desc) * 1.08))
        self.pad = int(round(self.px * 0.45))
        # the band holds up to 3 lines (a page squeezed beside the avatar may need one more)
        self.band_h = self.line_h * 3 + self.pad * 2
        pos = str(self.position).lower()
        if pos == "top":
            self.anchor, self.band_y = "top", int(round(self.H * 0.07))
        elif pos == "middle":
            self.anchor, self.band_y = "middle", int(round(self.H / 2 - self.band_h / 2))
        else:
            try:
                p = float(pos)
                self.anchor, self.band_y = "middle", int(round(self.H * p / 100 - self.band_h / 2))
            except ValueError:
                self.anchor, self.band_y = "bottom", int(round(self.H * 0.92 - self.band_h))
        self.band_y = max(0, min(self.H - self.band_h, self.band_y))

    def font(self, px):
        if px not in self.fonts:
            self.fonts[px] = ImageFont.truetype(self.font_path, px)
        return self.fonts[px]

    def text(self, w):
        return w.upper() if self.upper else w

    def wrap(self, words, max_w, px):
        """Wrap words into as few lines as fit max_w, with the lines as even as possible
        (no single word left alone on the last line). Returns lists of word indexes."""
        lines = self.greedy(words, max_w, px)
        if len(lines) < 2:
            return lines
        lo, hi = 0.0, float(max_w)
        for _ in range(14):
            mid = (lo + hi) / 2
            if len(self.greedy(words, mid, px)) <= len(lines):
                hi = mid
            else:
                lo = mid
        return self.greedy(words, hi, px)

    def greedy(self, words, max_w, px):
        f = self.font(px)
        space = f.getlength(" ")
        lines, cur, cur_w = [], [], 0.0
        for k, w in enumerate(words):
            ww = f.getlength(self.text(w["w"]))
            if cur and cur_w + space + ww > max_w:
                lines.append(cur)
                cur, cur_w = [k], ww
            else:
                cur_w = ww if not cur else cur_w + space + ww
                cur.append(k)
        if cur:
            lines.append(cur)
        return lines

    def place(self, words, x0, x1, px):
        """Positions of each word for text centred between x0 and x1 (canvas pixels, band coordinates)."""
        f = self.font(px)
        space = f.getlength(" ")
        lines = self.wrap(words, x1 - x0, px)
        asc, desc = f.getmetrics()
        line_h = int(round((asc + desc) * 1.08))
        block_h = line_h * len(lines)
        if self.anchor == "top":
            top = self.pad
        elif self.anchor == "middle":
            top = (self.band_h - block_h) / 2
        else:
            top = self.band_h - self.pad - block_h
        pos = {}
        for li, line in enumerate(lines):
            widths = [f.getlength(self.text(words[k]["w"])) for k in line]
            total = sum(widths) + space * (len(line) - 1)
            x = (x0 + x1) / 2 - total / 2
            base = top + li * line_h + asc
            for k, wd in zip(line, widths):
                pos[k] = (x, base)
                x += wd + space
        return pos, len(lines)


def make_pages(words, lay):
    """Split the words into pages (what is on screen together).

    First into clauses (sentence ends, commas, pauses), then each clause into pages of nearly
    equal size, so a page never ends with one lonely word ("never forget." not "forget.").
    """
    max_w = lay.W * lay.width_share
    max_words = 3 if lay.style == "word" else 12
    gap_break = 0.45 if lay.style == "word" else 0.65
    comma_min = 1 if lay.style == "word" else 5
    clauses, cur = [], []
    for k, w in enumerate(words):
        if cur and w["start"] - words[k - 1]["end"] > gap_break:
            clauses.append(cur)
            cur = []
        cur.append(w)
        text = w["w"]
        if text.endswith(SENTENCE_END) or (text.endswith(",") and len(cur) >= comma_min):
            clauses.append(cur)
            cur = []
    if cur:
        clauses.append(cur)

    fits = lambda p: len(lay.wrap(p, max_w, lay.px)) <= lay.max_lines
    pages = []
    for clause in clauses:
        n = len(clause)
        parts = max(1, math.ceil(n / max_words))
        while True:
            split = split_clause(clause, parts, fits)
            if parts >= n or all(fits(p) for p in split):
                break
            parts += 1
        pages.extend(split)
    return pages


# a page should not end on one of these ("...LAMP TOWARD THE" | "BOAT")
WEAK = {"a", "an", "the", "to", "of", "in", "on", "at", "for", "with", "from", "by", "into", "onto", "than",
        "and", "or", "but", "nor", "as", "my", "your", "his", "her", "our", "their", "its", "this", "that",
        "these", "those", "i", "we", "he", "she", "they", "you"}


def split_clause(clause, parts, fits):
    """Pages of nearly equal size; each cut moves up to 2 words so a page does not end on a weak
    word, as long as every page keeps 2+ words and still fits."""
    n = len(clause)
    sizes = [n // parts + (1 if i < n % parts else 0) for i in range(parts)]
    cuts = [sum(sizes[:i + 1]) for i in range(parts - 1)]
    even = cuts[:]
    for i, cut in enumerate(cuts):
        lo = (cuts[i - 1] if i else 0) + 2
        hi = (cuts[i + 1] if i + 1 < len(cuts) else n) - 2
        for c in (cut, cut + 1, cut - 1, cut + 2, cut - 2):
            if lo <= c <= hi and clause[c - 1]["w"].lower().strip("\"'.,!?;:") not in WEAK:
                cuts[i] = c
                break
    page = lambda cs: [clause[a:b] for a, b in zip([0] + cs, cs + [n])]
    nudged = page(cuts)
    return nudged if all(fits(p) for p in nudged) else page(even)


def free_span(lay, t0, t1, keepouts):
    """Horizontal span the text may use for a page shown from t0 to t1 (avoids the avatar)."""
    x0, x1 = lay.margin, lay.W - lay.margin
    band_top, band_bot = lay.band_y, lay.band_y + lay.band_h
    for k in keepouts:
        if k["t1"] <= t0 or k["t0"] >= t1:
            continue
        if k["y1"] <= band_top + lay.pad or k["y0"] >= band_bot - lay.pad:
            continue
        left = (lay.margin, max(lay.margin, k["x0"] - lay.margin))
        right = (min(lay.W - lay.margin, k["x1"] + lay.margin), lay.W - lay.margin)
        best = left if (left[1] - left[0]) >= (right[1] - right[0]) else right
        if best[1] - best[0] < lay.W * 0.4:
            continue  # no room beside it (e.g. a full-width panel on a tall video): keep the text centred
        x0, x1 = max(x0, best[0]), min(x1, best[1])
    return x0, x1


def draw_state(lay, page, pos, px, active, visible):
    img = Image.new("RGBA", (lay.W, lay.band_h), (0, 0, 0, 0))
    f = lay.font(px)
    stroke = int(round(px * lay.outline))
    items = [(k, w) for k, w in enumerate(page) if k in visible]
    if lay.shadow:
        mask = Image.new("L", img.size, 0)
        d = ImageDraw.Draw(mask)
        off = max(1, int(round(px * 0.05)))
        for k, w in items:
            x, y = pos[k]
            d.text((x, y + off), lay.text(w["w"]), font=f, fill=255, anchor="ls", stroke_width=stroke + 1, stroke_fill=255)
        mask = mask.filter(ImageFilter.GaussianBlur(radius=max(2, px * 0.09)))
        mask = mask.point(lambda v: int(v * 0.6))
        shade = Image.new("RGBA", img.size, (0, 0, 0, 0))
        shade.putalpha(mask)
        img = Image.alpha_composite(img, shade)
    d = ImageDraw.Draw(img)
    for k, w in items:
        x, y = pos[k]
        col = lay.highlight if k == active else lay.color
        d.text((x, y), lay.text(w["w"]), font=f, fill=col + (255,), anchor="ls",
               stroke_width=stroke, stroke_fill=(0, 0, 0, 230))
    return img


_W = {}


def _init_worker(spec, pages, placed, out):
    _W.update(lay=Layout(spec), pages=pages, placed=placed, out=out)


def _draw_one(t):
    name, pi, k, vis = t
    pos, px = _W["placed"][pi]
    draw_state(_W["lay"], _W["pages"][pi], pos, px, k, vis).save(os.path.join(_W["out"], name), compress_level=1)


def main():
    spec = json.load(open(sys.argv[1], encoding="utf-8"))
    out = spec["out"]
    os.makedirs(out, exist_ok=True)
    fps = float(spec["fps"])
    t_from, t_to = float(spec["t0"]), float(spec["t1"])
    lay = Layout(spec)
    words = clean_words(spec["words"], float(spec["T"]))
    keepouts = spec.get("keepouts", [])
    pages = make_pages(words, lay)

    # states: (start, end, page index, active word, visible words)
    states = []
    hold = 0.5 if lay.style == "word" else 0.7
    for pi, page in enumerate(pages):
        nxt = pages[pi + 1][0]["start"] if pi + 1 < len(pages) else float(spec["T"])
        end = min(nxt, page[-1]["end"] + hold)
        if nxt - end < 0.35:  # tiny gap: keep the page up until the next one
            end = nxt
        for k, w in enumerate(page):
            a = w["start"]
            b = page[k + 1]["start"] if k + 1 < len(page) else end
            if b > a:
                vis = set(range(k + 1)) if lay.style == "word" else set(range(len(page)))
                states.append((a, b, pi, k, vis))

    # layout per page (avoiding the avatar while it is on screen)
    placed = {}
    for pi, page in enumerate(pages):
        a, b = page[0]["start"], page[-1]["end"] + hold
        x0, x1 = free_span(lay, a, b, keepouts)
        px = lay.px
        pos, nlines = lay.place(page, x0, x1, px)
        while nlines > 3 and px > lay.px * 0.7:
            px = int(px * 0.92)
            pos, nlines = lay.place(page, x0, x1, px)
        placed[pi] = (pos, px)

    # frame-exact times inside the requested range
    q = lambda t: round((min(max(t, t_from), t_to) - t_from) * fps) / fps
    blank = Image.new("RGBA", (lay.W, lay.band_h), (0, 0, 0, 0))
    blank.save(os.path.join(out, "blank.png"), compress_level=1)
    entries, cursor, count, todo = [], 0.0, 0, []
    total = round((t_to - t_from) * fps) / fps
    for a, b, pi, k, vis in states:
        qa, qb = q(a), q(b)
        if qb <= qa or qb <= cursor:
            continue
        qa = max(qa, cursor)
        if qa > cursor:
            entries.append(("blank.png", qa - cursor))
        name = f"c{count:05d}.png"
        todo.append((name, pi, k, vis))
        count += 1
        entries.append((name, qb - qa))
        cursor = qb
    if total > cursor:
        entries.append(("blank.png", total - cursor))
    # draw the pictures: on several cores when there are many (a long video has thousands)
    workers = min(8, os.cpu_count() or 1)
    if len(todo) > 150 and workers > 1:
        import multiprocessing as mp
        with mp.get_context("spawn").Pool(workers, initializer=_init_worker, initargs=(spec, pages, placed, out)) as pool:
            for _ in pool.imap_unordered(_draw_one, todo, chunksize=40):
                pass
    else:
        _init_worker(spec, pages, placed, out)
        for t in todo:
            _draw_one(t)
    with open(os.path.join(out, "captions.ffconcat"), "w", encoding="utf-8") as fh:
        fh.write("ffconcat version 1.0\n")
        for name, dur in entries:
            fh.write(f"file '{name}'\nduration {dur:.6f}\n")
        fh.write(f"file '{entries[-1][0] if entries else 'blank.png'}'\n")  # the last picture must be listed twice
    with open(os.path.join(out, "band.json"), "w", encoding="utf-8") as fh:
        json.dump({"y": lay.band_y, "h": lay.band_h, "states": count, "pages": len(pages), "words": len(words)}, fh)
    print(json.dumps({"ok": True, "states": count, "pages": len(pages)}))


if __name__ == "__main__":
    main()
