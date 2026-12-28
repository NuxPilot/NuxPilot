// Render the app icons (PWA, Apple touch) from public/logo.svg with Playwright's Chromium.
// Run after changing the logo: node scripts/make-icons.mjs
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const svg = readFileSync(new URL("../public/logo.svg", import.meta.url), "utf8");
const data = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
// Maskable icons are cropped to a circle by some launchers: keep the mark in the middle 70%.
const icons = [
  { file: "icon-192.png", size: 192, pad: 0, bg: "transparent" },
  { file: "icon-512.png", size: 512, pad: 0, bg: "transparent" },
  { file: "icon-maskable-512.png", size: 512, pad: 0.15, bg: "#4f46e5" },
  { file: "apple-touch-icon.png", size: 180, pad: 0.08, bg: "#4f46e5" },
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const i of icons) {
  const inner = Math.round(i.size * (1 - 2 * i.pad));
  await page.setViewportSize({ width: i.size, height: i.size });
  await page.setContent(
    `<html><body style="margin:0;background:${i.bg};display:grid;place-items:center;width:${i.size}px;height:${i.size}px">` +
      `<img src="${data}" width="${inner}" height="${inner}"></body></html>`,
  );
  await page.screenshot({ path: new URL(`../public/${i.file}`, import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"), omitBackground: i.bg === "transparent" });
  console.log("wrote", i.file);
}
await browser.close();
