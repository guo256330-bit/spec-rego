// L033-recursion: the rule graph (OPA v1.23.0's NewGraph, walkRuleDependencies, checkSelfPath and the Graph's
// dynamic causes): one node per rule definition and else variant, an edge where a ref may select a rule, a static
// edge where it must, and one error per rule that can reach itself.

import { walk } from '../../core/ast-walk.js';
import { CODES } from '../../core/errors.js';
import { compareStrings } from '../../core/value.js';
import { orderedModules } from '../safety/vars.js';
import { dynamicCause, varOrigins } from './cause.js';
import { expandRefVars, knownBefore, maySelect, orderedBindings, selectsRule } from './narrow.js';
import { headLocalNames, ruleText } from './text.js';

/** The terms of a rule's full ref: `data`, the package as scalars, the name, then the head ref's segments. */
function ruleTermsOf(module, rule) {
  const pkg = module.package.path.map((seg) => ({ kind: 'Scalar', value: seg.value }));
  return [{ kind: 'Scalar', value: 'data' }, ...pkg, { kind: 'Scalar', value: rule.ref.head.name }, ...rule.ref.path];
}

/** The terms of a `data` ref: the `data` head, then the ref's segments. */
function refTermsOf(ref) {
  return [{ kind: 'Scalar', value: 'data' }, ...ref.path];
}

/** The line a rule starts on: its own, or where its text starts in the module for an else variant. */
function lineOf(module, rule, headRule) {
  if (Number.isInteger(rule.line)) return rule.line;
  const at = module.text?.indexOf(rule.text) ?? -1;
  if (at < 0) return headRule.line ?? 1;
  return module.text.slice(0, at).split('\n').length;
}

/** Whether `text` may start or end at `at` in `source`: not inside another identifier. */
function atBoundary(source, at, len) {
  const ident = (c) => c !== '' && /[A-Za-z0-9_$]/.test(c);
  return !ident(at > 0 ? source[at - 1] : '') && !ident(at + len < source.length ? source[at + len] : '');
}

/**
 * The body's literals in source order. The safety stage reorders bodies, and not as OPA's reorderBodyForSafety
 * does: it moves a ref ahead of a bare `in`, a negation or a call argument that mentions its variable, while
 * OPA keeps the binder ahead of the ref — and OPA's varsBefore/knownBefore read the order the binder stands
 * in. The rule's text still holds the literals in source order, so each is placed by the offset of its text;
 * a literal an earlier stage introduced (its text is nowhere in the source) keeps its relative order, last.
 */
function sourceOrder(body, rule, module) {
  const source = rule.text ?? module?.text ?? '';
  if (source.length === 0 || body.length < 2) return [...body];
  const used = new Set();
  const scored = body.map((literal, index) => {
    const text = literal.text ?? '';
    let offset = -1;
    if (text.length > 0) {
      let from = 0;
      while (from < source.length) {
        const found = source.indexOf(text, from);
        if (found < 0) break;
        if (!used.has(found) && atBoundary(source, found, text.length)) {
          offset = found;
          break;
        }
        from = found + 1;
      }
    }
    if (offset >= 0) used.add(offset);
    return { literal, offset, index };
  });
  scored.sort((a, b) => {
    if (a.offset >= 0 && b.offset >= 0) return a.offset - b.offset || a.index - b.index;
    if (a.offset >= 0) return -1;
    if (b.offset >= 0) return 1;
    return a.index - b.index;
  });
  return scored.map((s) => s.literal);
}

/** A graph node: a rule definition or an else variant, with the head rule it belongs to. */
function makeNode(entry, rule, headRule, locals) {
  return {
    rule,
    module: entry.mod,
    locals,
    file: entry.file,
    line: lineOf(entry.mod, rule, headRule),
    refTerms: ruleTermsOf(entry.mod, headRule),
    name: ruleText(entry.mod, headRule, locals),
    variants: [],
  };
}

