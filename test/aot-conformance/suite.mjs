import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const bytes = (file) => readFileSync(file);
const json = (file) => JSON.parse(bytes(file));
const encode = (value) => JSON.stringify(value, null, 2) + "\n";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const i32 = (n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
const caseBytes = bytes(path.join(here, "cases.json"));
const matrix = JSON.parse(caseBytes);
const requests = matrix.cases.map(({ expected: _expected, ...request }) => request);
const ids = Object.keys(matrix.modules);
const version = json(path.join(repo, "package.json")).version;
const profile = matrix.profile;
const suiteHash = sha(caseBytes);

function cli(...args) {
  return execFileSync(process.execPath, [path.join(repo, "bin/airc.js"), ...args], { cwd: repo, encoding: "utf8" });
}

function put(dir, name, data) {
  writeFileSync(path.join(dir, name), data, { flag: "wx" });
}

function build(dir) {
  const compilerGitCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  mkdirSync(dir);
  const modules = {};
  for (const id of ids) {
    const fixture = path.join(here, "fixtures", id + ".air");
    const output = path.join(dir, id + ".wasm");
    cli("format", fixture, "--check", "--source-profile", profile);
    cli("verify", fixture, "--source-profile", profile);
    cli("build", fixture, "--source-profile", profile, "--emit", "wasm", "-o", output);
    const wasm = bytes(output);
    const module = new WebAssembly.Module(wasm);
    const functions = WebAssembly.Module.exports(module).filter(({ kind }) => kind === "function").map(({ name }) => name).sort();
    assert.deepEqual(functions, Object.keys(matrix.modules[id]).sort(), id + " function exports");
    const imports = WebAssembly.Module.imports(module);
    assert.equal(imports.length, id === "import" ? 1 : 0, id + " import count");
    modules[id] = {
      file: id + ".wasm",
      sha256: sha(wasm),
      bytes: wasm.length,
      sourceSha256: sha(bytes(fixture)),
      exports: matrix.modules[id],
    };
  }
  put(dir, "manifest.json", encode({
    schema: 1,
    airVersion: version,
    compilerGitCommit,
    compilerLockSha256: sha(bytes(path.join(repo, "package-lock.json"))),
    profile,
    expectationsSha256: suiteHash,
    requestsSha256: sha(encode(requests)),
    modules,
  }));
  put(dir, "requests.json", encode(requests));
  console.log("Built and verified " + ids.length + " modules; " + requests.length + " ordered requests.");
}

function load(dir) {
  const manifestBytes = bytes(path.join(dir, "manifest.json"));
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.schema, 1);
  assert.equal(manifest.airVersion, version);
  assert(/^[a-f0-9]{40}$/.test(manifest.compilerGitCommit), "compiler checkout identity required");
  assert.equal(manifest.compilerLockSha256, sha(bytes(path.join(repo, "package-lock.json"))));
  assert.equal(manifest.profile, profile);
  assert.equal(manifest.expectationsSha256, suiteHash);
  const requestBytes = bytes(path.join(dir, "requests.json"));
  assert.equal(manifest.requestsSha256, sha(requestBytes));
  assert.deepEqual(JSON.parse(requestBytes), requests);
  assert.deepEqual(Object.keys(manifest.modules).sort(), ids.toSorted());
  const inputs = new Map();
  for (const id of ids) {
    const m = manifest.modules[id];
    assert.equal(m.file, id + ".wasm");
    assert.deepEqual(m.exports, matrix.modules[id]);
    assert.equal(m.sourceSha256, sha(bytes(path.join(here, "fixtures", id + ".air"))));
    const wasm = bytes(path.join(dir, m.file));
    assert.equal(wasm.byteLength, m.bytes, id + " Wasm length");
    assert.equal(sha(wasm), m.sha256, id + " Wasm digest");
    inputs.set(id, wasm);
  }
  return { manifest, manifestSha256: sha(manifestBytes), inputs };
}

const refused = (reason) => ({ kind: "refused", reason });

