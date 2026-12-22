# Third-party notices

Dexterity Connect includes, or downloads on request, the following open-source software and model weights.

## Hex (dictation clean-up rules ported to packages/core/src/dictation.ts)

https://github.com/anomalyco/hex

```
MIT License

Copyright (c) 2026 Christopher Langton

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## llama.cpp (llama-server, shipped beside the office hub and with the Windows app)

https://github.com/ggml-org/llama.cpp, build b12662

```
MIT License

Copyright (c) 2023-2026 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Models

- Moonshine Base (onnx-community/moonshine-base-ONNX), shipped with the desktop app: MIT licence, Useful Sensors.
- Downloaded on request by the desktop app: Cohere Transcribe (onnx-community/cohere-transcribe-03-2026-ONNX), Whisper large-v3-turbo, small and base.en (MIT, OpenAI), Moonshine Tiny (MIT). Each keeps the licence on its model card.
- Downloaded on request by the office hub: Qwen3 4B Instruct 2507, Qwen3.5 4B and 2B (Apache-2.0, Alibaba Qwen team), Phi-4 mini instruct (MIT, Microsoft), as Q4_K_M GGUF files from unsloth.

## Runtimes

- transformers.js (Apache-2.0, Hugging Face) and ONNX Runtime (MIT, Microsoft) run the speech models on each PC.
- PDFium (BSD-3-Clause, the PDFium authors and Google) draws PDF pages in the desktop app; built to WebAssembly by @embedpdf/pdfium (MIT, EmbedPDF). Its licence is shipped as `pdfjs/PDFIUM-LICENSE`.
