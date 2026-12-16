// L019-virtual-docs: the walk of a ref into `data` over the rule tree (DESIGN.md "Documents").
// A node holding no rules is its extent: an object of every child's document, a child whose
// document is undefined left out, merged over the base document at that path. A variable
// segment ranges over the keys of that document, at the root and over nested packages alike,
// so `data[x]`, `data.pkg[x]` and `data.pkg.sub[x]` bind x to each child that has a document.

import { writtenKey } from '../../compiler/modules.js';
import { CODES, regoError } from '../../core/errors.js';
import { evaluate, intercept } from '../../core/eval.js';
import { askRule, entriesOf } from '../../core/rule-values.js';
import { settledValue } from '../../core/settle-ahead.js';
import { equal, isObject, keyOf, objectOf } from '../../core/value.js';
import { baseStep, valueStep, walkWithStep } from '../eval/lookup.js';
import { ruleSetValue } from '../eval/rules.js';

// The value of a rule set: what the cache holds (a landed complete/set evaluator, an else
// chain settled ahead), else the kind's own evaluator for an object/ref set, cached here.
function ruleValue(rs, ctx) {
  return settledValue(rs, ctx, () => {
    if (rs.kind === 'object' || rs.kind === 'ref') {
      const value = askRule(rs.kind, 'value', rs, ctx);
      ctx.cache.set(rs, value);
      return value;
    }
    return ruleSetValue(rs, ctx);
  });
}

// `virtual` merged over `base`: objects merge key by key, the virtual side winning a pair
// that is not two objects; an empty virtual object leaves the base document standing.
function mergeOver(base, virtual) {
  if (virtual === undefined) return base;
  if (base === undefined) return virtual;
  if (isObject(base) && isObject(virtual)) {
    if (virtual.size === 0) return base;
    const pairs = [...base.entries()];
    for (const [key, value] of virtual.entries()) pairs.push([key, mergeOver(base.get(key), value)]);
    return objectOf(pairs);
  }
  return virtual;
}

// The documents of a node's children as one object, undefined children left out. A function
// child contributes nothing: a function is not a document.
function childrenDocument(node, ctx) {
  const pairs = [];
  for (const child of node.children.values()) {
    if (child.rules?.kind === 'function') continue;
    const doc = documentOf(child, undefined, ctx);
    if (doc !== undefined) pairs.push([child.key, doc]);
  }
  return objectOf(pairs);
}

// An object rule set's value with its child documents under it: a key both hold with
// different values is OPA's conflict, as the partial-object leaf raises it on a ground read.
function withChildren(value, node, ctx) {
  if (node.children.size === 0 || !isObject(value)) return value;
  const pairs = [...value.entries()];
  for (const child of node.children.values()) {
    if (child.rules?.kind === 'function') continue;
    const doc = documentOf(child, undefined, ctx);
    if (doc === undefined) continue;
    const held = value.get(child.key);
    if (held !== undefined && !equal(held, doc)) {
      throw regoError(CODES.evalConflict, 'object keys must be unique');
    }
    if (held === undefined) pairs.push([child.key, doc]);
  }
  return objectOf(pairs);
}

/** The document of a rule-tree node merged over the base document `base` at its path. */
export function documentOf(node, base, ctx) {
  if (node === undefined) return base;
  if (node.rules === null) return mergeOver(base, childrenDocument(node, ctx));
  if (node.rules.kind === 'function') return undefined;
  const value = ruleValue(node.rules, ctx);
  if (value === undefined) {
    return node.children.size === 0 ? base : mergeOver(base, childrenDocument(node, ctx));
  }
  return mergeOver(base, withChildren(value, node, ctx));
}

// A variable ranges over the base document's keys first, then the virtual keys the base
// document does not hold, each in sorted order: OPA reads the store before the rule tree.
function orderedEntries(doc, base) {
  const entries = entriesOf(doc);
  if (!isObject(base) || !isObject(doc)) return entries;
  const baseKeys = new Set(base.entries().map(([key]) => keyOf(key)));
  return [
    ...entries.filter(([key]) => baseKeys.has(keyOf(key))),
    ...entries.filter(([key]) => !baseKeys.has(keyOf(key))),
  ];
}

function* walkObjectKey(node, base, path, idx, env) {
  for (const [key, e] of evaluate(path[idx], env)) {
    const hit = askRule('object', 'lookup', node.rules, key, e.ctx);
    const child = node.children.get(writtenKey(key));
    if (hit !== undefined) {
      const childDoc = child === undefined || child.rules?.kind === 'function'
        ? undefined
        : documentOf(child, undefined, e.ctx);
      if (childDoc !== undefined && !equal(hit, childDoc)) {
        throw regoError(CODES.evalConflict, 'object keys must be unique');
      }
      yield* walkWithStep(hit, path, idx + 1, e, valueStep);
    } else {
      const baseChild = base !== undefined ? baseStep(base, key) : undefined;
      yield* walk(path, idx + 1, child, baseChild, e);
    }
  }
}

function* walk(path, idx, node, base, env) {
  if (idx === path.length) {
    const doc = documentOf(node, base, env.ctx);
    if (doc !== undefined) yield [doc, env];
    return;
  }
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    const doc = documentOf(node, base, env.ctx);
    for (const [key, value] of orderedEntries(doc, base)) {
      yield* walkWithStep(value, path, idx + 1, env.bind(seg.name, key), valueStep);
    }
    return;
  }
  if (node?.rules != null && node.rules.kind !== 'object') {
    if (node.rules.kind === 'function') return;
    const doc = documentOf(node, base, env.ctx);
    yield* walkWithStep(doc, path, idx, env, valueStep);
    return;
  }
  if (node?.rules?.kind === 'object') {
    yield* walkObjectKey(node, base, path, idx, env);
    return;
  }
  for (const [key, e] of evaluate(seg, env)) {
    const child = node?.children.get(writtenKey(key));
    const baseChild = base !== undefined ? baseStep(base, key) : undefined;
    yield* walk(path, idx + 1, child, baseChild, e);
  }
}

/** Takes over refs into `data` whose head is the root document, not a local of that name. */
export function installVirtualDocs() {
  intercept('node', 'Ref', (ref, env, next) => {
    if (ref.head.kind !== 'Var' || ref.head.name !== 'data' || env.isBound('data')) return next();
    return walk(ref.path, 0, env.ctx.program.tree, env.ctx.data, env);
  });
}
