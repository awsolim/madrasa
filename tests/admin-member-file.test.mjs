import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
const source = ts.createSourceFile(
  "file.tsx",
  await readFile(
    new URL(
      "../src/components/data/supabase-public-sections.tsx",
      import.meta.url,
    ),
    "utf8",
  ),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const node = source.statements.find(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === "AdminMemberRow",
);
const code = ts.transpileModule("export " + node.getText(source), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const nodes = (t) =>
  !t || typeof t !== "object"
    ? []
    : Array.isArray(t)
      ? t.flatMap(nodes)
      : [t, ...nodes(t.props?.children)];
const text = (t) =>
  typeof t === "string"
    ? t
    : Array.isArray(t)
      ? t.map(text).join("")
      : t?.props
        ? text(t.props.children)
        : "";
function harness(role = "teacher") {
  let cursor = 0;
  const state = [],
    exports = {};
  const component = () => null;
  let assigned = 0;
  vm.runInNewContext(code, {
    exports,
    document: { body: {} },
    require: () => jsx,
    useState: (initial) => {
      const i = cursor++;
      if (!(i in state)) state[i] = initial;
      return [
        state[i],
        (v) => (state[i] = typeof v === "function" ? v(state[i]) : v),
      ];
    },
    useRef: () => ({ current: null }),
    useModalFocusTrap() {},
    useHideMobileChromeWhileMounted() {},
    createPortal: (t) => t,
    Avatar: component,
    RequestDetail: component,
    TransitionLink: component,
    AdminMemberTeacherClassList: component,
    AdminMemberChildrenList: component,
    canHaveProfilePhoto: () => false,
    titleCase: (s) => s,
    displayAge: () => 5,
    formatStudentDetailGender: () => "",
    cn: (...s) => s.join(" "),
  });
  return {
    render() {
      cursor = 0;
      return exports.AdminMemberRow({
        slug: "demo",
        member: {
          id: "member",
          profile_id: "person",
          role,
          status: "active",
          profile: { id: "person", account_type: role, full_name: "Fadwa" },
          parentProfile:
            role === "student" ? { id: "parent", full_name: "Abeer" } : null,
        },
        viewType: role,
        onAssignClass: () => assigned++,
        onRequestToggleFinance() {},
        onRequestToggleTeacherCreation() {},
      });
    },
    assigned: () => assigned,
  };
}
test("member list exposes no actions until the file Actions tab is opened", () => {
  const h = harness();
  let tree = h.render();
  assert.doesNotMatch(text(tree), /Assign to class|View as user/);
  nodes(tree)
    .find((n) => n.type === "button")
    .props.onClick();
  tree = h.render();
  assert.match(text(tree), /Information/);
  assert.doesNotMatch(text(tree), /Assign to class|View as user/);
  nodes(tree)
    .find((n) => n.type === "button" && text(n) === "Actions")
    .props.onClick();
  tree = h.render();
  assert.match(text(tree), /View as user/);
  nodes(tree)
    .find((n) => n.type === "button" && text(n) === "Assign to class")
    .props.onClick();
  assert.equal(h.assigned(), 1);
  nodes(tree)
    .find((n) => n.props?.["aria-label"] === "Close member file")
    .props.onClick();
  assert.equal(
    nodes(h.render()).some((n) => n.props?.role === "dialog"),
    false,
  );
});
test("a linked legacy student is shown as a child, with parent account preview", () => {
  const h = harness("student");
  let tree = h.render();
  assert.match(text(tree), /Child Student/);
  nodes(tree)
    .find((n) => n.type === "button")
    .props.onClick();
  tree = h.render();
  nodes(tree)
    .find((n) => n.type === "button" && text(n) === "Actions")
    .props.onClick();
  tree = h.render();
  assert.match(text(tree), /View parent account/);
});
