import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { diagramPage, layoutOf } from "../src/index.js";
import { layoutSql } from "../src/node.js";

/** `node dist/test/write-diagram.js` writes the layout's diagram to the package's layout.md. */
writeFileSync(
  fileURLToPath(new URL("../../layout.md", import.meta.url)),
  diagramPage(layoutOf(layoutSql())),
);
