# Cohere Transcribe 2 Nano, 8-bit ONNX build for Dexterity Connect

Cohere Transcribe 2 Nano by Cohere and Cohere Labs
(https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano), licensed under the Apache License,
Version 2.0 (LICENSE.md in this folder).

This is a modified copy, not the original model: the official weights were exported to three
ONNX graphs (encoder, cross-attention cache, decoder) and quantised to 8 bits by Dexterity Design
Services Pvt. Ltd. for use inside its own office app. It is not affiliated with or endorsed by
Cohere.

How it was made: tools/speech-nano in the Dexterity Connect repository
(export.py, then quantise.py).