/** One node per rule definition and else variant, in module and source order. */
function buildNodes(program) {
  const locals = headLocalNames(program.modules);
  const variants = [];
  const heads = [];
  for (const entry of orderedModules(program.modules)) {
    for (const rule of entry.mod.rules) {
      const head = makeNode(entry, rule, rule, locals);
      head.variants.push(head);
      heads.push(head);
      variants.push(head);
      let variant = rule.else;
      while (variant !== null && variant !== undefined) {
        const node = makeNode(entry, variant, rule, locals);
        head.variants.push(node);
        variants.push(node);
        variant = variant.else;
      }
    }
  }
  return { variants, heads };
}

/** The terms a rule's head is made of: its ref, key, value and arguments. */
function headRoots(rule) {
  return [rule.ref, rule.key, rule.value, ...(rule.args ?? [])].filter((term) => term !== null && term !== undefined);
}

/** The `with` targets of `body`: a target is never a dependency, so it is never walked into. */
function withTargets(body) {
  const targets = new Set();
  for (const literal of body) {
    for (const entry of literal.with ?? []) targets.add(entry.target);
  }
  return targets;
}

/** The `data` refs a variant depends on, each with the body expression it stands in — body first, then head. */
function variantRefs(variant) {
  const body = variant.orderedBody ?? variant.rule.body ?? [];
  const targets = withTargets(body);
  const found = [];
  const collect = (at) => (node) => {
    if (targets.has(node)) return false;
    if (node.kind === 'Ref' && node.head?.kind === 'Var' && node.head.name === 'data') {
      found.push({ ref: node, at });
    }
    return undefined;
  };
  body.forEach((literal, at) => walk([literal], collect(at)));
  walk(headRoots(variant.rule), collect(body.length));
  return found;
}

/** A comprehension or `every` body is its own scope: OPA renames its variables apart before checkRecursion,
 *  so a variable that only appears inside one is not a variable of the rule outside it. */
const SCOPED = new Set(['ArrayCompr', 'SetCompr', 'ObjectCompr', 'Every']);

/** The variables in scope ahead of `at`: the head's, and the body expressions ahead of it. */
function varsBefore(variant, at) {
  const names = new Set();
  const collect = (node) => {
    if (SCOPED.has(node.kind)) return false;
    if (node.kind === 'Var') names.add(node.name);
    return undefined;
  };
  walk(headRoots(variant.rule), collect);
  const body = variant.orderedBody ?? variant.rule.body ?? [];
  for (let i = 0; i < Math.min(at, body.length); i += 1) walk([body[i]], collect);
  return names;
}

/** The dependencies of one ref: an edge to every head it may select, static where it must select it. */
function refDeps(variant, ref, at, heads, addEdge, ctx) {
  const refTerms = refTermsOf(ref);
  const deps = [];
  if (refTerms.slice(1).every((term) => term.kind === 'Scalar')) {
    for (const head of heads) {
      if (!maySelect(refTerms, head.refTerms)) continue;
      for (const target of head.variants) addEdge(variant, target);
      deps.push({ srcTerms: refTerms, selTerms: refTerms, at, bound: null, head, static: true });
    }
    return deps;
  }
  if (ctx.bindings === null) ctx.bindings = orderedBindings(variant.orderedBody ?? variant.rule.body ?? []);
  if (!ctx.knownByAt.has(at)) ctx.knownByAt.set(at, knownBefore(ctx.bindings, at));
  if (!ctx.boundByAt.has(at)) ctx.boundByAt.set(at, varsBefore(variant, at));
  const known = ctx.knownByAt.get(at);
  const bound = ctx.boundByAt.get(at);
  const expanded = known.size === 0 ? [refTerms] : expandRefVars(refTerms, known);
  const selTerms = expanded.length === 1 ? expanded[0] : refTerms;
  for (const terms of expanded) {
    for (const head of heads) {
      if (!maySelect(terms, head.refTerms)) continue;
      const { static: isStatic } = selectsRule(selTerms, head.refTerms, bound, null);
      for (const target of head.variants) addEdge(variant, target);
      deps.push({ srcTerms: refTerms, selTerms, at, bound, head, static: isStatic });
    }
  }
  return deps;
}

/** The dependencies of a variant, in ref order, with the bindings cached per expression. */
function collectDeps(variant, heads, addEdge) {
  const ctx = { bindings: null, knownByAt: new Map(), boundByAt: new Map() };
  const deps = [];
  for (const { ref, at } of variantRefs(variant)) deps.push(...refDeps(variant, ref, at, heads, addEdge, ctx));
  return deps;
}

