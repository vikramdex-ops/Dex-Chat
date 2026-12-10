"""Build Dexterity Connect's 8-bit ONNX copy of Indic Transcribe Flex from the official weights.

    python build.py <official-model-folder> <work-folder> <output-folder> [stage]

The official folder is a download of https://huggingface.co/bodhan-ai/indic-transcribe-flex (its
terms are accepted on that page, signed in). The output folder is what a hub serves from
<hub data>/speech-models/indic-flex/: encoder.onnx, cross_kv.onnx, decoder_kv.onnx, vocab.json,
LICENSE.md and NOTICE.md. Needs Python 3.12+, torch, transformers, onnx, onnxruntime, sentencepiece,
about 12 GB of free memory and 12 GB of disk; takes 20 to 40 minutes on an office PC. Each stage
runs in a process of its own so its memory comes back. See docs/SPEECH-FLEX.md for why each
choice below was made (they were measured, not assumed).
"""
import os, re, shutil, subprocess, sys

SRC, WORK, OUT = (os.path.abspath(p) for p in sys.argv[1:4])
STAGE = sys.argv[4] if len(sys.argv) > 4 else None
FP = os.path.join(WORK, 'fp32'); ENCQ = os.path.join(WORK, 'encoder-q')
LAYERS, HEADS, HEAD_DIM = 24, 8, 128
# The second half of every encoder feed-forward block: a few of its input channels are 20 to 30
# times larger than the rest, and 8-bit activations there tripled the error rate. These 64 keep
# full-precision arithmetic; their weights are still stored as 8 bits (stage "store").
SENSITIVE = re.compile(r'linear2/MatMul$')


def load():
    import torch
    sys.path.insert(0, SRC)
    from modeling_indic_canary import IndicCanaryForConditionalGeneration
    return IndicCanaryForConditionalGeneration.from_pretrained(SRC, dtype=torch.float32).eval()


def encoder():
    """The encoder as one graph: features [1,128,T] -> hidden_states [1,T/8,1024]. No padding mask: one stretch at a time."""
    import numpy as np, onnxruntime as ort, torch, torch.nn as nn
    m = load(); e = m.model.encoder
    reference = {}
    with torch.no_grad():
        for frames in (501, 777, 1513):
            f = torch.randn(1, 128, frames); reference[frames] = (f.numpy(), e(f).last_hidden_state.numpy())
    e.pos_enc.extend_pe(3000, 'cpu', torch.float32)   # positions for up to four minutes

    class Enc(nn.Module):
        def __init__(s): super().__init__(); s.e = e
        def forward(s, feats):
            x = s.e.pre_encode._conv_split(feats.transpose(1, 2).unsqueeze(1)); b, _c, t, _f = x.size()
            x = s.e.pre_encode.out(x.transpose(1, 2).reshape(b, t, -1)); pos = s.e.pos_enc(x.size(1))
            for layer in s.e.layers: x = layer(x, None, pos, None)
            return x
    os.makedirs(FP, exist_ok=True)
    with torch.no_grad():
        torch.onnx.export(Enc(), (torch.randn(1, 128, 501),), os.path.join(FP, 'encoder.onnx'), input_names=['feats'], output_names=['hidden_states'],
                          dynamic_axes={'feats': {2: 'T'}, 'hidden_states': {1: 'Te'}}, opset_version=17, dynamo=False, external_data=True)
    s = ort.InferenceSession(os.path.join(FP, 'encoder.onnx'))
    for frames, (f, want) in reference.items():
        diff = float(np.abs(s.run(None, {'feats': f})[0] - want).max())
        print(f'encoder, {frames} frames: largest difference from the original {diff:.2e}')
        assert diff < 1e-3, 'the exported encoder does not match the original'


