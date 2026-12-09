import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// A source-level contract gate, complementary to the runtime browser integration.
// No production requests; intentional dynamic dispatch must resolve to a known contract.

const METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const EXTERNAL_ROUTES = new Set([
  "GET /health/live", "GET /api/admin/metrics", "GET /api/rooms/*/events",
  "GET /api/player-images/compact", "GET /api/players/*/images", "POST /api/admin/import-xlsx",
]);

const normalize = path => path.split(/[?#]/)[0].replace(/:[A-Za-z0-9_]+/g, "*").replace(/\/+$/, "") || "/";

function visit(node, fn) {
  fn(node);
  ts.forEachChild(node, child => visit(child, fn));
}

function isInsideCommandMethod(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isMethodDeclaration(cur) && cur.name.getText() === "command") return true;
    cur = cur.parent;
  }
  return false;
}

function parseSource(path, source) {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
}

function collectInitializers(ast) {
  const initializers = new Map();
  visit(ast, n => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const values = initializers.get(n.name.text) ?? [];
      values.push(n.initializer);
      initializers.set(n.name.text, values);
    }
  });
  return initializers;
}

function routeText(node, initializers) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => "*" + span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = routeText(node.left, initializers), b = routeText(node.right, initializers);
    return a === null || b === null ? null : a + b;
  }
  if (ts.isCallExpression(node) && node.expression.getText() === "resolveApiUrl") return "";
  if (ts.isIdentifier(node)) {
    const candidates = initializers.get(node.text);
    if (candidates?.length === 1) return routeText(candidates[0], initializers);
  }
  return null;
}

function navText(node, initializers) {
  if (!node) return null;
  if (ts.isParenthesizedExpression(node)) return navText(node.expression, initializers);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map(span => "*" + span.literal.text).join("");
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = navText(node.left, initializers);
    const b = navText(node.right, initializers);
    if (a !== null && b !== null) return a + b;
    if (a !== null && b === null && a.startsWith("/")) {
      return a.includes("?") || a.includes("#") ? a : a + "*";
    }
    return null;
  }
  if (ts.isIdentifier(node)) {
    const candidates = initializers.get(node.text);
    if (candidates?.length === 1) return navText(candidates[0], initializers);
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

function regexLiteralFromNode(node) {
  if (!node || !ts.isRegularExpressionLiteral(node)) return null;
  const text = node.text;
  const lastSlash = text.lastIndexOf("/");
  return new RegExp(text.slice(1, lastSlash), text.slice(lastSlash + 1));
}

function samplePathFromEdgeRegex(regex) {
  let body = regex.source.replace(/^\^/, "").replace(/\$$/, "").replace(/\\\//g, "/");
  body = body.replace(/\[[^\]]+\](?:\{\d+(?:,\d*)?\}|\+|\*)?/g, "sample-id");
  return body.replace(/\\/g, "");
}

function splitTopLevelAlternatives(pattern) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "[") {
      while (i + 1 < pattern.length && pattern[++i] !== "]") if (pattern[i] === "\\") i++;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "|" && depth === 0) {
      parts.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(pattern.slice(start));
  return parts;
}

