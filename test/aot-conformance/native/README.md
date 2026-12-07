# Local wasm2c conformance run

Use Apple Silicon macOS, arm64 Node.js 22 or newer, and Xcode with the
macOS SDK and `xcrun`. First follow the [reference README](../README.md)
from a clean Git checkout and keep its `scratch` directory and packet.

## Obtain the pinned inputs

1. The reference README's `npm ci` installs `wabt@1.0.39` from the exact
   npm dependency and integrity in the root lockfile. The translator is
   `node_modules/wabt/bin/wasm2c`, run by Node, not a Homebrew or PATH
   executable. Its SHA-256 must be
   `c58625569940e8d76d3b4d921865f98b147fbb980933744b81e33fb47b214598`.
2. On GitHub, open the upstream repository `WebAssembly/wabt`, release
   `1.0.39`, and obtain its **source code** archive, not a platform
   binary. The release points to commit
   `ad75c5edcdff96d73c245b57fbc07607aaca9f95`; use the archive for that
   commit. Extract it outside the AIR checkout. Use its `wasm2c/`
   directory, which contains the eight sources and headers listed with
   their Git blob hashes in [wabt.lock.json](wabt.lock.json). No WABT
   build or submodule checkout is needed.

```sh
WABT_RUNTIME_DIR=/path/to/extracted/wabt-source/wasm2c
node test/aot-conformance/native/smoke.mjs "$scratch/packet" "$WABT_RUNTIME_DIR" "$scratch/host"
```

The harness checks the packet against the fixed fixture digests and
checks the translator and all eight runtime inputs before creating the
output directory. It does not fetch anything. A successful run writes
`derived-build.json` and `host-native-receipt.json` in the output
directory. The receipt covers 25 outcomes: 17 native entries (14 values
and three integer traps), eight refusals, and zero fallback. Each native
call gets a fresh instance, including after a trap.

The resulting executable is local test output. Do not distribute or
deploy it. This harness accepts only the listed fixtures and is not a
sandbox or a production execution service.
