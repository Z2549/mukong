#!/usr/bin/env python3
"""生成幕控桌面端图标（PNG / ICNS / ICO / 托盘图标）。"""
from pathlib import Path
import subprocess
import shutil
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
if not ASSETS.exists():
    ASSETS.mkdir()
TMP = ROOT / ".icon-build"
if TMP.exists():
    shutil.rmtree(TMP)
TMP.mkdir()

S = 1024


def vertical_gradient(size, top, bottom):
    w, h = size
    t = np.linspace(0.0, 1.0, h)[:, None]
    arr = np.zeros((h, w, 3), dtype=np.float32)
    for i in range(3):
        arr[:, :, i] = top[i] * (1 - t) + bottom[i] * t
    return Image.fromarray(arr.astype(np.uint8), "RGB")


def rounded_mask(size, box, radius):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle(box, radius=radius, fill=255)
    return m


def make_icon():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    box = (64, 64, S - 64, S - 64)
    radius = 220
    mask = rounded_mask(S, box, radius)

    bg = vertical_gradient((S, S), (22, 31, 58), (7, 10, 20)).convert("RGBA")

    # 柔和的色光：左上青色、右下琥珀色
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-140, -190, 560, 500), fill=(64, 214, 255, 74))
    gd.ellipse((470, 500, 1160, 1160), fill=(255, 164, 64, 62))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    bg = Image.alpha_composite(bg, glow)

    # 背景细网格线，增加质感
    grid = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    for x in range(120, S, 64):
        gd.line([(x, 0), (x, S)], fill=(255, 255, 255, 7), width=2)
    for y in range(120, S, 64):
        gd.line([(0, y), (S, y)], fill=(255, 255, 255, 7), width=2)
    bg = Image.alpha_composite(bg, grid)

    # 内描边
    inner = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ind = ImageDraw.Draw(inner)
    ind.rounded_rectangle((box[0] + 5, box[1] + 5, box[2] - 5, box[3] - 5), radius=radius - 5, outline=(255, 255, 255, 34), width=6)
    bg = Image.alpha_composite(bg, inner)

    img.paste(bg, (0, 0), mask)

    d = ImageDraw.Draw(img)

    # 播放三角（奶油白，圆角处理）
    tri = [(366, 262), (716, 452), (366, 642)]
    cream = (247, 241, 228, 255)
    d.polygon(tri, fill=cream)
    d.line(tri + [tri[0]], fill=cream, width=64, joint="curve")
    for p in tri:
        d.ellipse((p[0] - 32, p[1] - 32, p[0] + 32, p[1] + 32), fill=cream)

    # 底部进度条
    track = (248, 716, 776, 760)
    d.rounded_rectangle(track, radius=22, fill=(37, 46, 72, 255))
    fill_box = (248, 716, 600, 760)
    d.rounded_rectangle(fill_box, radius=22, fill=(86, 226, 255, 255))
    d.rounded_rectangle((520, 716, 600, 760), radius=22, fill=(255, 178, 84, 255))
    # 进度旋钮
    kx, ky = 600, 738
    d.ellipse((kx - 40, ky - 40, kx + 40, ky + 40), fill=(12, 18, 34, 255))
    d.ellipse((kx - 28, ky - 28, kx + 28, ky + 28), fill=(247, 241, 228, 255))

    # 进度条两端的小标记（后退 / 前进）
    mark = (255, 255, 255, 95)
    d.rounded_rectangle((138, 726, 162, 750), radius=7, fill=mark)
    d.rounded_rectangle((862, 726, 886, 750), radius=7, fill=mark)

    out = ASSETS / "icon.png"
    img.save(out)

    # 生成 iconset -> icns
    iconset = TMP / "icon.iconset"
    iconset.mkdir()
    sizes = [(16, "16x16"), (32, "16x16@2x"), (32, "32x32"), (64, "32x32@2x"), (128, "128x128"),
             (256, "128x128@2x"), (256, "256x256"), (512, "256x256@2x"), (512, "512x512"), (1024, "512x512@2x")]
    for px, name in sizes:
        resized = img.resize((px, px), Image.LANCZOS)
        resized.save(iconset / f"icon_{name}.png")
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(ASSETS / "icon.icns")], check=True)

    # Windows ICO
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    img.save(ASSETS / "icon.ico", format="ICO", sizes=ico_sizes)
    print("icons written:", out, ASSETS / "icon.icns", ASSETS / "icon.ico")


def make_tray_template():
    """macOS 托盘模板图：纯黑 + alpha，系统自动适配深浅色。"""
    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    tri = [(20, 10), (50, 26), (20, 42)]
    black = (0, 0, 0, 255)
    d.polygon(tri, fill=black)
    d.line(tri + [tri[0]], fill=black, width=7, joint="curve")
    d.rounded_rectangle((8, 50, 56, 57), radius=3, fill=black)
    d.rounded_rectangle((8, 50, 37, 57), radius=3, fill=(0, 0, 0, 160))
    # 16px 与 32px 两档
    for px, suffix in [(16, ""), (32, "@2x")]:
        r = img.resize((px, px), Image.LANCZOS)
        r.save(ASSETS / f"trayTemplate{suffix}.png")


def make_tray_color():
    icon = Image.open(ASSETS / "icon.png").convert("RGBA")
    icon.resize((32, 32), Image.LANCZOS).save(ASSETS / "tray.png")
    icon.resize((64, 64), Image.LANCZOS).save(ASSETS / "tray@2x.png")


if __name__ == "__main__":
    make_icon()
    make_tray_template()
    make_tray_color()
    print("tray icons written")
