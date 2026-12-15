// L033-recursion: the text of refs and rules in recursion errors (DESIGN.md "Errors"): OPA's ast.Ref String()
// and astNodeToString — a rule by its full ref, a variable segment by its name, a replaced head segment by its
// head local — so a message names the rule exactly as OPA's does.

import { headLocals } from '../../core/head-locals.js';
import { refPathText, textOf } from '../../core/text.js';

/** The text of one ref segment after `data`: a scalar dotted or bracketed, a variable `[name]`, anything else `[text]`. */
export function segmentText(term, local) {
  if (term.kind === 'Scalar') return refPathText([term.value]).slice('data'.length);
  if (term.kind === 'Var') return `[${term.name}]`;
  if (local !== undefined) return `[${local}]`;
  return `[${term.text ?? ''}]`;
}

/** The text of the ref of `terms` (term nodes, the first the `data` head): `data.test.p[x]`. */
export function refText(terms) {
  let out = refHeadText(terms[0]);
  for (let i = 1; i < terms.length; i += 1) out += segmentText(terms[i]);
  return out;
}

/** The text of a ref's head term: a variable by name, the `data` root bare, anything else by its value text. */
export function refHeadText(term) {
  if (term === undefined) return 'data';
  if (term.kind === 'Var') return term.name;
  if (term.kind === 'Scalar' && term.value === 'data') return 'data';
  if (term.kind === 'Scalar') return textOf(term.value);
  return term.text ?? 'data';
}

/** The head locals of `modules`: the name of each replaced head ref segment. */
export function headLocalNames(modules) {
  return headLocals(modules).names;
}

/** The text of `rule`'s ref under data, in `module`: `data.t.p[k]`, a replaced segment by its head local. */
export function ruleText(module, rule, locals) {
  const pkg = module.package.path.map((seg) => seg.value);
  let out = refPathText([...pkg, rule.ref.head.name]);
  for (const seg of rule.ref.path) out += segmentText(seg, locals.get(seg));
  return out;
}

/** The text of a term in a message: a variable by name, a scalar by its value text, anything else by its text. */
export function termText(term) {
  if (term.kind === 'Var') return term.name;
  if (term.kind === 'Scalar') return textOf(term.value);
  return term.text ?? '';
}
