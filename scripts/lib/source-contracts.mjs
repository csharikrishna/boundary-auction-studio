import ts from "typescript";
import { posix } from "node:path";

function exported(node) {
  return node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

/** Direct exported declarations and public class methods; no private internals. */
export function publicSymbols(path, source) {
  const ast = ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
  const names = new Set();
  for (const node of ast.statements) {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const item of node.exportClause.elements) names.add(item.name.text);
    }
    if (!exported(node)) continue;
    if (node.name && ts.isIdentifier(node.name)) names.add(node.name.text);
    if (ts.isVariableStatement(node)) {
      for (const item of node.declarationList.declarations) if (ts.isIdentifier(item.name)) names.add(item.name.text);
    }
    if (ts.isClassDeclaration(node) && node.name) {
      for (const member of node.members) {
        if (!member.name || !ts.isIdentifier(member.name) ||
            member.modifiers?.some(m => [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword].includes(m.kind))) continue;
        names.add(node.name.text + "." + member.name.text);
      }
    }
  }
  return names;
}

/** Static process.env reads. Values are deliberately never read or emitted. */
export function staticEnvKeys(path,source) {
  const ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
  const keys=new Set();
  const isEnv=n=>ts.isPropertyAccessExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==="process"&&n.name.text==="env";
  function visit(n) {
    if(ts.isPropertyAccessExpression(n)&&isEnv(n.expression)) keys.add(n.name.text);
    else if(ts.isElementAccessExpression(n)&&isEnv(n.expression)&&n.argumentExpression&&ts.isStringLiteralLike(n.argumentExpression)) keys.add(n.argumentExpression.text);
    ts.forEachChild(n,visit);
  }
  visit(ast);
  return [...keys].sort();
}

/** A maintained table of symbol references; renamed or removed APIs fail CI. */
export function checkSourceContracts(docPath,body,readSource) {
  const errors=[];
  const section=body.match(/<!-- source-contracts:begin -->\n([\s\S]*?)<!-- source-contracts:end -->/);
  if(!section) return ["Missing source-contracts section: "+docPath];
  let count=0;
  const cache=new Map();
  for(const line of section[1].split("\n")) {
    if(!line.startsWith("| ["))continue;
    const row=line.match(/^\| \[[^\]]+\]\(([^)]+)\) \| `([A-Za-z_$][\w$.]*)` \|/);
    if(!row){errors.push("Malformed source contract: "+line);continue;}
    const path=posix.normalize(posix.join(posix.dirname(docPath),row[1]));
    try {
      if(!cache.has(path))cache.set(path,publicSymbols(path,readSource(path)));
      if(!cache.get(path).has(row[2]))errors.push(path+": missing documented public symbol "+row[2]);
      count++;
    }catch{errors.push("Cannot read source contract: "+path);}
  }
  if(!count)errors.push("No source contracts checked");
  return errors;
}
