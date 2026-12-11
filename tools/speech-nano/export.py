# Cohere Transcribe 2 Nano -> three ONNX graphs with the same inputs and outputs as the Flex engine's:
#   encoder.onnx   feats [1,128,T] (log-mel, band-major)      -> hidden_states [1,S,1024] (projected to the decoder width)
#   cross_kv.onnx  encoder_hidden_states [1,S,1024]           -> cross [L*2, 8, S, 128]   (k_norm applied)
#   decoder_kv.onnx input_ids [1,N], past [P, L*2, 4, 128], cross -> logits [1,V] (last position), new [N, L*2, 4, 128]
# Usage: python export.py <hf model dir (CohereLabs/cohere-transcribe-2.0-nano)> <out dir> [a 16 kHz WAV to check with]
# Needs transformers 5.5 or later (cohere_asr_v2), torch, onnx, onnxruntime, soundfile.
import sys, os, json, torch, torch.nn as nn, numpy as np
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
from transformers.models.cohere_asr_v2.modeling_cohere_asr_v2 import apply_rotary_pos_emb
SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
m = AutoModelForSpeechSeq2Seq.from_pretrained(SRC, dtype=torch.float32).eval()
proc = AutoProcessor.from_pretrained(SRC)
core = m.model; enc, dec, proj = core.encoder, core.decoder, core.multi_modal_projector
head = m.get_output_embeddings()
L = len(dec.layers); KVH = dec.config.num_key_value_heads; H = dec.config.num_attention_heads; HD = dec.config.head_dim
REP = H // KVH; SCALE = HD ** -0.5
print('layers', L, 'heads', H, 'kv heads', KVH, 'head dim', HD, 'vocab', head.weight.shape[0])

class Enc(nn.Module):
    def __init__(s): super().__init__(); s.enc = enc; s.proj = proj
    def forward(s, feats):
        return s.proj(s.enc(input_features=feats.transpose(1, 2)).last_hidden_state)

class Cross(nn.Module):
    def __init__(s): super().__init__(); s.dec = dec
    def forward(s, hs):
        out = []
        for l in dec.layers:
            a = l.encoder_attn
            k = a.k_norm(a.k_proj(hs).view(1, -1, H, HD)).transpose(1, 2)
            v = a.v_proj(hs).view(1, -1, H, HD).transpose(1, 2)
            out += [k, v]
        return torch.cat(out, 0)

def attend(q, k, v, mask):
    s = torch.matmul(q, k.transpose(-1, -2)) * SCALE
    if mask is not None: s = s + mask
    return torch.matmul(torch.softmax(s, -1), v)

class Dec(nn.Module):
    def __init__(s): super().__init__(); s.dec = dec; s.head = head
    def forward(s, input_ids, past, cross):
        P = torch._shape_as_tensor(past)[0]; N = torch._shape_as_tensor(input_ids)[1]
        h = dec.embed_tokens(input_ids)
        pos = (torch.arange(N) + P).view(1, -1)
        cos, sin = dec.rotary_emb(h, pos)
        p = past.permute(1, 2, 0, 3)   # [L*2, KVH, P, HD]
        mask = (torch.arange(P + N).view(1, -1) > P + torch.arange(N).view(-1, 1)).to(torch.float32) * -1e9
        new = []
        for n, l in enumerate(dec.layers):
            a = l.self_attn
            x = l.input_layernorm(h)
            q = a.q_norm(a.q_proj(x).view(1, -1, H, HD)).transpose(1, 2)
            k = a.k_norm(a.k_proj(x).view(1, -1, KVH, HD)).transpose(1, 2)
            v = a.v_proj(x).view(1, -1, KVH, HD).transpose(1, 2)
            q, k = apply_rotary_pos_emb(q, k, cos, sin)
            new += [k[0], v[0]]
            K = torch.cat([p[2 * n:2 * n + 1], k], 2).repeat_interleave(REP, 1)
            V = torch.cat([p[2 * n + 1:2 * n + 2], v], 2).repeat_interleave(REP, 1)
            o = attend(q, K, V, mask).transpose(1, 2).reshape(1, -1, H * HD)
            h = h + a.o_proj(o)
            c = l.encoder_attn
            x = l.post_attention_layernorm(h)
            q = c.q_norm(c.q_proj(x).view(1, -1, H, HD)).transpose(1, 2)
            o = attend(q, cross[2 * n:2 * n + 1], cross[2 * n + 1:2 * n + 2], None).transpose(1, 2).reshape(1, -1, H * HD)
            h = h + c.o_proj(o)
            h = h + l.mlp(l.final_layernorm(h))
        return s.head(dec.norm(h[:, -1])), torch.stack(new, 0).permute(2, 0, 1, 3)

