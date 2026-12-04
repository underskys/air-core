import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkOutcomes, createAdmission, load, requests } from "../suite.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const read = (file) => readFileSync(file);
const encode = (data) => JSON.stringify(data, null, 2) + "\n";
const hash = (data) => createHash("sha256").update(data).digest("hex");
const pin = JSON.parse(read(path.join(here, "wabt.lock.json")));
// These hashes come from the reviewed neutral fixture build, not the caller's manifest.
const fixtureSha256 = {
  scalar: "cdc073409bb2caf4b9c7fdeb716e5bc565e759b5fb436e15af2e5b181b1ac6c1",
  state: "83a1a7069224e5c0f55ab9126b9eafe7890afd03f459e0fcf5512c04bf89ab3f",
  import: "e681e3009b521e6b0d404dcfdbb756061cd32932c6fb5b3378a9ab75fa5f006e",
};
const flags = [
  "-std=gnu11", "-O2", "-DWASM_RT_USE_MMAP=0", "-DWASM_RT_MEMCHECK_BOUNDS_CHECK=1",
  "-DWASM_RT_USE_SEGUE=0",
];
const sourceNames = ["scalar.c", "state.c", "bridge.c", "wasm-rt-impl.c",
  "wasm-rt-mem-impl.c", "wasm-rt-exceptions-impl.c"];
const method = new Map([
  ["scalar:add", 0], ["scalar:choose", 1], ["scalar:fold_empty", 2],
  ["scalar:fold_five", 3], ["scalar:quotient", 4], ["state:read_cell", 5],
  ["state:write_then_read", 6], ["state:write_then_divide", 7],
]);

const env = {
  ...process.env,
  DEVELOPER_DIR: process.env.DEVELOPER_DIR ?? "/Applications/Xcode.app/Contents/Developer",
  ZERO_AR_DATE: "1",
};
const exec = (command, args, options = {}) => execFileSync(command, args, {
  env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024, ...options,
});
const xcrun = (...args) => exec("xcrun", args, { encoding: "utf8" }).trim();
const put = (dir, file, data) => writeFileSync(path.join(dir, file), data, { flag: "wx" });
const gitBlob = (bytes) => createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
const fileHash = (dir, name) => hash(read(path.join(dir, name)));

function verifyInputs(bundle, runtime) {
  for (const [id, digest] of Object.entries(fixtureSha256)) {
    assert.equal(hash(bundle.inputs.get(id)), digest, "unapproved host fixture bytes: " + id);
  }
  const wabt = path.join(repo, "node_modules/wabt");
  const wasm2c = path.join(wabt, "bin/wasm2c");
  assert.equal(JSON.parse(read(path.join(wabt, "package.json"))).version, pin.version);
  assert.equal(hash(read(wasm2c)), pin.wasm2cSha256, "different wasm2c executable");
  const runtimeInputs = Object.entries(pin.runtimeGitBlobSha1).map(([file, blob]) => {
    const bytes = read(path.join(runtime, file));
    assert.equal(gitBlob(bytes), blob, "wrong upstream runtime bytes: " + file);
    return [file, bytes];
  });
  for (const id of ["scalar", "state"]) {
    const wasm = bundle.inputs.get(id);
    assert.equal(WebAssembly.Module.imports(new WebAssembly.Module(wasm)).length, 0);
  }
  return { wasm2c, runtimeInputs };
}

function stage(bundle, { wasm2c, runtimeInputs }, output) {
  assert.equal(exec(process.execPath, [wasm2c, "--version"], { encoding: "utf8" }).trim(), pin.version);
  const runtimeFiles = {};
  for (const [f, bytes] of runtimeInputs) {
    put(output, f, bytes);
    runtimeFiles[f] = hash(bytes);
  }
  const sourceWasm = {};
  for (const id of ["scalar", "state"]) {
    const wasm = bundle.inputs.get(id);
    put(output, id + ".wasm", wasm);
    exec(process.execPath, [wasm2c, "-n", id, id + ".wasm", "-o", id + ".c"], { cwd: output });
    sourceWasm[id] = hash(wasm);
  }
  const bridgeSources = ["bridge.c", "bridge.h", "driver.c"];
  for (const file of bridgeSources) put(output, file, read(path.join(here, file)));
  const expected = ["scalar", "state"].flatMap((id) =>
    Object.keys(bundle.manifest.modules[id].exports).map((name) => id + ":" + name));
  assert.deepEqual([...method.keys()].sort(), expected.sort());
  return {
    packetManifestSha256: bundle.manifestSha256,
    translator: { version: pin.version, sha256: pin.wasm2cSha256 },
    upstreamRuntime: { tag: pin.tag, files: runtimeFiles },
    sourceWasm,
    translationArgs: ["-n", "<module>", "<module>.wasm", "-o", "<module>.c"],
    generated: Object.fromEntries(["scalar.c", "scalar.h", "state.c", "state.h", ...bridgeSources]
      .map((f) => [f, fileHash(output, f)])),
  };
}

