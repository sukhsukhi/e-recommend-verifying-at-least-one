# Cutouts done by Claude

Used when photos are sent to Claude instead of using the tool on a phone. It runs the **full** BiRefNet model
(about 970 MB, too large for a phone) on the processor, then the Clean Cutout page itself does the
edge clean-up and PNG export in a headless browser, so results match the tool.

Per photo:
1. `python3 -I precompute.py full.onnx photo.jpg work/photo` runs the model (normal + mirrored), about 8 GB of memory.
2. `python3 -I replay.py work/photo` serves those saved outputs on port 8767 in place of the model.
3. Serve a copy of `cutout/` on port 8765 whose `index.html` sets
   `window.CUTOUT_CONFIG = {ortScript: "ortstub.js", modelBases: ["models/"], models: {birefnet: {...}}}`
   (`ortstub.js` forwards the model step to port 8767), then `node batch.js OUT_DIR photo.jpg`.

Steps 1 and 3 run one after the other because the model and the browser together exceed 15 GB.
The full model comes from `onnx-community/BiRefNet-ONNX` (`onnx/model.onnx`, MIT).
