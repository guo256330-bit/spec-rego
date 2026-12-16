// ---- an explicit body's assigned local, named apart ----
//
// An explicit body is a scope of its own: `x := 5; not { x := 1; x == 1 }` assigns a local
// of the body, shadowing the rule's `x`, and its right-hand side still reads the rule's.
// The locals stage reads the program's names as written and reports the second assignment
// as `var x assigned above`, so an assigned name of a negated explicit body that is also
// assigned around it is named apart here, with the mentions that follow it in the body
// (a nested body reads it until its own assignment of the name shadows it; a comprehension
// or `every` that binds the name keeps its own). No `source` is kept: the declarations
// stage judges a variable by `source ?? name`, and the written name is what it must not
// see; the node's `text` still shows it in a message. A second assignment of the name in
// the same body is OPA's `assigned above` and is left as written to be reported so.

let renamed = 0;

/** Restart the fresh-name counter for a new program. */
export function resetRenamed() {
  renamed = 0;
}

const isAssign = (lit) => lit?.kind === 'Expr' && lit.term?.kind === 'Call' && lit.term.infix === ':=';

function patternVars(term, out = []) {
  if (term?.kind === 'Var') out.push(term);
  else if (term?.kind === 'ArrayTerm' || term?.kind === 'ObjectTerm') {
    for (const item of term.items ?? term.entries.map(([, value]) => value)) patternVars(item, out);
  }
  return out;
}

// Whether a comprehension body binds `name` itself, by assignment or declaration.
function bindsIn(body, name) {
  return body.some((lit) => (isAssign(lit) && patternVars(lit.term.args[0]).some((v) => v.name === name))
    || (lit.kind === 'Some' && lit.vars.some((v) => v.name === name))
    || (lit.kind === 'SomeIn' && [lit.key, lit.value].some((t) => t !== null
      && patternVars(t).some((v) => v.name === name))));
}

function renameTerm(term, name, fresh) {
  if (term === null || typeof term !== 'object') return;
  if (term.kind === 'Var') {
    if (term.name === name) term.name = fresh;
    return;
  }
  if (typeof term.kind === 'string' && term.kind.endsWith('Compr')) {
    if (!bindsIn(term.body, name)) {
      renameBody(term.body, name, fresh);
      for (const field of ['term', 'key', 'value']) if (term[field]) renameTerm(term[field], name, fresh);
    }
    return;
  }
  for (const [field, value] of Object.entries(term)) {
    if (field === 'fn' || field === 'target' || field === 'text') continue;
    if (Array.isArray(value)) value.flat(2).forEach((item) => renameTerm(item, name, fresh));
    else renameTerm(value, name, fresh);
  }
}

// The mentions of `name` in `body` renamed to `fresh`, in order: an assignment of the name
// in a nested body shadows it from there on in that body (its right-hand side still reads
// the outer local), and the assignment this renaming is for is not in `body` -- the caller
// renames its target and hands over the literals after it.
function renameBody(body, name, fresh) {
  for (const lit of body) {
    if (lit.kind === 'And' || lit.kind === 'Or') {
      renameBody(lit.left, name, fresh);
      renameBody(lit.right, name, fresh);
    } else if (isAssign(lit) && patternVars(lit.term.args[0]).some((v) => v.name === name)) {
      renameTerm(lit.term.args[1], name, fresh);
      return;
    } else if (lit.kind === 'Every') {
      renameTerm(lit.domain, name, fresh);
      if (lit.key?.name !== name && lit.value?.name !== name) renameBody(lit.body, name, fresh);
    } else if (lit.kind === 'SomeIn') {
      renameTerm(lit.domain, name, fresh);
      if ([lit.key, lit.value].some((t) => t !== null
        && patternVars(t).some((v) => v.name === name))) return;
    } else if (lit.kind === 'Some') {
      if (lit.vars.some((v) => v.name === name)) return;
    } else if (lit.kind === 'Expr') {
      renameTerm(lit.term, name, fresh);
    }
    for (const modifier of lit.with ?? []) renameTerm(modifier.value, name, fresh);
  }
}

// One negated explicit body: its assigned names that `around` also assigns, named apart.
// The variables a literal of an explicit body declares: an assignment's targets, a
// `some`'s variables, a `some … in`'s pattern variables.
function declaredVars(lit) {
  if (isAssign(lit)) return patternVars(lit.term.args[0]);
  if (lit.kind === 'Some') return lit.vars;
  if (lit.kind === 'SomeIn') return [lit.key, lit.value].flatMap((t) => (t === null ? [] : patternVars(t)));
  return [];
}

function renameExplicit(body, around) {
  const done = new Set();
  body.forEach((lit, i) => {
    for (const v of declaredVars(lit)) {
      if (!around.has(v.name) || v.name.startsWith('_') || done.has(v.name)) continue;
      done.add(v.name);
      renamed += 1;
      const fresh = `${v.name}$not${renamed}`;
      renameBody(body.slice(i + 1), v.name, fresh);
      v.name = fresh;
    }
  });
}

// The names a body mentions at its own level, outside any nested body or comprehension:
// a name bound around an explicit body by `=` or declared by `some` shadows just as an
// assigned one does (`a = 2; not { a := 1 }` is no `referenced above`).
function mentionedIn(body) {
  const names = new Set();
  const term = (t) => {
    if (t === null || typeof t !== 'object') return;
    if (t.kind === 'Var') names.add(t.name);
    else if (typeof t.kind === 'string' && !t.kind.endsWith('Compr')) {
      for (const [field, value] of Object.entries(t)) {
        if (field === 'fn' || field === 'target' || field === 'text') continue;
        if (Array.isArray(value)) value.flat(2).forEach(term);
        else term(value);
      }
    }
  };
  for (const lit of body) {
    if (lit.kind === 'Expr') term(lit.term);
    else if (lit.kind === 'Some') lit.vars.forEach((v) => names.add(v.name));
    else if (lit.kind === 'SomeIn' || lit.kind === 'Every') term(lit.domain);
    for (const modifier of lit.with ?? []) term(modifier.value);
  }
  return names;
}

const LITERALS = new Set(['Expr', 'Some', 'SomeIn', 'Every', 'And', 'Or']);

// Every negated explicit body in `node`, its declared locals named apart from the names
// around it (`around`: the enclosing bodies' mentioned names and a rule's arguments).
/** Every negated explicit body in `node`, its declared locals named apart. */
export function renameScopes(node, around) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    const body = node.length > 0 && node.every((item) => LITERALS.has(item?.kind));
    const inner = body ? new Set([...around, ...mentionedIn(node)]) : around;
    node.forEach((item) => renameScopes(item, inner));
    return;
  }
  if (node.kind === 'And' && node.negated === true && node.explicitBody === true) {
    renameExplicit(node.left, around);
  }
  const args = Array.isArray(node.args) && Array.isArray(node.body)
    ? new Set([...around, ...node.args.flatMap((arg) => patternVars(arg).map((v) => v.name))])
    : around;
  for (const [field, value] of Object.entries(node)) {
    renameScopes(value, field === 'body' ? args : around);
  }
}
