// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Leaves"). The literal holds
// exactly when its expression has no solution under the bindings around it, an undefined
// expression included; what OPA's compiler takes out of the expression is evaluated first,
// outside the negation (core/negation.js, which the leaves whose constructs hold negations
// already bring in), and a variable only the negation binds is the safety stage's error.
//
// `not { … }` and `not (…)` are the logic leaf's explicit body and group where the module
// imports the keyword (`future.keywords.not`, all of `future.keywords`, `rego.v2`), and a
// negated set or term where it does not: this parser hands those two forms to the `logic`
// table's `not` entry, which reads them either way, and reads every other negated expression
// itself, as the parser core's fallback did. A module that imports `future.keywords` or
// `rego.v2` also enables `and`/`or` after a plain negated expression.
//
// In a module that imports the keyword OPA reads a plain `not expr` as a negated body of one
// expression: nothing is taken out of it (an undefined part makes it hold), and the body is
// not type-checked -- a match error or an invalid argument inside it is no error, though its
// refs are still judged, as in an `every` or `and`/`or` body. The core's negation already
// evaluates it that way (its `liftedInside`); what it does not do is keep the type checker
// out. So before any stage runs, such a literal is wrapped in the explicit-body `And` the
// logic leaf parses `not { expr }` into, negated expression and all: the type checker
// shadow-walks an `And` body, and evaluation, safety and the declarations stage still see
// the negated expression itself.

import { evalLiteral, intercept } from '../core/eval.js';
import { defineNode, defineSyntax, ruleOf, syntaxOf } from '../core/registry.js';
import { CODES } from '../core/errors.js';
import { ASSIGN, INFIX, UNIFY } from '../core/syntax.js';
import { makeBuiltinRef, tryCommaIn } from '../parser/expr.js';
import { renameScopes, resetRenamed } from './not/scopes.js';

// Whether the module being parsed imports a keyword that enables `and`/`or` as well as the
// negated body: `import future.keywords` or `import rego.v2` among its tokens. The parser
// core records the `future.keywords.and`/`.or` and `rego.v2` imports itself; the bare
// `future.keywords` it does not, so a plain `not expr and …` there needs this.
function enablesLogic(p) {
  const toks = p.tokens ?? [];
  for (let i = 0; i + 2 < toks.length; i++) {
    if (toks[i].type !== 'keyword' || toks[i].value !== 'import') continue;
    const path = [toks[i + 1].value, toks[i + 2].value, toks[i + 3]?.value, toks[i + 4]?.value];
    if (path[0] === 'future' && path[1] === '.' && path[2] === 'keywords' && path[3] !== '.') return true;
  }
  return false;
}

// Whether the parenthesised form at the parser stands as a whole literal -- a group, where
// the module enables one -- rather than as a term the literal goes on from (`not (x) == 1`,
// `not (f)(1)`, `not (x) := 1`): what follows the matching `)` decides, an operator or a
// suffix making it a term.
function grouped(p) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const stack = [')'];
  for (let i = p.pos + 1; i < p.tokens.length; i++) {
    const { value } = p.tokens[i];
    if (pairs[value] !== undefined) stack.push(pairs[value]);
    else if (value === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) {
        const after = p.tokens[i + 1];
        return after === undefined || (INFIX[after.value] === undefined
          && !['.', '[', '(', '=', ':=', ','].includes(after.value));
      }
    }
  }
  return true;
}

// One plain expression literal, as the parser core reads one, negated: a term (a comma form
// of `in` included), then `=` or `:=` and a second term. A `{` is handed to the logic leaf
// outright (a negated set where no body is enabled, its parse error where one is); a group
// it cannot read (`not ({x | x := 1} == {1})`, a comprehension term in parentheses) falls
// back to the plain reading, whose own parse error then stands.
function parseNot(p, token) {
  if (p.at('{')) return syntaxOf('logic', 'not')(p, null, token);
  if (p.at('(') && grouped(p)) {
    const mark = p.mark();
    try {
      return syntaxOf('logic', 'not')(p, null, token);
    } catch (err) {
      if (err?.code !== CODES.parse) throw err;
      p.reset({ pos: mark.pos - 1, wildcardCount: mark.wildcardCount });
      p.next();
    }
  }
  let term = tryCommaIn(p, p.parseTerm(0));
  if (p.at('=') || p.at(':=')) {
    const op = p.next();
    const fn = makeBuiltinRef(op.value === ':=' ? ASSIGN : UNIFY);
    term = { kind: 'Call', text: p.text(token), fn, args: [term, p.parseTerm(0)], target: null, infix: op.value };
  }
  if (enablesLogic(p)) {
    p.logic.add('and');
    p.logic.add('or');
  }
  return { kind: 'Expr', text: p.text(token), term, negated: true, with: [] };
}

defineSyntax('literal', 'not', parseNot);

// The envs under which a negated literal holds: the env around it, once, when the literal
// without its negation has no solution under it. A negated expression is answered in front
// of this by the core's negation (what OPA takes out of it evaluated first); a negated
// group or body by the logic leaf; this is the plain reading both stand in front of, and
// its being real is what tells the `with` leaves the negation leaf has landed.
function* evalNot(literal, env) {
  const inner = { ...literal, negated: false };
  const solutions = evalLiteral(inner, env)[Symbol.iterator]();
  const found = !solutions.next().done;
  solutions.return?.();
  if (!found) yield env;
}

defineNode('Not', evalNot);
intercept('literal', 'Not', (literal, env, next) => (
  literal.kind === 'Expr' || literal.kind === 'And' || literal.kind === 'Or' ? next() : evalNot(literal, env)
));

// ---- a keyword module's plain negation, wrapped as the body OPA reads it as ----

const KEYWORD_IMPORTS = new Set(['future.keywords.not', 'future.keywords', 'rego.v2']);
const pathOf = ({ path }) => [path.head.name, ...path.path.map((seg) => seg.value)].join('.');

const trueLiteral = (text) => ({
  kind: 'Expr',
  text,
  term: { kind: 'Scalar', value: true, text: 'true' },
  negated: false,
  with: [],
});

// The explicit-body wrapper of one negated expression, as the logic leaf's `not { expr }`
// stands: an `And` of the body and `true`, the literal's `with` modifiers on the wrapper.
function wrapped(literal) {
  const inner = { ...literal, with: [] };
  return {
    kind: 'And',
    text: literal.text,
    left: [inner],
    right: [trueLiteral(literal.text)],
    explicitLeft: true,
    explicitRight: false,
    negated: false,
    with: literal.with,
    explicitBody: true,
  };
}

// Every negated expression in a body of `node` wrapped, in place: a body is any array
// holding literals (a rule's, a comprehension's, an `every`'s, an operand's), and a
// negated expression stands only in one. A wrapper's own body is already wrapped.
function wrapNegations(node) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const item = node[i];
      if (item?.kind === 'Expr' && item.negated === true) node[i] = wrapped(item);
      else wrapNegations(item);
    }
    return;
  }
  for (const value of Object.values(node)) wrapNegations(value);
}

function prepare(program) {
  resetRenamed();
  for (const module of program.modules) {
    if (!(module.imports ?? []).some((entry) => KEYWORD_IMPORTS.has(pathOf(entry)))) continue;
    wrapNegations(module.rules);
    renameScopes(module.rules, new Set());
  }
}

const complete = ruleOf('complete');
const { prepare: prepareBefore } = complete;
complete.prepare = (program) => {
  prepare(program);
  prepareBefore?.(program);
};
