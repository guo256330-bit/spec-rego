// L019-virtual-docs: the type of an extent (DESIGN.md "Documents"). A package as an object
// has optional keys in OPA: a child rule may be undefined, so unifying the extent with an
// object that names only some children is no match error, where the type checker, reading
// the extent as an object of every child, reports one. And an extent holding a function is
// no collection to OPA: count of it is a type error, though the function is no document.

import { walk } from '../../core/ast-walk.js';
import { afterStages, onStageError } from '../../core/compile.js';
import { intercept } from '../../core/eval.js';
import { CODES, regoError } from '../../core/errors.js';
import { stageOf } from '../../core/registry.js';
import { treeNodeAt, writtenKey } from '../../compiler/modules.js';

// The tree node a ground ref into `data` stops at, or undefined.
function nodeOfRef(term, program) {
  if (term?.kind !== 'Ref' || term.head.kind !== 'Var' || term.head.name !== 'data') return undefined;
  if (!term.path.every((seg) => seg.kind === 'Scalar')) return undefined;
  return treeNodeAt(program.tree, term.path.map((seg) => seg.value));
}

// A ref that stops above rules: its document is an extent.
const isExtentRef = (term, program) => nodeOfRef(term, program)?.rules === null;

// Variables assigned an extent ref, anywhere in the program: name -> the extent's node.
function extentVars(program) {
  const vars = new Map();
  walk([...program.modules, ...program.query], (node) => {
    if (node.kind === 'Call' && node.target?.name === 'assign'
      && node.args[0]?.kind === 'Var' && isExtentRef(node.args[1], program)) {
      vars.set(node.args[0].name, nodeOfRef(node.args[1], program));
    }
  });
  return vars;
}

// The extent node a term reads, directly or through an assigned variable.
function extentNodeOf(term, program, vars) {
  if (isExtentRef(term, program)) return nodeOfRef(term, program);
  return term?.kind === 'Var' ? vars.get(term.name) : undefined;
}

const scalarType = (value) => (value === null ? 'null' : typeof value?.text === 'string' ? 'number' : typeof value);

// Whether an object term's entries may match the extent's children: a named child of a
// plainly different kind (a number rule against a string, a set rule against an array)
// is OPA's match error too, and no extent reading removes it.
function entriesMayMatch(objectTerm, extentNode) {
  for (const [keyTerm, valueTerm] of objectTerm.entries) {
    if (keyTerm.kind !== 'Scalar') continue;
    const child = extentNode.children.get(writtenKey(keyTerm.value));
    if (child === undefined) continue;
    const kind = child.rules?.kind ?? null;
    if (kind === 'function') return false;
    if (kind === 'set' && ['ArrayTerm', 'ObjectTerm', 'Scalar'].includes(valueTerm.kind)) return false;
    if ((kind === 'object' || kind === 'ref' || kind === null)
      && ['ArrayTerm', 'SetTerm', 'Scalar'].includes(valueTerm.kind)) return false;
    if (kind === 'complete') {
      if (['ArrayTerm', 'ObjectTerm', 'SetTerm'].includes(valueTerm.kind)) {
        const ground = child.rules.rules.every((rule) => rule.value?.kind === 'Scalar');
        if (ground) return false;
      }
      if (valueTerm.kind === 'Scalar') {
        const values = child.rules.rules.map((rule) => rule.value)
          .filter((value) => value?.kind === 'Scalar');
        if (values.length > 0
          && values.every((value) => scalarType(value.value) !== scalarType(valueTerm.value))) return false;
      }
    }
  }
  return true;
}

// The eq/assign calls unifying an extent with a compatible object term, as [call, index]
// of the object side.
function extentUnifies(program) {
  const vars = extentVars(program);
  const found = [];
  walk([...program.modules, ...program.query], (node) => {
    if (node.kind !== 'Call' || !['eq', 'assign'].includes(node.target?.name)) return;
    node.args.forEach((arg, index) => {
      const extentNode = extentNodeOf(node.args[1 - index], program, vars);
      if (arg?.kind === 'ObjectTerm' && extentNode !== undefined
        && entriesMayMatch(arg, extentNode)) found.push([node, index]);
    });
  });
  return found;
}

// Whether a count call counts an extent holding a function directly.
function countsFunctionExtent(program) {
  const vars = extentVars(program);
  let found = false;
  walk([...program.modules, ...program.query], (node) => {
    if (node.kind !== 'Call' || node.target?.name !== 'count') return;
    const extentNode = node.args[0]?.kind === 'Var' ? vars.get(node.args[0].name) : undefined;
    if (extentNode !== undefined
      && [...extentNode.children.values()].some((child) => child.rules?.kind === 'function')) found = true;
  });
  return found;
}

/** The extent's type edges: the match error swallowed, the count of a function extent raised. */
export function installExtentTypes() {
  onStageError((stage, error, program) => {
    if (stage !== 'types' || error.message !== 'match error' || program.tree === null) return false;
    const unifies = extentUnifies(program);
    if (unifies.length === 0) return false;
    // Read the extent unifications as a variable's, then ask the checker again: what it
    // still refuses is OPA's error too, and stands; what passes was the extent's alone.
    const saved = unifies.map(([call, index]) => {
      const object = call.args[index];
      call.args[index] = { kind: 'Var', name: '__l019_extent__', text: '__l019_extent__' };
      return [call, index, object];
    });
    try {
      stageOf('types')(program);
    } catch (again) {
      if (again.message === 'match error') return false;
      throw again;
    } finally {
      for (const [call, index, object] of saved) call.args[index] = object;
    }
    return true;
  });
  afterStages((program) => {
    if (program.tree !== null && countsFunctionExtent(program)) {
      throw regoError(CODES.type, 'count: invalid argument(s)');
    }
  });
  // A count of an extent ref itself is raised as it evaluates, so a base-document conflict
  // (checked after compilation) still stands first, and a `with` mock inside the extent,
  // under which OPA counts the mocked document, is left alone.
  intercept('node', 'Call', (call, env, next) => {
    if (call.target?.name !== 'count' || env.ctx.overrides?.withData !== undefined) return next();
    const extentNode = nodeOfRef(call.args[0], env.ctx.program);
    if (extentNode?.rules === null
      && [...extentNode.children.values()].some((child) => child.rules?.kind === 'function')) {
      throw regoError(CODES.type, 'count: invalid argument(s)');
    }
    return next();
  });
}
