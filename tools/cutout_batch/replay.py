"""Stand-in model server: answers requests with saved outputs, normal pass first, then mirrored."""
import sys, glob, numpy as np
from http.server import BaseHTTPRequestHandler, HTTPServer
base = sys.argv[1]; n = [0]
class H(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers['Content-Length']))
        y = np.load(base + ('.normal.npy' if n[0] % 2 == 0 else '.mirror.npy')); n[0] += 1
        self.send_response(200); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(y.tobytes())
    def log_message(self, *a): pass
HTTPServer(('127.0.0.1', 8767), H).serve_forever()
