import assert from "node:assert/strict";
import test from "node:test";
import { countSourceLines, isSourceFile, isAllowedAiImport, checkSourceLimits } from "../lib/architecture-check.mjs";

test("physical line counting handles empty, unterminated, LF and CRLF files",()=>{
  assert.equal(countSourceLines(""),0);
  assert.equal(countSourceLines("a"),1);
  assert.equal(countSourceLines("a\n"),1);
  assert.equal(countSourceLines("a\n\n"),2);
  assert.equal(countSourceLines("a\r\nb\r\n"),2);
  assert.equal(countSourceLines("a\rb"),2);
  assert.equal(countSourceLines("x\n".repeat(1000)),1000);
  assert.deepEqual(checkSourceLimits([{path:"valid.ts",lines:1000},{path:"invalid.ts",lines:1001}]),[{path:"invalid.ts",lines:1001}]);
});

test("source checks include scripts, CSS, SQL and workflows but not generated datasets",()=>{
  for(const name of ["a.ts","a.tsx","a.mjs","a.cts","a.css","a.sql","a.py","a.ps1","a.yaml","wrangler.jsonc","Dockerfile","Makefile"]) assert.ok(isSourceFile(name),name);
  for(const name of ["package-lock.json","data/auction-snapshot.json","data/a.csv","docs/README.md","image.webp"]) assert.ok(!isSourceFile(name),name);
});

test("portable AI core boundary permits local imports and monotonic clock only",()=>{
  const path="apps/server/src/auction-intelligence/tactics.ts";
  assert.ok(isAllowedAiImport(path,"./types.js"));
  assert.ok(isAllowedAiImport(path,"node:perf_hooks"));
  for(const name of ["../types.js","../auction/engine.js","../../../../web/lib/api","express","redis","node:fs","./../infra/env.js"]) assert.ok(!isAllowedAiImport(path,name),name);
});
