#!/usr/bin/env node
/**
 * 脱敏 WhatsApp 导出,给 BriefCheck 的真实聊天测试用。
 * 全部在本机跑,不联网,不上传。
 *
 *   node scripts/redact-chat.mjs <导出的.txt> <代号表.txt>
 *
 * 代号表第一条必须是你自己(你的显示名 => 你的代号)。
 * 原则:只替换名字,不改格式、不改时间、不改金额。
 * 格式问题只报告,由 chatImport.ts 去适配真实导出,而不是反过来。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [inPath, namesPath] = process.argv.slice(2);
if (!inPath || !namesPath) {
  console.error("用法: node scripts/redact-chat.mjs <导出的.txt> <代号表.txt>");
  process.exit(1);
}

const MERIDIEM = String.raw`(?:上午|下午|午前|午後|[APap]\.?[Mm]\.?)`;
// 日期行:前缀(时间戳) / 发送者 / 正文。认 iOS 中文、iOS 英文、Android 三种。
const LINE = new RegExp(
  String.raw`^(\[?\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4},?\s+` +
  String.raw`(?:${MERIDIEM}\s*)?\d{1,2}:\d{2}(?::\d{2})?\s*(?:${MERIDIEM})?\]?\s*[-–]?\s*)` +
  String.raw`([^:]{1,60}?):\s?([\s\S]*)$`
);

const raw = readFileSync(inPath, "utf8").replace(/\r/g, "");

// ---- 代号表 ----
const map = [];
for (const line of readFileSync(namesPath, "utf8").split("\n")) {
  const t = line.trim();
  if (!t || t.startsWith("#")) continue;
  const [from, to] = t.split("=>").map((s) => (s ?? "").trim());
  if (!from || !to) { console.error(`⚠️  这行看不懂,跳过: ${t}`); continue; }
  map.push({ from, to });
}
if (!map.length) { console.error("❌ 代号表是空的"); process.exit(1); }
const me = map[0].to;   // 约定:第一条是创作者自己
map.sort((a, b) => b.from.length - a.from.length);
const applyNames = (s) => { let o = s; for (const { from, to } of map) o = o.split(from).join(to); return o; };

// ---- 逐行 ----
const senders = new Map(), unmapped = new Map();
const outLines = [];
let msgCount = 0, lowerAmPm = 0, cnMeridiem = 0, ymd = 0;

for (const line of raw.split("\n")) {
  const m = line.match(LINE);
  if (!m) { outLines.push(applyNames(line)); continue; }
  const [, prefix, rawSender, body] = m;

  if (/\b[ap]\.?m\.?\b/.test(prefix)) lowerAmPm++;
  if (/上午|下午/.test(prefix)) cnMeridiem++;
  if (/^\[?\d{4}[/.\-]/.test(prefix)) ymd++;

  const key = rawSender.trim();
  const hit = map.find((e) => e.from === key);
  const sender = hit ? hit.to : applyNames(rawSender);
  if (!hit) unmapped.set(key, (unmapped.get(key) ?? 0) + 1);

  senders.set(sender, (senders.get(sender) ?? 0) + 1);
  msgCount++;
  outLines.push(prefix + sender + ": " + applyNames(body));
}

const out = outLines.join("\n");
const outPath = join(dirname(inPath), basename(inPath).replace(/\.txt$/i, "") + ".redacted.txt");
writeFileSync(outPath, out, "utf8");

// ---- 漏网检查(只报数量和前几个字,不打印聊天内容) ----
const leaks = [];
const check = (name, re, filter = () => true) => {
  const hits = [...out.matchAll(re)].map((m) => m[0]).filter(filter);
  if (hits.length) leaks.push(`${name}: ${hits.length} 处  例如 ${hits[0].slice(0, 22)}`);
};
check("@handle", /(?<![\w./])@[A-Za-z0-9._]{3,}/g);
check("链接", /\bhttps?:\/\/\S+|\bwww\.\S+/gi);
check("Email", /\b[\w.+-]+@[\w-]+\.[\w.-]{2,}\b/gi);
check("9 位以上数字", /\+?\d[\d\s\-().]{6,}\d/g, (s) => (s.match(/\d/g) ?? []).length >= 9);

// ---- 报告 ----
const pad = (s, n) => String(s).padEnd(n);
console.log(`\n✅ 写出: ${outPath}\n`);
console.log(`消息条数   ${msgCount}${msgCount > 500 ? "   ❌ 超过 500,/api/import 会 400" : ""}`);
console.log(`\n格式:`);
console.log(`  中文「上午/下午」  ${cnMeridiem} 行${cnMeridiem ? "   ⚠️ 当前 chatImport.ts 读不了,会解析出 0 条" : ""}`);
console.log(`  小写 am/pm         ${lowerAmPm} 行${lowerAmPm ? "   ⚠️ 当前正则只认大写,sender 会被解析成「pm - 名字」" : ""}`);
console.log(`  年份在最前 (YYYY/) ${ymd} 行${ymd ? "   ⚠️ 当前日期顺序判断会算错年" : ""}`);
if (!cnMeridiem && !lowerAmPm && !ymd) console.log(`  ✓ 当前 parser 应该能直接读`);

console.log(`\n发送者:`);
for (const [s, n] of [...senders].sort((a, b) => b[1] - a[1])) console.log(`  ${pad(s, 22)} ${n} 条`);
if (unmapped.size) {
  console.log(`\n⚠️  这些名字不在代号表里,真名还留在文件里:`);
  for (const [s, n] of unmapped) console.log(`  ${pad(s, 22)} ${n} 条`);
  console.log(`    → 照抄进代号表,再跑一次`);
}
if (leaks.length) {
  console.log(`\n⚠️  还有没清掉的:`);
  for (const l of leaks) console.log(`  ${l}`);
  console.log(`    → 电话/Email 这类 redact.ts 会自动遮;@handle 和链接要你自己删`);
} else console.log(`\n✓ 没发现漏掉的 @handle、链接、Email 或长号码`);

console.log(`\nimport 页面的 creator name 填:「${me}」(要一字不差)`);
if (!senders.has(me)) console.log(`  ⚠️ 但文件里没有任何一条消息的发送者是「${me}」——代号表第一条应该是你自己,检查一下`);
console.log("");
