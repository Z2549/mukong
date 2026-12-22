#!/usr/bin/env python3
"""生成幕控扩展图标（16/32/48/128 PNG）。用法：python3 scripts/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"


def make_base() -> Image.Image:
    s = 4  # 4x 超采样
    size = 512 * s
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def px(v):
        return int(round(v * s))

    # 圆角底板（深蓝黑）+ 细边
    d.rounded_rectangle([px(16), px(16), px(496), px(496)], radius=px(112), fill=(14, 21, 38, 255))
    d.rounded_rectangle(
        [px(16), px(16), px(496), px(496)], radius=px(112), outline=(38, 52, 84, 255), width=px(10)
    )
    # 内部柔光
    d.rounded_rectangle([px(34), px(34), px(478), px(478)], radius=px(96), fill=(17, 26, 46, 255))

    # 琥珀色播放三角
    tri = [(px(196), px(124)), (px(196), px(356)), (px(388), px(240))]
    d.polygon(tri, fill=(255, 180, 84, 255))
    # 圆角化三角的三个顶点
    r = px(11)
    for x, y in tri:
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 180, 84, 255))

    # 底部进度条
    d.rounded_rectangle([px(100), px(404), px(412), px(438)], radius=px(17), fill=(42, 49, 69, 255))
    d.rounded_rectangle([px(100), px(404), px(304), px(438)], radius=px(17), fill=(98, 229, 255, 255))
    kr = px(24)
    d.ellipse([px(304) - kr, px(421) - kr, px(304) + kr, px(421) + kr], fill=(247, 242, 230, 255))

    return img.resize((512, 512), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    base = make_base()
    for n in (16, 32, 48, 128):
        base.resize((n, n), Image.LANCZOS).save(OUT / f"icon{n}.png")
    # 512 也留一份，方便商店/文档使用
    base.save(OUT / "icon512.png")
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
