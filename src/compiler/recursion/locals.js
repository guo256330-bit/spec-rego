// L033-recursion: the `__local<n>__` names OPA's compiler gives the terms it hoists before checkRecursion
// (DESIGN.md "Compile stages"): a call, a template or a comprehension standing where a ref segment stands is
// lifted into a fresh local, and the cause names that local. The generator is drawn on in stage order —
// rule head ref segments first (core/head-locals.js), then every declared local of every rule, then the
// hoisted terms in program order — so the number a segment gets counts all of those before it.

import { headLocals } from '../../core/head-locals.js';
import { callName } from './narrow.js';

/** The variables a pattern declares: every Var in it, `_` included. */
const SYNTHETIC = /^__local_[rh][0-9]+__$/;

function patternVars(term, out = []) {
  if (term === null || term === undefined || typeof term !== 'object') return out;
  if (term.kind === 'Var' && !SYNTHETIC.test(term.name)) out.push(term);
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') for (const item of term.items) patternVars(item, out);
  if (term.kind === 'ObjectTerm') for (const [key, value] of term.entries) { patternVars(key, out); patternVars(value, out); }
  return out;
}

const isCollection = (term) => term?.kind === 'ArrayTerm' || term?.kind === 'SetTerm' || term?.kind === 'ObjectTerm';
const isCompr = (term) => term?.kind === 'ArrayCompr' || term?.kind === 'SetCompr' || term?.kind === 'ObjectCompr';

/** Declared locals in a term: the bodies of comprehensions inside it. */
function declaredInTerm(term) {
  if (term === null || term === undefined || typeof term !== 'object') return 0;
  if (isCompr(term)) return declaredInBody(term.body) + declaredInTerm(term.term) + declaredInTerm(term.key) + declaredInTerm(term.value);
  let n = 0;
  for (const child of termChildren(term)) n += declaredInTerm(child);
  return n;
}

/** The child terms of `term` (a call's arguments, a ref's head and segments, a collection's members). */
function termChildren(term) {
  if (term.kind === 'Call') return term.args ?? [];
  if (term.kind === 'Ref') return [term.head, ...term.path];
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') return term.items;
  if (term.kind === 'ObjectTerm') return term.entries.flat();
  if (term.kind === 'Template') return term.parts.filter((part) => typeof part !== 'string');
  return [];
}

/** Declared locals one literal declares: an assignment's pattern, a `some`/`some … in`/`every` rewrite. */
function declaredInLiteral(literal) {
  let n = 0;
  for (const entry of literal.with ?? []) n += declaredInTerm(entry.value);
  if (literal.kind === 'Some') return n + literal.vars.length;
  if (literal.kind === 'SomeIn') {
    const extra = Math.max(0, patternVars(literal.value).length - 1) + Math.max(0, patternVars(literal.key).length - 1);
    return n + (literal.key ? 2 : 3) + extra + declaredInTerm(literal.domain);
  }
  if (literal.kind === 'Every') return n + 2 + declaredInTerm(literal.domain) + declaredInBody(literal.body);
  if (literal.kind === 'And' || literal.kind === 'Or') return n + declaredInBody(literal.left) + declaredInBody(literal.right);
  if (literal.kind !== 'Expr') return n;
  const term = literal.term;
  if (term.kind === 'Call' && callName(term) === 'assign') n += patternVars(term.args[0]).length;
  return n + declaredInTerm(term);
}

/** Declared locals of a body, in source order. */
function declaredInBody(body) {
  return (body ?? []).reduce((sum, literal) => sum + declaredInLiteral(literal), 0);
}

/** Declared locals of one rule variant: its argument patterns and its body. */
function declaredInRule(variant) {
  let n = (variant.rule.args ?? []).reduce((sum, arg) => sum + patternVars(arg).length, 0);
  const key = variant.rule.key;
  if (key && !variant.rule.ref.path.some((seg) => seg === key || (seg.kind === key.kind && seg.text === key.text))) n += declaredInTerm(key);
  n += declaredInTerm(variant.rule.value);
  return n + declaredInBody(variant.orderedBody);
}

