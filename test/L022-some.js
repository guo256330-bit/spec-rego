// L022-some: `some x, y` declared locals and their scope (DESIGN.md "Leaves").
// Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => rego({ query, ...extra });
const errorOf = (query, extra = {}) => {
  try {
    run(query, extra);
  } catch (err) {
    return `${err.code}: ${err.message}`;
  }
  return 'no error';
};

test('a declaration binds nothing and leaves no query expression', () => {
  assert.equal(run('some x; x = 1'),
    '[{"bindings":{"x":1},"expressions":[{"text":"x = 1","value":true}]}]');
  assert.equal(run('some x, y; x = 1; y = 2'),
    '[{"bindings":{"x":1,"y":2},"expressions":[{"text":"x = 1","value":true},{"text":"y = 2","value":true}]}]');
  assert.equal(run('some x; x = input.x', { input: '{"x":5}' }),
    '[{"bindings":{"x":5},"expressions":[{"text":"x = input.x","value":true}]}]');
});

test('the declared name is a local of its body', () => {
  const modules = ['package test\np := 1\nq := x if { some p; p = 2; x = p }'];
  assert.equal(run('data.test.q', { modules }), '[{"expressions":[{"text":"data.test.q","value":2}]}]');
  assert.equal(run('x := 9; [y | some x; x = 1; y = x]; x'),
    '[{"bindings":{"x":9},"expressions":[{"text":"x := 9","value":true},'
    + '{"text":"[y | some x; x = 1; y = x]","value":[1]},{"text":"x","value":9}]}]');
  assert.equal(run('some x; x = 1; not x = 2'),
    '[{"bindings":{"x":1},"expressions":[{"text":"x = 1","value":true},{"text":"not x = 2","value":true}]}]');
});

test('a declared root document is a local', () => {
  assert.equal(run('some data; data = 1'),
    '[{"bindings":{"data":1},"expressions":[{"text":"data = 1","value":true}]}]');
  assert.equal(run('some input; input = {"a": 1}; input.a'),
    '[{"bindings":{"input":{"a":1}},"expressions":[{"text":"input = {\\"a\\": 1}","value":true},'
    + '{"text":"input.a","value":1}]}]');
  const modules = ['package test\np := data if { some data; data = 1 }'];
  assert.equal(run('data.test', { modules }), '[{"expressions":[{"text":"data.test","value":{"p":1}}]}]');
  assert.equal(errorOf('some data; data.a = 1'), 'rego_unsafe_var_error: var data is unsafe');
});

test('declaration errors are the locals stage\'s', () => {
  assert.equal(errorOf('some x; some x; x = 1'), 'rego_compile_error: var x declared above');
  assert.equal(errorOf('some x; x := 1'), 'rego_compile_error: var x declared above');
  assert.equal(errorOf('some x; true'), 'rego_compile_error: declared var x unused');
  assert.equal(errorOf('some _, _; true'), 'rego_compile_error: declared var _ unused');
});

test('no modifier, and no parenthesised declaration', () => {
  assert.match(errorOf('some x with input as {}; x = 1'), /^rego_parse_error:/);
  assert.match(errorOf('some (x); x = 1'), /^rego_parse_error:/);
  assert.match(errorOf('some [a]; true'), /^rego_parse_error:/);
  assert.match(errorOf('some f(x); true'), /^rego_parse_error:/);
});

test('`some … in` hands its patterns over', () => {
  assert.equal(run('some [a, b] in [[1, 2]]; a'),
    '[{"bindings":{"a":1,"b":2},"expressions":[{"text":"some [a, b] in [[1, 2]]","value":true},'
    + '{"text":"a","value":1}]}]');
  assert.equal(run('some "k", v in {"k": 1}; v'),
    '[{"bindings":{"v":1},"expressions":[{"text":"some \\"k\\", v in {\\"k\\": 1}","value":true},'
    + '{"text":"v","value":1}]}]');
  assert.equal(run('some data in [1]'), '[]');
});
