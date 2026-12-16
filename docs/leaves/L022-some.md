# L022-some: `some x, y`

`some x, y` declares locals of the body it stands in, as OPA v1.23.0 writes it. The
declaration binds nothing itself; a later `=` binds the local, shadowing a rule, an import
or a document of that name, and the locals stage reports a name declared twice, assigned
after its declaration, or never used. OPA's compiler drops the declaration from the body,
so a query's result carries no expression for it. `some x in xs` is L024-some-in's: this
leaf's parser reads the one or two terms before `in` — patterns included, read tighter than
`in` itself — and hands them over; with no `in` the terms must be variables, and a
parenthesised variable (`some (x)`) or a modifier (`some x with input as …`) is a parse
error. A declaration of `data` or `input` makes that name a local like any other, in a rule
as in a query (`some data; data = 1` binds the local, `data.a` after it reads it and is
unsafe until bound); before any stage runs, such a declaration and the later mentions of
the name in its scope are named apart, and named back once the stages have passed, so
evaluation and the result's bindings see the written name. A `some … in` pattern naming a
root document is no declaration of it: `some data in [1]` reads the root document.
