/** 定时器封装：使用 Obsidian 渲染进程的 window 定时器，兼容弹窗窗口 */

export function setTimer(fn: () => void, ms: number): number {
	return window.setTimeout(fn, ms);
}

export function setRepeating(fn: () => void, ms: number): number {
	return window.setInterval(fn, ms);
}

export function clearTimer(id: number | null): void {
	if (id === null) return;
	window.clearTimeout(id);
	window.clearInterval(id);
}
