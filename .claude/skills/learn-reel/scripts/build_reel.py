#!/usr/bin/env python3
"""Turn reel.json + photo.webp into a HyperFrames project (1080x1920).

    python3 build_reel.py <work_dir>          # writes <work_dir>/project
    bash render.sh <work_dir>                 # checks and renders it

All mark positions are percentages of the full photo, the same as on the analysis page.
"""
import html
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageEnhance, ImageFilter, ImageStat

W, H = 1080, 1920
END = 2.8
# The site's own look (assets/css/style.css). Fixed here on purpose: every reel must read as amitphotos.com.
GOLD, GOLD_LIGHT, TEXT, BG = "#c8a96e", "#e0c080", "#f0ede8", "#0a0a0a"
MUSIC_FROM = "video/learn-sunset-arch-dubai.mp4"  # 18.4 s of the music Amit already published with
MAX_SECONDS = 32


def esc(value):
    return html.escape(str(value)).replace("\n", "<br>")


class Stage:
    """The photo scaled to fill 9:16, in screen pixels."""

    def __init__(self, width, height, focus):
        k = max(W / width, H / height)
        self.w, self.h = width * k, height * k
        self.left = min(0, max(W - self.w, W / 2 - self.w * focus[0] / 100))
        self.top = min(0, max(H - self.h, H / 2 - self.h * focus[1] / 100))

    def px(self, x, y):
        return self.left + self.w * x / 100, self.top + self.h * y / 100

    def camera(self, cam):
        """Return x, y, scale for a transform whose origin is 0 0."""
        if cam.get("fit"):
            z = W / self.w
            return -self.left * z, cam.get("center_y", 1000) - (self.top + self.h / 2) * z, z
        z = max(1.0, float(cam.get("zoom", 1)))
        fx, fy = self.px(*cam["to"]) if "to" in cam else (W / 2, H / 2)
        # keep the photo covering the frame
        x = min(-self.left * z, max(W - (self.left + self.w) * z, W / 2 - fx * z))
        y = min(-self.top * z, max(H - (self.top + self.h) * z, (cam.get("center_y", H / 2)) - fy * z))
        return x, y, z


