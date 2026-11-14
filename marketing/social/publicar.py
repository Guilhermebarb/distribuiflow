"""
Prepara a publicação do mês:
  - copia as imagens usadas no X para apps/web/public/marca/social/ (hospedadas no site, para o Buffer baixar);
  - gera os arquivos do Buffer para o X (lotes de 10 + um com todos), no formato do modelo oficial;
  - gera a prévia local (previa.html) com todos os posts para aprovação.
Uso: python marketing/social/publicar.py marketing/social/mes1.json
"""
import json, os, shutil, sys, html

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(ROOT, '..', '..'))
SITE = 'https://distribuiflow.tech/marca/social'
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'mes1.json')
d = json.load(open(src, encoding='utf-8'))
mes = os.path.splitext(os.path.basename(src))[0]
pub = os.path.join(REPO, 'apps', 'web', 'public', 'marca', 'social')
os.makedirs(pub, exist_ok=True)
folders = {p['slug']: f"{p['data']}-{p['slug']}" for p in d['instagram']}

# ---------- X: imagens no site + arquivos do Buffer
def csv_field(v):
    return '' if v == '' else '"' + v.replace('"', '""') + '"'

rows = []
for post in d['x']:
    assert len(post['texto']) <= 280, f"X acima de 280 caracteres: {post['data']} ({len(post['texto'])})"
    url = ''
    if post.get('imagem'):
        slug, card = post['imagem'].split('/')
        name = f"{slug}-{card}"
        shutil.copyfile(os.path.join(ROOT, 'instagram', folders[slug], card), os.path.join(pub, name))
        url = f'{SITE}/{name}'
    rows.append([post['texto'], url, '', f"{post['data']} {post['hora']}"])

out = os.path.join(ROOT, 'buffer')
os.makedirs(out, exist_ok=True)
def write(path, rs):
    with open(path, 'w', encoding='utf-8-sig', newline='') as f:
        f.write('"Text","Image URL","Tags","Posting Time"\r\n')
        for r in rs:
            f.write(','.join(csv_field(c) for c in r) + '\r\n')
for old in os.listdir(out):
    if old.endswith('.csv'):
        os.remove(os.path.join(out, old))
write(os.path.join(out, f'x-{mes}.csv'), rows)

# ---------- Instagram: 1 post por dia, imagem principal hospedada no site
from PIL import Image
ig_pub = os.path.join(pub, 'ig')
os.makedirs(ig_pub, exist_ok=True)
ig_rows, completar = [], []
for post in d['instagram']:
    folder = folders[post['slug']]
    full = os.path.join(ROOT, 'instagram', folder)
    name = f"{folder}.png"
    if post['tipo'] == 'reels':
        # Feed aceita de 4:5 a 1,91:1: recorta a capa vertical (9:16) no centro para 1080x1350.
        im = Image.open(os.path.join(full, 'capa.png'))
        top = (im.height - 1350) // 2
        im.crop((0, top, 1080, top + 1350)).save(os.path.join(ig_pub, name))
        completar.append(f"{post['data'][8:10]}/{post['data'][5:7]} — REELS: no Buffer, troque a imagem pelo vídeo {folder}/reels.mp4 (capa: capa.png)")
    else:
        shutil.copyfile(os.path.join(full, 'card-01.png'), os.path.join(ig_pub, name))
        if post['tipo'] == 'carrossel':
            n = len([x for x in os.listdir(full) if x.startswith('card-')])
            completar.append(f"{post['data'][8:10]}/{post['data'][5:7]} — CARROSSEL: no Buffer, adicione os cards 02 a {n:02d} da pasta {folder}")
    text = post['legenda'] + '\n\n' + d['hashtags']
    assert len(text) <= 2200, post['slug']
    ig_rows.append([text, f'{SITE}/ig/{name}', '', f"{post['data']} {post['hora']}"])
write(os.path.join(out, f'instagram-{mes}.csv'), ig_rows)
open(os.path.join(out, f'instagram-{mes}-completar-no-buffer.txt'), 'w', encoding='utf-8').write(
    'Depois de importar a planilha do Instagram, complete estes posts no Buffer\n'
    '(a importação por planilha do Buffer aceita só 1 imagem; carrossel e vídeo são completados no próprio post):\n\n'
    + '\n'.join(completar) + '\n')

# ---------- prévia para aprovação
def esc(s):
    return html.escape(s or '').replace('\n', '<br>')
cards = []
for p in d['instagram']:
    folder = folders[p['slug']]
    full = os.path.join(ROOT, 'instagram', folder)
    media = ''
    if p['tipo'] == 'reels':
        media = f'<video src="instagram/{folder}/reels.mp4" controls loop muted playsinline poster="instagram/{folder}/capa.png"></video>'
    else:
        imgs = sorted(x for x in os.listdir(full) if x.startswith('card-'))
        media = ''.join(f'<img loading="lazy" src="instagram/{folder}/{x}">' for x in imgs)
    tipo = {'reels': 'Reels', 'carrossel': 'Carrossel', 'imagem': 'Imagem'}[p['tipo']]
    cards.append(f'<section><h2>{p["data"][8:10]}/{p["data"][5:7]} · {p["hora"]} · {tipo}</h2><div class="strip">{media}</div><p class="cap">{esc(p["legenda"])}</p></section>')
xs = ''.join(f'<li><b>{p["data"][8:10]}/{p["data"][5:7]}</b> {esc(p["texto"])}{" <i>[imagem]</i>" if p.get("imagem") else ""}</li>' for p in d['x'])
page = f'''<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prévia Instagram e X</title>
<style>body{{font-family:Segoe UI,system-ui,sans-serif;background:#0b1220;color:#e2e8f0;margin:0;padding:24px 16px}}h1{{margin:0 0 4px}}.sub{{color:#94a3b8;margin:0 0 24px}}
section{{background:#111827;border:1px solid #1e293b;border-radius:16px;padding:16px;margin:0 0 20px}}h2{{font-size:16px;margin:0 0 12px;color:#facc15}}
.strip{{display:flex;gap:10px;overflow-x:auto;padding-bottom:8px}}.strip img{{height:360px;border-radius:10px}}.strip video{{height:480px;border-radius:12px}}
.cap{{color:#cbd5e1;font-size:14px;line-height:1.5;max-width:720px}}ul{{background:#111827;border-radius:16px;padding:16px 16px 16px 36px;line-height:1.6}}li{{margin:0 0 8px}}</style>
<h1>Prévia — {esc(d["periodo"])}</h1><p class="sub">{esc(d["conceito"])}</p>
<h1 style="font-size:22px;margin-top:8px">Instagram ({len(d["instagram"])} posts)</h1>{''.join(cards)}
<h1 style="font-size:22px">X ({len(d["x"])} posts, 12:00)</h1><ul>{xs}</ul></html>'''
open(os.path.join(ROOT, 'previa.html'), 'w', encoding='utf-8').write(page)
print(f'ok: X {len(rows)} posts ({sum(1 for r in rows if r[1])} com imagem); Instagram {len(ig_rows)} posts ({len(completar)} para completar no Buffer); prévia em previa.html')
