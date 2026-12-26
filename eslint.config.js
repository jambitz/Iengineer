import tseslint from "typescript-eslint";

/** The iRacing SDK. Only `src/telemetry` may import it (dynamically). */
const SDK_MODULES = ["irsdk-node", "@irsdk-node/types"];

/** Modules `src/engine` must never import: it may depend only on `src/contracts`. */
const ENGINE_FORBIDDEN = ["telemetry", "agent", "voice", "app"].flatMap((module) => [
  `../${module}`,
  `../${module}/*`,
  `**/${module}`,
  `**/${module}/*`,
  `**/${module}/**`,
]);

/** I/O entry points `src/engine` must never import or call. */
const IO_BUILTINS = [
  "node:*",
  "fs",
  "fs/promises",
  "path",
  "net",
  "http",
  "https",
  "child_process",
  "worker_threads",
];

const SDK_MESSAGE = "Only src/telemetry may import the iRacing SDK.";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/*.d.ts"] },
  tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: { ecmaVersion: "latest", sourceType: "module" },
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: SDK_MODULES.map((name) => ({ name, message: SDK_MESSAGE })),
        },
      ],
    },
  },
  {
    // `engine` is pure: only `src/contracts`, no SDK, no I/O.
    files: ["src/engine/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ENGINE_FORBIDDEN, message: "src/engine may import only src/contracts." },
            { group: IO_BUILTINS, message: "src/engine must not perform I/O." },
            { group: SDK_MODULES, message: SDK_MESSAGE },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "process", message: "src/engine must not perform I/O." },
        { name: "fetch", message: "src/engine must not perform I/O." },
        { name: "require", message: "src/engine must not perform I/O." },
      ],
    },
  },
  {
    // `telemetry` is the only module allowed to import the iRacing SDK.
    files: ["src/telemetry/**/*.ts"],
    rules: {
      "no-restricted-imports": "off",
    },
  },
);
