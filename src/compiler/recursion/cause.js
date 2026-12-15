// L033-recursion: the dynamic cause of a may-be cycle (OPA v1.23.0's dynamicCause, causeConditions, originNote,
// uncheckedCondition, builtinMayReturn, varOrigins and collectionValue): the ref that may close the cycle, the
// values its terms need, and where those values come from.

import { catalogueEntry } from '../../core/catalogue.js';
import { textOf } from '../../core/text.js';
import { compare, isArray, isObject, isSet, typeName } from '../../core/value.js';
import { callName, groundValue, scalarEqual, selectsRule, valueMembers } from './narrow.js';
import { refText, ruleText, termText } from './text.js';

const MAX_ORIGIN_MEMBERS = 5;

/** Whether two terms are the same term: a variable by name, a scalar by value, anything else by its text. */
function termsEqual(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'Var') return a.name === b.name;
  if (a.kind === 'Scalar') return scalarEqual(a.value, b.value);
  return a.text !== undefined && a.text === b.text;
}

/**
 * The conditions that would make the ref of `refTerms` select the rule of `targetTerms`: the terms at the
 * non-static `positions`, each with the value the rule needs there. A term that needs two values has no cause.
 */
export function causeConditions(refTerms, targetTerms, positions) {
  const conds = [];
  for (const pos of positions) {
    const term = refTerms[pos];
    const value = targetTerms[pos];
    const at = conds.findIndex((cond) => termsEqual(cond.term, term));
    if (at < 0) {
      conds.push({ pos, term, value });
    } else if (!termsEqual(conds[at].value, value)) {
      return { conds: null, ok: false };
    }
  }
  return { conds, ok: true };
}

/** The scalar kinds `type` (a catalogue result type) admits, or null when it admits anything. */
function admittedKinds(type) {
  const kinds = new Set();
  const stack = [type];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || current === undefined) return null;
    if (current.kind === 'any') {
      if (!current.of || current.of.length === 0) return null;
      for (const member of current.of) stack.push(member);
      continue;
    }
    kinds.add(current.kind);
  }
  return kinds;
}

/** Whether the builtin `name` may return `value`: an unknown builtin, or a result that admits it, may. */
export function builtinMayReturn(name, value) {
  const entry = catalogueEntry(name);
  if (entry === undefined || entry.decl?.result === null || entry.decl?.result === undefined) return true;
  const kinds = admittedKinds(entry.decl.result);
  if (kinds === null) return true;
  const kind = typeName(value);
  if (kind !== 'null' && kind !== 'boolean' && kind !== 'number' && kind !== 'string') return true;
  return kinds.has(kind);
}

/** Whether `term` is a ref rooted at `root` (`input` or `data`). */
function isRootRef(term, root) {
  return term.head?.kind === 'Var' && term.head.name === root;
}

/** The constant prefix of `term` as terms: the head and the scalar segments ahead of the first dynamic one. */
function constPrefixTerms(term) {
  const terms = [term.head];
  for (const seg of term.path) {
    if (seg.kind !== 'Scalar') break;
    terms.push(seg);
  }
  return terms;
}

/** The collection `term` resolves to through `ctx`'s bindings, or nothing when it does not resolve to one. */
function collectionValue(term, ctx, depth) {
  let current = term;
  let walked = depth;
  while (walked <= ctx.bindings.size) {
    if (current.kind !== 'Var') break;
    const next = ctx.bindings.get(current.name);
    if (next === undefined) return { ok: false };
    current = next;
    walked += 1;
  }
  const found = groundValue(current);
  if (!found.ok) return { ok: false };
  const value = found.value;
  return isArray(value) || isSet(value) || isObject(value) ? { ok: true, value } : { ok: false };
}

/** Where `name` comes from in `ctx`, following its bindings, or null when its origin is not known. */
function resolveOrigin(name, depth, ctx) {
  if (depth > ctx.bodyLength) return null;
  if (ctx.outputs.has(name)) return { kind: 'builtin', builtin: ctx.outputs.get(name) };
  if (ctx.bindings.has(name)) {
    const term = ctx.bindings.get(name);
    if (term.kind === 'Var') return resolveOrigin(term.name, depth + 1, ctx);
    if (term.kind === 'Call') {
      // OPA hoists a nested call out of the equality before varOrigins runs, so the variable is the call's
      // output; here the call is still nested, and its builtin is the origin all the same.
      const called = callName(term);
      if (called !== null && catalogueEntry(called) !== undefined) {
        return { kind: 'builtin', builtin: called };
      }
    }
    if (term.kind === 'Ref') {
      if (isRootRef(term, 'input')) return { kind: 'input', refTerms: constPrefixTerms(term) };
      if (isRootRef(term, 'data')) return { kind: 'rule', refTerms: constPrefixTerms(term) };
      if (term.path.length === 1 && term.path[0].kind !== 'Scalar') {
        const found = collectionValue(term.head, ctx, depth);
        if (found.ok) return { kind: 'collection', collection: found.value };
      }
    }
  }
  if (ctx.head.has(name)) return { kind: ctx.head.get(name) };
  return null;
}

/** The origins a rule's head gives its variables: ref and key variables are keys, argument variables are arguments. */
function scanHeadOrigins(rule) {
  const head = new Map();
  for (const seg of rule.ref.path) {
    if (seg.kind === 'Var') head.set(seg.name, 'headKey');
  }
  if (rule.key?.kind === 'Var') head.set(rule.key.name, 'headKey');
  for (const arg of rule.args ?? []) {
    if (arg.kind === 'Var') head.set(arg.name, 'headArg');
  }
  return head;
}

