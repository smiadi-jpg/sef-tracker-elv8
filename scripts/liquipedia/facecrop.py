"""Turn large player photos into close, sharp portraits.

Finds where the face is (face *detection* only, nobody is identified) and crops a 4:5
portrait around it, so the face fills the card instead of a wide event shot. Each file is
processed once (listed in cropped.json). Old low-resolution photos are removed.
"""
import json, os, sys
import cv2
import numpy as np
from PIL import Image, ImageOps

DIR = 'public/players'
DONE = 'scripts/liquipedia/cropped.json'
OUT_W, OUT_H = 800, 1000

done = set(json.load(open(DONE))) if os.path.exists(DONE) else set()
cascades = [c for c in (cv2.CascadeClassifier(cv2.data.haarcascades + n) for n in
            ('haarcascade_frontalface_default.xml', 'haarcascade_frontalface_alt2.xml', 'haarcascade_profileface.xml')) if not c.empty()]
if not cascades: sys.exit('face models missing (install opencv-python-headless 4.x)')


def faces(gray):
    found = []
    for c in cascades:
        for (x, y, w, h) in c.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=6, minSize=(max(24, gray.shape[1] // 40),) * 2):
            found.append((x, y, w, h))
    return found


def crop_box(W, H, face):
    if face is not None:
        x, y, w, h = face
        cw = min(W, max(w * 3.4, W * 0.28))           # head and shoulders
        ch = cw * OUT_H / OUT_W
        if ch > H: ch = H; cw = ch * OUT_W / OUT_H
        cx, cy = x + w / 2, y + h / 2
        left, top = cx - cw / 2, cy - ch * 0.36        # face sits in the upper third
    else:                                               # no face found: upper-centre portrait
        ch = H; cw = ch * OUT_W / OUT_H
        if cw > W: cw = W; ch = cw * OUT_H / OUT_W
        left, top = (W - cw) / 2, 0
    left = min(max(0, left), W - cw); top = min(max(0, top), H - ch)
    return int(left), int(top), int(left + cw), int(top + ch)


n = 0
for f in sorted(os.listdir(DIR)):
    path = os.path.join(DIR, f)
    if not f.startswith('hd-'):
        if os.path.exists(os.path.join(DIR, 'hd-' + f)): os.remove(path)   # old 320px copy, now replaced
        continue
    if f in done: continue
    try:
        im = ImageOps.exif_transpose(Image.open(path)).convert('RGB')
    except Exception as e:
        print('skip', f, e); continue
    W, H = im.size
    gray = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2GRAY)
    fs = faces(gray)
    face = max(fs, key=lambda r: r[2] * r[3]) if fs else None
    box = crop_box(W, H, face)
    out = im.crop(box)
    if out.width > OUT_W: out = out.resize((OUT_W, round(out.height * OUT_W / out.width)), Image.LANCZOS)
    fmt = 'PNG' if f.lower().endswith('.png') else 'JPEG'
    out.save(path, fmt, **({'quality': 88} if fmt == 'JPEG' else {}))
    done.add(f); n += 1
    print(f, (W, H), '->', out.size, 'face' if face is not None else 'no face')

json.dump(sorted(done), open(DONE, 'w'))
print('cropped', n)