/**
 * The hoisted-term walk: `fresh()` draws the next local, `names` records each hoisted term's. A call or a
 * template nested in another term is hoisted (a function call draws two locals, a template one per
 * interpolated part and one more); a bare call literal is not. A comprehension or collection a ref stands
 * on is hoisted whole.
 */
function makeHoister(fresh, names) {
  const hoistTerm = (term, nested) => {
    if (term === null || term === undefined || typeof term !== 'object') return;
    if (term.kind === 'Call') return hoistCall(term, nested);
    if (term.kind === 'Template') return hoistTemplate(term);
    if (term.kind === 'Ref') return hoistRef(term);
    if (isCompr(term)) return hoistCompr(term);
    for (const child of termChildren(term)) hoistTerm(child, true);
  };
  const hoistCall = (term, nested) => {
    for (const arg of term.args ?? []) hoistTerm(arg, true);
    const name = callName(term);
    if (!nested || name === 'assign' || name === 'eq') return;
    names.set(term, fresh());
  };
  const hoistTemplate = (term) => {
    let parts = 0;
    for (const part of term.parts) {
      if (typeof part === 'string') continue;
      parts += 1;
      hoistTerm(part, true);
    }
    for (let i = 0; i < parts; i += 1) fresh();
    names.set(term, fresh());
  };
  const hoistRef = (term) => {
    if (term.head?.kind !== 'Var') {
      hoistTerm(term.head, true);
      if (isCompr(term.head) || isCollection(term.head)) names.set(term.head, fresh());
    }
    for (const seg of term.path) hoistTerm(seg, true);
  };
  const hoistCompr = (term) => {
    hoistTerm(term.term, true);
    hoistTerm(term.key, true);
    hoistTerm(term.value, true);
    hoistBody(term.body);
  };
  const hoistLiteral = (literal) => {
    if (literal.kind === 'Expr' && literal.term.kind === 'Call'
      && literal.term.args?.[0]?.kind === 'Var' && SYNTHETIC.test(literal.term.args[0].name)) return;
    if (literal.kind === 'Expr') hoistTerm(literal.term, false);
    if (literal.kind === 'SomeIn') {
      hoistTerm(literal.domain, true);
      if (isCollection(literal.domain)) fresh();
    }
    if (literal.kind === 'Every') { hoistTerm(literal.domain, true); fresh(); hoistBody(literal.body); }
    if (literal.kind === 'And' || literal.kind === 'Or') { hoistBody(literal.left); hoistBody(literal.right); }
    for (const entry of literal.with ?? []) hoistTerm(entry.value, true);
  };
  const hoistBody = (body) => { for (const literal of body ?? []) hoistLiteral(literal); };
  const hoistRule = (variant) => {
    for (const seg of variant.rule.ref.path) hoistTerm(seg, true);
    const key = variant.rule.key;
    if (key && !variant.rule.ref.path.some((seg) => seg === key || (seg.kind === key.kind && seg.text === key.text))) hoistTerm(key, true);
    hoistTerm(variant.rule.value, true);
    for (const arg of variant.rule.args ?? []) hoistTerm(arg, true);
    hoistBody(variant.orderedBody);
  };
  return hoistRule;
}

/**
 * The locals of `program`: `head` maps each replaced head ref segment to its name, `hoisted` maps each
 * hoisted term to its. `variants` are the graph nodes, in program order, bodies in source order.
 */
export function programLocals(program, variants) {
  const { names: head, fresh } = headLocals(program.modules);
  let declared = 0;
  for (const variant of variants) declared += declaredInRule(variant);
  for (let i = 0; i < declared; i += 1) fresh();
  const hoisted = new Map();
  const hoistRule = makeHoister(fresh, hoisted);
  for (const variant of variants) hoistRule(variant);
  return { head, hoisted };
}