/** An equality's bindings, first wins: a variable on either side is bound to the other side. */
function recordEquality(term, bindings) {
  const [left, right] = term.args;
  if (left.kind === 'Var' && !bindings.has(left.name)) bindings.set(left.name, right);
  if (right.kind === 'Var' && !bindings.has(right.name)) bindings.set(right.name, left);
}

/** One body literal's contribution to `bindings` and `outputs`: an equality binds, a builtin call outputs. */
function scanLiteral(literal, bindings, outputs) {
  if (literal.negated || (literal.with ?? []).length > 0) return;
  if (literal.kind !== 'Expr') return;
  const term = literal.term;
  if (term.kind !== 'Call') return;
  const name = callName(term);
  if (name !== null && (name === 'assign' || name === 'eq' || name === 'equal') && term.args.length === 2) {
    recordEquality(term, bindings);
    return;
  }
  if (term.target?.kind !== 'builtin' || name === null) return;
  const entry = catalogueEntry(name);
  if (entry === undefined || term.args.length !== entry.arity + 1) return;
  const last = term.args[term.args.length - 1];
  if (last.kind === 'Var') outputs.set(last.name, name);
}

/** The bindings and builtin outputs of `rule`'s body ahead of `at`, and the origins its head gives its vars. */
function scanOrigins(rule, at) {
  const body = rule.body ?? [];
  const bindings = new Map();
  const outputs = new Map();
  const limit = Math.min(at, body.length);
  for (let i = 0; i < limit; i += 1) scanLiteral(body[i], bindings, outputs);
  return { bindings, outputs, head: scanHeadOrigins(rule), bodyLength: body.length };
}

/** Where the variables of `selTerms` come from in `variant`'s rule ahead of `at`, each by name. */
export function varOrigins(variant, at, selTerms) {
  const ctx = scanOrigins(variant.rule, at);
  const origins = new Map();
  for (let i = 1; i < selTerms.length; i += 1) {
    const term = selTerms[i];
    if (term.kind !== 'Var') continue;
    const origin = resolveOrigin(term.name, 0, ctx);
    if (origin !== null) origins.set(term.name, origin);
  }
  return origins;
}

/** The note on where `cond`'s variable comes from, or '' when it has no origin to note. */
export function originNote(edge, sourceNode, cond) {
  const term = edge.srcTerms[cond.pos];
  if (term === undefined) return '';
  if (term.kind === 'Ref') {
    return isRootRef(term, 'data') ? "rule values aren't known at compile time" : '';
  }
  if (term.kind !== 'Var') return '';
  const origin = edge.origins.get(term.name);
  if (origin === undefined) return '';
  const name = termText(cond.term);
  if (origin.kind === 'input') return `${name} comes from ${refText(origin.refTerms)}`;
  if (origin.kind === 'rule') {
    return `${name} comes from rule ${refText(origin.refTerms)}, whose value isn't known at compile time`;
  }
  if (origin.kind === 'collection') {
    const members = valueMembers(origin.collection) ?? [];
    if (members.length > MAX_ORIGIN_MEMBERS) return `${name} is one of ${members.length} values`;
    return `${name} is one of ${textOf(origin.collection)}`;
  }
  if (origin.kind === 'builtin') return `${name} is computed by ${origin.builtin}`;
  const rule = ruleText(sourceNode.module, sourceNode.rule, sourceNode.locals);
  if (origin.kind === 'headKey') return `${name} is a key of ${rule}`;
  if (origin.kind === 'headArg') return `${name} is an argument of ${rule}`;
  return '';
}

/** The first condition a ref's origin rules out, or null when every condition may hold. */
export function uncheckedCondition(edge, conds) {
  for (const cond of conds) {
    const term = edge.srcTerms[cond.pos];
    if (term === undefined || term.kind !== 'Var') continue;
    const origin = edge.origins.get(term.name);
    if (origin === undefined) continue;
    if (origin.kind === 'collection') {
      const members = valueMembers(origin.collection) ?? [];
      if (!members.some((member) => compare(member, cond.value.value) === 0)) return cond;
    } else if (origin.kind === 'builtin') {
      if (!builtinMayReturn(origin.builtin, cond.value.value)) return cond;
    }
  }
  return null;
}

/**
 * The cause of the first dynamic edge on `path`, as OPA prints it: the ref, the rule it may reach, and the
 * values its terms need — or ` could refer to` when no cause can be stated. `causeOf(u, v)` is the dynamic
 * edge from u to v, or null when that edge is static.
 */
export function dynamicCause(causeOf, path) {
  for (let i = 1; i < path.length; i += 1) {
    const edge = causeOf(path[i - 1], path[i]);
    if (edge === null) continue;
    const target = path[i];
    const refTerms = edge.srcTerms.slice(0, Math.min(edge.srcTerms.length, target.refTerms.length));
    let out = ` (${refText(refTerms)}`;
    if (i > 1) out += ` in ${path[i - 1].name}`;
    const positions = [];
    selectsRule(edge.selTerms, target.refTerms, edge.bound, positions);
    const { conds, ok } = causeConditions(refTerms, target.refTerms, positions);
    const unchecked = uncheckedCondition(edge, conds ?? []);
    if (!ok || unchecked !== null || conds.length === 0 || conds.length > 2) {
      out += ` could refer to ${target.name}`;
    } else {
      out += ` refers to ${target.name}`;
      conds.forEach((cond, index) => {
        out += index === 0 ? ' if ' : ' and ';
        out += `${termText(cond.term)} is ${termText(cond.value)}`;
        const note = originNote(edge, path[i - 1], cond);
        if (note !== '') out += ` (${note})`;
      });
    }
    return `${out})`;
  }
  return '';
}