function createAdmission(bundle) {
  const compiled = new Map();
  return function admit(request) {
    const { module: id, export: name, args, identity } = request;
    const m = bundle.manifest.modules[id];
    const wasm = bundle.inputs.get(id);
    const expectedSize = m.bytes + Number(identity === "wrong-size");
    const expectedDigest = identity === "wrong-digest" ? "0".repeat(64) : m.sha256;
    if (wasm.byteLength !== expectedSize) return { refusal: refused("artifact-size") };
    if (sha(wasm) !== expectedDigest) return { refusal: refused("artifact-digest") };

    let module = compiled.get(id);
    if (!module) {
      module = new WebAssembly.Module(wasm);
      if (WebAssembly.Module.imports(module).length !== 0) return { refusal: refused("host-imports") };
      compiled.set(id, module);
    }
    if (!Object.hasOwn(m.exports, name)) return { refusal: refused("unknown-export") };
    if (args.length !== m.exports[name]) return { refusal: refused("wrong-arity") };
    if (!args.every(i32)) return { refusal: refused("invalid-i32") };
    return { module };
  };
}

function runReference(bundle, instantiate = (module) => new WebAssembly.Instance(module)) {
  const admit = createAdmission(bundle);
  function invoke(request) {
    const { module, refusal } = admit(request);
    if (refusal) return refusal;
    const { module: id, export: name, args } = request;
    const instance = instantiate(module);
    const func = instance.exports[name];
    assert.equal(typeof func, "function", "bound export must be present");
    assert.equal(func.length, bundle.manifest.modules[id].exports[name], "bound export arity must match Wasm");
    try {
      const value = func(...args);
      assert(i32(value), "expected a signed i32 result");
      return { kind: "value", value };
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) return { kind: "trap" };
      throw error;
    }
  }
  return {
    schema: 1,
    manifestSha256: bundle.manifestSha256,
    platform: "node-reference",
    execution: "reference-wasm",
    backend: "Node " + process.version + " / V8 " + process.versions.v8,
    outcomes: requests.map((req) => ({
      id: req.id,
      wasmSha256: bundle.manifest.modules[req.module].sha256,
      fallback: false,
      outcome: invoke(req),
    })),
  };
}

function checkReference(bundle, receipt) {
  assert.equal(receipt.schema, 1);
  assert.equal(receipt.manifestSha256, bundle.manifestSha256, "wrong manifest digest");
  assert.equal(receipt.platform, "node-reference", "wrong platform");
  assert(typeof receipt.backend === "string" && receipt.backend.trim(), "backend identity missing");
  assert.equal(receipt.execution, "reference-wasm");
  checkOutcomes(bundle, receipt.outcomes);
}

function checkOutcomes(bundle, outcomes) {
  assert(Array.isArray(outcomes), "outcomes required");
  assert.equal(outcomes.length, matrix.cases.length, "incomplete outcome list");
  for (const [index, test] of matrix.cases.entries()) {
    const row = outcomes[index];
    assert.equal(row?.id, test.id, "missing, duplicate or out of order case");
    assert.equal(row.wasmSha256, bundle.manifest.modules[test.module].sha256, test.id + ": different Wasm");
    assert.equal(row.fallback, false, test.id + ": fallback is not a native AOT result");
    assert.deepEqual(row.outcome, test.expected, test.id + ": outcome mismatch");
  }
}

function selfTest(bundle) {
  let instantiations = 0;
  const reference = runReference(bundle, (module) => {
    instantiations++;
    return new WebAssembly.Instance(module);
  });
  checkReference(bundle, reference);
  assert.equal(instantiations, matrix.cases.filter(({ expected }) => expected.kind !== "refused").length,
    "a refusal must not instantiate the module");
  const reused = new Map();
  const reuse = runReference(bundle, (module) => {
    if (!reused.has(module)) reused.set(module, new WebAssembly.Instance(module));
    return reused.get(module);
  });
  assert.throws(() => checkReference(bundle, reuse), /state_fresh_after_success/);
  assert.equal(reuse.outcomes.find(({ id }) => id === "state_fresh_after_trap").outcome.value, 456);

  console.log(requests.length + " reference cases pass; the state reuse control was caught.");
}

function main([command, bundleDir, ...rest]) {
  if (rest.length || !bundleDir || !["build", "reference", "self-test"].includes(command)) {
    console.error("Usage: node suite.mjs build|reference|self-test <bundle-dir>");
    process.exitCode = 2;
  } else if (command === "build") {
    build(path.resolve(bundleDir));
  } else {
    const bundle = load(path.resolve(bundleDir));
    if (command === "reference") {
      const receipt = runReference(bundle);
      checkReference(bundle, receipt);
      process.stdout.write(encode(receipt));
    } else {
      selfTest(bundle);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

export { checkOutcomes, createAdmission, load, requests };
