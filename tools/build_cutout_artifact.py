"""Builds Clean Cutout as a Claude artifact page.

Usage: python3 tools/build_cutout_artifact.py OUT_DIR [MODEL_DIR ORT_DIR]

Writes OUT_DIR/index.html (CSS, JS and the sample photo inlined). Given the folders that
tools/prepare_cutout_models.py fills (cutout/models and cutout/ort), it also copies the model chunks to
OUT_DIR/models/<hash>.wasm (a type the artifact host serves) and the WebAssembly runtime to OUT_DIR/ort/,
because an artifact page may only fetch files published alongside it."""
import base64, pathlib, re, shutil, sys

root = pathlib.Path(__file__).resolve().parent.parent / 'cutout'
out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)

def data_uri(path, mime):
    return f'data:{mime};base64,' + base64.b64encode(path.read_bytes()).decode()

html = (root / 'index.html').read_text()
css = (root / 'cutout.css').read_text()
js = (root / 'cutout.js').read_text()
body = re.search(r'<!--APP-->(.*?)<!--/APP-->', html, re.S).group(1)
config = {
    'ortScript': 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.webgpu.min.js',
    'ortBase': 'ort/',
    'modelBases': ['models/'],
    'chunkExt': '.wasm',
    'ortWasmParts': ['ort/runtime-part1.wasm', 'ort/runtime-part2.wasm'],
    'sample': data_uri(root / 'sample.jpg', 'image/jpeg'),
    'sampleMask': data_uri(root / 'sample-mask.png', 'image/png'),
}
import json
page = f'''<title>Clean Cutout</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap">
<style>
{css}
</style>
{body.strip()}
<script>window.CUTOUT_CONFIG = {json.dumps(config)};</script>
<script>
{js}
</script>
'''
(out / 'index.html').write_text(page)

if len(sys.argv) > 3:
    models, ort = pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3])
    hashes = re.findall(r"'([0-9a-f]{64})'", js)
    (out / 'models').mkdir(exist_ok=True)
    for h in hashes:
        shutil.copyfile(models / h, out / 'models' / (h + '.wasm'))
    (out / 'ort').mkdir(exist_ok=True)
    shutil.copyfile(ort / 'ort-wasm-simd-threaded.asyncify.mjs', out / 'ort' / 'ort-wasm-simd-threaded.asyncify.mjs')
    # the artifact host serves files up to 16 MB, so the 26 MB runtime goes up in two parts
    wasm = (ort / 'ort-wasm-simd-threaded.asyncify.wasm').read_bytes()
    half = (len(wasm) + 1) // 2
    (out / 'ort' / 'runtime-part1.wasm').write_bytes(wasm[:half])
    (out / 'ort' / 'runtime-part2.wasm').write_bytes(wasm[half:])
    print(len(hashes), 'model chunks copied')
print('wrote', out / 'index.html')
