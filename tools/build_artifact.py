"""Builds a single self-contained HTML page (dist/sector13.html) for publishing as a Claude artifact.
Inlines styles.css, app.js and the logo; the service worker and manifest are not used there."""
import base64, io, pathlib, re
from PIL import Image

root = pathlib.Path(__file__).resolve().parent.parent
css = (root / 'styles.css').read_text()
js = (root / 'app.js').read_text()
html = (root / 'index.html').read_text()

im = Image.open(root / 'icons/logo.png')
im = im.resize((600, round(im.height * 600 / im.width)), Image.LANCZOS)
buf = io.BytesIO(); im.save(buf, 'PNG', optimize=True)
logo = 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()

body = re.search(r'<body>(.*?)<script', html, re.S).group(1)
body = body.replace('icons/logo-small.png', logo)
js = js.replace('icons/logo.png', logo)

# Safe-area handling inside Claude's viewer (it pads :root top/bottom itself)
viewer_css = '''
:root { color-scheme: dark; }
body::before { content: ""; position: fixed; inset: 0 0 auto; height: env(safe-area-inset-top, 0px); z-index: 10; background: #000; }
.topbar { top: env(safe-area-inset-top, 0px); padding-top: 10px; padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
main { padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
.tabbar { padding-left: env(safe-area-inset-left, 0px); padding-right: env(safe-area-inset-right, 0px); }
'''
out = f'''<title>Sector13 Track Manager</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
{css}
{viewer_css}
</style>
{body.strip()}
<script>
{js}
</script>
'''
(root / 'dist').mkdir(exist_ok=True)
(root / 'dist/sector13.html').write_text(out)
print('wrote dist/sector13.html', len(out) // 1024, 'KB')