function runHost(bundle, executable) {
  const admit = createAdmission(bundle);
  const planned = requests.map((req) => ({ req, refusal: admit(req).refusal }));
  const admitted = planned.filter(({ refusal }) => !refusal);
  const input = Buffer.alloc(20 * admitted.length);
  for (const [index, { req }] of admitted.entries()) {
    const offset = index * 20;
    const op = method.get(req.module + ":" + req.export);
    assert(Number.isInteger(op), "no native fixture dispatch entry");
    input.writeUInt32LE(op, offset);
    input.writeUInt32LE(req.args.length, offset + 4);
    req.args.forEach((value, i) => input.writeInt32LE(value, offset + 8 + i * 4));
  }
  const raw = exec(executable, [], { input, stdio: ["pipe", "pipe", "pipe"] });
  assert.equal(raw.length, admitted.length * 12, "incomplete native output");
  for (const invalid of [Buffer.alloc(20), Buffer.alloc(20, 255)]) {
    // Index zero requires two arguments. An all-ones index is not recognized.
    assert.throws(() => exec(executable, [], { input: invalid, stdio: ["pipe", "pipe", "pipe"] }),
      (error) => error.status === 3 && error.stdout?.length === 0, "native dispatch must refuse without a result");
  }
  let offset = 0;
  const outcomes = planned.map(({ req, refusal }) => {
    let outcome = refusal;
    if (!outcome) {
      assert.equal(raw.readUInt32LE(offset), method.get(req.module + ":" + req.export), req.id + ": wrong dispatch");
      const status = raw.readUInt32LE(offset + 4);
      const result = raw.readInt32LE(offset + 8);
      assert(status === 0 || status === 1, req.id + ": native failure");
      outcome = status === 1 ? { kind: "trap" } : { kind: "value", value: result };
      offset += 12;
    }
    return { id: req.id, wasmSha256: bundle.manifest.modules[req.module].sha256, fallback: false, outcome };
  });
  checkOutcomes(bundle, outcomes);
  return outcomes;
}

function appleTarget(sdk, output, build) {
  const clang = xcrun("--sdk", sdk, "--find", "clang");
  const sysroot = xcrun("--sdk", sdk, "--show-sdk-path");
  const cc = (args) => exec(clang, args, { cwd: output });
  const common = [...flags, "-I.", "-isysroot", sysroot];
  const tool = {
    compiler: exec(clang, ["--version"], { encoding: "utf8" }).split("\n")[0],
    compilerSha256: hash(read(clang)),
    sdk, sdkVersion: xcrun("--sdk", sdk, "--show-sdk-version"),
    flags,
  };
  return { ...tool, ...build(cc, common, sysroot) };
}

function buildHost(bundle, output) {
  return appleTarget("macosx", output, (cc, flags) => {
    const name = "air-aot-seed-host";
    const linkArgs = [...sourceNames, "driver.c", "-o", name];
    cc([...flags, ...linkArgs]);
    const executable = path.join(output, name);
    const outcomes = runHost(bundle, executable);
    put(output, "host-native-receipt.json", encode({
      schema: 1, platform: "macos-host-smoke", execution: "aot", environment: "desktop",
      backend: "wabt " + pin.version + " / wasm2c",
      manifestSha256: bundle.manifestSha256, executableSha256: hash(read(executable)), outcomes,
    }));
    return { status: "REFERENCE_CASES_MATCH", arch: process.arch,
      executable: name, executableSha256: hash(read(executable)), linkArgs, cases: outcomes.length };
  });
}

const args = process.argv.slice(2);
if (args.length !== 3 || args.some((arg) => !arg || arg.startsWith("-"))) {
  console.error("Usage: node smoke.mjs <packet-dir> <WABT-1.0.39-wasm2c-dir> <new-output-dir>");
  process.exitCode = 2;
} else if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error("The host preview requires Apple Silicon macOS and arm64 Node.js.");
  process.exitCode = 2;
} else {
  const [packet, runtime, dest] = args;
  const bundle = load(path.resolve(packet));
  const inputs = verifyInputs(bundle, path.resolve(runtime));
  const output = path.resolve(dest);
  mkdirSync(output);
  const build = stage(bundle, inputs, output);
  build.macos = buildHost(bundle, output);
  put(output, "derived-build.json", encode(build));
  console.log(encode({ macos: build.macos.status, cases: build.macos.cases }));
}
