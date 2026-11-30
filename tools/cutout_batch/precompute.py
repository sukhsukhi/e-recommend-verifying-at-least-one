"""Runs full BiRefNet on a photo (normal and mirrored) and saves the raw outputs for replay."""
import sys, resource, numpy as np, onnxruntime as o
from PIL import Image, ImageOps
model, img, out = sys.argv[1], sys.argv[2], sys.argv[3]
im = ImageOps.exif_transpose(Image.open(img)).convert('RGB')
x = np.asarray(im.resize((1024, 1024), Image.BILINEAR)).astype(np.float32) / 255
x = ((x - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]).astype(np.float32).transpose(2, 0, 1)[None]
so = o.SessionOptions(); so.log_severity_level = 3; so.enable_cpu_mem_arena = False; so.enable_mem_pattern = False
s = o.InferenceSession(model, so)
a = s.run(None, {'input_image': x})[0].astype(np.float32)
b = s.run(None, {'input_image': np.ascontiguousarray(x[..., ::-1])})[0].astype(np.float32)
np.save(out + '.normal.npy', a); np.save(out + '.mirror.npy', b)
print('peak MB', resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024)
