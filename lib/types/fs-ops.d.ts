/**
 * dsh-web-service - 文件操作 v2 契约端点（fs-ops，0.11.0 契约扩展参照实现）
 *
 * POST /fs/move    { from, to, overwrite?, dryRun? }        — 原子移动（跨目录移动/重命名），返回最终绝对路径
 * POST /fs/copy    { from, to, overwrite?, dryRun? }        — 拷贝文件或目录
 * POST /fs/rename  { path, name, dryRun? }                  — 同目录重命名
 * GET  /fs/stat    ?path=                                    — 单文件元数据（size/mtime/ctime/type/symlink/sha256/etag）
 * GET  /fs/tree    ?path=&depth=&glob=&type=&since=&limit=&cursor= — 递归列目录（过滤 + 增量游标 + 分页）
 * POST /fs/edit    { path, search, replace, all?, dryRun? }  — search+replace 局部修改（UTF-8 文本）
 * POST /fs/patch   { path, diff, dryRun? }                   — 应用 unified diff
 * POST /fs/append  { path, content, createDirs? }            — 追加写（日志场景）
 * POST /fs/write   { path, content, ifMatch?, createDirs? }  — 条件写（If-Match ETag 防并发覆盖）
 * POST /fs/batch   { operations: [...] }                     — 批量 move/copy/delete/upload，逐文件返回结构化结果
 * POST /fs/archive { path, format: 'zip'|'tar.gz', name? }   — 服务端打包目录，返回下载句柄（配合 /fs/download）
 * GET  /fs/head    ?path=&bytes=                             — 读前 N 字节（二进制安全）
 * GET  /fs/tail    ?path=&bytes=                             — 读后 N 字节（二进制安全）
 *
 * 通用约定：
 * - 写操作（move/copy/rename/edit/patch/append/write/batch/archive）支持 Idempotency-Key 头幂等重试；
 * - dryRun=true 只做校验与预览，不落任何盘；
 * - /fs/download 支持 ?offset=&length= 字节区间与 Range 头（206 + Content-Range）。
 * 软删除（回收站）为可选加分项，本参照实现暂未提供。
 */
import { type HttpRouter } from './router.js';
import type { WebServiceConfig } from './types.js';
export interface TreeRow {
    path: string;
    name: string;
    type: 'dir' | 'file' | 'link';
    size?: number;
    mtime?: number;
    depth: number;
}
export declare function registerFsOpsRoutes(router: HttpRouter, _config: WebServiceConfig): void;
