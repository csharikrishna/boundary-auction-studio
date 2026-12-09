import assert from "node:assert/strict";
import test from "node:test";
import { runtimeImports, analyzeRuntimeImports, resolveLocalModule, findCycles, forbiddenDependency, isProductionModule } from "../lib/dependency-graph.mjs";

test("runtime graph ignores erased type imports but catches value imports and reexports",()=>{
  const source = `
    import type { A } from "./a.js";
    import { type B } from "./b.js";
    import { type C, d } from "./d.js";
    import "./init.js";
    export type { X } from "./x.js";
    export { type Y } from "./y.js";
    export * from "./z.js";
    const lazy = () => import("./lazy.js");
    const thing = require("./require.cjs");
  `;
  assert.deepEqual(runtimeImports("x.ts",source),["./d.js","./init.js","./lazy.js","./require.cjs","./z.js"]);
});

test("relative imports resolve source extensions and actual directory index files",()=>{
  const files = new Set(["apps/server/src/a.ts","apps/server/src/p/index.ts","apps/web/lib/other.tsx"]);
  assert.equal(resolveLocalModule("apps/server/src/b.ts","./a.js",files),"apps/server/src/a.ts");
  assert.equal(resolveLocalModule("apps/server/src/b.ts","./p",files),"apps/server/src/p/index.ts");
  assert.equal(resolveLocalModule("apps/web/lib/main.ts","./other",files),"apps/web/lib/other.tsx");
  assert.equal(resolveLocalModule("apps/web/lib/main.ts","react",files),undefined);
});

test("SCC detection finds overlapping and self cycles, not ordinary fan-in",()=>{
  const graph = new Map([["a",["b"]],["b",["c"]],["c",["a","b"]],["d",["b"]],["e",["e"]],["f",["d"]]]);
  assert.deepEqual(findCycles(graph),[["a","b","c"],["e"]]);
  assert.deepEqual(findCycles(new Map([["a",["b"]],["b",[]],["c",["b"]]])),[]);
});

test("production boundaries reject domain-to-transport and cross-deployable imports",()=>{
  assert.ok(forbiddenDependency("apps/server/src/auction/rules.ts","apps/server/src/http/utils.ts"));
  assert.ok(forbiddenDependency("apps/web/lib/foo.ts","apps/server/src/types.ts"));
  assert.equal(forbiddenDependency("apps/server/src/auction/engine.ts","apps/server/src/infra/webhookDelivery.ts"),undefined);
  assert.equal(forbiddenDependency("apps/server/src/http/roomRoutes.ts","apps/server/src/auction/engine.ts"),undefined);
  assert.ok(isProductionModule("apps/web/app/page.tsx"));
  assert.ok(!isProductionModule("apps/server/tests/engine.test.ts"));
});

test("computed module loading is surfaced with source locations", () => {
  const result = analyzeRuntimeImports("test.ts", [
    'import("./literal.js");',
    'import(variable);',
    'require(`./${name}.js`);',
    'require("./static.cjs");',
    'import(`./also-static.js`);',
  ].join("\n"));
  assert.deepEqual(result.imports, ["./also-static.js","./literal.js","./static.cjs"]);
  assert.deepEqual(result.computed,[2,3]);
});
