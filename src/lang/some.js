// L022-some: `some x, y`: declared locals and their scope (DESIGN.md "Leaves"). A declaration binds
// nothing itself: it makes each name a local of the body it stands in (the `locals` stage renames it
// apart on a copy and reports a name declared twice, assigned after, or never used), so a later `=`
// binds the local instead of unifying with a rule, an import or a document of that name. OPA's compiler
// drops the declaration from the body, so a query's result has no expression for it; the finisher below
// drops it from the query once every stage has read it. `some x in xs` is L024-some-in's: this parser
// reads the one or two terms before `in` (patterns included, read tighter than `in` itself) and hands
// them over; with no `in`, the terms must be variables, as many as are written, and a parenthesised
// variable is no declaration (`some (x)` is a parse error, `some (x) in xs` is not).
//
// A declaration of `data` or `input` makes the name a local like any other, in a rule as in a query:
// `some data; data = 1` binds the local, and `data.a` after it reads the local, unsafe until it is
// bound. The core reads a bare `data`/`input` as the root document, so before any stage runs, such a
// declaration and every later mention of the name in its scope are named apart (`data$l<n>`, the written
// name kept as `source` for messages, as L025-every names its loop variables); the finisher names them
// back once the stages have passed, so evaluation and the result's bindings see the written name. A
// `with` target and a call's name are never such a mention. `some x with input as …` is a parse error:
// a declaration takes no modifier, where `some x in xs with …` does.

import { walk } from '../core/ast-walk.js';
import { afterStages, onStageError } from '../core/compile.js';
import { CODES, regoError } from '../core/errors.js';
import { intercept } from '../core/eval.js';
import { defineNode, defineSyntax, ruleOf, syntaxOf } from '../core/registry.js';
import { INFIX, ROOT_DOCUMENTS } from '../core/syntax.js';

// Operands bind tighter than `in`: the landed parseTerm(min) keeps operators of power >= min.
const POWER = INFIX.in.power + 1;
const isRootName = (name) => ROOT_DOCUMENTS.includes(name);

// One term of a `some`, with whether it was written in parentheses.
function readTerm(p) {
  const parenthesised = p.at('(');
  const term = p.parseTerm(POWER);
  // A bare root document is the variable it names in a declaration (`some data` declares a local
  // `data`); before `in` it stays the root document it reads as (`some data in [1]` is undefined).
  const bare = term.kind === 'Ref' && term.path.length === 0 && isRootName(term.head.name);
  const declared = bare ? { kind: 'Var', name: term.head.name, text: term.text } : term;
  return { term, declared, parenthesised };
}

// The `some` entry of the literal table. `token` is the `some` token, already consumed.
function parseSome(p, token) {
  const terms = [readTerm(p)];
  if (p.accept(',')) terms.push(readTerm(p));
  if (p.at('in')) return syntaxOf('literal', 'some in')(p, token, terms.map(({ term }) => term));
  const vars = terms.map(({ declared, parenthesised }) => {
    if (declared.kind !== 'Var' || parenthesised) p.fail('expected var');
    return declared;
  });
  while (p.accept(',')) {
    const { declared, parenthesised } = readTerm(p);
    if (declared.kind !== 'Var' || parenthesised) p.fail('expected var');
    vars.push(declared);
  }
  return { kind: 'Some', text: p.text(token), vars, negated: false, with: [] };
}

defineSyntax('literal', 'some', parseSome);

// A declaration holds once, binding nothing.
const evalSome = (literal, env) => [env];
defineNode('Some', evalSome);
intercept('literal', 'Some', (literal, env) => evalSome(literal, env));

// ---- a declared root document, named apart ----

let count = 0;

// The node a mention of a declared root becomes: a bare mention the variable itself, a ref's head the
// variable it now is (the ref keeps its path and its text).
function asLocal(node, fresh) {
  if (node.path.length === 0) {
    return { kind: 'Var', name: fresh, source: node.head.name, text: node.text, someRoot: node.head.name };
  }
  node.head = { ...node.head, name: fresh, source: node.head.name, someRoot: node.head.name };
  return node;
}

// A literal's `with` values read the locals around them; its targets name documents, never locals.
function rewriteWith(node, declared) {
  for (const modifier of node.with ?? []) modifier.value = rewrite(modifier.value, declared);
}


