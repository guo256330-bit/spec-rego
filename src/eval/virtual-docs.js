// L019-virtual-docs: Virtual documents: a ref that stops above rules (a package as an object), variables in refs over
// the rule tree, dynamic dispatch. Its row is in DESIGN.md "Leaves".
//
// The evaluation core walks a ref into `data` itself until this leaf lands; the leaf takes that walk over by
// intercept (core/eval.js), as the design's leaves do, and registers the extent hook of DESIGN.md "Documents":
// hookOf('extent')(node, ctx) is the node's document, an object of every child's value.

import { defineHook } from '../core/registry.js';
import { installExtentTypes } from './virtual-docs/types.js';
import { documentOf, installVirtualDocs } from './virtual-docs/walk.js';

defineHook('extent', (node, ctx) => documentOf(node, undefined, ctx));
installVirtualDocs();
installExtentTypes();
