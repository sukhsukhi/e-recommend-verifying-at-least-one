"""Rewrite wide Split/Concat nodes so no WebGPU shader needs more than 8 storage buffers."""
import sys, onnx, numpy as np
from onnx import helper, numpy_helper
src, dst = sys.argv[1], sys.argv[2]
m = onnx.load(src)
g = m.graph
consts = {i.name: numpy_helper.to_array(i) for i in g.initializer}
for n in g.node:
    if n.op_type == 'Constant':
        for a in n.attribute:
            if a.name == 'value': consts[n.output[0]] = numpy_helper.to_array(a.t)
MAXN = 8
new_nodes, extra_init, k = [], [], 0
def cname(base):
    global k; k += 1; return f'{base}__fix{k}'
for n in g.node:
    if n.op_type == 'Split' and len(n.output) > MAXN:
        axis = next((a.i for a in n.attribute if a.name == 'axis'), 0)
        sizes = consts[n.input[1]].astype(np.int64)
        off = 0
        for out, sz in zip(n.output, sizes):
            st, en, ax = cname(n.name + '_s'), cname(n.name + '_e'), cname(n.name + '_a')
            extra_init += [numpy_helper.from_array(np.array([off], np.int64), st), numpy_helper.from_array(np.array([off + sz], np.int64), en), numpy_helper.from_array(np.array([axis], np.int64), ax)]
            new_nodes.append(helper.make_node('Slice', [n.input[0], st, en, ax], [out], name=cname(n.name)))
            off += int(sz)
    elif n.op_type == 'Concat' and len(n.input) > MAXN:
        axis = next(a.i for a in n.attribute if a.name == 'axis')
        level = list(n.input)
        while len(level) > MAXN:
            nxt = []
            for i in range(0, len(level), MAXN):
                grp = level[i:i + MAXN]
                if len(grp) == 1: nxt.append(grp[0]); continue
                o = cname(n.name + '_t')
                new_nodes.append(helper.make_node('Concat', grp, [o], name=cname(n.name), axis=axis))
                nxt.append(o)
            level = nxt
        new_nodes.append(helper.make_node('Concat', level, list(n.output), name=n.name, axis=axis))
    else:
        new_nodes.append(n)
del g.node[:]
g.node.extend(new_nodes)
g.initializer.extend(extra_init)
onnx.save(m, dst)
print('saved', dst)
