// L033-recursion: the text of refs and rules in recursion errors (DESIGN.md "Errors"): OPA's ast.Ref String()
// and astNodeToString — a rule by its full ref, a variable segment by its name, a replaced head segment by its
// head local, a hoisted segment by its `__local<n>__` — so a message names the rule exactly as OPA's does.

import { refPathText, textOf } from '../../core/text.js';
import { groundValue } from './narrow.js';

/** The text of one ref segment after `data`: a scalar dotted or bracketed, anything else `[text]`. */
export function segmentText(term, local, hoisted) {
  if (term.kind === 'Scalar') return refPathText([term.value]).slice('data'.length);
  if (local !== undefined) return `[${local}]`;
  return `[${termText(term, hoisted)}]`;
}

/** The text of the ref of `terms` (term nodes, the first the `data` head): `data.test.p[x]`. */
export function refText(terms, hoisted) {
  let out = refHeadText(terms[0], hoisted);
  for (let i = 1; i < terms.length; i += 1) out += segmentText(terms[i], undefined, hoisted);
  return out;
}

/** The text of a ref's head term: a variable by name, the `data` root bare, anything else by its term text. */
export function refHeadText(term, hoisted) {
  if (term === undefined) return 'data';
  if (term.kind === 'Var') return term.name;
  if (term.kind === 'Scalar' && term.value === 'data') return 'data';
  return termText(term, hoisted);
}

/** The text of a term in a message: a variable by name, a scalar by its value text, a hoisted term by its
 *  local, a ref by its full text, a ground collection by its value, anything else by its source text. */
export function termText(term, hoisted) {
  if (term.kind === 'Var') return term.name;
  if (term.kind === 'Scalar') return textOf(term.value);
  const local = hoisted?.get(term);
  if (local !== undefined) return local;
  if (term.kind === 'Ref') {
    let out = refHeadText(term.head, hoisted);
    for (const seg of term.path) out += segmentText(seg, undefined, hoisted);
    return out;
  }
  const ground = groundValue(term);
  if (ground.ok) return textOf(ground.value);
  return term.text ?? '';
}

/** The text of `rule`'s ref under data, in `module`: `data.t.p[k]`, a replaced segment by its head local. */
export function ruleText(module, rule, locals) {
  const pkg = module.package.path.map((seg) => seg.value);
  let out = refPathText([...pkg, rule.ref.head.name]);
  for (const seg of rule.ref.path) out += segmentText(seg, locals.get(seg));
  return out;
}