function verifyHttpContracts(paths, read, errors) {
  const signatures = new Set();
  for (const path of paths.filter(p => /^apps\/server\/src\/http\/.*\.ts$/.test(p))) {
    visit(parseSource(path, read(path)), node => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      const { expression, name } = node.expression;
      if (expression.getText() !== "app" || !METHODS.has(name.text)) return;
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

  const client = parseSource("apps/web/lib/api.ts", read("apps/web/lib/api.ts"));
  const initializers = collectInitializers(client);
  const consumed = new Set();
  visit(client, node => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !["request", "edgeRequest", "fetch"].includes(node.expression.text)) return;
    const raw = routeText(node.arguments[0], initializers);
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

  for (const key of signatures) if (!consumed.has(key) && !EXTERNAL_ROUTES.has(key)) errors.push("Backend route has no client or documented external consumer: " + key);
  for (const key of EXTERNAL_ROUTES) if (!signatures.has(key)) errors.push("Stale external route disposition: " + key);
  return { signatures, consumed };
}

function verifySocketAndNavigation(paths, read, errors) {
  const handlers = new Set();
  const broadcasts = new Set();
  const serverSocket = read("apps/server/src/ws/socketGateway.ts");
  for (const m of serverSocket.matchAll(/\bsocket\.on\(["']((?:room|auction|trade|swap):[\w_]+)["']/g)) handlers.add(m[1]);
  for (const m of serverSocket.matchAll(/\.emit\(["']((?:room|auction|trade|swap):[\w_]+)["']/g)) broadcasts.add(m[1]);

  const webPaths = paths.filter(p => /^apps\/web\/(?:app|components|hooks|lib)\/.*\.tsx?$/.test(p));
  const clientEvents = new Set();
  const pages = paths.filter(p => /^apps\/web\/app\/(?:.*\/)?page\.tsx$/.test(p))
    .map(p => p.slice("apps/web/app".length).replace(/\/page\.tsx$/, "") || "/");

  function pageExists(href) {
    const segments = href.split(/[?#]/)[0].split("/").filter(Boolean);
    return pages.some(page => {
      const target = page.split("/").filter(Boolean);
      return target.length === segments.length && target.every((part, i) => /^\[[^\]]+\]$/.test(part) || part === segments[i]);
    });
  }

  const nav = new Set();
  for (const path of webPaths) {
    const source = read(path);
    for (const m of source.matchAll(/["']((?:room|auction|trade|swap):[\w_]+)["']/g)) clientEvents.add(m[1]);

    const ast = parseSource(path, source);
    const localInits = collectInitializers(ast);
    visit(ast, node => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === "Link") {
        const hrefAttr = node.attributes.properties.find(
          p => ts.isJsxAttribute(p) && p.name.text === "href",
        );
        if (!hrefAttr || !hrefAttr.initializer) return;
        let target = null;
        if (ts.isStringLiteral(hrefAttr.initializer)) target = hrefAttr.initializer.text;
        else if (ts.isJsxExpression(hrefAttr.initializer) && hrefAttr.initializer.expression) {
          target = navText(hrefAttr.initializer.expression, localInits);
        }
        if (target === null) {
          errors.push(path + ": unresolved <Link href> target: " + hrefAttr.getText().slice(0, 120));
        } else if (target.startsWith("/") && !target.startsWith("//")) {
          nav.add(target);
          if (!pageExists(target)) errors.push(path + ": missing page for " + target);
        }
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const { expression, name } = node.expression;
        if (expression.getText() === "router" && (name.text === "push" || name.text === "replace")) {
          const target = navText(node.arguments[0], localInits);
          if (target === null) {
            errors.push(path + `: unresolved router.${name.text} target: ` + node.getText().slice(0, 120));
          } else if (target.startsWith("/") && !target.startsWith("//")) {
            nav.add(target);
            if (!pageExists(target)) errors.push(path + `: missing page for router.${name.text} ` + target);
          }
        }
      }
    });
  }

  for (const event of clientEvents) {
    if (!handlers.has(event) && !broadcasts.has(event)) errors.push("Client socket event has no registered server contract: " + event);
  }
  for (const event of handlers) {
    if (!clientEvents.has(event)) errors.push("Server socket command has no frontend caller: " + event);
  }
  return { handlers, broadcasts, clientEvents, pages, nav };
}

function verifyVoiceContracts(paths, read, errors) {
  const gatewayPath = "apps/server/src/voice/gateway.ts";
  const meshServerPath = "apps/server/src/voice/mesh.ts";
  const clientPath = "apps/web/lib/voice/client.ts";

  const serverVoiceRpc = new Set();
  const serverVoiceBroadcasts = new Set();
  let serverHasNamespace = false;
  let serverHasRpcListener = false;

  const gatewayAst = parseSource(gatewayPath, read(gatewayPath));
  visit(gatewayAst, node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const prop = node.expression.name.text;
      const arg0 = node.arguments[0];
      if (prop === "of" && arg0 && ts.isStringLiteral(arg0) && arg0.text === "/voice") serverHasNamespace = true;
      if (prop === "on" && arg0 && ts.isStringLiteral(arg0) && arg0.text === "voice:rpc") serverHasRpcListener = true;
      if (prop === "emit") {
        for (const arg of node.arguments) {
          if (ts.isStringLiteral(arg) && /^voice:[\w-]+$/.test(arg.text) && arg.text !== "voice:rpc") {
            serverVoiceBroadcasts.add(arg.text);
          }
        }
      }
    }
    if (ts.isSwitchStatement(node) && node.expression.getText() === "body.action") {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) {
          serverVoiceRpc.add(clause.expression.text);
        }
      }
    }
  });

  if (paths.includes(meshServerPath)) {
    const meshAst = parseSource(meshServerPath, read(meshServerPath));
    visit(meshAst, node => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "emit") {
        for (const arg of node.arguments) {
          if (ts.isStringLiteral(arg) && /^voice:[\w-]+$/.test(arg.text) && arg.text !== "voice:rpc") {
            serverVoiceBroadcasts.add(arg.text);
          }
        }
      }
    });
  }

  if (!serverHasNamespace) errors.push(gatewayPath + ": missing /voice namespace registration");
  if (!serverHasRpcListener) errors.push(gatewayPath + ": missing voice:rpc socket listener");

  const clientVoiceRpc = new Set();
  const clientVoiceListeners = new Set();
  let clientHasNamespace = false;
  let clientHasRpcEmit = false;

  const voiceWebPaths = paths.filter(p => /^apps\/web\/(?:lib|components)\/voice\/.*\.tsx?$/.test(p));
  for (const path of voiceWebPaths) {
    const ast = parseSource(path, read(path));
    visit(ast, node => {
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === "io" && node.arguments[0]?.getText().includes('"/voice"')) {
        clientHasNamespace = true;
      }
      if (!ts.isPropertyAccessExpression(callee)) return;
      const method = callee.name.text;
      const arg0 = node.arguments[0];
      if (method === "emitWithAck" && arg0 && ts.isStringLiteral(arg0) && arg0.text === "voice:rpc") {
        clientHasRpcEmit = true;
      }
      if (method === "on" && arg0 && ts.isStringLiteral(arg0) && /^voice:[\w-]+$/.test(arg0.text)) {
        clientVoiceListeners.add(arg0.text);
      }
      if (method === "rpc" && arg0) {
        if (!isInsideCommandMethod(node)) {
          if (ts.isStringLiteral(arg0)) clientVoiceRpc.add(arg0.text);
          else errors.push(path + ": unresolved voice rpc action: " + node.getText().slice(0, 120));
        }
      }
      if (method === "command" && arg0) {
        if (ts.isStringLiteral(arg0)) clientVoiceRpc.add(arg0.text);
        else errors.push(path + ": unresolved voice command action: " + node.getText().slice(0, 120));
      }
    });
  }

  if (!clientHasNamespace) errors.push(clientPath + ": missing /voice namespace connection");
  if (!clientHasRpcEmit) errors.push(clientPath + ": missing voice:rpc emitWithAck");

  for (const action of clientVoiceRpc) {
    if (!serverVoiceRpc.has(action)) errors.push("Client voice RPC action has no server handler: " + action);
  }
  for (const action of serverVoiceRpc) {
    if (!clientVoiceRpc.has(action)) errors.push("Server voice RPC handler has no frontend caller: " + action);
  }
  for (const event of clientVoiceListeners) {
    if (!serverVoiceBroadcasts.has(event)) errors.push("Client voice listener has no server emitter: " + event);
  }
  for (const event of serverVoiceBroadcasts) {
    if (!clientVoiceListeners.has(event)) errors.push("Server voice broadcast has no frontend listener: " + event);
  }

  return { serverVoiceRpc, clientVoiceRpc, serverVoiceBroadcasts, clientVoiceListeners };
}

function verifyEdgeAndServiceWorker(read, signatures, errors) {
  const workerPath = "scripts/cloudflare-cdn-worker.mjs";
  const transportPath = "apps/web/lib/apiTransport.ts";
  const swPath = "apps/web/public/sw.js";
  const wranglerPath = "wrangler.jsonc";

  const workerRules = [];
  let workerImageRegex = null;
  const workerAst = parseSource(workerPath, read(workerPath));
  visit(workerAst, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === "RULES" && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const entry of node.initializer.elements) {
          if (ts.isArrayLiteralExpression(entry) && entry.elements[0]) {
            const re = regexLiteralFromNode(entry.elements[0]);
            if (re) workerRules.push(re);
          }
        }
      }
      if (node.name.text === "IMAGE") workerImageRegex = regexLiteralFromNode(node.initializer);
    }
  });

  let publicEdgeRegex = null;
  const transportAst = parseSource(transportPath, read(transportPath));
  visit(transportAst, node => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "isPublicEdgePath") {
      visit(node, inner => {
        if (ts.isRegularExpressionLiteral(inner) && !publicEdgeRegex) {
          publicEdgeRegex = regexLiteralFromNode(inner);
        }
      });
    }
  });

  let swImageRegex = null;
  const swAst = parseSource(swPath, read(swPath));
  visit(swAst, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "IMAGE") {
      swImageRegex = regexLiteralFromNode(node.initializer);
    }
  });

  if (!workerRules.length) errors.push(workerPath + ": missing RULES allowlist");
  if (!publicEdgeRegex) errors.push(transportPath + ": missing isPublicEdgePath regex");
  if (!workerImageRegex || !swImageRegex || workerImageRegex.source !== swImageRegex.source || workerImageRegex.flags !== swImageRegex.flags) {
    errors.push(`Image regex mismatch between ${workerPath} and ${swPath}`);
  }

  try {
    const wrangler = JSON.parse(read(wranglerPath));
    if (wrangler.main !== workerPath) errors.push(`${wranglerPath}: main must be ${workerPath}`);
    if (!Array.isArray(wrangler.assets?.run_worker_first) || !wrangler.assets.run_worker_first.includes("/edge-api/*")) {
      errors.push(`${wranglerPath}: assets.run_worker_first must include /edge-api/*`);
    }
  } catch {
    errors.push(wranglerPath + ": invalid JSON");
  }

  if (workerRules.length && publicEdgeRegex) {
    for (const rule of workerRules) {
      const sampleEdge = samplePathFromEdgeRegex(rule);
      const sampleApi = sampleEdge.replace(/^\/edge-api/, "/api");
      if (!publicEdgeRegex.test(sampleApi)) {
        errors.push(`CDN rule ${rule} is not allowed by ${transportPath} isPublicEdgePath (${sampleApi})`);
      }
      const backendKey = "GET " + normalize(sampleApi).replace(/sample-id/g, "*");
      if (!signatures.has(backendKey)) {
        errors.push(`CDN rule ${rule} has no registered backend route (${backendKey})`);
      }
    }

    const innerMatch = publicEdgeRegex.source.match(/^\^\\\/api\\\/\(\?:(.+)\)\$$/);
    if (!innerMatch) {
      errors.push(transportPath + ": unexpected isPublicEdgePath regex structure");
    } else {
      for (const branch of splitTopLevelAlternatives(innerMatch[1])) {
        const sampleApi = "/api/" + branch.replace(/\[[^\]]+\](?:\{\d+(?:,\d*)?\}|\+|\*)?/g, "sample-id").replace(/\\\//g, "/").replace(/\\/g, "");
        const sampleEdge = sampleApi.replace(/^\/api/, "/edge-api");
        if (!workerRules.some(rule => rule.test(sampleEdge))) {
          errors.push(`Frontend public edge path ${sampleApi} has no matching CDN rule in ${workerPath}`);
        }
        const backendKey = "GET " + normalize(sampleApi).replace(/sample-id/g, "*");
        if (!signatures.has(backendKey)) {
          errors.push(`Frontend public edge path ${sampleApi} has no registered backend route (${backendKey})`);
        }
      }
    }
  }

  return { workerRules: workerRules.length };
}

