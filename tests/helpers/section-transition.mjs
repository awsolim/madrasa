import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { compile } from "./opening-tuition.mjs";
import * as months from "../../src/lib/finance/billing-month.ts";
export const sectionPolicy = {};
vm.runInNewContext(
  compile(
    await readFile(
      new URL("../../src/lib/programs/section-transition.ts", import.meta.url),
      "utf8",
    ),
  ),
  {
    exports: sectionPolicy,
    Date,
    Intl,
    Error,
    require: (name) => {
      if (name.endsWith("/billing-month")) return months;
      throw Error(name);
    },
  },
);
