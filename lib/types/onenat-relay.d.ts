import type { IncomingMessage } from 'node:http';
import { ApiKeyStore } from './api-keys-store.js';
import { HttpRouter } from './router.js';
import type { WebServiceConfig } from './types.js';
import { OnenatTunnel } from './onenat-tunnel.js';
export declare const DEFAULT_ONENAT_URL: string;
export declare const ONENAT_PROJECT_URL = "https://github.com/toddpan/onenat";
export interface OnenatRelayOptions {
    getLocalPort(): number;
    getMainPort(): number;
    startService(): Promise<{
        ok: true;
        message: string;
    } | {
        ok: false;
        error: string;
    }>;
}
export interface OnenatRelayDependencies {
    tunnel?: OnenatTunnel;
    fetch?: typeof globalThis.fetch;
}
export interface PendingDeviceAuth {
    serverUrl: string;
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete: string;
    expiresAt: number;
    intervalSec: number;
    deviceName: string;
}
export interface OnenatRelayStatus {
    bound: boolean;
    serverUrl: string;
    defaultServerUrl: string;
    owner: string;
    deviceName: string;
    autoStart: boolean;
    pendingAuth?: Omit<PendingDeviceAuth, 'deviceCode'>;
    tunnel: Awaited<ReturnType<OnenatTunnel['status']>>;
    error?: string;
}
export declare function cleanOnenatServerUrl(input: unknown): string;
export declare class OnenatRelay {
    private readonly config;
    private readonly keys;
    private readonly options;
    readonly tunnel: OnenatTunnel;
    readonly defaultServerUrl: string;
    private readonly dir;
    private readonly recordFile;
    private readonly managedKeyFile;
    private readonly fetcher;
    private readonly setupToken;
    private record?;
    private loaded;
    private pending?;
    private pollTimer?;
    private remoteStatusTimer?;
    private queue;
    private lastError;
    private closed;
    constructor(config: WebServiceConfig, keys: ApiKeyStore, options: OnenatRelayOptions, dependencies?: OnenatRelayDependencies);
    private adoptLegacyOnenatStateSync;
    private ensureLoaded;
    private saveRecord;
    private clearRecord;
    private readDeviceToken;
    private storeDeviceToken;
    private managedKey;
    private revokeManagedKey;
    private serial;
    private localGui;
    localSetupToken(req: IncomingMessage): string | undefined;
    localSetupAuthorized(req: IncomingMessage): boolean;
    status(): Promise<OnenatRelayStatus>;
    private clearPending;
    /** Step 1: Request a device code from oneNat and start polling in the background. */
    startDeviceAuth(input?: {
        serverUrl?: string;
        name?: string;
    }): Promise<Omit<PendingDeviceAuth, 'deviceCode'>>;
    private schedulePoll;
    private pollOnce;
    cancelDeviceAuth(): Promise<OnenatRelayStatus>;
    private onenatApi;
    private refreshRemote;
    private monitorRemote;
    private connectInternal;
    start(): Promise<OnenatRelayStatus>;
    stop(): Promise<OnenatRelayStatus>;
    unbind(): Promise<OnenatRelayStatus>;
    restore(): Promise<void>;
    checkClientUpdate(): Promise<{
        installed: boolean;
        current: string;
        latest: string;
        updateAvailable: boolean;
    }>;
    installClient(options?: {
        force?: boolean;
    }): Promise<unknown>;
    upgradeClient(force: boolean): Promise<unknown>;
    clientLogs(): Promise<{
        lines: string[];
    }>;
    close(): Promise<void>;
}
export declare function registerOnenatRelayRoutes(router: HttpRouter, config: WebServiceConfig, keys: ApiKeyStore, relay: OnenatRelay): void;
