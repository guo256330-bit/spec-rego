// L033-recursion: narrowing a ref by the finite values its variables hold ahead of it (OPA v1.23.0's
// orderedVarBindings, varBinding, termValues, refValues and expandRefVars): a variable bound to constants ahead
// of a ref narrows the ref to the rules those constants select, so the edge is static; anything else leaves the
// ref dynamic. A term is constant only when it is ground — a variable inside a collection is not resolved into
// it, exactly as OPA's termValues falls back on ast.IsConstant. `some x in domain` counts as a binding too:
// OPA rewrites it to equalities before checkRecursion, so the value var ranges over the domain's members and
// the key var over its keys; a bare `x in domain` does not bind for narrowing (it stays a call).

import { isInteger, num, toBigInt } from '../../core/number.js';
import { textOf } from '../../core/text.js';
import { arrayOf, equal, isArray, isNumber, isObject, isSet, objectOf, setOf } from '../../core/value.js';

const MAX_EXPANSION = 64;

/** Whether two scalar values are the same term: numbers by their text (`1` is not `1.0`), anything else by value. */
export function scalarEqual(a, b) {
  if (isNumber(a) && isNumber(b)) return a.text === b.text;
  return equal(a, b);
}

/** The value of a ground term, or nothing when it holds a variable, a ref or a call. */
export function groundValue(term) {
  if (term === null || term === undefined || typeof term !== 'object') return { ok: false };
  if (term.kind === 'Scalar') return { ok: true, value: term.value };
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    const items = [];
    for (const item of term.items) {
      const found = groundValue(item);
      if (!found.ok) return { ok: false };
      items.push(found.value);
    }
    return { ok: true, value: term.kind === 'ArrayTerm' ? arrayOf(items) : setOf(items) };
  }
  if (term.kind === 'ObjectTerm') {
    const pairs = [];
    for (const [key, value] of term.entries) {
      const foundKey = groundValue(key);
      const foundValue = groundValue(value);
      if (!foundKey.ok || !foundValue.ok) return { ok: false };
      pairs.push([foundKey.value, foundValue.value]);
    }
    return { ok: true, value: objectOf(pairs) };
  }
  if (term.kind === 'Template') {
    let out = '';
    for (const part of term.parts) {
      if (typeof part === 'string') {
        out += part;
        continue;
      }
      if (part.kind === 'Scalar' && typeof part.value === 'string') {
        out += part.value;
        continue;
      }
      return { ok: false };
    }
    return { ok: true, value: out };
  }
  return { ok: false };
}

/** The constant values `term` can take: a variable from `known`, a ref by following it, a ground term as itself. */
export function termValues(term, known) {
  if (term === null || term === undefined || typeof term !== 'object') return { ok: false, values: [] };
  if (term.kind === 'Var') {
    const values = known.get(term.name);
    return values === undefined ? { ok: false, values: [] } : { ok: true, values };
  }
  if (term.kind === 'Ref') return refValues(term, known);
  const found = groundValue(term);
  return found.ok ? { ok: true, values: [found.value] } : { ok: false, values: [] };
}

/** The members of `value` a dynamic segment can take: elements, set members, or an object's values. */
export function valueMembers(value) {
  if (isArray(value)) return [...value];
  if (isSet(value)) return value.values();
  if (isObject(value)) return value.entries().map(([, member]) => member);
  return null;
}

/** The member of `value` at `key`: an array index, an object key, a set member — or undefined when absent. */
function memberOf(value, key) {
  if (isArray(value)) {
    if (!isNumber(key) || !isInteger(key)) return undefined;
    const index = toBigInt(key);
    if (index === null || index < 0n || index >= BigInt(value.length)) return undefined;
    return value[Number(index)];
  }
  if (isObject(value)) return value.get(key);
  if (isSet(value)) return value.has(key) ? key : undefined;
  return undefined;
}

/** The values `ref` can take, following it through the values `known` gives its variables. */
export function refValues(ref, known) {
  const head = termValues(ref.head, known);
  if (!head.ok) return { ok: false, values: [] };
  let values = head.values;
  for (const term of ref.path) {
    const constant = groundValue(term);
    let next = [];
    if (constant.ok) {
      for (const value of values) {
        const member = memberOf(value, constant.value);
        if (member !== undefined) next.push(member);
      }
    } else {
      for (const value of values) {
        const members = valueMembers(value);
        if (members === null) return { ok: false, values: [] };
        next.push(...members);
      }
    }
    if (next.length > MAX_EXPANSION) return { ok: false, values: [] };
    values = next;
  }
  return { ok: true, values };
}

/** The name of the operator of `term` (`:=`, `=`, `==`, a builtin, a function) when it has one. */
export function callName(term) {
  if (term.target?.kind === 'builtin') return term.target.name;
  if (term.fn?.kind === 'Ref' && term.fn.path.length === 0) return term.fn.head.name;
  return null;
}

/** The keys of `value` a key variable ranges over: array indices, object keys, set members. */
function domainKeys(value) {
  if (isArray(value)) return value.map((_, i) => num(i));
  if (isObject(value)) return value.entries().map(([key]) => key);
  if (isSet(value)) return [...value.values()];
  return null;
}

