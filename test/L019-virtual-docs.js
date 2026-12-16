// L019-virtual-docs: a package as an object, variables in refs over the rule tree, dynamic
// dispatch (DESIGN.md "Leaves"). Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const bound = (modules, query, extra) => JSON.parse(run(modules, query, extra))
  .map((row) => row.bindings);

const nested = ['package test.sub\n\np := 1\n', 'package test\n\nq := 2\n'];
const partial = ['package test\n\np contains 1\no["a"] := 1\nc := 9\n'];

test('a variable ranges over a nested package and the root', () => {
  assert.deepEqual(bound(nested, 'data.test[k] = v'), [
    { k: 'q', v: 2 },
    { k: 'sub', v: { p: 1 } },
  ]);
  assert.deepEqual(bound(nested, 'data[k] = v'), [{ k: 'test', v: { q: 2, sub: { p: 1 } } }]);
  assert.deepEqual(bound(nested, 'data.test[k][j] = v'), [
    { j: 'p', k: 'sub', v: 1 },
  ]);
});

test('a variable ranges over partial set and object children', () => {
  assert.deepEqual(bound(partial, 'data.test[k] = v'), [
    { k: 'c', v: 9 },
    { k: 'o', v: { a: 1 } },
    { k: 'p', v: [1] },
  ]);
  assert.deepEqual(bound(partial, '{k: v | v := data.test[k]} = x'), [
    { x: { c: 9, o: { a: 1 }, p: [1] } },
  ]);
});

test('base keys range before virtual keys', () => {
  const modules = ['package test\n\naaa := 1\nmmm := 2\n'];
  const data = '{"test":{"zzz":9,"bbb":8}}';
  assert.deepEqual(bound(modules, '[k | data.test[k]] = x', { data }), [
    { x: ['bbb', 'zzz', 'aaa', 'mmm'] },
  ]);
});

test('an undefined child is left out of the extent, and unify is no match error', () => {
  const modules = ['package test\n\np := 1 if { false }\nq := 2\n'];
  assert.deepEqual(bound(modules, 'data.test = x'), [{ x: { q: 2 } }]);
  assert.equal(run(modules, 'data.test = {"q": 2}').includes('"value":true'), true);
  assert.throws(
    () => run(['package test\n\np := 1\nq := 2\n'], 'data.test = {"p": "s", "q": 2}'),
    /match error/,
  );
});

test('count of an extent holding a function is a type error', () => {
  const modules = ['package test\n\nf(x) := x + 1\np := 1\n'];
  assert.throws(() => run(modules, 'count(data.test) = x'), /count: invalid argument\(s\)/);
  assert.deepEqual(bound(modules, 'data.test[k] = v'), [{ k: 'p', v: 1 }]);
});

test('dynamic dispatch into a nested package', () => {
  assert.deepEqual(bound(nested, 'data.test[input.k].p = v', { input: '{"k":"sub"}' }), [
    { v: 1 },
  ]);
});
