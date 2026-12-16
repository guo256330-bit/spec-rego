# L019-virtual-docs: Virtual documents

A ref that stops above rules reads the node's **extent**: an object of every child's
document, a child whose document is undefined left out, a function child contributing
nothing, merged over the base document at that path. A variable segment ranges over the
keys of that document — at the root (`data[x]`), over a nested package (`data.pkg[x]`
where `pkg` holds subpackages), and over partial set/object and ref-head children alike —
the base document's keys first, then the virtual keys it does not hold, each sorted, as
OPA reads the store before the rule tree. A dynamic segment (`data.pkg[input.k]`) walks
the same tree. The walk is taken over by intercept in front of the evaluation core, and
the extent hook of DESIGN.md "Documents" is registered.

The extent's type has optional keys: unifying it with an object naming only some children
is no match error (a named child of a plainly different kind still is), and an extent
holding a function is no collection, so `count` of it is OPA's type error.
