#!/usr/bin/env python3
# Рисует карточки виджета (CROWN и шахта). Вход: JSON в stdin, выход: PNG по пути out.
import sys, json
from PIL import Image, ImageDraw, ImageFont, ImageFilter
D = json.load(sys.stdin)
W, H = 1000, 600
FB = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
FR = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
def f(sz, b=False): return ImageFont.truetype(FB if b else FR, sz)
GOLD=(233,196,106); GOLD2=(247,226,160); INK=(8,13,31); TXT=(239,238,231); MUT=(154,160,182); OK=(127,217,164); BAD=(255,143,122)
img = Image.new('RGB', (W, H), INK)
px = img.load()
for y in range(H):   # фон: вертикальный градиент
    k = y / H
    for x in range(0, W):
        px[x, y] = (int(8 + 14*k + 10*(x/W)), int(13 + 12*k), int(31 + 26*k + 8*(x/W)))
g = Image.new('RGBA', (W, H), (0,0,0,0)); gd = ImageDraw.Draw(g)
gd.ellipse((560, -220, 1180, 300), fill=(233,196,106,46)); g = g.filter(ImageFilter.GaussianBlur(60))
img = Image.alpha_composite(img.convert('RGBA'), g)
d = ImageDraw.Draw(img)
def rr(box, r, fill=None, outline=None, w=1):
    ov = Image.new('RGBA', (W, H), (0,0,0,0)); ImageDraw.Draw(ov).rounded_rectangle(box, r, fill=fill, outline=outline, width=w); img.alpha_composite(ov)
def tw(t, fn): return d.textlength(t, font=fn)
def fmt_num(n, dec=0): return f"{n:,.{dec}f}".replace(',', ' ').replace('.', ',')
# рамка
rr((14,14,W-14,H-14), 26, outline=(233,196,106,70), w=2)
# логотип
try:
    coin = Image.open(D.get('coin','/root/projects/crownhold/public/coin.png')).convert('RGBA').resize((84,84))
    img.alpha_composite(coin, (44, 38))
except Exception: pass
d = ImageDraw.Draw(img)
d.text((144, 40), D['title'], font=f(40, True), fill=GOLD2)
d.text((144, 90), D['subtitle'], font=f(21), fill=MUT)
# «живой» индикатор и время
tm = D['time']; fw = f(20)
bw = int(tw(tm, fw)) + 56
rr((W-44-bw, 46, W-44, 90), 22, fill=(255,255,255,18), outline=(255,255,255,40))
d.ellipse((W-44-bw+18, 62, W-44-bw+32, 76), fill=OK+(255,))
d.text((W-44-bw+40, 56), tm, font=fw, fill=TXT)

if D['kind'] == 'crown':
    pr = D['price_usd']
    d.text((44, 150), D['price_usd_s'], font=f(78, True), fill=TXT)
    d.text((48, 246), D['price_gram_s'] + ' GRAM', font=f(30), fill=GOLD)
    ch = D['change24']; col = OK if ch >= 0 else BAD
    s = ('+' if ch >= 0 else '') + fmt_num(ch, 2) + '% за 24 ч'
    cw = int(tw(s, f(26, True))) + 36
    rr((48, 296, 48+cw, 340), 22, fill=(col[0],col[1],col[2],38), outline=col)
    d.text((66, 303), s, font=f(26, True), fill=col)
    # график
    series = D.get('series') or []
    cx0, cy0, cx1, cy1 = 44, 368, 560, 534
    d.text((cx0, cy0-4), D.get('chart_label',''), font=f(18), fill=MUT)
    if len(series) >= 2:
        lo, hi = min(series), max(series)
        if hi - lo < 1e-12: hi = lo + 1e-12
        pad = (hi-lo)*0.12; lo -= pad; hi += pad
        top = cy0 + 26
        pts = [(cx0 + (cx1-cx0)*i/(len(series)-1), cy1 - (cy1-top)*(v-lo)/(hi-lo)) for i, v in enumerate(series)]
        fill = Image.new('RGBA', (W, H), (0,0,0,0)); fd = ImageDraw.Draw(fill)
        for i in range(len(pts)-1):
            (xa, ya), (xb, yb) = pts[i], pts[i+1]
            fd.polygon([(xa, ya), (xb, yb), (xb, cy1), (xa, cy1)], fill=(233,196,106,40))
        img.alpha_composite(fill); d = ImageDraw.Draw(img)
        gl = Image.new('RGBA', (W, H), (0,0,0,0)); gld = ImageDraw.Draw(gl)
        for gy in range(4):
            yy = top + (cy1-top)*gy/3; gld.line((cx0, yy, cx1, yy), fill=(255,255,255,22))
        img.alpha_composite(gl); d = ImageDraw.Draw(img)
        d.line(pts, fill=GOLD, width=4, joint='curve')
        ex, ey = pts[-1]; d.ellipse((ex-7, ey-7, ex+7, ey+7), fill=GOLD2, outline=INK, width=3)
        d.text((cx1-4, top-2), D.get('hi_s',''), font=f(15), fill=MUT, anchor='ra')
        d.text((cx1-4, cy1-18), D.get('lo_s',''), font=f(15), fill=MUT, anchor='ra')
    # правая колонка
    items = D['stats']
    x0, y0 = 600, 150
    for i, (lab, val, sub) in enumerate(items):
        y = y0 + i*83
        rr((x0, y, W-44, y+72), 16, fill=(255,255,255,12), outline=(255,255,255,26))
        d.text((x0+20, y+9), lab, font=f(17), fill=MUT)
        d.text((x0+20, y+32), val, font=f(28, True), fill=TXT)
        if sub: d.text((W-44-18, y+40), sub, font=f(17), fill=GOLD, anchor='ra')
else:  # miner
    d.text((44, 140), D['big'], font=f(70, True), fill=TXT)
    d.text((48, 232), D['big_sub'], font=f(26), fill=GOLD)
    items = D['stats']
    cols = 2; cw_ = (W-88-20)//2
    for i, (lab, val, sub) in enumerate(items):
        x = 44 + (i % cols)*(cw_+20); y = 286 + (i//cols)*92
        rr((x, y, x+cw_, y+80), 16, fill=(255,255,255,12), outline=(255,255,255,26))
        d.text((x+20, y+10), lab, font=f(17), fill=MUT)
        d.text((x+20, y+34), val, font=f(30, True), fill=TXT)
        if sub: d.text((x+cw_-18, y+44), sub, font=f(17), fill=GOLD, anchor='ra')
d.text((W//2, H-26), D.get('footer',''), font=f(16), fill=MUT, anchor='mm')
img.convert('RGB').save(D['out'], 'PNG', optimize=True)
print('ok')
