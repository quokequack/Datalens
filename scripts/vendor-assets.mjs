import { copyFile, mkdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const destination = new URL("app/static/vendor/", root);
await mkdir(destination, { recursive: true });

const files = [
  ["chart.js/dist/chart.umd.js", "chart.umd.js"],
  ["chart.js/dist/chart.umd.js.map", "chart.umd.js.map"],
  ["chart.js/LICENSE.md", "chart-LICENSE.md"],
  ["@fontsource-variable/epilogue/files/epilogue-latin-wght-normal.woff2", "epilogue-latin-wght-normal.woff2"],
  ["@fontsource-variable/epilogue/LICENSE", "epilogue-LICENSE.txt"],
];

for (const [source, target] of files) {
  await copyFile(new URL(`node_modules/${source}`, root), new URL(target, destination));
}

console.log("Chart.js e Epilogue preparados em app/static/vendor.");
