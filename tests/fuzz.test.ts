import { test } from "node:test";
import assert from "node:assert/strict";

import { compareVersions } from "../src/core/remote/types";
import { createZip, isSafeZipEntryName, readZip } from "../src/core/zip";
import { globToRegExp } from "../src/core/rules";
import { nextConfigVersion } from "../src/core/manifest";

/** 确定性伪随机，保证用例可复现 */
function makeRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 0x100000000;
	};
}

function pick<T>(rand: () => number, list: readonly T[]): T {
	return list[Math.floor(rand() * list.length)];
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function randomVersion(rand: () => number): { text: string; y: number; m: number; d: number; seq: number } {
	const y = 2024 + Math.floor(rand() * 4);
	const m = 1 + Math.floor(rand() * 12);
	const d = 1 + Math.floor(rand() * 28);
	const seq = 1 + Math.floor(rand() * 120);
	const text = `${y}.${pad2(m)}.${pad2(d)}-${seq}`;
	return { text, y, m, d, seq };
}

function compareTuple(
	a: { y: number; m: number; d: number; seq: number },
	b: { y: number; m: number; d: number; seq: number }
): number {
	if (a.y !== b.y) return a.y - b.y;
	if (a.m !== b.m) return a.m - b.m;
	if (a.d !== b.d) return a.d - b.d;
	return a.seq - b.seq;
}

test("T33 属性：版本比较与日期+序号数值序一致（随机 400 组）", () => {
	const rand = makeRng(20261228);
	for (let i = 0; i < 400; i++) {
		const a = randomVersion(rand);
		const b = randomVersion(rand);
		const diff = compareTuple(a, b);
		const expected = diff === 0 ? "same" : diff > 0 ? "local-newer" : "remote-newer";
		assert.equal(compareVersions(a.text, b.text), expected, `${a.text} vs ${b.text}`);
		if (diff !== 0) {
			const reverse = compareVersions(b.text, a.text);
			assert.equal(reverse, expected === "remote-newer" ? "local-newer" : "remote-newer");
		}
	}
});

test("T33 属性：同一天内 nextConfigVersion 按数值递增（随机 100 组）", () => {
	const rand = makeRng(97531);
	for (let i = 0; i < 100; i++) {
		const y = 2024 + Math.floor(rand() * 4);
		const m = 1 + Math.floor(rand() * 12);
		const d = 1 + Math.floor(rand() * 28);
		const seq = 1 + Math.floor(rand() * 120);
		const stamp = `${y}.${pad2(m)}.${pad2(d)}`;
		const next = nextConfigVersion(`${stamp}-${seq}`, new Date(y, m - 1, d, 12, 0, 0));
		assert.equal(next, `${stamp}-${seq + 1}`);
		// 新版本必须被比较为更新
		assert.equal(compareVersions(`${stamp}-${seq}`, next), "remote-newer");
	}
});

test("T33 属性：随机 zip 往返一致（随机 60 组）", () => {
	const rand = makeRng(13579);
	const segs = ["a", "b", "plugins", "dir", "中文", "x-y", "data.json"];
	for (let i = 0; i < 60; i++) {
		const count = 1 + Math.floor(rand() * 5);
		const entries: { name: string; data: Buffer }[] = [];
		const used = new Set<string>();
		for (let j = 0; j < count; j++) {
			let name: string;
			do {
				const depth = 1 + Math.floor(rand() * 3);
				const parts: string[] = [];
				for (let k = 0; k < depth; k++) parts.push(pick(rand, segs));
				name = `${parts.join("/")}-${j}.txt`;
			} while (used.has(name));
			used.add(name);
			const size = Math.floor(rand() * 1500);
			const data = Buffer.alloc(size);
			for (let k = 0; k < size; k++) data[k] = Math.floor(rand() * 256);
			entries.push({ name, data });
		}
		const out = readZip(createZip(entries));
		assert.equal(out.length, entries.length);
		const byName = new Map(out.map((e) => [e.name, e.data]));
		for (const e of entries) {
			assert.ok(byName.get(e.name)?.equals(e.data), `内容不一致：${e.name}`);
		}
	}
});

test("T33 属性：随机 zip 路径安全性判定", () => {
	const rand = makeRng(24680);
	const safeSegs = ["a", "b", "plugins", "中文", "x-y", "data.json"];
	for (let i = 0; i < 100; i++) {
		// 含 .. 段的路径一律不安全
		const depth = 1 + Math.floor(rand() * 3);
		const parts: string[] = [];
		for (let k = 0; k < depth; k++) parts.push(pick(rand, safeSegs));
		parts.splice(1 + Math.floor(rand() * parts.length), 0, "..");
		const unsafe = parts.join("/");
		assert.equal(isSafeZipEntryName(unsafe), false, `应拒绝 ${unsafe}`);
		// 纯安全段一定通过
		const goodParts: string[] = [];
		for (let k = 0; k < depth; k++) goodParts.push(pick(rand, safeSegs));
		assert.equal(isSafeZipEntryName(goodParts.join("/")), true);
	}
	assert.equal(isSafeZipEntryName("/abs/path"), false);
	assert.equal(isSafeZipEntryName("C:/abs"), false);
	assert.equal(isSafeZipEntryName("a\\..\\b"), false);
	assert.equal(isSafeZipEntryName("a\0b"), false);
});

test("T33 属性：随机篡改 zip 载荷必被 CRC 检出（随机 60 组）", () => {
	const rand = makeRng(112233);
	for (let i = 0; i < 60; i++) {
		const size = 1 + Math.floor(rand() * 120); // <=128 时 createZip 使用 store，便于精确篡改
		const data = Buffer.alloc(size);
		for (let k = 0; k < size; k++) data[k] = Math.floor(rand() * 256);
		const zip = createZip([{ name: `f-${i}.bin`, data }]);
		const nameLen = zip.readUInt16LE(26);
		const payloadOffset = 30 + nameLen;
		const tampered = Buffer.from(zip);
		const pos = payloadOffset + Math.floor(rand() * size);
		tampered[pos] = tampered[pos] ^ (1 + Math.floor(rand() * 254));
		assert.throws(() => readZip(tampered), /CRC 校验失败/);
	}
});

test("T33 属性：glob 匹配性质（随机 200 组）", () => {
	const rand = makeRng(778899);
	const segs = ["plugins", "dataview", "a", "b", "中文", "x.json", "data.json"];
	for (let i = 0; i < 200; i++) {
		const depth = 1 + Math.floor(rand() * 4);
		const parts: string[] = [];
		for (let k = 0; k < depth; k++) parts.push(pick(rand, segs));
		const literal = parts.join("/");
		assert.equal(globToRegExp(literal).test(literal), true);
		assert.equal(globToRegExp(literal).test(`${literal}/extra`), false);

		// 单星号不跨目录
		const starPattern = `x/${pick(rand, segs)}/z`;
		const pat = globToRegExp("x/*/z");
		assert.equal(pat.test(starPattern), true);
		assert.equal(pat.test(`x/${pick(rand, segs)}/extra/z`), false);

		// 双星号可匹配零层或多层目录
		const mids: string[] = [];
		const midCount = Math.floor(rand() * 3);
		for (let k = 0; k < midCount; k++) mids.push(pick(rand, segs));
		const target = mids.length ? `plugins/${mids.join("/")}/data.json` : "plugins/data.json";
		assert.equal(globToRegExp("plugins/**/data.json").test(target), true, target);
	}
});
