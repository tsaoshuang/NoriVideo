#!/usr/bin/env node

import fs from 'fs'
import path from 'path'
import process from 'process'
import { pathToFileURL } from 'url'
import ts from 'typescript'

const root = process.cwd()
const scanRoots = ['src/app/api', 'src/pages/api']
const allowedPrefixes = ['src/app/api/ui-review/', 'src/pages/api/ui-review/']
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])

export const SYNC_FALLBACK_ALLOWLIST = new Map([
  [
    'src/app/api/novel-promotion/[projectId]/asset-extraction/route.ts',
    '#12 exception: retains intentional sync fallback path; must run assertRunWritable up front before maybeSubmitLLMTask and withTextBilling (#1).',
  ],
])

function fail(title, details = []) {
  console.error(`\n[no-internal-task-sync-fallback] ${title}`)
  for (const line of details) {
    console.error(`  - ${line}`)
  }
  process.exit(1)
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === '.next' || entry.name === 'node_modules') continue
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(fullPath, out)
      continue
    }
    if (sourceExtensions.has(path.extname(entry.name))) {
      out.push(fullPath)
    }
  }
  return out
}

function isAllowedFile(relPath) {
  return allowedPrefixes.some((prefix) => relPath.startsWith(prefix))
}

function scriptKindFor(relPath) {
  const ext = path.extname(relPath).toLowerCase()
  if (ext === '.tsx') return ts.ScriptKind.TSX
  if (ext === '.jsx') return ts.ScriptKind.JSX
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
}

function unwrapParens(expr) {
  let current = expr
  while (current && ts.isParenthesizedExpression(current)) {
    current = current.expression
  }
  return current
}

function unwrapAwait(expr) {
  let current = unwrapParens(expr)
  while (current && ts.isAwaitExpression(current)) {
    current = unwrapParens(current.expression)
  }
  return current
}

function calleeName(expr) {
  const target = unwrapParens(expr)
  if (!target) return ''
  if (ts.isIdentifier(target)) return target.text
  if (ts.isPropertyAccessExpression(target)) return target.name.text
  return ''
}

function alwaysThrows(stmt) {
  if (!stmt) return false
  if (ts.isThrowStatement(stmt)) return true
  if (ts.isBlock(stmt)) {
    return stmt.statements.some((inner) => alwaysThrows(inner))
  }
  if (ts.isIfStatement(stmt)) {
    return Boolean(stmt.elseStatement && alwaysThrows(stmt.thenStatement) && alwaysThrows(stmt.elseStatement))
  }
  return false
}

function returnsIdentifier(stmt, varName) {
  if (!stmt) return false
  if (ts.isReturnStatement(stmt)) {
    const returned = unwrapParens(stmt.expression)
    return Boolean(returned && ts.isIdentifier(returned) && returned.text === varName)
  }
  if (ts.isBlock(stmt)) {
    return stmt.statements.length === 1 && returnsIdentifier(stmt.statements[0], varName)
  }
  return false
}

function isTruthyCheck(expr, varName) {
  const cond = unwrapParens(expr)
  if (!cond) return false
  if (ts.isIdentifier(cond) && cond.text === varName) return true
  if (
    ts.isCallExpression(cond)
    && ts.isIdentifier(cond.expression)
    && cond.expression.text === 'Boolean'
    && cond.arguments.length === 1
  ) {
    const arg = unwrapParens(cond.arguments[0])
    return Boolean(arg && ts.isIdentifier(arg) && arg.text === varName)
  }
  if (
    ts.isBinaryExpression(cond)
    && (cond.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
      || cond.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
  ) {
    const left = unwrapParens(cond.left)
    const right = unwrapParens(cond.right)
    return (
      (ts.isIdentifier(left) && left.text === varName && right?.kind === ts.SyntaxKind.NullKeyword)
      || (ts.isIdentifier(right) && right.text === varName && left?.kind === ts.SyntaxKind.NullKeyword)
    )
  }
  return false
}

function isFalsyCheck(expr, varName) {
  const cond = unwrapParens(expr)
  if (!cond) return false
  if (ts.isPrefixUnaryExpression(cond) && cond.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = unwrapParens(cond.operand)
    return Boolean(operand && ts.isIdentifier(operand) && operand.text === varName)
  }
  if (
    ts.isBinaryExpression(cond)
    && (cond.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
      || cond.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken)
  ) {
    const left = unwrapParens(cond.left)
    const right = unwrapParens(cond.right)
    return (
      (ts.isIdentifier(left) && left.text === varName && right?.kind === ts.SyntaxKind.NullKeyword)
      || (ts.isIdentifier(right) && right.text === varName && left?.kind === ts.SyntaxKind.NullKeyword)
    )
  }
  return false
}

function findEnclosingStatementIndex(callNode) {
  let current = callNode
  while (current && current.parent) {
    const parent = current.parent
    if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
      const statements = parent.statements
      const index = statements.indexOf(current)
      if (index !== -1) {
        return { statements, index, stmt: current }
      }
    }
    current = parent
  }
  return null
}

