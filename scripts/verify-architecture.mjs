import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { isProductionModule, analyzeRuntimeImports, createWorkspaceResolver, findCycles, forbiddenDependency } from "./lib/dependency-graph.mjs";
import { MAX_SOURCE_LINES, countSourceLines, isSourceFile, isAllowedAiImport, checkSourceLimits } from "./lib/architecture-check.mjs";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {encoding:"utf8"}).trim();
const paths = execFileSync("git", ["ls-files","-z"], {cwd:root,encoding:"utf8"}).split("\0").filter(Boolean);
const files = [];
const errors = [];

for (const path of paths.filter(isSourceFile)) {
  const source = readFileSync(resolve(root,path),"utf8");
  files.push({path,lines:countSourceLines(source)});
  if (path.startsWith("apps/server/src/auction-intelligence/") && /\.tsx?$/.test(path)) {
    // TypeScript's scanner detects static imports, reexports, literal dynamic imports and require calls.
    const dependencies = ts.preProcessFile(source,true,true).importedFiles;
    for (const {fileName} of dependencies) {
      if (!isAllowedAiImport(path,fileName)) errors.push(path+": forbidden AI-core dependency "+fileName);
    }
  }
}
const modules = new Set(paths.filter(isProductionModule));
const graph = new Map();
const resolveImport = createWorkspaceResolver(root, modules, new Set(paths));
let computedCount = 0;
let edges = 0;
for (const path of modules) {
  const source = readFileSync(resolve(root,path),"utf8");
  const dependencies = [];
  const analysis = analyzeRuntimeImports(path, source);
  for (const line of analysis.computed) {
    computedCount++;
    errors.push(path + ":" + line + ": computed runtime import/require; use a literal or explicit registry");
  }
  for (const specifier of analysis.imports) {
    const { target, error } = resolveImport(path,specifier);
    if (error) errors.push(path + ": " + error);
    if (!target) continue;
    dependencies.push(target);
    const violation = forbiddenDependency(path,target);
    if (violation) errors.push(path+" -> "+target+": "+violation);
  }
  const unique = [...new Set(dependencies)];
  graph.set(path,unique);
  edges += unique.length;
}
const cycles = findCycles(graph);
for (const component of cycles) errors.push("Runtime dependency cycle: "+component.join(" | "));
console.log("Production runtime graph: "+modules.size+" modules, "+edges+" internal edges, "+cycles.length+" cyclic components.");
console.log("Computed runtime imports: "+computedCount+"; literal local imports must resolve.");
files.sort((a,b)=>b.lines-a.lines||a.path.localeCompare(b.path));
const violations = checkSourceLimits(files);
for (const file of violations) errors.push(file.path+": "+file.lines+" lines (limit "+MAX_SOURCE_LINES+")");
console.log("Source inventory: "+files.length+" files; "+violations.length+" above "+MAX_SOURCE_LINES+" physical lines.");
console.log("Largest source files:");
for (const file of files.slice(0,10)) console.log(String(file.lines).padStart(4)+"  "+file.path);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode=1;
} else {
  console.log("Architecture checks passed: source length, portable AI imports, runtime dependency directions and cycles.");
}
