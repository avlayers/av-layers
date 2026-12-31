/**
 * ESLint rule for the views of v2 (`apps/web/src/**\/*.tsx`): they read values and return markup. What changes the state, asks the feed or
 * handles a touch is in the `.ts` files beside them (apps/web/README.md, Write a view).
 */

/** What a view leaves to those files, by the module that has it. */
const ELSEWHERE: readonly (readonly [module: RegExp, names: readonly string[]])[] = [
  [
    /^@av\/state$/,
    [
      ...['feed', 'viewFeed', 'beginDraw', 'endDraw', 'connect'],
      ...['define', 'defineLazy', 'defineRest', 'beforeDraw', 'provideBars'],
      ...['act', 'actText', 'assign', 'render', 'toast', 'scrubTo', 'selectTurn'],
      ...['openPane', 'closePane', 'closeAll', 'openPage', 'closePage', 'showMap', 'foldPages', 'unfoldPages', 'leaveSections'],
      ...['startScrub', 'endScrub', 'moveHours', 'pickTime', 'pickDay', 'stopPlay', 'openRoute', 'keepRoute', 'showLine', 'hold', 'reset'],
      ...['holdDays', 'putOverPanes', 'moveList', 'firstPlace', 'setStartHour', 'showMoment', 'setView', 'setKeyboard', 'film', 'animate', 'invalidate', 'syncClock']
    ]
  ],
  [/^@av\/state\/glide$/, ['dragGlide', 'releaseGlide', 'setGlideGoal', 'startGlide']],
  [/^@av\/state\/route$/, ['changeLine', 'detachSpeed', 'forgetRouteDays', 'pull', 'releaseRoute', 'remember', 'undoRoute']],
  [/^@av\/state\/store$/, ['choose', 'write']],
  [/\/dom\/touch\.ts$/, ['slider', 'explain']],
  [/\/map\/tools\.ts$/, ['tool']]
];
const CHANGE = 'Change the state in a command, and an attribute in the markup.';
const RECIPE = '(apps/web/README.md, Write a view)';

interface Node {
  readonly type: string;
  readonly name?: string | { readonly name?: string };
  readonly source?: { readonly value?: unknown } | null;
  readonly specifiers?: readonly { readonly type: string; readonly imported?: Node; readonly local?: Node }[];
  /** Of `a.b`. */
  readonly object?: Node;
  readonly property?: Node;
  /** Of an assignment. */
  readonly left?: Node;
  /** Of `++` and `delete`. */
  readonly argument?: Node;
}
interface Scope {
  readonly set: ReadonlyMap<string, { readonly defs: readonly { readonly node: { readonly init?: Node | null } }[] }>;
  readonly upper: Scope | null;
}
interface Context {
  readonly sourceCode: { getScope(node: Node): Scope };
  report(problem: { readonly node: Node; readonly message: string }): void;
}
const rootOf = (node: Node): Node => (node.object ? rootOf(node.object) : node);
/** Whether a name stands for an object or a list that the view has made. */
function isMadeHere(name: string, scope: Scope | null): boolean {
  if (!scope) return false;
  const found = scope.set.get(name);
  return found ? /^(Object|Array|New)Expression$/.test(found.defs[0]?.node.init?.type ?? '') : isMadeHere(name, scope.upper);
}
/** Whether a view may change it: a ref, the scroll position or a style of an element, and what it has made. */
function isOwn(node: Node, scope: Scope): boolean {
  const { object, property } = node;
  const root = rootOf(node);
  return (
    /^(current|scrollLeft|scrollTop)$/.test(String(property?.name)) ||
    object?.property?.name === 'style' ||
    root.type === 'ThisExpression' ||
    isMadeHere(String(root.name), scope)
  );
}

/** @internal For eslint.config.mjs. */
export const views = {
  meta: { type: 'problem', schema: [] },
  create(context: Context) {
    const report = (node: Node, message: string): void => context.report({ node, message: `A view only draws. ${message} ${RECIPE}.` });
    const checkNames = (node: Node): void => {
      const source = String(node.source?.value ?? '');
      const [, banned = []] = ELSEWHERE.find(([module]) => module.test(source)) ?? [];
      if (!banned.length) return;
      for (const { type, imported, local } of node.specifiers ?? []) {
        const name = String((type === 'ExportSpecifier' ? local : imported)?.name);
        if (type === 'ImportNamespaceSpecifier') report(node, `Import from ${source} by name.`);
        else if (banned.includes(name)) report(node, `Move what uses ${name} to a .ts file beside it.`);
      }
    };
    const checkChange = (node: Node): void => {
      const target = node.left ?? node.argument;
      if (target?.type === 'MemberExpression' && !isOwn(target, context.sourceCode.getScope(node))) report(node, CHANGE);
    };
    return {
      ImportDeclaration: checkNames,
      'ExportNamedDeclaration[source]': checkNames,
      AssignmentExpression: checkChange,
      UpdateExpression: checkChange,
      'UnaryExpression[operator="delete"]': checkChange,
      'CallExpression[callee.object.name="Object"][callee.property.name="assign"]': (node: Node) => report(node, CHANGE),
      ':matches(ArrayPattern, ObjectPattern) MemberExpression.elements, ObjectPattern > Property > MemberExpression.value': (node: Node) => report(node, CHANGE),
      'JSXAttribute[name.name=/^on[A-Z]/]': (node: Node) => report(node, 'Name the command: act="…" on a button of @av/ui, data-act="…" on an element.'),
      'CallExpression[callee.name="fetch"], MemberExpression[object.name=/^(local|session)Storage$/]': (node: Node) =>
        report(node, 'Data come from @av/feed, and @av/state/store keeps the settings.')
    };
  }
};
