import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

// A source-level contract gate, complementary to the runtime browser integration.
// No production requests; intentional dynamic dispatch must resolve to a known contract.
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const paths = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const read = path => readFileSync(resolve(root, path), "utf8");
const parse = path => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
const visit = (node, fn) => { fn(node); ts.forEachChild(node, child => visit(child, fn)); };
const errors = [];
const signatures = new Set();
const handlers = new Set();
const broadcasts = new Set();
const methods = new Set(["get", "post", "put", "patch", "delete"]);
const normalize = path => path.split("?")[0].replace(/:[A-Za-z0-9_]+/g, "*").replace(/\/+$/, "") || "/";
for (const path of paths.filter(p => /^apps\/server\/src\/http\/.*\.ts$/.test(p))) {
  visit(parse(path), node => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const { expression, name } = node.expression;
    if (expression.getText() !== "app" || !methods.has(name.text)) return;
    const route = node.arguments[0];
    if (!route || !ts.isStringLiteral(route)) {
      errors.push(path + ": dynamic HTTP route requires an explicit contract");
      return;
    }
    const key = name.text.toUpperCase() + " " + normalize(route.text);
    if (signatures.has(key)) errors.push("Duplicate backend signature: " + key);
    signatures.add(key);
  });
}
const serverSocket = read("apps/server/src/ws/socketGateway.ts");
for (const m of serverSocket.matchAll(/\bsocket\.on\(["']((?:room|auction|trade|swap):[\w_]+)["']/g)) handlers.add(m[1]);
for (const m of serverSocket.matchAll(/\.emit\(["']((?:room|auction|trade|swap):[\w_]+)["']/g)) broadcasts.add(m[1]);

const client = parse("apps/web/lib/api.ts");
const initializers = new Map();
visit(client, n => {
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
    const values = initializers.get(n.name.text) ?? [];
    values.push(n.initializer); initializers.set(n.name.text, values);
  }
});
function routeText(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => "*" + span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = routeText(node.left), b = routeText(node.right);
    return a === null || b === null ? null : a + b;
  }
  if (ts.isCallExpression(node) && node.expression.getText() === "resolveApiUrl") return "";
  if (ts.isIdentifier(node)) {
    const candidates = initializers.get(node.text);
    if (candidates?.length === 1) return routeText(candidates[0]);
  }
  return null;
}
function httpMethod(node) {
  if (!node || (ts.isIdentifier(node) && node.text === "undefined")) return "GET";
  if (ts.isConditionalExpression(node)) {
    const a = httpMethod(node.whenTrue), b = httpMethod(node.whenFalse);
    return a === b ? a : null;
  }
  if (!ts.isObjectLiteralExpression(node)) return null;
  const prop = node.properties.find(p => p.name?.getText() === "method");
  return !prop ? "GET" : ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.initializer)
    ? prop.initializer.text.toUpperCase() : null;
}
const consumed = new Set();
visit(client, node => {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !["request", "edgeRequest", "fetch"].includes(node.expression.text)) return;
  const raw = routeText(node.arguments[0]);
  const method = httpMethod(node.arguments[1]);
  const path = raw?.match(/\/(?:api\/|health\b).*$/)?.[0];
  if (!path || !method) { errors.push("Unresolved client HTTP contract: " + node.getText().slice(0, 160)); return; }
  const normalized = normalize(path);
  const targets = normalized.endsWith("/archive/exports/*")
    ? ["pdf", "xlsx"].map(format => normalized.slice(0, -1) + format) : [normalized];
  for (const target of targets) {
    const key = method + " " + target;
    if (!signatures.has(key)) errors.push("Client HTTP route has no registered handler: " + key);
    consumed.add(key);
  }
});

// Deliberate non-wrapper routes: operational tools, direct image/edge clients,
// durable event diagnostics, and admin import. A new endpoint needs a disposition.
const externalRoutes = new Set([
  "GET /health/live", "GET /api/admin/metrics", "GET /api/rooms/*/events",
  "GET /api/player-images/compact", "GET /api/players/*/images", "POST /api/admin/import-xlsx",
]);
for (const key of signatures) if (!consumed.has(key) && !externalRoutes.has(key)) errors.push("Backend route has no client or documented external consumer: " + key);
for (const key of externalRoutes) if (!signatures.has(key)) errors.push("Stale external route disposition: " + key);

const webPaths = paths.filter(p => /^apps\/web\/(?:app|components|hooks|lib)\/.*\.tsx?$/.test(p));
const clientEvents = new Set();
const pages = paths.filter(p => /^apps\/web\/app\/(?:.*\/)?page\.tsx$/.test(p))
  .map(p => p.slice("apps/web/app".length).replace(/\/page\.tsx$/, "") || "/");
function pageExists(href) {
  const segments = href.split("?")[0].split("/").filter(Boolean);
  return pages.some(page => {
    const target = page.split("/").filter(Boolean);
    return target.length === segments.length && target.every((part, i) => /^\[[^\]]+\]$/.test(part) || part === segments[i]);
  });
}
const nav = new Set();
for (const path of webPaths) {
  const source = read(path);
  for (const m of source.matchAll(/["']((?:room|auction|trade|swap):[\w_]+)["']/g)) clientEvents.add(m[1]);
  for (const m of source.matchAll(/<Link\b[^>]*?\bhref=["'](\/[^"']*)["']/g)) {
    nav.add(m[1]);
    if (!pageExists(m[1])) errors.push(path + ": missing page for " + m[1]);
  }
}
for (const event of clientEvents) {
  if (!handlers.has(event) && !broadcasts.has(event)) errors.push("Client socket event has no registered server contract: " + event);
}
for (const event of handlers) {
  if (!clientEvents.has(event)) errors.push("Server socket command has no frontend caller: " + event);
}
const index = read("apps/server/src/index.ts");
for (const name of ["registerRoomRoutes", "registerImageRoutes", "registerSocketGateway", "registerVoiceGateway"]) {
  if (!new RegExp("\\b" + name + "\\(").test(index)) errors.push("Missing runtime registration: " + name);
}
for (const [file, names] of [
  ["apps/server/src/http/roomRoutes.ts", ["registerHealthRoutes", "registerArchiveRoutes", "registerTradeRoutes"]],
  ["apps/server/src/http/imageRoutes.ts", ["registerPlayerAdminRoutes"]],
]) for (const name of names) {
  if (!new RegExp("\\b" + name + "\\(").test(read(file))) errors.push("Missing nested runtime registration: " + name);
}

console.log("HTTP contracts: " + consumed.size + " browser signatures, " + signatures.size + " server signatures, " + externalRoutes.size + " external dispositions.");
console.log("Socket contracts: " + handlers.size + " commands, " + broadcasts.size + " broadcasts, " + clientEvents.size + " client event names.");
console.log("Navigation: " + pages.length + " pages, " + nav.size + " literal internal Link destinations.");
if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
else console.log("Route linkage checks passed.");