function verifyRuntimeRegistrations(read, errors) {
  const index = read("apps/server/src/index.ts");
  for (const name of ["registerRoomRoutes", "registerImageRoutes", "registerSocketGateway", "registerVoiceGateway"]) {
    if (!new RegExp("\\b" + name + "\\(").test(index)) errors.push("Missing runtime registration: " + name);
  }
  for (const [file, names] of [
    ["apps/server/src/http/roomRoutes.ts", ["registerHealthRoutes", "registerArchiveRoutes", "registerTradeRoutes"]],
    ["apps/server/src/http/imageRoutes.ts", ["registerPlayerAdminRoutes"]],
  ]) {
    const content = read(file);
    for (const name of names) {
      if (!new RegExp("\\b" + name + "\\(").test(content)) errors.push("Missing nested runtime registration: " + name);
    }
  }
}

export function verifyRoutes(options = {}) {
  const root = options.root ?? execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const paths = options.paths ?? execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const read = options.read ?? (path => readFileSync(resolve(root, path), "utf8"));
  const errors = [];

  const http = verifyHttpContracts(paths, read, errors);
  const sockNav = verifySocketAndNavigation(paths, read, errors);
  const voice = verifyVoiceContracts(paths, read, errors);
  const edge = verifyEdgeAndServiceWorker(read, http.signatures, errors);
  verifyRuntimeRegistrations(read, errors);

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      http,
      sockNav,
      voice,
      edge,
    },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = verifyRoutes();
  const { http, sockNav, voice, edge } = result.summary;
  console.log("HTTP contracts: " + http.consumed.size + " browser signatures, " + http.signatures.size + " server signatures, " + EXTERNAL_ROUTES.size + " external dispositions.");
  console.log("Socket contracts: " + sockNav.handlers.size + " commands, " + sockNav.broadcasts.size + " broadcasts, " + sockNav.clientEvents.size + " client event names.");
  console.log("Voice contracts: " + voice.clientVoiceRpc.size + " RPC commands, " + voice.serverVoiceBroadcasts.size + " broadcasts.");
  console.log("Navigation: " + sockNav.pages.length + " pages, " + sockNav.nav.size + " internal navigation destinations.");
  console.log("Edge CDN: " + edge.workerRules + " public edge rules aligned.");
  if (!result.ok) {
    console.error(result.errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Route linkage checks passed.");
  }
}
