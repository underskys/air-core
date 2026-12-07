# AIR Core v0.54.1: host-only AOT preview

This GitHub-only preview adds an opt-in, source-only conformance harness
for Apple Silicon macOS. It checks the same neutral fixtures on Node/V8
and on native code generated locally by wasm2c. In a full Git checkout,
follow the instructions in `test/aot-conformance/README.md`.

The preview does not ship a native executable, run by default or change
compiler semantics, runtime behavior, AIR ABI or Host ABI. It does not
support deployment, on-device execution or native Linux. There is no
npm publication or change to the npm package's public surface.
