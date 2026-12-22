"""Tracer logo: the original round radar instrument (bezel with ticks, 3 rings, crosshair) with ONE target.
Each variant shows the target a different way, kept clear of the sweep."""
import math
C = 64


def pt(a, r):
    a = math.radians(a)
    return (round(C + r * math.sin(a), 1), round(C - r * math.cos(a), 1))


def wedge(a0, a1, r):
    x0, y0 = pt(a0, r)
    x1, y1 = pt(a1, r)
    return f"M{C} {C}L{x0} {y0}A{r} {r} 0 0 1 {x1} {y1}Z"


def defs(a0=0, a1=60, extra=""):
    x0, y0 = pt(a0, 48)
    x1, y1 = pt(a1, 48)
    return (
        '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a2c17"/><stop offset="1" stop-color="#140b05"/></linearGradient>'
        '<linearGradient id="bez" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c99a62"/><stop offset=".5" stop-color="#8a5a30"/><stop offset="1" stop-color="#5a3519"/></linearGradient>'
        f'<linearGradient id="sw" gradientUnits="userSpaceOnUse" x1="{x0}" y1="{y0}" x2="{x1}" y2="{y1}"><stop offset="0" stop-color="#f5a83a" stop-opacity="0"/><stop offset="1" stop-color="#f5a83a" stop-opacity=".55"/></linearGradient>'
        '<clipPath id="scr"><circle cx="64" cy="64" r="50"/></clipPath>'
        '<filter id="glow" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="2.6"/></filter>' + extra
    )


TICKS = "".join(
    (lambda p, q: f'<path d="M{p[0]} {p[1]}L{q[0]} {q[1]}"/>')(pt(a, 56), pt(a, 59 if a % 90 else 61)) for a in range(0, 360, 15)
)
BASE = (
    '<circle cx="64" cy="64" r="63" fill="url(#bez)"/>'
    '<circle cx="64" cy="64" r="52" fill="url(#bg)" stroke="#2a170a" stroke-width="3"/>'
    f'<g stroke="#2a170a" stroke-width="2.2" stroke-linecap="round">{TICKS}</g>'
)
RINGS = (
    '<g fill="none" stroke="#a8774a" stroke-width="2"><circle cx="64" cy="64" r="40"/><circle cx="64" cy="64" r="26"/>'
    '<circle cx="64" cy="64" r="12"/><path d="M64 12V116M12 64H116" stroke-opacity=".5"/></g>'
)
HUB = '<circle cx="64" cy="64" r="3.5" fill="#f6e3c0"/>'


def sweep(a0, a1, line=True):
    x1, y1 = pt(a1, 48)
    s = f'<path d="{wedge(a0, a1, 50)}" fill="url(#sw)"/>'
    if line:
        s += f'<path d="M64 64L{x1} {y1}" stroke="#ffcf80" stroke-width="2.5" stroke-linecap="round"/>'
    return s


TX, TY = pt(48, 34)  # the one target, upper right between the middle and outer ring


def target(x=TX, y=TY, r=6.5):
    return (
        f'<circle cx="{x}" cy="{y}" r="{r + 6}" fill="#ffb347" opacity=".3"/>'
        f'<circle cx="{x}" cy="{y}" r="{r}" fill="#ffb347" stroke="#fff6e0" stroke-width="3"/>'
    )


def svg(inner, d):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs>{d}</defs>{BASE}<g clip-path="url(#scr)">{inner}</g></svg>'


out = {}
# 1 The sweep is on the far side (lower left); the target glows alone, upper right
out["1 Sweep apart"] = svg(RINGS + sweep(195, 255) + target() + HUB, defs(195, 255))

# 2 No sweep: the target pings (sonar pulses)
ping = "".join(
    f'<circle cx="{TX}" cy="{TY}" r="{r}" fill="none" stroke="#ffb347" stroke-width="2" opacity="{o}"/>' for r, o in ((11, .7), (16, .4))
)
out["2 Ping"] = svg(RINGS + ping + target() + HUB, defs())

# 3 No sweep: the target is a map pin (a place found on the map)
px, py = TX, TY + 6
pin = (
    f'<ellipse cx="{px}" cy="{py}" rx="6" ry="2" fill="#000" opacity=".35"/>'
    f'<path d="M{px} {py}C{px - 2.5} {py - 4} {px - 8} {py - 8} {px - 8} {py - 13}A8 8 0 1 1 {px + 8} {py - 13}C{px + 8} {py - 8} {px + 2.5} {py - 4} {px} {py}Z" fill="#e2532a" stroke="#fff6e0" stroke-width="2.4"/>'
    f'<circle cx="{px}" cy="{py - 13}" r="3" fill="#fff6e0"/>'
)
out["3 Map pin"] = svg(RINGS + f'<circle cx="{px}" cy="{py - 13}" r="15" fill="#ffb347" opacity=".18"/>' + pin + HUB, defs())

# 4 No sweep: the target is locked inside corner brackets (traced and found)
b, k = 11, 4.5
br = "".join(
    f'<path d="M{TX + sx * b} {TY + sy * (b - k)}V{TY + sy * b}H{TX + sx * (b - k)}"/>' for sx in (-1, 1) for sy in (-1, 1)
)
out["4 Lock-on"] = svg(RINGS + f'<g fill="none" stroke="#ffcf80" stroke-width="2.6" stroke-linecap="round">{br}</g>' + target(r=5.5) + HUB, defs())

# 5 A dashed trace from the centre out to the target (the path Tracer follows)
out["5 Trace line"] = svg(
    RINGS
    + f'<path d="M64 64L{TX} {TY}" stroke="#ffcf80" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="1 5.5"/>'
    + target()
    + HUB,
    defs(),
)

# 6 Soft sweep only (no hard line) trailing far behind; target glows on its own
out["6 Soft sweep"] = svg(
    RINGS + sweep(250, 340, line=False)
    + f'<circle cx="{TX}" cy="{TY}" r="10" fill="#ffb347" filter="url(#glow)"/>'
    + f'<circle cx="{TX}" cy="{TY}" r="5.5" fill="#fff6e0"/>' + HUB,
    defs(250, 340),
)

for name, s in out.items():
    open(f"{name}.svg", "w", encoding="utf-8").write(s)
print("wrote", ", ".join(out))
