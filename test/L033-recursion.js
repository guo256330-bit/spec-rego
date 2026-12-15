// L033-recursion: rules and functions that depend on themselves (DESIGN.md "Compile stages", OPA v1.23.0's
// checkRecursion): one error per rule that can reach itself, in location order, `is recursive` for a static
// path and `may be recursive` with the cause for a dynamic one.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const errorsOf = (modules, query, extra = {}) => {
  try {
    run(modules, query, extra);
    return null;
  } catch (err) {
    return err.errors.map(({ code, message }) => ({ code, message }));
  }
};
const recursion = (message) => ({ code: 'rego_recursion_error', message });
const result = '[{"expressions":[{"text":"data.test.p","value":true}]}]';

test('a rule that depends on itself, directly and through other rules', () => {
  assert.deepEqual(errorsOf(['package test\np if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if q\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if q\nq if r\nr if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.r -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.r -> data.test.p -> data.test.q'),
    recursion('rule data.test.r is recursive: data.test.r -> data.test.p -> data.test.q -> data.test.r'),
  ]);
  assert.deepEqual(
    errorsOf(['package test\np if q\nq if r\nr if s\ns if t\nt if p'], 'data.test.p'),
    [
      recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.r -> data.test.s -> data.test.t -> data.test.p'),
      recursion('rule data.test.q is recursive: data.test.q -> data.test.r -> data.test.s -> data.test.t -> data.test.p -> data.test.q'),
      recursion('rule data.test.r is recursive: data.test.r -> data.test.s -> data.test.t -> data.test.p -> data.test.q -> data.test.r'),
      recursion('rule data.test.s is recursive: data.test.s -> data.test.t -> data.test.p -> data.test.q -> data.test.r -> data.test.s'),
      recursion('rule data.test.t is recursive: data.test.t -> data.test.p -> data.test.q -> data.test.r -> data.test.s -> data.test.t'),
    ],
  );
});

