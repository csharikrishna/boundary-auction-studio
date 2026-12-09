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
export function analyzeRuntimeImports(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const imports = new Set();
  const computed = [];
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
         (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) add(argument);
      else computed.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { imports: [...imports].sort(), computed };
}

export function runtimeImports(path, source) {
  return analyzeRuntimeImports(path, source).imports;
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

/** Resolve through the actual workspace TS settings, including future aliases.
 * Only tracked production modules enter the graph; dependencies in node_modules
 * remain covered by the lockfile and existing dependency security audit. */
export function createWorkspaceResolver(root, modules, tracked) {
  const configs = new Map(), caches = new Map();
  const normalize = path => path.replaceAll("\\", "/");
  const base = normalize(root).replace(/\/$/, "") + "/";
  const toRelative = path => normalize(path).startsWith(base) ? normalize(path).slice(base.length) : undefined;
  return (importer, specifier) => {
    const workspace = importer.startsWith("apps/server/") ? "apps/server" : "apps/web";
    if (!configs.has(workspace)) {
      const file = ts.readConfigFile(base + workspace + "/tsconfig.json", ts.sys.readFile);
      if (file.error) throw new Error("Cannot read " + workspace + "/tsconfig.json");
      const config = ts.parseJsonConfigFileContent(file.config, ts.sys, base + workspace);
      configs.set(workspace, config.options);
      caches.set(workspace, ts.createModuleResolutionCache(base + workspace, p => p, config.options));
    }
    const resolved = ts.resolveModuleName(specifier, base + importer, configs.get(workspace), ts.sys, caches.get(workspace)).resolvedModule;
    const relative = resolved && toRelative(resolved.resolvedFileName);
    if (relative && modules.has(relative)) return { target: relative };
    const fallback = resolveLocalModule(importer, specifier, modules);
    if (fallback) return { target: fallback };
    if (specifier.startsWith(".")) {
      const asset = posix.normalize(posix.join(posix.dirname(importer), specifier));
      // Styles/assets are allowed only if they exist in the tracked tree.
      if (tracked.has(asset) && !/\\.(?:[cm]?[jt]sx?)$/i.test(asset)) return {};
      if (relative && tracked.has(relative) && /\\.d\\.[cm]?ts$/.test(relative)) return {};
      return { error: "unresolved local runtime import " + specifier };
    }
    // Bare external specifiers (including Node built-ins) are not internal edges.
    return {};
  };
}
