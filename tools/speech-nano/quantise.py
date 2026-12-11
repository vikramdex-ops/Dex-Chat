# 8-bit Nano: every MatMul with a constant weight in unsigned 8 bits (signed weights overflow on AVX2
# CPUs without VNNI), with one scale per output channel.
#   python quantise.py <export.py's output> <out dir>
# On 26 English clips the result differed from full precision by one word; one scale per matrix
# (PER_CHANNEL=0) lost three piping words. Experiments: DEC_FP32=1 keeps the decoder and
# cross-attention at full precision; a third argument (a regex) keeps matching encoder MatMuls.
import sys, os, re, shutil, onnx
from onnxruntime.quantization import quantize_dynamic, QuantType
FP, OUT = sys.argv[1], sys.argv[2]
SKIP = re.compile(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] else None
os.makedirs(OUT, exist_ok=True)
PC = os.environ.get('PER_CHANNEL', '1') != '0'; DEC32 = bool(os.environ.get('DEC_FP32'))
for f in ('encoder.onnx', 'cross_kv.onnx', 'decoder_kv.onnx'):
    if DEC32 and f != 'encoder.onnx': shutil.copy(os.path.join(FP, f), os.path.join(OUT, f)); print(f, 'full precision'); continue
    g = onnx.load(os.path.join(FP, f), load_external_data=False)
    mm = [n.name for n in g.graph.node if n.op_type == 'MatMul']
    keep = [n for n in mm if not (SKIP and f == 'encoder.onnx' and SKIP.search(n))]
    print(f, 'MatMul', len(mm), '8-bit', len(keep))
    quantize_dynamic(os.path.join(FP, f), os.path.join(OUT, f), op_types_to_quantize=['MatMul'], weight_type=QuantType.QUInt8,
                     per_channel=PC, nodes_to_quantize=keep, extra_options={'MatMulConstBOnly': True}, use_external_data_format=(f == 'encoder.onnx'))
# one file per graph (the app and the hub take exactly encoder.onnx, cross_kv.onnx, decoder_kv.onnx); 8 bits fits under protobuf's 2 GB
enc = onnx.load(os.path.join(OUT, 'encoder.onnx'))
onnx.save(enc, os.path.join(OUT, 'encoder.onnx'), save_as_external_data=False)
for x in os.listdir(OUT):
    if x.endswith('.data'): os.remove(os.path.join(OUT, x))
shutil.copy(os.path.join(FP, 'vocab.json'), OUT)
for x in sorted(os.listdir(OUT)): print(' ', x, round(os.path.getsize(os.path.join(OUT, x)) / 1e6), 'MB')
