// The compile pipeline (DESIGN.md "Compile stages"): a program, {modules, query, tree}, goes through each stage of
// STAGES in order. A stage is the registry's `stage` entry of that name; a stage no landed leaf has registered is
// skipped, so the seed compiles with the stages its landed leaves bring and no other. A stage reads the program and
// may rewrite it in place (the rule tree, resolved names, reordered bodies); a stage that finds errors throws one
// RegoError holding all it found, in OPA's order, and the stages after it never run, as OPA's compiler stops at the
// first stage that fails.

import { ruleOf, STAGES, stageOf } from './registry.js';

export { STAGES };

const reviews = [];

/**
 * Registers `review(name, error, program)`, asked when the stage `name` fails with `error`, before the error leaves
 * the compiler. A leaf whose checks OPA runs in an earlier stage than the one that failed throws its own error
 * there; a leaf that knows the refusal to be none of OPA's (the stage's check does not know a construct the leaf
 * brings) answers true, and the compiler goes on with the next stage. Otherwise the error stands.
 */
export function onStageError(review) {
  reviews.push(review);
}

const isUnusedDeclared = (error) => /^declared var .+ unused$/.test(error?.errors?.[0]?.message ?? '');

/**
 * Whether some review swallows the stage `name`'s `error`. OPA reports an unused declared variable only
 * after recursion, so a review throwing that refusal does not end the asking: a later review's recursion
 * error stands in its place, and the unused refusal stands otherwise.
 */
function reviewed(name, error, program) {
  let pending = null;
  for (const review of reviews) {
    try {
      if (review(name, error, program) === true) return true;
    } catch (thrown) {
      if (pending === null && isUnusedDeclared(error) && isUnusedDeclared(thrown)) pending = thrown;
      else if (pending !== null && thrown?.code !== 'rego_recursion_error') throw pending;
      else throw thrown;
    }
  }
  if (pending !== null) throw pending;
  return false;
}

const finishers = [];

/** Registers `finish(program)`, run once every stage has passed: a last rewrite of the compiled program. */
export function afterStages(finish) {
  finishers.push(finish);
}

/** The program of the parsed `modules` (Module nodes, in the order given) and `query` (a body), compiled. */
export function compileProgram(modules, query) {
  const program = { modules, query, tree: null };
  // A rule kind may need the parsed program readied before any stage judges it (the
  // complete leaf's ground non-string query segments); most register no such step.
  const complete = ruleOf('complete');
  if (complete !== null && typeof complete === 'object' && typeof complete.prepare === 'function') {
    complete.prepare(program);
  }
  for (const name of STAGES) {
    const stage = stageOf(name);
    if (stage === undefined) continue;
    try {
      stage(program);
    } catch (error) {
      if (!reviewed(name, error, program)) throw error;
    }
  }
  for (const finish of finishers) finish(program);
  return program;
}
