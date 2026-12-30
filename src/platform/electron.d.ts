/**
 * 最小化的 Electron 模块声明。
 *
 * 插件只用到三个 API（shell / webUtils / dialog 走 Obsidian 内部桥接），
 * 不引入 @types/electron 以免把整个渲染进程类型树带进来。
 * esbuild 已把 electron 标为 external，运行时由 Obsidian 提供。
 */
declare module "electron" {
	export const shell: {
		showItemInFolder?: (fullPath: string) => void;
		openPath?: (fullPath: string) => Promise<string>;
		openExternal?: (url: string) => Promise<void>;
	};
	export const webUtils: {
		getPathForFile?: (file: File) => string;
	};
	export const safeStorage: {
		isEncryptionAvailable?: () => boolean;
		encryptString?: (plainText: string) => Buffer;
		decryptString?: (encrypted: Buffer) => string;
	};
}