class Reel:
    def __init__(self, spec, size):
        self.spec, self.stage = spec, Stage(*size, spec.get("focus", [50, 50]))
        self.svg, self.cards, self.js, self.n = [], [], [], 0

    def id(self, prefix):
        self.n += 1
        return f"{prefix}{self.n}"

    def tw(self, call):
        self.js.append("tl." + call + ";")

    def mark(self, m, t0, t1, k):
        """Draw one mark. k undoes the camera zoom so lines keep the same thickness."""
        i, at, kind = self.id("m"), t0 + m.get("delay", 0.25), m["type"]
        stroke = f'fill="none" stroke="var(--accent)" stroke-width="{7*k:.1f}" stroke-linecap="round" stroke-linejoin="round"'
        drawn = 'pathLength="100" stroke-dasharray="100 100" stroke-dashoffset="100"'
        if kind == "badge":
            x, y = self.stage.px(*m["at"])
            r = 34 * k
            self.svg.append(f'<g id="{i}" opacity="0"><circle cx="{x:.0f}" cy="{y:.0f}" r="{r:.0f}" fill="{TEXT}"/><text x="{x:.0f}" y="{y+13*k:.0f}" font-size="{38*k:.0f}" font-weight="700" text-anchor="middle" fill="{BG}">{esc(m["text"])}</text></g>')
            self.tw(f'fromTo("#{i}",{{opacity:0,scale:.4,svgOrigin:"{x:.0f} {y:.0f}"}},{{opacity:1,scale:1,duration:.45,ease:"back.out(1.8)"}},{at:.2f})')
        elif kind == "ring":
            x, y = self.stage.px(*m["at"])
            r = self.stage.w * m["r"] / 100
            if m.get("dotted"):
                self.svg.append(f'<circle id="{i}" cx="{x:.0f}" cy="{y:.0f}" r="{r:.0f}" {stroke} stroke-dasharray="{1*k:.1f} {24*k:.1f}" opacity="0"/>')
                self.tw(f'to("#{i}",{{opacity:1,duration:.4}},{at:.2f})')
            else:
                self.svg.append(f'<circle id="{i}" cx="{x:.0f}" cy="{y:.0f}" r="{r:.0f}" {stroke} {drawn} opacity="0"/>')
                self.draw(i, at)
        elif kind == "line":
            pts = [self.stage.px(*p) for p in m["points"]]
            d = "M" + " L".join(f"{x:.0f} {y:.0f}" for x, y in pts)
            if m.get("dotted"):
                self.svg.append(f'<path id="{i}" d="{d}" {stroke} stroke-dasharray="{1*k:.1f} {24*k:.1f}" opacity="0"/>')
                self.tw(f'to("#{i}",{{opacity:1,duration:.4}},{at:.2f})')
            else:
                self.svg.append(f'<path id="{i}" d="{d}" {stroke} {drawn} opacity="0"/>')
                self.draw(i, at)
        elif kind == "thirds":
            lines = [((a, 0), (a, 100)) for a in (33.33, 66.67)] + [((0, a), (100, a)) for a in (33.33, 66.67)]
            d = " ".join("M{:.0f} {:.0f} L{:.0f} {:.0f}".format(*self.stage.px(*p), *self.stage.px(*q)) for p, q in lines)
            self.svg.append(f'<path id="{i}" d="{d}" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="{4*k:.1f}" opacity="0"/>')
            self.tw(f'to("#{i}",{{opacity:1,duration:.5}},{at:.2f})')
        elif kind == "spotlight":
            x, y = self.stage.px(*m["at"])
            rx, ry = self.stage.w * m["r"] / 100, self.stage.w * m.get("ry", m["r"]) / 100
            self.svg.append(f'<defs><mask id="{i}k" maskUnits="userSpaceOnUse" x="-6000" y="-6000" width="14000" height="14000"><rect x="-6000" y="-6000" width="14000" height="14000" fill="#fff"/><ellipse cx="{x:.0f}" cy="{y:.0f}" rx="{rx:.0f}" ry="{ry:.0f}" fill="#000"/></mask></defs><rect id="{i}" x="-6000" y="-6000" width="14000" height="14000" fill="#000" mask="url(#{i}k)" opacity="0"/>')
            self.tw(f'to("#{i}",{{opacity:.6,duration:.5}},{at:.2f})')
        elif kind == "sweep":
            return self.sweep(m, t0, t1)
        else:
            raise ValueError(f"Unknown mark type: {kind}")
        self.tw(f'to("#{i}",{{opacity:0,duration:.25}},{t1-.27:.2f})')

    def draw(self, i, at):
        self.tw(f'set("#{i}",{{opacity:1}},{at:.2f})')
        self.tw(f'to("#{i}",{{strokeDashoffset:0,duration:1.1,ease:"power2.inOut"}},{at:.2f})')

    def sweep(self, m, t0, t1):
        """Long exposure: the picture goes dark and a moving light draws it back."""
        x, y = self.stage.px(*m["at"])
        r, s, a = self.stage.w * m["r"] / 100, self.stage, t0 + .55
        length = t1 - a - .75
        # half-width of the stroke equals its radius, so it covers the full disc
        R = 1.05 * max(s.w, s.h)
        img = f'href="assets/photo.jpg" x="{s.left:.1f}" y="{s.top:.1f}" width="{s.w:.1f}" height="{s.h:.1f}"'
        self.svg.insert(0, f'''<defs><mask id="swm" maskUnits="userSpaceOnUse" x="-6000" y="-6000" width="14000" height="14000"><circle id="swc" cx="{x:.0f}" cy="{y:.0f}" r="{R:.0f}" fill="none" stroke="#fff" stroke-width="{2*R:.0f}" pathLength="100" stroke-dasharray="100 100" stroke-dashoffset="100" transform="rotate(-90 {x:.0f} {y:.0f})"/></mask>
<radialGradient id="swg"><stop offset="0" stop-color="#fff"/><stop offset=".25" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<rect id="swd" x="-6000" y="-6000" width="14000" height="14000" fill="#000" opacity="0"/><image id="swi" {img} mask="url(#swm)" opacity="0"/><g id="swp" opacity="0"><circle cx="{x:.0f}" cy="{y-r:.0f}" r="70" fill="url(#swg)"/></g>''')
        o = f'svgOrigin:"{x:.0f} {y:.0f}"'
        self.tw(f'to("#swd",{{opacity:.94,duration:.35}},{t0:.2f})')
        self.tw(f'set("#swi,#swp",{{opacity:1}},{a-.05:.2f})')
        self.tw(f'to("#swc",{{strokeDashoffset:0,duration:{length:.2f},ease:"sine.inOut"}},{a:.2f})')
        self.tw(f'fromTo("#swp",{{rotation:0,{o}}},{{rotation:360,{o},duration:{length:.2f},ease:"sine.inOut"}},{a:.2f})')
        self.tw(f'to("#swp",{{opacity:0,duration:.25}},{a+length:.2f})')
        self.tw(f'set("#swd,#swi",{{opacity:0}},{a+length+.08:.2f})')
        n = int(m["seconds"])
        self.counter = (f'<div class="count"><div class="win"><div id="reel">{"".join(f"<span>{j}</span>" for j in range(n+1))}</div></div><small>שניות</small></div>')
        self.tw(f'fromTo("#reel",{{y:0}},{{y:{-n*124},duration:{length:.2f},ease:"steps({n})"}},{a:.2f})')

    def build(self):
        t, last = 0.0, None
        for index, s in enumerate(self.spec["scenes"]):
            end = t + s["seconds"]
            x, y, z = self.stage.camera(s.get("camera", {}))
            if last is None:
                self.tw(f'set("#stage",{{x:{x:.1f},y:{y:.1f},scale:{z:.4f}}},0)')
            elif (x, y, z) != last:
                self.tw(f'to("#stage",{{x:{x:.1f},y:{y:.1f},scale:{z:.4f},duration:1,ease:"power3.inOut"}},{t-.15:.2f})')
            last = (x, y, z)
            self.counter = ""
            for m in s.get("marks", []):
                self.mark(m, t, end, 1 / z)
            i, rows = self.id("c"), s.get("rows")
            inner = f'<div class="k">{esc(s.get("kicker",""))}</div><h2>{esc(s["title"])}</h2>'
            if s.get("text"):
                inner += f'<p>{esc(s["text"])}</p>'
            if rows:
                inner += '<div class="rows">' + "".join(f'<div class="row" id="{i}r{j}"><b dir="ltr">{esc(r[0])}</b><span>{esc(r[1])}</span></div>' for j, r in enumerate(rows)) + "</div>"
                # stay dark between two lists and into the end card
                scenes = self.spec["scenes"]
                if index == 0 or not scenes[index - 1].get("rows"):
                    self.tw(f'to("#shade",{{opacity:.82,duration:.4}},{t:.2f})')
                if index + 1 < len(scenes) and not scenes[index + 1].get("rows"):
                    self.tw(f'to("#shade",{{opacity:0,duration:.3}},{end-.3:.2f})')
                step = min(.9, (s["seconds"] - 1.6) / len(rows))
                for j in range(len(rows)):
                    self.tw(f'fromTo("#{i}r{j}",{{opacity:0,x:-30}},{{opacity:1,x:0,duration:.35,ease:"power2.out"}},{t+.45+j*step:.2f})')
            steps = " steps" if rows and all(str(r[0]).isdigit() for r in rows) else ""
            cls = "card " + ("list" + steps if rows else s.get("card", "top")) + (" hook" if index == 0 else "")
            self.cards.append(f'<div class="{cls}" id="{i}"><div class="t">{inner}</div>{self.counter}</div>')
            if index:
                self.tw(f'fromTo("#{i}",{{opacity:0,y:26}},{{opacity:1,y:0,duration:.4,ease:"power2.out"}},{t+.1:.2f})')
            self.tw(f'to("#{i}",{{opacity:0,duration:.26,ease:"power1.in"}},{end-.26:.2f})')
            t = end
        self.tw(f'to("#end",{{opacity:1,duration:.4}},{t-.05:.2f})')
        self.tw(f'fromTo("#bar",{{scaleX:.1}},{{scaleX:1,duration:.9,ease:"power2.out"}},{t+.15:.2f})')
        return round(t + END, 2)

    def page(self, total):
        s, st = self.spec, self.stage
        fonts = "".join(
            f"@font-face{{font-family:'{n}';font-weight:{w};src:url(assets/fonts/{f}-{sub}-{w}-normal.woff2) format('woff2');unicode-range:{r}}}\n"
            for n, f in (("Heebo", "heebo"), ("Frank Ruhl Libre", "frank-ruhl-libre")) for w in (400, 500, 700)
            for sub, r in (("hebrew", "U+0590-05FF,U+200E-200F"), ("latin", "U+0000-058F,U+2010-22FF")))
        return f'''<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width={W}, height={H}"><title>{esc(s["title"])}</title>
<script src="assets/gsap.min.js"></script><style>
{fonts}:root{{--gold:{GOLD};--accent:{GOLD_LIGHT}}}*{{margin:0;box-sizing:border-box}}html,body{{width:{W}px;height:{H}px;overflow:hidden;background:#000}}
#main{{position:relative;width:{W}px;height:{H}px;overflow:hidden;background:#000 url(assets/backdrop.jpg) center/cover;direction:rtl;font-family:Heebo,sans-serif;color:{TEXT}}}
#stage{{position:absolute;left:0;top:0;width:{W}px;height:{H}px;transform-origin:0 0}}#stage svg{{position:absolute;left:0;top:0;width:{W}px;height:{H}px;overflow:visible}}
#shade{{position:absolute;inset:0;background:#000;opacity:0}}
.card{{position:absolute;left:120px;width:768px;padding:34px 40px 38px;border-radius:26px;background:rgba(10,10,10,.8);display:flex;justify-content:space-between;align-items:center;gap:20px}}
.top{{bottom:1300px}}.bottom{{bottom:690px;width:660px}}.list{{top:470px;background:none;padding:0}}.list .t{{width:100%}}
.k{{color:var(--accent);font-size:33px;font-weight:500;line-height:1.25;margin-bottom:8px}}
h2{{font-family:'Frank Ruhl Libre',serif;font-weight:700;font-size:66px;line-height:1.08}}.hook h2{{font-size:86px}}.list h2{{font-size:80px}}
.card p{{font-size:36px;line-height:1.34;margin-top:14px;color:{TEXT}}}
.rows{{margin-top:34px}}.row{{display:flex;align-items:center;gap:30px;padding:22px 0;border-top:2px solid rgba(200,169,110,.45)}}
.row b{{flex:none;width:220px;text-align:right;font-size:52px;font-weight:700;color:var(--accent);line-height:1.1;white-space:nowrap}}.row span{{font-size:38px;line-height:1.3}}
.steps .row{{border:0;padding:15px 0}}.steps .row b{{width:62px;height:62px;border-radius:50%;background:{TEXT};color:{BG};text-align:center;font-size:38px;line-height:62px}}.steps .row span{{font-size:42px}}
.count{{flex:none;width:158px;text-align:center;color:var(--accent)}}.win{{height:124px;overflow:hidden}}#reel span{{display:block;height:124px;line-height:124px;font-size:112px;font-weight:700}}.count small{{font-size:32px}}
#end{{position:absolute;inset:0;background:rgba(10,10,10,.87);text-align:center;opacity:0}}#end>div{{position:absolute;left:120px;width:768px;top:520px}}
#end h2{{font-size:78px;margin:14px 0 34px}}#bar{{width:160px;height:5px;background:var(--gold);margin:0 auto 38px}}#end b{{display:block;direction:ltr;font-size:54px;font-weight:700}}#end p{{font-size:36px;margin-top:22px}}
</style></head><body>
<div id="main" data-composition-id="main" data-width="{W}" data-height="{H}" data-start="0" data-duration="{total}">
<div id="stage" data-layout-allow-overflow><svg viewBox="0 0 {W} {H}"><image href="assets/photo.jpg" x="{st.left:.1f}" y="{st.top:.1f}" width="{st.w:.1f}" height="{st.h:.1f}"/>
{chr(10).join(self.svg)}</svg></div><div id="shade"></div>
{chr(10).join(self.cards)}
<div id="end"><div><div class="k">הניתוח המלא של</div><h2>„{esc(s["title"])}”</h2><div id="bar"></div><b>amitphotos.com/learn</b><p>עמית פוטוס</p></div></div>
<audio id="music" src="assets/music.wav" data-start="0" data-duration="{total}" data-track-index="1" data-volume="1"></audio>
</div><script>
window.__timelines=window.__timelines||{{}};const tl=gsap.timeline({{paused:true}});
{chr(10).join(self.js)}
window.__timelines["main"]=tl;
</script></body></html>'''


