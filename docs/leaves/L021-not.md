# L021-not: Negation: `not expr`, undefined as true

The literal holds exactly when its expression has no solution under the bindings around it,
an undefined expression included; what OPA v1.23.0's compiler takes out of the expression is
evaluated first, outside the negation (the core's negation, which the leaves whose
constructs hold negations already bring in), and a variable only the negation binds is the
safety stage's error. This leaf's parser reads a plain negated expression itself and hands
`not { … }` and `not (…)` to the logic leaf's `not` entry: an explicit body or a group where
the module imports the keyword (`future.keywords.not`, all of `future.keywords`, `rego.v2`),
a negated set or term where it does not, and a parenthesised term the literal goes on from
(`not (x) == 1`) stays a term either way. In a module that imports the keyword OPA reads a
plain `not expr` as a negated body of one expression -- nothing is taken out of it, and the
body is not type-checked, a match error or an invalid argument inside it being no error
though its refs are still judged -- so before any stage runs such a literal is wrapped in
the explicit-body `And` of `not { expr }`, negated expression and all, which the type
checker shadow-walks while evaluation, safety and declarations still see the negation
itself. An explicit body is a scope of its own: a name it declares by `:=`, `some` or
`some … in` that is also mentioned around it is named apart, with the mentions that follow
it in the body, so `x := 5; not { x := 1; x == 1 }` shadows rather than reassigns.