function assignedVarName(stmt, callNode) {
  if (!ts.isVariableStatement(stmt)) return null
  for (const decl of stmt.declarationList.declarations) {
    if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
    if (unwrapAwait(decl.initializer) === callNode) {
      return decl.name.text
    }
  }
  return null
}

function hasFailClosedControlFlowAfter(callNode) {
  const enclosing = findEnclosingStatementIndex(callNode)
  if (!enclosing) return false
  const { statements, index, stmt } = enclosing
  const varName = assignedVarName(stmt, callNode)
  if (!varName) return false

  const nextStmt = statements[index + 1]
  if (!nextStmt || !ts.isIfStatement(nextStmt)) return false

  // Pattern A: if (asyncTaskResponse) return asyncTaskResponse; [else] throw new ApiError(...)
  if (isTruthyCheck(nextStmt.expression, varName) && returnsIdentifier(nextStmt.thenStatement, varName)) {
    if (nextStmt.elseStatement) {
      return alwaysThrows(nextStmt.elseStatement)
    }
    const afterIf = statements[index + 2]
    return alwaysThrows(afterIf)
  }

  // Pattern B: if (!asyncTaskResponse) throw new ApiError(...); return asyncTaskResponse;
  if (isFalsyCheck(nextStmt.expression, varName) && alwaysThrows(nextStmt.thenStatement)) {
    const afterIf = statements[index + 2]
    return returnsIdentifier(afterIf, varName)
  }

  return false
}

export function collectViolationsForContent(relPath, content) {
  if (isAllowedFile(relPath)) return []

  const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKindFor(relPath))
  const violations = []
  const maybeSubmitCalls = []
  const assertRunCalls = []
  const withTextBillingCalls = []

  function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'isInternalTaskExecution') {
      violations.push(`${relPath}:${lineOf(sourceFile, node)} forbidden dual-track fallback marker isInternalTaskExecution`)
    }
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression)
      if (name === 'shouldRunSyncTask') {
        violations.push(`${relPath}:${lineOf(sourceFile, node)} forbidden sync-mode branch helper shouldRunSyncTask`)
      } else if (name === 'maybeSubmitLLMTask') {
        maybeSubmitCalls.push(node)
      } else if (name === 'assertRunWritable') {
        assertRunCalls.push(node)
      } else if (name === 'withTextBilling') {
        withTextBillingCalls.push(node)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)

  if (SYNC_FALLBACK_ALLOWLIST.has(relPath)) {
    if (relPath === 'src/app/api/novel-promotion/[projectId]/asset-extraction/route.ts') {
      const firstAssertPos = assertRunCalls.length > 0 ? assertRunCalls[0].getStart(sourceFile) : Infinity
      const firstSubmitPos = maybeSubmitCalls.length > 0 ? maybeSubmitCalls[0].getStart(sourceFile) : Infinity
      const firstBillingPos = withTextBillingCalls.length > 0 ? withTextBillingCalls[0].getStart(sourceFile) : Infinity
      if (
        assertRunCalls.length === 0
        || firstAssertPos >= firstSubmitPos
        || firstAssertPos >= firstBillingPos
      ) {
        violations.push(
          `${relPath} allowlisted sync-fallback route must call assertRunWritable before maybeSubmitLLMTask and withTextBilling`,
        )
      }
    }
    return violations
  }

  for (const callNode of maybeSubmitCalls) {
    if (!hasFailClosedControlFlowAfter(callNode)) {
      violations.push(
        `${relPath}:${lineOf(sourceFile, callNode)} maybeSubmitLLMTask must immediately fail closed (throw) when async submission returns null unless explicitly allowlisted`,
      )
    }
  }

  return violations
}

export function collectAllViolations(scanRoot = root) {
  const allFiles = scanRoots.flatMap((scanSubdir) => walk(path.join(scanRoot, scanSubdir)))
  const violations = allFiles.flatMap((fullPath) => {
    const relPath = path.relative(scanRoot, fullPath).split(path.sep).join('/')
    const content = fs.readFileSync(fullPath, 'utf8')
    return collectViolationsForContent(relPath, content)
  })
  return { allFiles, violations }
}

export function main() {
  const { violations } = collectAllViolations(root)
  if (violations.length > 0) {
    fail('Found potential sync fallback or dual-track task branch in production API routes', violations)
  }
  console.log('[no-internal-task-sync-fallback] OK')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