/** The bindings `some x in domain` / `some k, v in domain` gives, or [] when the domain does not resolve. */
function someInBindings(literal, known) {
  const domain = termValues(literal.domain, known);
  if (!domain.ok) return [];
  const out = [];
  if (literal.value?.kind === 'Var') {
    const members = [];
    for (const value of domain.values) members.push(...(valueMembers(value) ?? []));
    out.push({ name: literal.value.name, values: members });
  }
  if (literal.key?.kind === 'Var') {
    const keys = [];
    for (const value of domain.values) keys.push(...(domainKeys(value) ?? []));
    out.push({ name: literal.key.name, values: keys });
  }
  return out;
}

/**
 * The variable bindings of `body`, in order: the first equality ahead of each expression, and only where the
 * other side resolves from the bindings ahead of it — a binding a later expression would have to provide first
 * does not narrow an earlier ref. `some x in domain` binds the same way, over the domain's members.
 */
export function orderedBindings(body) {
  const bindings = [];
  const known = new Map();
  for (let i = 0; i < body.length; i += 1) {
    const literal = body[i];
    if (literal.negated || (literal.with ?? []).length > 0) continue;
    if (literal.kind === 'SomeIn') {
      addSomeIn(literal, i, known, bindings);
      continue;
    }
    const found = equalityBinding(literal, known);
    if (found === null || known.has(found[0])) continue;
    known.set(found[0], found[1]);
    bindings.push({ index: i, name: found[0], values: found[1] });
  }
  return bindings;
}

/** The `some x in domain` / `some k, v in domain` bindings of one literal, first wins. */
function addSomeIn(literal, i, known, bindings) {
  for (const found of someInBindings(literal, known)) {
    if (known.has(found.name)) continue;
    known.set(found.name, found.values);
    bindings.push({ index: i, name: found.name, values: found.values });
  }
}

/** The single binding an `x := value` / `x == value` / `x = value` literal gives, if any. */
function equalityBinding(literal, known) {
  if (literal.kind !== 'Expr') return null;
  const term = literal.term;
  if (term.kind !== 'Call' || term.args?.length !== 2) return null;
  const name = callName(term);
  if (name !== 'assign' && name !== 'eq' && name !== 'equal') return null;
  const [left, right] = term.args;
  if (left.kind === 'Var') {
    const values = termValues(right, known);
    if (values.ok) return [left.name, values.values];
  }
  if (right.kind === 'Var') {
    const values = termValues(left, known);
    if (values.ok) return [right.name, values.values];
  }
  return null;
}

/** The bindings ahead of `at`, as the values `known` gives each variable. */
export function knownBefore(bindings, at) {
  const known = new Map();
  for (const binding of bindings) {
    if (binding.index < at) known.set(binding.name, binding.values);
  }
  return known;
}

/** How many times the variable `name` occurs among the terms of `ref`. */
export function refVarCount(ref, name) {
  let count = 0;
  for (const term of ref) {
    if (term.kind === 'Var' && term.name === name) count += 1;
  }
  return count;
}

/**
 * Whether the ref of `ref` selects the rule of `ruleRef`: a constant segment must match the rule's, a variable
 * that enumerates (unbound, once) matches anything, anything else makes the edge dynamic. With `positions` given,
 * the positions of the non-static terms are collected there instead of failing.
 */
export function selectsRule(ref, ruleRef, bound, positions) {
  let staticEdge = true;
  const count = Math.min(ref.length, ruleRef.length);
  for (let i = 1; i < count; i += 1) {
    const ruleTerm = ruleRef[i];
    if (ruleTerm.kind !== 'Scalar') continue;
    const term = ref[i];
    if (term.kind === 'Var' && !bound.has(term.name) && refVarCount(ref, term.name) === 1) continue;
    if (term.kind === 'Scalar') {
      if (!scalarEqual(term.value, ruleTerm.value)) return { static: false };
      continue;
    }
    if (positions === null) return { static: false };
    positions.push(i);
    staticEdge = false;
  }
  return { static: staticEdge };
}

/** Whether the ref of `ref` can select the rule of `ruleRef` at all: no constant-constant mismatch ahead. */
export function maySelect(ref, ruleRef) {
  const count = Math.min(ref.length, ruleRef.length);
  for (let i = 1; i < count; i += 1) {
    const term = ref[i];
    const ruleTerm = ruleRef[i];
    if (term.kind === 'Scalar' && ruleTerm.kind === 'Scalar' && !scalarEqual(term.value, ruleTerm.value)) return false;
  }
  return true;
}

/**
 * The refs `terms` expands to under `known`: each variable or ref segment replaced by the values it can take,
 * a segment that cannot resolve left dynamic. Never empty, and never wider than the expansion cap.
 */
export function expandRefVars(terms, known) {
  let expanded = [terms];
  for (let i = 1; i < terms.length; i += 1) {
    const term = terms[i];
    if (term.kind !== 'Var' && term.kind !== 'Ref') continue;
    const values = termValues(term, known);
    if (!values.ok || values.values.length === 0) continue;
    if (expanded.length * values.values.length > MAX_EXPANSION) continue;
    const next = [];
    for (const prefix of expanded) {
      for (const value of values.values) {
        const copy = [...prefix];
        copy[i] = { kind: 'Scalar', value, text: textOf(value) };
        next.push(copy);
      }
    }
    expanded = next;
  }
  return expanded;
}