test('each definition is its own node: a recursive one errors, a plain one does not', () => {
  assert.deepEqual(errorsOf(['package test\np if p\np := 1'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  // Two definitions of one recursive rule: OPA's chain for the second is non-deterministic (`p -> p` or
  // `p -> p -> p` across runs); the implementation reports program order, so the second takes the longer path.
  assert.deepEqual(errorsOf(['package test\np if p\np if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p -> data.test.p'),
  ]);
  // A rule downstream of a cycle, and a rule the cycle points at, are not themselves recursive.
  assert.deepEqual(errorsOf(['package test\np if q\np if r\nq if p\nr := 1\ns if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
});

test('functions that call themselves, and a rule through a function', () => {
  assert.deepEqual(errorsOf(['package test\nf(x) := f(x)'], 'data.test.f(1)'), [
    recursion('rule data.test.f is recursive: data.test.f -> data.test.f'),
  ]);
  assert.deepEqual(errorsOf(['package test\nf(x) := g(x)\ng(x) := f(x)'], 'data.test.f(1)'), [
    recursion('rule data.test.f is recursive: data.test.f -> data.test.g -> data.test.f'),
    recursion('rule data.test.g is recursive: data.test.g -> data.test.f -> data.test.g'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if f(1)\nf(x) := p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.f -> data.test.p'),
    recursion('rule data.test.f is recursive: data.test.f -> data.test.p -> data.test.f'),
  ]);
});

test('an else variant that depends on its own rule, and a default that does not', () => {
  assert.deepEqual(errorsOf(['package test\np := 1 if false else := 2 if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.deepEqual(errorsOf(['package test\ndefault p := 0\np := 1 if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
});

test('no cycle: a chain, a diamond, and a rule the cycle does not reach', () => {
  assert.equal(run(['package test\np if q\nq if r\nr := 1'], 'data.test.p'), result);
  assert.equal(run(['package test\np if q\np if r\nq if s\nr if s\ns := 1'], 'data.test.p'), result);
  assert.equal(run(['package test\np if q\nq := 1\nr if p'], 'data.test.r'), '[{"expressions":[{"text":"data.test.r","value":true}]}]');
});

test('a ref to the whole package depends on every rule under it, across packages too', () => {
  assert.deepEqual(errorsOf(['package test\np if data.test\nq := 1'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.deepEqual(errorsOf(['package a\np if data.b.q', 'package b\nq if data.a.p'], 'data.a.p'), [
    recursion('rule data.a.p is recursive: data.a.p -> data.b.q -> data.a.p'),
    recursion('rule data.b.q is recursive: data.b.q -> data.a.p -> data.b.q'),
  ]);
});

test('a variable that enumerates the package is a static edge', () => {
  assert.deepEqual(errorsOf(['package test\np if data.test[x]\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
});

test('a variable bound to a constant narrows the ref, so the edge is static', () => {
  assert.deepEqual(errorsOf(['package test\np if { x := "q"; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
});

test('a variable from input may hold the name, so the edge is dynamic, with its cause', () => {
  assert.deepEqual(errorsOf(['package test\np if { x := input.k; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[x] refers to data.test.p if x is "p" (x comes from input.k))'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] in data.test.p refers to data.test.q if x is "q" (x comes from input.k))'),
  ]);
});

test('a head variable is a key of its own rule, named in the cause', () => {
  assert.deepEqual(errorsOf(['package test\np[x] if data.test[x]\nq := 1'], 'data.test.p'), [
    recursion('rule data.test.p[x] may be recursive: data.test.p[x] -> data.test.p[x] (data.test[x] refers to data.test.p[x] if x is "p" (x is a key of data.test.p[x]))'),
  ]);
});

test('when a static path exists it is reported, not the shorter dynamic one', () => {
  assert.deepEqual(
    errorsOf(['package test\np if { x := input.k; q; y := data.test[x] }\nq if p'], 'data.test.p'),
    [
      recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
      recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
    ],
  );
});

test('refs in comprehensions and negations count, and refs in `with` values count but targets do not', () => {
  assert.deepEqual(errorsOf(['package test\np if { x := [y | y := data.test.p] }'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { not data.test.p }'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { y := 1 with input as data.test.p }'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.equal(
    run(['package test\nq if { y := 1 with data.test.p as 1 }\np := 2'], 'data.test.q'),
    '[{"expressions":[{"text":"data.test.q","value":true}]}]',
  );
});

test('a body is read in source order: a binder ahead of the ref counts, however safety reorders it', () => {
  // This tree's safety stage moves a ref ahead of a bare `in`, a negation or a call argument that mentions
  // its variable; OPA's keeps the binder ahead, so the variable is bound there and the edge is dynamic.
  assert.deepEqual(errorsOf(['package test\np if { x in ["q"]; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[x] refers to data.test.p if x is "p")'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] in data.test.p refers to data.test.q if x is "q")'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { not x == "q"; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[x] refers to data.test.p if x is "p")'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] in data.test.p refers to data.test.q if x is "q")'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { f(x); y := data.test[x] }\nq if p\nf("q") := 1'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[x] refers to data.test.p if x is "p")'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] in data.test.p refers to data.test.q if x is "q")'),
  ]);
  // A binder after the ref does not count: the variable enumerates there.
  assert.deepEqual(errorsOf(['package test\np if { y := data.test[x]; x in ["q"] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
});

test('`some x in domain` narrows the ref to the domain, as OPA rewrites it to equalities', () => {
  assert.deepEqual(errorsOf(['package test\np if { some x in ["q"]; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
  assert.deepEqual(
    errorsOf(['package test\np if { some x in ["p", "r"]; y := data.test[x] }\nq if p\nr := 1'], 'data.test.p'),
    [
      recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[x] refers to data.test.p if x is "p" (x is one of ["p", "r"]))'),
    ],
  );
  assert.deepEqual(errorsOf(['package test\np if { some k, v in {"a": "q"}; y := data.test[v] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { some x in {"q", "r"}; y := data.test[x] }\nq if p\nr := 1'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.q -> data.test.p (data.test[x] refers to data.test.q if x is "q" (x is one of {"q", "r"}))'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] in data.test.p refers to data.test.q if x is "q" (x is one of {"q", "r"}))'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { xs := ["q"]; some x in xs; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.q -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { some x in input.arr; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[x] refers to data.test.p if x is "p" (x comes from input.arr))'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] in data.test.p refers to data.test.q if x is "q" (x comes from input.arr))'),
  ]);
  // Values that select no rule select nothing: no edge, no error.
  assert.equal(run(['package test\np if { some x in ["a","b","c","d","e","f"]; y := data.test[x] }\nq if p'], 'data.test.p'), '[]');
  assert.equal(run(['package test\np if { x := 1; y := data.test[x] }\nq if p'], 'data.test.p'), '[]');
});

test('a variable scoped to a comprehension or an `every` is not in scope outside it', () => {
  assert.deepEqual(errorsOf(['package test\np if { xs := [1 | x := "q"]; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { every x in ["q"] { x == "q" }; y := data.test[x] }\nq if p'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
    recursion('rule data.test.q is recursive: data.test.q -> data.test.p -> data.test.q'),
  ]);
});

test('what precedes recursion: unsafe vars, undefined functions and conflicts win; kinds do not', () => {
  assert.deepEqual(errorsOf(['package test\np if { y := z; x := p }'], 'data.test.p'), [
    { code: 'rego_unsafe_var_error', message: 'var z is unsafe' },
  ]);
  assert.deepEqual(errorsOf(['package test\np if { y := nosuchfunc(1); x := p }'], 'data.test.p'), [
    { code: 'rego_type_error', message: 'undefined function nosuchfunc' },
  ]);
  assert.deepEqual(errorsOf(['package test\ndefault p := 1\ndefault p := 2\np if p'], 'data.test.p'), [
    { code: 'rego_type_error', message: 'multiple default rules data.test.p found at module-0.rego:2, module-0.rego:3' },
  ]);
  assert.deepEqual(errorsOf(['package test\np := 1\np[x] := 2\np if p'], 'data.test.p'), [
    { code: 'rego_type_error', message: 'conflicting rules data.test.p found' },
  ]);
  assert.deepEqual(errorsOf(['package test\np := 1\np.q := 2\np if p'], 'data.test.p'), [
    { code: 'rego_type_error', message: 'rule data.test.p conflicts with:\n  rule data.test.p.q at module-0.rego:3' },
  ]);
  assert.deepEqual(errorsOf(['package test\np if { y := count(1); x := p }'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
});

test('`==` binds nothing, a template is a call, and a ground collection segment selects nothing', () => {
  assert.deepEqual(errorsOf(['package test\np if q\nq if { x == "p"; y := data.test[x] }'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.q -> data.test.p (data.test[x] in data.test.q refers to data.test.p if x is "p")'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] refers to data.test.p if x is "p")'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if q\nq if { x := $"p"; y := data.test[x] }'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.q -> data.test.p (data.test[x] in data.test.q refers to data.test.p if x is "p" (x is computed by internal.template_string))'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[x] refers to data.test.p if x is "p" (x is computed by internal.template_string))'),
  ]);
  assert.equal(run(['package test\np if { y := data.test[["p"]] }'], 'data.test.p'), '[]');
  assert.equal(run(['package test\np if { y := data.test[{"a": 1}] }'], 'data.test.p'), '[]');
});

test('a hoisted segment is named by its local, counted as OPA counts its rewrites', () => {
  assert.deepEqual(errorsOf(['package test\np if data.test[upper(input.k)]'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[__local0__] refers to data.test.p if __local0__ is "p" (__local0__ is computed by upper))'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { y := data.test[f(1)] }\nf(a) := "p"'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[__local2__] refers to data.test.p if __local2__ is "p")'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { a := 1; y := data.test[upper(input.k)] }'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[__local2__] refers to data.test.p if __local2__ is "p" (__local2__ is computed by upper))'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { y := data.test[input.k + 1] }'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.p (data.test[__local1__] could refer to data.test.p)'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if q\nq if { y := data.test[r] }\nr := "p"'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.q -> data.test.p (data.test[data.test.r] in data.test.q refers to data.test.p if data.test.r is "p" (rule values aren\'t known at compile time))'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[data.test.r] refers to data.test.p if data.test.r is "p" (rule values aren\'t known at compile time))'),
  ]);
});

test('the `some k, v in domain` key var stays dynamic, and recursion precedes an unused declaration', () => {
  assert.deepEqual(errorsOf(['package test\np if q\nq if { some k, v in {"p": 1, "r": 2}; y := data.test[k] }\nr := 1'], 'data.test.p'), [
    recursion('rule data.test.p may be recursive: data.test.p -> data.test.q -> data.test.p (data.test[k] in data.test.q refers to data.test.p if k is "p")'),
    recursion('rule data.test.q may be recursive: data.test.q -> data.test.p -> data.test.q (data.test[k] refers to data.test.p if k is "p")'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { some x; y := p }'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
  assert.deepEqual(errorsOf(['package test\np if { input := "p"; y := data.test[input] }'], 'data.test.p'), [
    recursion('rule data.test.p is recursive: data.test.p -> data.test.p'),
  ]);
});
