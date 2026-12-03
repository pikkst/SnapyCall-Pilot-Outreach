import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const blueprint = readFileSync(new URL("../render.yaml", import.meta.url), "utf8");
const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Guard the deliberately simple, single-service Blueprint contract. This is
// a source regression check, not a YAML parser or proof of live Render state.
function configValues(key) {
  return [...blueprint.matchAll(new RegExp("^\\s*" + key + "\\s*:\\s*(.*?)\\s*$", "gm"))]
    .map((match) => match[1]);
}

test("Render Blueprint keeps staging startup and build migration-free", () => {
  assert.deepEqual(configValues("startCommand"), ["npm start"]);
  assert.deepEqual(configValues("buildCommand"), ["npm ci --include=dev && npm run build"]);
  assert.deepEqual(configValues("preDeployCommand"), []);
  assert.deepEqual(configValues("autoDeployTrigger"), ["off"]);
});

test("Render Blueprint does not provision persistent admin bootstrap credentials", () => {
  assert.doesNotMatch(blueprint, /^\s*-\s*key:\s*ADMIN_PASSWORD(?:_HASH)?\s*$/m);
  assert.match(blueprint, /^\s*-\s*key:\s*ADMIN_EMAIL\s*$/m);
});

test("Render npm lifecycle does not indirectly invoke canonical migrations", () => {
  assert.equal(scripts.start, "node server/index.js");
  assert.equal(scripts.build, "prisma generate && vite build");
  for (const hook of [
    "prestart", "poststart", "prebuild", "postbuild",
    "preinstall", "install", "postinstall", "prepublish",
    "preprepare", "prepare", "postprepare",
  ]) {
    assert.equal(Object.hasOwn(scripts, hook), false, "Review automatic npm hook: " + hook);
  }
  assert.equal(scripts["db:deploy"], "prisma migrate deploy");
});
