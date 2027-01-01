/** Shared mutations in v2 views. ESLint's no-restricted-imports and no-restricted-globals cover imports and I/O. */
import type { Rule, Scope } from 'eslint';

/** Only a fresh object, array or instance belongs to this view. An alias can still refer to shared state. */
function madeHere(name: string, scope: Scope.Scope | null): boolean {
  if (!scope) return false;
  const local = scope.set.get(name);
  if (!local) return madeHere(name, scope.upper);
  const definition = local.defs[0];
  return definition?.type === 'Variable' && /^(Object|Array|New)Expression$/.test(definition.node.init?.type ?? '');
}

function isOwn(node: Extract<Rule.Node, { type: 'MemberExpression' }>, scope: Scope.Scope): boolean {
  const { object, property } = node;
  if (property.type === 'Identifier' && /^(current|scrollLeft|scrollTop)$/.test(property.name)) return true;
  if (object.type === 'MemberExpression' && object.property.type === 'Identifier' && object.property.name === 'style') return true;
  let root = object;
  while (root.type === 'MemberExpression') root = root.object;
  return root.type === 'ThisExpression' || (root.type === 'Identifier' && madeHere(root.name, scope));
}

/** @internal For eslint.config.mjs. */
export const views: Rule.RuleModule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const report = (node: Rule.Node) =>
      context.report({ node, message: 'Keep shared changes outside views. Use a domain action (apps/web/README.md, Write a view).' });
    return {
      'AssignmentExpression > MemberExpression.left, UpdateExpression > MemberExpression.argument, UnaryExpression[operator="delete"] > MemberExpression.argument'(node: Rule.Node) {
        if (node.type === 'MemberExpression' && !isOwn(node, context.sourceCode.getScope(node))) report(node);
      },
      'CallExpression[callee.object.name="Object"][callee.property.name="assign"]': report,
      ':matches(ArrayPattern, ObjectPattern) MemberExpression.elements, ObjectPattern > Property > MemberExpression.value': report
    };
  }
};
