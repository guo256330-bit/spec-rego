// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Leaves"). Expected outcomes
// are OPA v1.23.0's: the literal holds exactly when its expression has no solution, and in a
// module that imports the keyword it is a negated body -- `not { … }`, `not (…)` and a plain
// `not expr` alike -- which the type checker does not judge beyond its refs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const INPUT = '{"a":1,"b":[1,2]}';
const run = (body, imports = 'import future.keywords.not') => {
  const modules = [`package test\n${imports}\np if {\n${body}\n}\nq := true\nf(x) := x`];
  return JSON.parse(rego({ modules, query: 'data.test.p = x', input: INPUT }))
    .map((row) => row.bindings.x);
};
const query = (text) => JSON.parse(rego({ query: text, input: INPUT })).length;
const fails = (body, code, message, imports) => {
  assert.throws(() => run(body, imports), (err) => {
    assert.equal(err.code, code);
    if (message !== undefined) assert.equal(err.message, message);
    return true;
  });
};

test('a negated expression holds when it has no solution, undefined included', () => {
  assert.deepEqual(run('not false', ''), [true]);
  assert.deepEqual(run('not true', ''), []);
  assert.deepEqual(run('not input.missing', ''), [true]);
  assert.deepEqual(run('not input.a', ''), []);
  assert.deepEqual(run('not input.missing == 1', ''), [true]);
  assert.equal(query('not input.missing == 1'), 0);
  assert.equal(query('not input.missing = 1'), 1);
  assert.equal(query('not 3 in input.b'), 1);
  assert.equal(query('not 1 in input.b'), 0);
});

test('not { … } and not (…) are a negated body where the keyword is imported', () => {
  assert.deepEqual(run('not { input.missing }'), [true]);
  assert.deepEqual(run('not { input.a; input.missing }'), [true]);
  assert.deepEqual(run('not { x := 1; x == 2 }'), [true]);
  assert.deepEqual(run('not { x := 1; x == 1 }'), []);
  assert.deepEqual(run('not { some x in input.b; x == 3 }'), [true]);
  assert.deepEqual(run('not { every x in input.b { x > 1 } }'), [true]);
  assert.deepEqual(run('not (input.a == 2)'), [true]);
  assert.deepEqual(run('not { not input.a }'), [true]);
  assert.deepEqual(run('not { input.a }', 'import future.keywords'), []);
  assert.deepEqual(run('not { input.missing }', 'import rego.v2'), [true]);
  fails('not {1,2}', 'rego_parse_error');
  fails('not {1,2} == {1}', 'rego_parse_error');
  assert.deepEqual(run('not {1,2} == {1}', ''), [true]);
  assert.deepEqual(run('not ({1,2} == {1})'), [true]);
  assert.deepEqual(run('not (input.a) == 1', ''), []);
  assert.deepEqual(run('not (f(1)) == 1'), []);
});

test('a keyword module does not type-check a negated body beyond its refs', () => {
  assert.deepEqual(run('not q == 1'), [true]);
  assert.deepEqual(run('not { q == 1 }'), [true]);
  assert.deepEqual(run('not count(1) == 1'), [true]);
  assert.deepEqual(run('not 1 + "s" == 2'), [true]);
  assert.deepEqual(run('not [1,2] == [1]'), [true]);
  fails('not q == 1', 'rego_type_error', 'match error', '');
  fails('not { nosuchfn(1) == 1 }', 'rego_type_error', 'undefined function nosuchfn');
  fails('not q.a == 1', 'rego_type_error', 'undefined ref: data.test.q.a');
  fails('not f(1, 2) == 1', 'rego_type_error',
    'function data.test.f has arity 1, got 2 arguments');
});

test('an explicit body is a scope of its own', () => {
  assert.deepEqual(run('x := 5; not { x := 1; x == 1 }'), []);
  assert.deepEqual(run('x := 5; not { x := 1; x == 5 }'), [true]);
  assert.deepEqual(run('x := 5; not { x := x + 1; x == 6 }'), []);
  assert.deepEqual(run('a = 2; not { a := 1; a == 3 }; a == 2'), [true]);
  assert.deepEqual(run('x := 5; not { some x in input.b; x == 3 }'), [true]);
  assert.deepEqual(run('not { x := 1 }; x := 2; x == 2'), []);
  fails('not { x := 1; x := 2 }', 'rego_compile_error', 'var x assigned above');
  fails('not { x == 1 }', 'rego_unsafe_var_error', 'var x is unsafe');
  fails('not x := 1', 'rego_compile_error', 'cannot assign vars inside negated expression');
});

test('with modifiers apply inside the negation', () => {
  assert.deepEqual(run('not input.a with input as {}'), [true]);
  assert.deepEqual(run('not { input.a } with input as {}'), [true]);
  assert.deepEqual(run('not q with data.test.q as false'), [true]);
  assert.deepEqual(run('not { f(1) == 1 } with data.test.f as 2'), [true]);
  assert.equal(query('not input.a == 1 with input as {"a":2}'), 1);
  assert.equal(query('not input.a == 1 with input as {"a":1}'), 0);
});

test('and/or after a plain negation under future.keywords', () => {
  assert.deepEqual(run('not input.missing and input.a', 'import future.keywords'), [true]);
  assert.deepEqual(run('not { input.a } and input.b', 'import future.keywords'), []);
  fails('not input.missing and input.a', 'rego_parse_error', undefined,
    'import future.keywords.not');
});