# reference: a real clip through the HF model, greedy, no dither
import soundfile as sf
wav = sys.argv[3] if len(sys.argv) > 3 else None
if wav: audio, sr = sf.read(wav, dtype='float32')
else: audio, sr = (np.sin(np.arange(16000 * 4) / 7) * 0.1).astype(np.float32), 16000   # no clip given: a tone, which still checks the graphs
proc.feature_extractor.dither = 0.0
inp = proc.apply_transcription_request(audio, language='en', sampling_rate=sr)
feats = inp['input_features'][:, : int(inp['attention_mask'].sum())]   # valid frames only
prompt = inp['decoder_input_ids']
with torch.no_grad():
    ref_ids = m.generate(input_features=feats, attention_mask=torch.ones(feats.shape[:2], dtype=torch.long), decoder_input_ids=prompt, max_new_tokens=200)[0, prompt.shape[1]:].tolist()
    fb = feats.transpose(1, 2).contiguous()
    hs = Enc()(fb); ck = Cross()(hs)
    torch.onnx.export(Enc(), (fb,), OUT + '/encoder.onnx', input_names=['feats'], output_names=['hidden_states'],
                      dynamic_axes={'feats': {2: 'T'}, 'hidden_states': {1: 'S'}}, opset_version=17, dynamo=False)
    torch.onnx.export(Cross(), (hs,), OUT + '/cross_kv.onnx', input_names=['encoder_hidden_states'], output_names=['cross'],
                      dynamic_axes={'encoder_hidden_states': {1: 'S'}, 'cross': {2: 'S'}}, opset_version=17, dynamo=False)
    torch.onnx.export(Dec(), (prompt, torch.zeros(3, L * 2, KVH, HD), ck), OUT + '/decoder_kv.onnx', input_names=['input_ids', 'past', 'cross'],
                      output_names=['logits', 'new'], dynamic_axes={'input_ids': {1: 'N'}, 'past': {0: 'P'}, 'cross': {2: 'S'}, 'new': {0: 'N'}},
                      opset_version=17, dynamo=False)
vocab = proc.tokenizer.convert_ids_to_tokens(list(range(head.weight.shape[0])))
json.dump(vocab, open(OUT + '/vocab.json', 'w', encoding='utf-8'), ensure_ascii=False)

# check: the three graphs on ONNX runtime, greedy, against the HF model's own output
import onnxruntime as ort
def run(dirp):
    es = ort.InferenceSession(dirp + '/encoder.onnx'); cs = ort.InferenceSession(dirp + '/cross_kv.onnx'); ds = ort.InferenceSession(dirp + '/decoder_kv.onnx')
    h = es.run(None, {'feats': fb.numpy()})[0]; c = cs.run(None, {'encoder_hidden_states': h})[0]
    past = np.zeros((0, L * 2, KVH, HD), np.float32); nxt = prompt.numpy(); out = []
    for _ in range(200):
        lg, nw = ds.run(None, {'input_ids': nxt, 'past': past, 'cross': c})
        past = np.concatenate([past, nw], 0); t = int(lg.argmax())
        if t in (2, 3): break
        out.append(t); nxt = np.array([[t]], np.int64)
    return out, np.abs(h - hs.numpy()).max()
ids, d = run(OUT)
print('encoder max diff %.2e' % d, '| same words as the original:', ids == ref_ids)
print('ORIG:', proc.tokenizer.decode(ref_ids, skip_special_tokens=True))
print('ONNX:', proc.tokenizer.decode(ids, skip_special_tokens=True))
for f in ('encoder.onnx', 'cross_kv.onnx', 'decoder_kv.onnx'):
    print(f, round(sum(os.path.getsize(os.path.join(OUT, x)) for x in os.listdir(OUT) if x.startswith(f.split('.')[0])) / 1e6), 'MB')