def decoder():
    """cross_kv: hidden states -> the cross-attention keys and values [48,8,Te,128], once per stretch.
    decoder_kv: input_ids [1,N], past [S,48,8,128], cross -> logits [1,7152] and the N new cache rows [N,48,8,128]."""
    import numpy as np, onnxruntime as ort, torch, torch.nn as nn
    from onnxruntime.quantization import quantize_dynamic, QuantType
    m = load(); d = m.model.decoder
    from modeling_indic_canary import IndicCanaryEncoderOutput   # load() put the official folder on the path

    def split(x): return x.reshape(1, -1, HEADS, HEAD_DIM).permute(0, 2, 1, 3)
    def kv(a, x): return split(a.key_net(x)) / a.attn_scale, split(a.value_net(x))
    def att(a, x, k, v, mask):
        s = torch.matmul(split(a.query_net(x)) / a.attn_scale, k.transpose(-1, -2))
        if mask is not None: s = s + mask
        return a.out_projection(torch.matmul(torch.softmax(s, -1), v).permute(0, 2, 1, 3).reshape(1, -1, HEADS * HEAD_DIM))

    class Cross(nn.Module):
        def __init__(s): super().__init__(); s.d = d
        def forward(s, hs): return torch.cat([t for l in s.d.layers for t in kv(l.second_sub_layer, hs)], 0)

    class Dec(nn.Module):
        def __init__(s): super().__init__(); s.d = d; s.head = m.lm_head
        def forward(s, input_ids, past, cross):
            S = torch._shape_as_tensor(past)[0]; N = torch._shape_as_tensor(input_ids)[1]
            h = s.d.embedding(input_ids, start_pos=S); p = past.permute(1, 2, 0, 3)
            mask = (torch.arange(S + N).view(1, -1) > S + torch.arange(N).view(-1, 1)).to(torch.float32) * -1e9
            new = []
            for n, l in enumerate(s.d.layers):
                x = l.layer_norm_1(h); k, v = kv(l.first_sub_layer, x); new += [k, v]
                h = h + att(l.first_sub_layer, x, torch.cat([p[2 * n:2 * n + 1], k], 2), torch.cat([p[2 * n + 1:2 * n + 2], v], 2), mask)
                h = h + att(l.second_sub_layer, l.layer_norm_2(h), cross[2 * n:2 * n + 1], cross[2 * n + 1:2 * n + 2], None)
                h = h + l.third_sub_layer(l.layer_norm_3(h))
            return s.head(s.d.final_layer_norm(h[:, -1])), torch.cat(new, 0).permute(2, 0, 1, 3)

    os.makedirs(FP, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    hs = torch.randn(1, 63, 1024)
    with torch.no_grad():
        ck = Cross()(hs)
        torch.onnx.export(Cross(), (hs,), os.path.join(FP, 'cross_kv.onnx'), input_names=['encoder_hidden_states'], output_names=['cross'],
                          dynamic_axes={'encoder_hidden_states': {1: 'Te'}, 'cross': {2: 'Te'}}, opset_version=17, dynamo=False)
        torch.onnx.export(Dec(), (torch.tensor([[7, 4]]), torch.randn(3, LAYERS * 2, HEADS, HEAD_DIM), ck), os.path.join(FP, 'decoder_kv.onnx'),
                          input_names=['input_ids', 'past', 'cross'], output_names=['logits', 'new'],
                          dynamic_axes={'input_ids': {1: 'N'}, 'past': {0: 'S'}, 'cross': {2: 'Te'}, 'new': {0: 'N'}}, opset_version=17, dynamo=False)
        prompt = torch.tensor([[7, 4, 18, 89, 89, 5, 9, 11, 13, 15]]); eo = IndicCanaryEncoderOutput(last_hidden_state=hs, lengths=torch.tensor([63]))
        r1 = m(decoder_input_ids=prompt, encoder_outputs=eo, use_cache=True); t = r1.logits[:, -1].argmax(-1, keepdim=True)
        r2 = m(decoder_input_ids=t, encoder_outputs=eo, past_key_values=r1.past_key_values, use_cache=True)
    # the decoder loses nothing at 8 bits (same transcripts as full precision on the test clips)
    for f in ('cross_kv.onnx', 'decoder_kv.onnx'):
        quantize_dynamic(os.path.join(FP, f), os.path.join(OUT, f), op_types_to_quantize=['MatMul'], weight_type=QuantType.QUInt8, extra_options={'MatMulConstBOnly': True})
    for folder, limit in ((FP, 5e-3), (OUT, None)):
        cs = ort.InferenceSession(os.path.join(folder, 'cross_kv.onnx')); ds = ort.InferenceSession(os.path.join(folder, 'decoder_kv.onnx'))
        c = cs.run(None, {'encoder_hidden_states': hs.numpy()})[0]
        o1 = ds.run(None, {'input_ids': prompt.numpy(), 'past': np.zeros((0, LAYERS * 2, HEADS, HEAD_DIM), np.float32), 'cross': c})
        o2 = ds.run(None, {'input_ids': t.numpy(), 'past': o1[1], 'cross': c})
        diff = max(float(np.abs(o1[0] - r1.logits[:, -1].numpy()).max()), float(np.abs(o2[0] - r2.logits[:, -1].numpy()).max()))
        print(f"decoder ({'full precision' if limit else '8-bit'}): largest difference from the original {diff:.2e}")
        if limit: assert diff < limit, 'the exported decoder does not match the original'


def quantise():
    """8-bit arithmetic (unsigned weights: signed ones overflow on Intel CPUs without VNNI) for every encoder MatMul except the sensitive 64."""
    import onnx
    from onnxruntime.quantization import quantize_dynamic, QuantType
    src = os.path.join(FP, 'encoder.onnx'); os.makedirs(ENCQ, exist_ok=True)
    names = [n.name for n in onnx.load(src, load_external_data=False).graph.node if n.op_type == 'MatMul']
    keep = [n for n in names if not SENSITIVE.search(n)]
    quantize_dynamic(src, os.path.join(ENCQ, 'encoder.onnx'), op_types_to_quantize=['MatMul'], weight_type=QuantType.QUInt8, nodes_to_quantize=keep,
                     extra_options={'MatMulConstBOnly': True}, use_external_data_format=True)
    print(f'encoder: {len(keep)} of {len(names)} MatMul nodes on 8-bit arithmetic, {len(names) - len(keep)} left on full precision')


def store():
    """The weights still in full precision (the sensitive 64 and the 1x1 convolutions) stored as 8 bits and widened
    when used: a smaller file and less memory; the arithmetic stays full precision, so the output hardly moves."""
    import numpy as np, onnx
    from onnx import numpy_helper, helper
    m = onnx.load(os.path.join(ENCQ, 'encoder.onnx')); init = {i.name: i for i in m.graph.initializer}; added = {}
    for node in m.graph.node:
        if node.op_type not in ('MatMul', 'Conv') or node.input[1] not in init: continue
        name = node.input[1]; w = numpy_helper.to_array(init[name]).astype(np.float32)
        conv = node.op_type == 'Conv'
        if w.size < (500_000 if conv else 1_000_000) or (not conv and w.ndim != 2): continue
        axis = 0 if conv else 1   # one scale per output channel
        peak = np.abs(w).reshape(w.shape[0], -1).max(axis=1) if conv else np.abs(w).max(axis=0)
        scale = np.maximum(peak, 1e-8) / 127.0
        q = np.clip(np.round(w / (scale.reshape(-1, *[1] * (w.ndim - 1)) if conv else scale)), -127, 127).astype(np.int8)
        init[name].CopyFrom(numpy_helper.from_array(q, name + '_q'))
        m.graph.initializer.extend([numpy_helper.from_array(scale.astype(np.float32), name + '_s'), numpy_helper.from_array(np.zeros(len(scale), np.int8), name + '_z')])
        added[node.name] = helper.make_node('DequantizeLinear', [name + '_q', name + '_s', name + '_z'], [name + '_dq'], axis=axis, name=name + '_DQ')
        node.input[1] = name + '_dq'
    nodes = list(m.graph.node); del m.graph.node[:]
    for nd in nodes:
        if nd.name in added: m.graph.node.append(added[nd.name])
        m.graph.node.append(nd)
    os.makedirs(OUT, exist_ok=True)
    onnx.save(m, os.path.join(OUT, 'encoder.onnx'))
    print(f"encoder: {len(added)} weight tensors stored as 8 bits; file {os.path.getsize(os.path.join(OUT, 'encoder.onnx')) >> 20} MB")


def words():
    """The word-piece list, the licence and the credit that go with the graphs."""
    import json
    sys.path.insert(0, SRC)
    from tokenization_indic_canary import IndicCanaryTokenizer
    tk = IndicCanaryTokenizer.from_pretrained(SRC)
    with open(os.path.join(OUT, 'vocab.json'), 'w', encoding='utf-8') as f: json.dump(tk.ids_to_pieces(list(range(tk.vocab_size))), f, ensure_ascii=False)
    shutil.copy(os.path.join(SRC, 'Bodhan_AI_Open_Model_License.md'), os.path.join(OUT, 'LICENSE.md'))
    shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'NOTICE.md'), os.path.join(OUT, 'NOTICE.md'))
    print('output:', {f: os.path.getsize(os.path.join(OUT, f)) >> 20 for f in sorted(os.listdir(OUT))}, 'MB')


STAGES = {'encoder': encoder, 'decoder': decoder, 'quantise': quantise, 'store': store, 'words': words}
if __name__ == '__main__':
    if STAGE: STAGES[STAGE]()
    else:
        for name in STAGES: subprocess.run([sys.executable, os.path.abspath(__file__), SRC, WORK, OUT, name], check=True)