def backdrop(photo):
    """What shows around the photo when the camera pulls back to all of it."""
    small = photo.resize((270, 480))
    edges = [small.crop((0, 0, 270, 12)), small.crop((0, 468, 270, 480))]
    if max(sum(ImageStat.Stat(e).mean) / 3 for e in edges) < 14:
        return Image.new("RGB", (W, H), "#000")  # a dark photo continues straight into black, with no seam
    small = small.filter(ImageFilter.GaussianBlur(24))
    return ImageEnhance.Brightness(small).enhance(.35).resize((W, H), Image.BICUBIC)


def music(source, total, out):
    """The source ends in a fade, so repeat its first 16 s under a crossfade, then fade at the new end."""
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", source, "-i", source, "-filter_complex",
                    f"[0:a]atrim=0:16,asetpts=PTS-STARTPTS[a];[1:a]asetpts=PTS-STARTPTS[b];[a][b]acrossfade=d=2:c1=tri:c2=tri,"
                    f"atrim=0:{total},afade=t=out:st={total-1.6:.2f}:d=1.6[o]", "-map", "[o]", "-ac", "2", "-ar", "48000", str(out)], check=True)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    work = Path(sys.argv[1])
    spec = json.loads((work / "reel.json").read_text(encoding="utf-8"))
    assets = work / "project" / "assets"
    (assets / "fonts").mkdir(parents=True, exist_ok=True)
    photo = Image.open(work / "photo.webp").convert("RGB")
    reel = Reel(spec, photo.size)
    total = reel.build()
    if total > MAX_SECONDS:
        sys.exit(f"{total} s is longer than {MAX_SECONDS} s. Shorten the scenes.")
    height = min(2880, photo.height)
    photo.resize((round(photo.width * height / photo.height), height), Image.LANCZOS).save(assets / "photo.jpg", quality=93)
    backdrop(photo).save(assets / "backdrop.jpg", quality=90)
    music(spec.get("music", MUSIC_FROM), total, assets / "music.wav")
    (work / "project" / "index.html").write_text(reel.page(total), encoding="utf-8")
    print(f"{work/'project'}: {len(spec['scenes'])} scenes, {total} s")


if __name__ == "__main__":
    main()
