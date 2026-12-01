This folder holds the small text-embedding model Howdunnit uses to match typed questions and what is said in a meeting to the pages of a project's notes by meaning.
The model is Snowflake `snowflake-arctic-embed-s`: a BERT-style model with 384 dimensions and 512 positions, in its 8-bit quantized ONNX form.
It came from https://huggingface.co/Snowflake/snowflake-arctic-embed-s (file `onnx/model_quantized.onnx`, fetched 2026-11-12), together with its tokenizer files.
It is licensed under Apache-2.0; the licence text is in the `LICENSE` file beside this one.
sha256 of `model_quantized.onnx`: f93ff225320628d2e88baf2a395cae791b0e3b27edf5c70bf7b312a4d3260c14
sha256 of `tokenizer.json`: 91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854
sha256 of `tokenizer_config.json`: 9ca59277519f6e3692c8685e26b94d4afca2d5438deff66483db495e48735810
The model runs on the user's PC only. No text is sent anywhere to be embedded. A test pins the three hashes above.
