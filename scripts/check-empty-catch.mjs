import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function hasCommentInSpan(text, start, end) {
  const slice = text.slice(start, end);
  return /\/\/[^\n]*|\/\*[\s\S]*?\*\//.test(slice);
}

function isTrivialReturnValue(expr) {
  if (!expr) return true;
  if (
    expr.kind === ts.SyntaxKind.NullKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.TrueKeyword
  ) {
    return true;
  }
  if (ts.isIdentifier(expr) && expr.text === "undefined") {
    return true;
  }
  if (ts.isVoidExpression(expr)) {
    return true;
  }
  return false;
}

function isSilentPromiseCatchCallback(fnNode, sourceText, callExpr) {
  if (!ts.isArrowFunction(fnNode) && !ts.isFunctionExpression(fnNode)) {
    return false;
  }
  const hasExplainComment = hasCommentInSpan(sourceText, callExpr.getStart(), callExpr.getEnd());
  if (ts.isBlock(fnNode.body)) {
    if (fnNode.body.statements.length === 0) {
      return !hasCommentInSpan(sourceText, fnNode.body.getStart(), fnNode.body.getEnd());
    }
    if (
      fnNode.body.statements.length === 1 &&
      ts.isReturnStatement(fnNode.body.statements[0]) &&
      isTrivialReturnValue(fnNode.body.statements[0].expression)
    ) {
      return !hasExplainComment;
    }
    return false;
  }
  // Expression body like () => undefined / () => null / () => false / () => void 0
  if (isTrivialReturnValue(fnNode.body)) {
    return !hasExplainComment;
  }
  return false;
}

const violations = [];

for (const filePath of walk(SRC_DIR).sort()) {
  const content = fs.readFileSync(filePath, "utf8");
  const scriptKind = filePath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : filePath.endsWith(".jsx")
    ? ts.ScriptKind.JSX
    : filePath.endsWith(".js")
    ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);

  function visit(node) {
    if (ts.isCatchClause(node)) {
      const block = node.block;
      if (
        block.statements.length === 0 &&
        !hasCommentInSpan(content, block.getStart(sf), block.getEnd())
      ) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({
          file: path.relative(ROOT, filePath),
          line: pos.line + 1,
          kind: "empty-catch-block",
        });
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "catch" &&
      node.arguments.length >= 1
    ) {
      const cb = node.arguments[0];
      if (isSilentPromiseCatchCallback(cb, content, node)) {
        const pos = sf.getLineAndCharacterOfPosition(node.expression.name.getStart(sf));
        violations.push({
          file: path.relative(ROOT, filePath),
          line: pos.line + 1,
          kind: "silent-promise-catch",
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
}

if (violations.length > 0) {
  console.error(`Found ${violations.length} empty/silent catch handler(s) in src/:`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.kind}]`);
  }
  process.exit(1);
}

console.log("OK: 0 empty or silent catch handlers in src/.");