/** The adjacency of every variant, neighbours in program order so a cycle is reported the same way each run. */
function buildEdges(variants, heads) {
  const adj = new Map(variants.map((variant) => [variant, []]));
  const addEdge = (from, to) => {
    const list = adj.get(from);
    if (!list.includes(to)) list.push(to);
  };
  for (const variant of variants) variant.deps = collectDeps(variant, heads, addEdge);
  const order = new Map(variants.map((variant, index) => [variant, index]));
  for (const list of adj.values()) list.sort((a, b) => order.get(a) - order.get(b));
  return adj;
}

/** The dynamic causes of a variant: the first dynamic ref that may select each target, its heads grouped. */
function buildDynamics(variants) {
  for (const variant of variants) {
    const staticHeads = new Set();
    for (const dep of variant.deps) {
      if (dep.static) staticHeads.add(dep.head);
    }
    const dynamicRefs = [];
    for (const dep of variant.deps) {
      if (dep.static || staticHeads.has(dep.head)) continue;
      const last = dynamicRefs[dynamicRefs.length - 1];
      if (last === undefined || last.srcTerms !== dep.srcTerms) {
        dynamicRefs.push({
          srcTerms: dep.srcTerms,
          selTerms: dep.selTerms,
          at: dep.at,
          bound: dep.bound,
          heads: [dep.head],
        });
      } else {
        last.heads.push(dep.head);
      }
    }
    for (const ref of dynamicRefs) ref.origins = varOrigins(variant, ref.at, ref.selTerms, variant.orderedBody);
    const causes = new Map();
    for (let i = dynamicRefs.length - 1; i >= 0; i -= 1) {
      const ref = dynamicRefs[i];
      for (const head of ref.heads) {
        for (const target of head.variants) causes.set(target, ref);
      }
    }
    variant.causes = causes;
  }
}

/** A path from `start` to `target`, or null: the first neighbour that is the target, else the first that leads to it. */
function dfsPath(adj, causeOf, start, target, staticOnly) {
  const visited = new Set();
  const visit = (node) => {
    if (visited.has(node)) return null;
    visited.add(node);
    for (const next of adj.get(node)) {
      if (staticOnly && causeOf(node, next) !== null) continue;
      if (next === target) return [node, target];
      const rest = visit(next);
      if (rest !== null) return [node, ...rest];
    }
    return null;
  };
  return visit(start);
}

/** The recursion of one rule, or null: a static path when one exists, else the dynamic path and its cause. */
function checkSelfPath(variant, adj, causeOf) {
  const path = dfsPath(adj, causeOf, variant, variant, false);
  if (path === null) return null;
  const isStatic = path.every((node, index) => index === 0 || causeOf(path[index - 1], node) === null);
  if (isStatic) return { chain: path, kind: 'is recursive', cause: '' };
  const staticPath = dfsPath(adj, causeOf, variant, variant, true);
  if (staticPath !== null) return { chain: staticPath, kind: 'is recursive', cause: '' };
  return { chain: path, kind: 'may be recursive', cause: dynamicCause(causeOf, path) };
}

/** Every recursion error of `program`, in location order: one per rule that can reach itself. */
export function buildGraphErrors(program) {
  const { variants, heads } = buildNodes(program);
  for (const variant of variants) {
    variant.orderedBody = sourceOrder(variant.rule.body ?? [], variant.rule, variant.module);
  }
  const adj = buildEdges(variants, heads);
  buildDynamics(variants);
  const causeOf = (from, to) => from.causes.get(to) ?? null;
  const errors = [];
  for (const variant of variants) {
    const found = checkSelfPath(variant, adj, causeOf);
    if (found === null) continue;
    const chain = found.chain.map((node) => node.name).join(' -> ');
    errors.push({ code: CODES.recursion, message: `rule ${variant.name} ${found.kind}: ${chain}${found.cause}`, file: variant.file, line: variant.line });
  }
  errors.sort((a, b) => compareStrings(a.file, b.file) || a.line - b.line || compareStrings(a.message, b.message));
  return errors;
}