// A node holding a body of its own, rewritten in its scope, or null when `node` holds none.
function rewriteNested(node, declared) {
  if (node.kind === 'ArrayCompr' || node.kind === 'SetCompr' || node.kind === 'ObjectCompr') {
    const inner = processBody(node.body, new Map(declared));
    for (const field of ['term', 'key', 'value']) if (node[field]) node[field] = rewrite(node[field], inner);
    return node;
  }
  if (node.kind === 'Every') {
    node.domain = rewrite(node.domain, declared);
    processBody(node.body, new Map(declared));
    return node;
  }
  if (node.kind === 'And' || node.kind === 'Or') {
    processBody(node.left, new Map(declared));
    processBody(node.right, new Map(declared));
    rewriteWith(node, declared);
    return node;
  }
  return null;
}

// `node` with every mention of a root in `declared` (written name -> name apart) read as the local.
// Returns the node that stands in its place. Nested bodies are scopes of their own.
function rewrite(node, declared) {
  if (node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((item) => rewrite(item, declared));
  if (node.kind === 'Ref' && node.head.kind === 'Var' && declared.has(node.head.name)) {
    node.path = node.path.map((seg) => rewrite(seg, declared));
    return asLocal(node, declared.get(node.head.name));
  }
  const nested = rewriteNested(node, declared);
  if (nested !== null) return nested;
  for (const [field, value] of Object.entries(node)) {
    if (field === 'fn' || field === 'with' || field === 'text' || field === 'target') continue;
    if (value !== null && typeof value === 'object') node[field] = rewrite(value, declared);
  }
  rewriteWith(node, declared);
  return node;
}

// A body read in order: a declaration of a root names it apart for the literals after it (and for the
// head terms the caller rewrites with the map this answers), a declaration with a modifier is refused.
function processBody(body, declared) {
  for (let i = 0; i < body.length; i++) {
    const literal = body[i];
    if (literal.kind === 'Some') {
      if (literal.with.length > 0) throw regoError(CODES.parse, 'unexpected with keyword');
      for (const v of literal.vars) {
        if (!isRootName(v.name)) continue;
        count += 1;
        const fresh = `${v.name}$l${count}`;
        declared.set(v.name, fresh);
        Object.assign(v, { source: v.name, name: fresh, someRoot: v.name });
      }
    } else {
      body[i] = rewrite(literal, declared);
    }
  }
  return declared;
}

// Every rule body (its head sees the body's locals) and the query, before any stage resolves a name.
function prepare(program) {
  for (const module of program.modules) {
    for (const rule of module.rules) {
      for (let link = rule; link !== null && link !== undefined; link = link.else) {
        const declared = processBody(link.body, new Map());
        link.ref.path = link.ref.path.map((seg) => rewrite(seg, declared));
        if (link.key) link.key = rewrite(link.key, declared);
        if (link.value) link.value = rewrite(link.value, declared);
      }
    }
  }
  processBody(program.query, new Map());
}

const complete = ruleOf('complete');
const { prepare: prepareBefore } = complete;
complete.prepare = (program) => {
  prepare(program);
  prepareBefore?.(program);
};

// Once the stages have passed: the query's declarations leave its expressions, and a root named apart
// is the written name again, for evaluation and for the result's bindings.
afterStages((program) => {
  program.query = program.query.filter((literal) => literal.kind !== 'Some');
  walk([...program.modules, ...program.query], (node) => {
    if (node.kind === 'Var' && node.someRoot !== undefined) {
      node.name = node.someRoot;
      delete node.someRoot;
    }
    return true;
  });
});

// A name apart in a stage's message is the written name (`var data$l1 is unsafe` is OPA's
// `var data is unsafe`); and each `_` a declaration writes is its own variable, so a second one is
// no redeclaration: OPA reports the unused declaration, as it does a single `some _`.
onStageError((stage, error, program) => {
  if (!Array.isArray(error?.errors)) return false;
  let hasWildcardSome = false;
  walk([...program.modules, ...program.query], (node) => {
    if (node.kind === 'Some' && node.vars.some((v) => v.text === '_')) hasWildcardSome = true;
    return true;
  });
  const errors = error.errors.map(({ code, message }) => ({
    code,
    message: (hasWildcardSome && message === 'var _ declared above' ? 'declared var _ unused' : message)
      .replace(/\$l\d+/g, ''),
  }));
  Object.assign(error, { errors, message: errors[0].message });
  return false;
});
