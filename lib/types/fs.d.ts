/**
 * dsh-web-service - 远端文件系统目录浏览与文件管理（对齐 DSH directory-picker-browse 语义并扩展工作区文件管理）
 *
 * GET    /fs/list     ?path=&all=1       — 列出目录（all=1 包含文件与子目录，缺省只返回目录）
 * GET    /fs/download ?path=&inline=1    — 下载/内联预览绝对路径文件（支持 ?offset=&length= 与 Range 头字节区间读，二进制安全）
 * POST   /fs/mkdir    { path, name }     — 在 path 目录下新建子目录（父目录必须已存在，不递归创建中间层；同名条目 409）
 * POST   /fs/upload   ?path=             — 向 path 目录上传文件（multipart 或原始流；父目录必须已存在，不自动创建）
 * DELETE /fs/remove   ?path=             — 删除文件或目录
 * （文件操作 v2 端点见 fs-ops.ts：move/copy/rename/stat/tree/edit/patch/append/write/batch/archive/head/tail）
 */
import { type HttpRouter } from './router.js';
import type { WebServiceConfig } from './types.js';
export interface FsEntryRow {
    name: string;
    path: string;
    type: 'dir' | 'file' | 'link';
    size?: number;
    mtime?: number;
    hidden: boolean;
}
export declare function registerFsRoutes(router: HttpRouter, config: WebServiceConfig): void;
