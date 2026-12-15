// L033-recursion: the `recursion` stage (DESIGN.md "Compile stages"): a rule that depends on itself — directly
// or through other rules, statically or through a variable that may hold its name — is a compile error, one per
// rule, in location order, as OPA v1.23.0's checkRecursion reports them.
//
// The modules stage reports recursion with a reduced check, and the conflicts stage never runs for a program
// the modules stage rejects: so the review below runs the conflicts check in OPA's order — conflicts before
// recursion — and swallows the modules error, so the real recursion stage reports the recursion. The calls and
// refs families do not run here: OPA reports the recursion before them (a program that is both recursive and
// `count(1)` is a recursion error in OPA, not a kinds error), so they are left for the modules stage, which
// reaches them when there is no recursion.

import { onStageError } from '../core/compile.js';
import { CODES, compileErrors } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { buildGraphErrors } from './recursion/graph.js';
import { checkRuleConflicts } from './rule-conflicts.js';

/** The `recursion` stage: every rule that can reach itself is reported, in location order. */
export function checkRecursion(program) {
  if (program.tree === null || program.tree === undefined) return;
  const errors = buildGraphErrors(program);
  if (errors.length > 0) throw compileErrors(errors.map(({ code, message }) => ({ code, message })));
}

defineStage('recursion', checkRecursion);

onStageError((stage, error, program) => {
  if (program.tree === null || program.tree === undefined) return false;
  if (stage === 'modules' && error?.code === CODES.recursion) {
    checkRuleConflicts(program);
    return true;
  }
  // OPA checks recursion before an unused `some`/`every` declaration and before a local shadowing
  // `input`/`data`: those refusals stand only when nothing is recursive.
  const message = error?.errors?.[0]?.message ?? '';
  if (((stage === 'declarations' || stage === 'locals' || stage === 'modules') && /^declared var .+ unused$/.test(message))
    || ((stage === 'modules' || stage === 'locals') && /^variables must not shadow (input|data) /.test(message))) {
    checkRecursion(program);
  }
  return false;
});
