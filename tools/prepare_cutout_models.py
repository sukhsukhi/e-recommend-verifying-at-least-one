"""Downloads and prepares the Clean Cutout model files into cutout/models/ (needs network access to
huggingface.co and the npm registry, plus `pip install onnx` and npm).

- BiRefNet lite fp16 from onnx-community/BiRefNet_lite-ONNX (MIT). Its wide Split/Concat nodes are rewritten
  (tools/cutout_fix_graph.py) so it runs on WebGPU devices limited to 10 storage buffers per shader.
- ISNet fp16 chunks from @imgly/background-removal-data 1.4.5 (AGPL-3.0), the fallback without WebGPU.
- onnxruntime-web 1.30.0 WebAssembly files.
Files are 4 MB chunks named by SHA-256, matching the lists in cutout/cutout.js."""
import hashlib, pathlib, subprocess, sys, tarfile, tempfile, urllib.request, shutil

root = pathlib.Path(__file__).resolve().parent.parent
out = root / 'cutout' / 'models'; out.mkdir(parents=True, exist_ok=True)
tmp = pathlib.Path(tempfile.mkdtemp())

src = tmp / 'birefnet_lite_fp16.onnx'
urllib.request.urlretrieve('https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model_fp16.onnx', src)
fixed = tmp / 'fixed.onnx'
subprocess.run([sys.executable, str(root / 'tools/cutout_fix_graph.py'), str(src), str(fixed)], check=True)
data = fixed.read_bytes()
for i in range(0, len(data), 4 << 20):
    b = data[i:i + (4 << 20)]
    (out / hashlib.sha256(b).hexdigest()).write_bytes(b)
print('BiRefNet:', len(data), 'bytes')

for pkg in ('@imgly/background-removal-data@1.4.5', 'onnxruntime-web@1.30.0'):
    name = subprocess.run(['npm', 'pack', pkg], cwd=tmp, check=True, capture_output=True, text=True).stdout.strip().splitlines()[-1]
    tarfile.open(tmp / name).extractall(tmp / pkg.split('@')[-2].strip('/'))
imgly = next(tmp.glob('**/background-removal-data/package/dist')) if list(tmp.glob('**/background-removal-data/package/dist')) else next(p for p in tmp.rglob('resources.json')).parent
for f in imgly.iterdir():
    if len(f.name) == 64: shutil.copyfile(f, out / f.name)
ortdist = next(p for p in tmp.rglob('ort.webgpu.min.js')).parent
ortout = root / 'cutout' / 'ort'; ortout.mkdir(exist_ok=True)
for f in ('ort.webgpu.min.js', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'):
    shutil.copyfile(ortdist / f, ortout / f)
print('done:', out)
