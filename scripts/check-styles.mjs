#!/usr/bin/env node
/**
 * 样式令牌漂移检查：拦住新代码里手写的字号、字重、圆角与奇数间距。
 *
 * 规则来源：src/styles/foundation/tokens.css 的注释与 src/styles/README.md。
 * 只检查“尺度”，不检查颜色——颜色由主题令牌（src/theme）拥有。
 *
 * 例外只允许三类：图标字形尺寸（.file-glyph / .composer-attach）、
 * 2px 微圆角（预览缩略图、细进度条），以及 fonts.css 里 @font-face 的
 * 可变字重区间（`100 900` 是字体文件的能力声明，不是排版字重）。
 * 新增例外请在这里写明理由。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const STYLES = new URL("../src/styles/", import.meta.url).pathname;
const ELIGIBLE_RAW_FONT_SIZES = new Set([
  // 图标字形尺寸，不是排版字号
  "features/composer.css:22px",
  "features/files.css:20px",
  "features/files.css:16px",
]);
const ALLOWED_WEIGHTS = new Set(["400", "500", "600"]);
const ALLOWED_TRACKING = new Set(["0", "normal", "-0.01em", "0.06em"]);
const SPACING_PROPS =
  /^(?:padding|margin|gap|row-gap|column-gap)(?:-(?:inline|block|top|right|bottom|left))?$/;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

const problems = [];
const report = (file, line, message) => {
  problems.push(`${relative(STYLES, file)}:${line} ${message}`);
};

const isOdd = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 && n % 2 === 1;
};

for (const file of walk(STYLES)) {
  const rel = relative(STYLES, file);
  if (rel === "foundation/tokens.css") continue;

  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((text, index) => {
    const line = index + 1;

    for (const match of text.matchAll(/font-size:\s*([^;]+);/g)) {
      const value = match[1].trim();
      if (!/^[\d.]+px$/.test(value)) continue;
      if (!ELIGIBLE_RAW_FONT_SIZES.has(`${rel}:${value}`)) {
        report(file, line, `font-size ${value} — 用 --text-* 阶梯`);
      }
    }

    for (const match of text.matchAll(/font-weight:\s*([^;]+);/g)) {
      const value = match[1].trim();
      if (value === "normal !important") continue; // 代码高亮里清掉继承的加粗
      if (rel === "foundation/fonts.css" && /^\d{3} \d{3}$/.test(value)) continue;
      if (!ALLOWED_WEIGHTS.has(value)) {
        report(file, line, `font-weight ${value} — 只允许 400/500/600`);
      }
    }

    for (const match of text.matchAll(/letter-spacing:\s*([^;]+);/g)) {
      const value = match[1].trim();
      if (!ALLOWED_TRACKING.has(value)) {
        report(file, line, `letter-spacing ${value} — 只允许 0 / -0.01em / 0.06em`);
      }
    }

    for (const match of text.matchAll(/border-radius:\s*([^;]+);/g)) {
      const value = match[1].trim();
      if (!value.includes("px")) continue;
      for (const px of value.matchAll(/([\d.]+)px/g)) {
        const n = px[1];
        if (n === "0" || n === "2") continue; // 0 与微元素 2px 例外
        report(file, line, `border-radius ${n}px — 用 --r-sm/--r/--r-lg/--r-xl`);
      }
    }

    for (const match of text.matchAll(/([a-z-]+):\s*([^;]+);/g)) {
      const prop = match[1];
      if (!SPACING_PROPS.test(prop)) continue;
      const value = match[2];
      if (/calc\(|clamp\(/.test(value)) continue;
      for (const px of value.matchAll(/([\d.]+)px/g)) {
        const n = px[1];
        if (n.includes(".")) {
          report(file, line, `${prop} ${n}px — 间距落 2px 网格`);
          continue;
        }
        if (isOdd(n)) report(file, line, `${prop} ${n}px — 间距落 2px 网格`);
      }
    }
  });
}

if (problems.length) {
  console.error(`style drift: ${problems.length} problem(s)\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error("\nSee src/styles/README.md for the scale.");
  process.exit(1);
}

console.log("style drift: clean");
