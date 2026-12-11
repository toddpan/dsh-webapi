/**
 * dsh-web-service - OpenAPI Spec & Built-in Interactive Web Docs
 */
import type { WebServiceConfig } from './types.js';
export declare function registerOpenApiRoutes(router: any, config: WebServiceConfig): void;
/** OpenAPI 文档结构（宽松声明，供测试与调用方消费；字段细节以实现为准） */
export interface OpenApiSpecDocument {
    openapi: string;
    info: {
        title: string;
        version: string;
        description: string;
    };
    servers: Array<{
        url: string;
        description: string;
    }>;
    security: Array<Record<string, unknown>>;
    components: {
        securitySchemes: Record<string, unknown>;
    };
    paths: Record<string, any>;
}
export declare function generateOpenApiSpec(prefix: string): OpenApiSpecDocument;
