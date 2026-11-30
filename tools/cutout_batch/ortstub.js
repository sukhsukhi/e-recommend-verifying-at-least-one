// Test stand-in for onnxruntime-web: the model step runs in Python on the CPU.
window.ort = {
  env: { wasm: {} },
  Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
  InferenceSession: { create: async () => ({
    run: async (feeds, outs) => {
      const x = Object.values(feeds)[0].data;
      const r = await fetch('http://127.0.0.1:8767/', { method: 'POST', body: x.buffer });
      return { [outs[0]]: new window.ort.Tensor('float32', new Float32Array(await r.arrayBuffer()), [1, 1, 1024, 1024]) };
    } }) },
};
