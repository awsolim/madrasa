import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
const code = ts.transpileModule(
  await readFile(
    new URL(
      "../src/components/data/section-transition-dialog.tsx",
      import.meta.url,
    ),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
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
const button = (t, label) =>
  nodes(t).find((n) => n.type === "button" && text(n).startsWith(label));
const flush = () => new Promise((resolve) => setImmediate(resolve));
function harness({ ready = true } = {}) {
  let cursor = 0;
  const slots = [],
    effects = [],
    calls = [],
    exports = {};
  const ScheduleChangeDialog = () => null;
  const data = {
    ready,
    program: {
      title: "Weekend School",
      isPaid: true,
      timeZone: "America/Resolute",
      trackId: "both",
      month: "2027-02",
      priceCents: 10000,
    },
    tracks: [
      { id: "sat", name: "Saturday" },
      { id: "both", name: "Both days" },
    ],
    students: [
      {
        id: "child",
        name: "Child",
        tracks: ["Saturday"],
        amountCents: 5000,
        alreadyInSection: false,
        change: null,
      },
    ],
    applications: [],
  };
  vm.runInNewContext(code, {
    exports,
    Date,
    Intl,
    Error,
    AbortSignal,
    document: { body: {} },
    fetch: async (url, options) => {
      calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
      return {
        ok: true,
        json: async () => (options.body ? { saved: true } : data),
      };
    },
    require: (n) => {
      if (n === "react/jsx-runtime") return jsx;
      if (n === "react-dom") return { createPortal: (t) => t };
      if (n === "next/link") return { default: () => null };
      if (n === "react")
        return {
          useRef: (initial) => {
            const i = cursor++;
            return (slots[i] ??= { current: initial });
          },
          useState: (initial) => {
            const i = cursor++;
            if (!(i in slots))
              slots[i] = typeof initial === "function" ? initial() : initial;
            return [
              slots[i],
              (v) => (slots[i] = typeof v === "function" ? v(slots[i]) : v),
            ];
          },
          useCallback: (fn, deps) => {
            const i = cursor++;
            if (!slots[i] || deps.some((d, j) => d !== slots[i].deps[j]))
              slots[i] = { fn, deps };
            return slots[i].fn;
          },
          useEffect: (fn, deps) => {
            const i = cursor++;
            if (!slots[i] || deps.some((d, j) => d !== slots[i][j])) {
              slots[i] = deps;
              effects.push(fn);
            }
          },
        };
      if (n.endsWith("/client-cache"))
        return {
          loadCachedSession: async () => ({ access_token: "synthetic" }),
        };
      if (n.endsWith("/use-modal-behavior"))
        return { useModalFocusTrap() {}, useHideMobileChromeWhileMounted() {} };
      if (n.endsWith("/query-cache"))
        return { invalidatePrivateSnapshots() {}, invalidateQueryPrefix() {} };
      if (n === "./schedule-change") return { ScheduleChangeDialog };
      throw Error(n);
    },
  });
  return {
    calls,
    ScheduleChangeDialog,
    render() {
      cursor = 0;
      const t = exports.SectionTransitionDialog({
        programId: "class",
        onClose() {},
        onUpdated() {},
      });
      effects.splice(0).forEach((e) => e());
      return t;
    },
  };
}
async function ready(h) {
  h.render();
  await flush();
  return h.render();
}
test("saving setup requires review and never automatically sends a family proposal", async () => {
  const h = harness();
  let t = await ready(h);
  button(t, "Review setup").props.onClick();
  t = h.render();
  assert.equal(h.calls.filter((c) => c.body).length, 0);
  assert.match(text(t), /No messages will be sent/);
  button(t, "Save setup").props.onClick();
  await flush();
  const writes = h.calls.filter((c) => c.body);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.action, "configure");
  assert.equal(writes[0].body.priceCents, 10000);
  assert.equal(writes[0].body.confirmed, true);
});
test("the transition roster opens the existing reviewed schedule workflow for one student", async () => {
  const h = harness();
  let t = await ready(h);
  button(t, "Child").props.onClick();
  t = h.render();
  assert.equal(t.type, h.ScheduleChangeDialog);
  assert.equal(t.props.studentId, "child");
  assert.deepEqual(Array.from(t.props.initialTrackIds), ["both"]);
  assert.equal(h.calls.filter((c) => c.body).length, 0);
});
test("setup stays disabled until the database safeguards are available", async () => {
  const h = harness({ ready: false }),
    t = await ready(h);
  assert.equal(button(t, "Review setup").props.disabled, true);
  assert.match(text(t), /database update is required/);
});
