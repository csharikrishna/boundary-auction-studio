import assert from "node:assert/strict";
import test from "node:test";
import { publicSymbols, staticEnvKeys, checkSourceContracts } from "../lib/source-contracts.mjs";

test("contract symbols exclude private methods and unexported declarations",()=>{
  const source='export class Engine { private hidden() {} protected secret() {} public run() {} stop() {} } function internal() {} export function go() {}';
  assert.deepEqual([...publicSymbols("a.ts",source)].sort(),["Engine","Engine.run","Engine.stop","go"]);
});
test("contract validation rejects removed or private symbols and malformed rows",()=>{
  const body='<!-- source-contracts:begin -->\n| [Engine](../a.ts) | `Engine.run` | execute |\n<!-- source-contracts:end -->';
  assert.deepEqual(checkSourceContracts("docs/contracts.md",body,()=> "export class Engine { run() {} }"),[]);
  assert.match(checkSourceContracts("docs/contracts.md",body,()=> "export class Engine { private run() {} }")[0],/missing documented/);
  assert.match(checkSourceContracts("docs/contracts.md",body,()=>{throw Error("missing")})[0],/Cannot read/);
  assert.match(checkSourceContracts("docs/contracts.md","none",()=> "")[0],/Missing/);
});
test("static env key discovery recognizes dot and bracket forms without reading values",()=>{
  assert.deepEqual(staticEnvKeys("env.ts",'process.env.PORT; process.env["TOKEN"]; process.env[variable]; other.env.NO;'),["PORT","TOKEN"]);
});
