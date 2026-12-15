# L033-recursion

The recursion stage (DESIGN.md "Compile stages", OPA v1.23.0's checkRecursion): a rule or function that
depends on itself — directly, through other rules, or through a variable that may hold its name — is a
compile error, one per rule definition and else variant that can reach itself, in location order. Every
refusal is `rego_recursion_error` with OPA's message: `rule <name> is recursive: <chain>` for a static
path, `rule <name> may be recursive: <chain> (<cause>)` for a dynamic one, where the chain is the rules
the dependency follows back to itself.

A ref selects a rule when no constant segment mismatches the rule's: a variable that enumerates (unbound,
once in the ref) matches anything, so `p if data.test[x]` is a static edge; a variable bound ahead of the
ref to constants narrows it to the rules those constants select (`x := "q"` before `data.test[x]` is a
static edge to `q` alone, and so is `some x in ["q"]`, whose value var ranges over the domain's members);
a variable from `input`, a rule, a collection or a builtin leaves the edge dynamic. A ref to a whole package
depends on every rule under it. The graph has one node per definition and else variant (an else variant's
name is its head rule's), and an edge to a head reaches the head and every else variant of it. When a rule
can reach itself by a static path, that path is reported, however long; only when no static path exists is
the dynamic path reported with its cause. A body is read in source order, not the safety stage's: this
tree's safety stage moves a ref ahead of a bare `in`, a negation or a call argument that mentions its
variable, while OPA's keeps the binder ahead, so the order is recovered from the rule's text. A variable
that only appears inside a comprehension or an `every` body is not in scope outside it, as OPA renames
those apart; a bare `x in domain` binds nothing for narrowing, unlike `some x in domain`, whose key var
stays dynamic. `x == "q"` binds nothing either, a template is a call of `internal.template_string` and
never a constant, and a ground collection segment (`data.test[["p"]]`) selects only a rule segment of the
same value, so it selects nothing here.

The cause is the first dynamic edge on the path, as OPA prints it: the ref, truncated to the rule it may
reach, and the rule it may reach — ` (data.test[x] refers to data.test.p if x is "p")`, with ` in <rule>`
when the edge is not the first on the path. A term that needs two values, more than two conditions, or no
condition at all has no cause to state, and the message says ` could refer to <rule>` instead. Where a
condition's variable comes from is noted: `x comes from input.k`, `x comes from rule data.test.r, whose
value isn't known at compile time`, `x is one of ["p", "r"]` (or `x is one of 6 values` past five),
`x is computed by upper`, `x is a key of data.test.p[x]`, `x is an argument of data.test.f`. A condition
an origin rules out — a value not among the collection's members, or not of the kind the builtin returns —
is likewise ` could refer to`. Numbers match by their text in a ref segment, as OPA's terms do
(`data.test.p[1]` does not select `p[1.0]`). A segment that is a call, a template or a comprehension is
hoisted by OPA into a fresh local before the check, and the cause names that local
(`data.test[__local0__] refers to data.test.p if __local0__ is "p" (__local0__ is computed by upper)`);
the number counts OPA's rewrites in stage order — head ref segments, then every declared local, then the
hoisted terms in program order — which `recursion/locals.js` replays.

What precedes recursion is what precedes it in OPA: an unsafe variable, an undefined function and a rule
conflict are reported instead (`var z is unsafe`, `undefined function nosuchfunc`,
`multiple default rules …`, `conflicting rules …`, `rule … conflicts with: …`). What follows it is an
unused `some`/`every` declaration and a local shadowing `input`/`data`: a program both recursive and
either of those is a recursion error, so the review asks the recursion check over those refusals (and
`src/core/compile.js` lets a recursion error stand over an unused-declaration refusal a review throws). A kinds error does not
precede it — a program that is both recursive and `count(1)` is a recursion error in OPA, as recursion is
checked before types — so the review that swallows the modules stage's reduced recursion error runs the
conflicts check alone and leaves the rest to their own stages. The stage ignores the query (OPA checks
recursion of the modules, and the safety stage already calls it with an empty query when the query is
unsafe).

Files: `src/compiler/recursion.js` registers the stage and the review;
`src/compiler/recursion/graph.js` builds the graph and reports each rule that reaches itself;
`src/compiler/recursion/narrow.js` narrows refs by the values their variables hold;
`src/compiler/recursion/cause.js` states the dynamic cause and the origin of each condition;
`src/compiler/recursion/text.js` renders refs and rules as OPA writes them;
`src/compiler/recursion/locals.js` replays OPA's local generator for hoisted segments.

Known limits: OPA's cycle path is non-deterministic (its graph edges iterate a Go map), so where two
paths reach a rule — a self-loop and a longer cycle through another rule — OPA reports either, and this
implementation always reports program order; only the first error's code and message are compared, and
the first error is the location-earliest rule, which is deterministic in both. No error cap is
implemented, as only the first error is compared and OPA's cap never changes it.
