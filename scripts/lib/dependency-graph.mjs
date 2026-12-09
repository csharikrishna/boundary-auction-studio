import ts from "typescript";
import { posix } from "node:path";

/** Production TypeScript/JS files. Test fixtures may deliberately cross app boundaries. */
export function isProductionModule(path) {
  return /^(apps\/server\/src\/|apps\/web\/)/.test(path) &&
    /\.(?:[cm]?[jt]sx?)$/i.test(path) && !/\.d\.[cm]?ts$|(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[jt]sx?$/.test(path);
}

function hasRuntimeBindings(clause) {
  if (!clause) return true; // side-effect imports
  if (clause.isTypeOnly) return false;
  if (clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return true;
  return clause.namedBindings.elements.length === 0 || clause.namedBindings.elements.some(e => !e.isTypeOnly);
}

/** Static value imports/reexports and literal require/dynamic imports; ignore erased types. */
export function runtimeImports(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const imports = new Set();
  const add = node => { if (node && ts.isStringLiteralLike(node)) imports.add(node.text); };
  function visit(node) {
    if (ts.isImportDeclaration(node) && hasRuntimeBindings(node.importClause)) add(node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      if (!node.exportClause || !ts.isNamedExports(node.exportClause) ||
          node.exportClause.elements.length === 0 || node.exportClause.elements.some(e => !e.isTypeOnly)) add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    } else if (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
         (ts.isIdentifier(node.expression) && node.expression.text === "require"))) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return [...imports].sort();
}

/** Resolve this repository's relative ESM/Bundler source conventions, including .js -> .ts. */
export function resolveLocalModule(importer, specifier, files) {
  if (!specifier.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(importer), specifier));
  const candidates = [base];
  if (/\.[cm]?jsx?$/.test(base)) {
    const extension = posix.extname(base);
    const stem = base.slice(0, -extension.length);
    if (extension === ".mjs") candidates.push(stem + ".mts");
    else if (extension === ".cjs") candidates.push(stem + ".cts");
    else candidates.push(stem + ".ts", stem + ".tsx");
  }
  for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]) {
    candidates.push(base + ext, base + "/index" + ext);
  }
  return candidates.find(p => files.has(p));
}

/** Tarjan SCC: each result is a strongly connected component, not a guessed cycle path. */
export function findCycles(graph) {
  let next = 0;
  const index = new Map(), low = new Map(), active = new Set(), stack = [], cycles = [];
  function visit(id) {
    index.set(id, next); low.set(id, next++);
    stack.push(id); active.add(id);
    for (const dep of graph.get(id) || []) {
      if (!graph.has(dep)) continue;
      if (!index.has(dep)) {
        visit(dep);
        low.set(id, Math.min(low.get(id), low.get(dep)));
      } else if (active.has(dep)) low.set(id, Math.min(low.get(id), index.get(dep)));
    }
    if (low.get(id) !== index.get(id)) return;
    const group = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      group.push(member);
    } while (member !== id);
    if (group.length > 1 || graph.get(id)?.includes(id)) cycles.push(group.sort());
  }
  for (const id of [...graph.keys()].sort()) if (!index.has(id)) visit(id);
  return cycles.sort((a,b)=>a[0].localeCompare(b[0]));
}

/** Runtime dependency direction: separate deployables and preserve core/domain boundaries. */
export function forbiddenDependency(from, to) {
  const server = "apps/server/src/", web = "apps/web/";
  if ((from.startsWith(server) && to.startsWith(web)) ||
      (from.startsWith(web) && to.startsWith(server))) return "cross-deployable runtime dependency";
  if (from.startsWith(server + "auction/") &&
      /^(http|ws|infra)\//.test(to.slice(server.length)) && to.startsWith(server)) {
    // The existing application facade wires the webhook adapter; the domain helpers do not.
    if (from === server + "auction/engine.ts" && to === server + "infra/webhookDelivery.ts") return undefined;
    return "auction domain imports transport/infrastructure";
  }
  return undefined;
}
