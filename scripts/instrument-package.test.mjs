import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const MANIFEST_PATH = resolve(ROOT, "performance/instrument.json");

function readManifest() {
  return JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
}

function collectRelativeJsImports(entryFile) {
  const visited = new Set();
  const queue = [entryFile];
  const importPattern = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.[^"']+)["']/g;

  while (queue.length) {
    const current = queue.pop();
    if (visited.has(current)) continue;
    visited.add(current);
    const source = readFileSync(resolve(ROOT, current), "utf8");
    for (const match of source.matchAll(importPattern)) {
      const target = posix.normalize(posix.join(dirname(current), match[1]));
      if (target.startsWith("pkg/")) continue;
      if (!visited.has(target)) queue.push(target);
    }
  }
  return visited;
}

function collectRuntimeRustFiles(dir) {
  const files = [];
  for (const entry of readdirSync(resolve(ROOT, dir), { withFileTypes: true })) {
    const rel = posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRuntimeRustFiles(rel));
    } else if (entry.isFile() && entry.name.endsWith(".rs") && entry.name !== "tests.rs") {
      files.push(rel);
    }
  }
  return files;
}

test("performance/instrument.json lists existing, unique files", () => {
  const manifest = readManifest();
  assert.equal(manifest.name, "confluon");
  assert.equal(manifest.api, 1);
  assert.equal(manifest.export, "Confluon");
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0);
  assert.equal(new Set(manifest.files).size, manifest.files.length);

  for (const file of manifest.files) {
    assert.ok(existsSync(resolve(ROOT, file)), `missing packaged file: ${file}`);
  }
});

test("performance/instrument.json includes every transitive JS and runtime Rust dependency", () => {
  const manifest = readManifest();
  const packaged = new Set(manifest.files);

  const reachableJs = collectRelativeJsImports(manifest.entry);
  for (const file of reachableJs) {
    assert.ok(
      packaged.has(file),
      `performance/instrument.json is missing imported module: ${file}`,
    );
  }

  const rustFiles = collectRuntimeRustFiles("src");
  for (const file of rustFiles) {
    assert.ok(
      packaged.has(file),
      `performance/instrument.json is missing Rust module: ${file}`,
    );
  }
  assert.equal(relative(ROOT, resolve(ROOT, manifest.entry)), manifest.entry);
});
