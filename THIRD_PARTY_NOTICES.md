# Third-party notices

Howdunnit includes code from the projects below. Their licences apply to the
portions taken from them. `npm run check:licenses` checks every dependency's licence against the allowed list; the licence texts are in the generated notices shipped with the app (`THIRD_PARTY_NOTICES.txt`).

The embedding model (`resources/models/`) and the typefaces (`src/renderer/common/design/fonts/`) are kept in the repository, so the app downloads nothing to run; the model files are pinned by SHA-256 in a test. Their licences are printed in the generated notices.

## Unseen (MIT)

Source: https://github.com/repowise-dev/unseen at commit 580c1ef9252ffb26597639b60dabbd9a6e785443.
Howdunnit started as a copy of this repository. Unless they were added later, these derive from it: the application code (`src/`), tests (`tests/`), documentation in `docs/` other than `docs/experiments.md`, the GitHub workflows and templates, the community files `CONTRIBUTING.md`, `SECURITY.md` and `ETHICS.md`, and the build and tool configuration. `CODE_OF_CONDUCT.md` is the Contributor Covenant 2.1 and credits it.

Copyright (c) 2026 repowise-dev and Unseen contributors. Licensed under the MIT License (full text in `LICENSE`).

## Tree-sitter runtime and grammars (MIT)

The project index parses source files with tree-sitter, running in the index worker. The runtime is the npm package `web-tree-sitter` 0.26.13 (https://github.com/tree-sitter/tree-sitter, MIT, Copyright (c) 2018-2024 Max Brunsfeld). The grammar `.wasm` files come from `@vscode/tree-sitter-wasm` 0.3.1 (https://github.com/microsoft/vscode-tree-sitter-wasm, MIT, Copyright (c) Microsoft Corporation), a build-time dependency: only the 11 grammar files below and the runtime `web-tree-sitter.wasm` are copied into the app (`out/main/grammars`, by `scripts/copy-grammars.mjs`). That package's `cgmanifest.json` lists only tree-sitter itself, so each grammar's licence was read from its upstream repository's `LICENSE` file at the version or commit that package's build (`build/main.ts` and `package.json` at tag v0.3.1) names. Versions shown with a caret are the ranges in that package's `package.json`; the licence was checked at the lowest version of the range, and a grammar from a later release of the same repository carries the repository's licence file.

| Grammar file | Upstream repository | Built from | Licence | Copyright line |
| --- | --- | --- | --- | --- |
| tree-sitter-typescript.wasm, tree-sitter-tsx.wasm | https://github.com/tree-sitter/tree-sitter-typescript | ^0.23.2 (checked v0.23.2) | MIT | Copyright (c) 2017 Max Brunsfeld |
| tree-sitter-javascript.wasm | https://github.com/tree-sitter/tree-sitter-javascript | ^0.25.0 (checked v0.25.0) | MIT | Copyright (c) 2014 Max Brunsfeld |
| tree-sitter-python.wasm | https://github.com/tree-sitter/tree-sitter-python | ^0.25.0 (checked v0.25.0) | MIT | Copyright (c) 2016 Max Brunsfeld |
| tree-sitter-go.wasm | https://github.com/tree-sitter/tree-sitter-go | ^0.25.0 (checked v0.25.0) | MIT | Copyright (c) 2014 Max Brunsfeld |
| tree-sitter-rust.wasm | https://github.com/tree-sitter/tree-sitter-rust | commit 261b20226c04ef601adbdf185a800512a5f66291 | MIT | Copyright (c) 2017 Maxim Sokolov |
| tree-sitter-java.wasm | https://github.com/tree-sitter/tree-sitter-java | ^0.23.5 (checked v0.23.5) | MIT | Copyright (c) 2017 Ayman Nadeem |
| tree-sitter-c-sharp.wasm | https://github.com/tree-sitter/tree-sitter-c-sharp | commit 485f0bae0274ac9114797fc10db6f7034e4086e3 | MIT | Copyright (c) 2014-2023 Max Brunsfeld, Damien Guard, Amaan Qureshi, and contributors |
| tree-sitter-cpp.wasm | https://github.com/tree-sitter/tree-sitter-cpp | commit 12bd6f7e96080d2e70ec51d4068f2f66120dde35 | MIT | Copyright (c) 2014 Max Brunsfeld |
| tree-sitter-ruby.wasm | https://github.com/tree-sitter/tree-sitter-ruby | ^0.23.1 (checked v0.23.1) | MIT | Copyright (c) 2016 Rob Rix |
| tree-sitter-php.wasm | https://github.com/tree-sitter/tree-sitter-php | 0.24.2 | MIT | Copyright (c) 2017 Josh Vera, GitHub; Copyright (c) 2019 Max Brunsfeld, Amaan Qureshi, Christian Frøystad, Caleb White |

The table repeats `scripts/grammar-notices.json`, the list that the generated notices print with the MIT text; a test fails when a shipped grammar has no entry there.

The tree-sitter runtime inside `@vscode/tree-sitter-wasm` and `web-tree-sitter.wasm` are built from https://github.com/tree-sitter/tree-sitter (MIT). Plain C files are parsed with the C++ grammar; this is not a claim of C support.
