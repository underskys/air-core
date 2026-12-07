# AIR host-only AOT preview

This opt-in conformance harness compares AIR's Wasm output on Node/V8 with
code translated locally by wasm2c on Apple Silicon macOS. It does not
change the AIR compiler, ABI or default execution path. It is not part
of the installed Core package.

## Run the reference

Start in the root of a clean Git checkout of this AIR version. A source
archive or an npm install is not a substitute: the packet binds the Git
commit, package version and dependency lock. Use Node.js 22 or newer and
npm. If the locked packages are already cached, add `--offline`.

```sh
npm ci --ignore-scripts --no-audit --no-fund
scratch=$(mktemp -d)
node test/aot-conformance/suite.mjs build "$scratch/packet"
node test/aot-conformance/suite.mjs reference "$scratch/packet" > "$scratch/reference.json"
node test/aot-conformance/suite.mjs self-test "$scratch/packet"
```

Use the packet produced by these commands, not a packet from an untrusted
source. It contains three Wasm modules and 25 ordered requests. The
[authored expectations](cases.json) stay in the checkout. The reference
checks values, integer traps and refusals, including state starting fresh
after a successful call and after a trap. The self-test detects deliberate
instance reuse.

## Compare on Apple Silicon macOS

Follow the [native tool setup](native/README.md), then run the native
harness against the same packet. It translates only the two pinned
import-free fixtures. The third fixture is for refusal, never translation.
It checks each outcome against the authored expectation, with no fallback.

The earlier neutral Mac experiment matched all 25 fixture outcomes on an
author-run build; it was not independently rerun. This harness makes no
performance or production deployment claim. Linux can run the Node/Wasm
reference, not the native preview.
