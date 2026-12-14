declare module 'electron' {
  export type Event = { preventDefault(): void };
  export type IpcMainInvokeEvent = {
    sender: { id: number };
    senderFrame: unknown;
  };
  export type IpcMainEvent = IpcMainInvokeEvent;
  export type Session = {
    webRequest: {
      onBeforeRequest(
        filter: { urls: string[] },
        listener: (details: unknown, callback: (response: { cancel: boolean }) => void) => void,
      ): void;
      onBeforeRequest(listener: (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void): void;
    };
    enableNetworkEmulation(options: { offline: boolean }): void;
    setPermissionCheckHandler(handler: () => boolean): void;
    setPermissionRequestHandler(handler: (webContents: unknown, permission: unknown, callback: (allowed: boolean) => void) => void): void;
    on(event: 'will-download', listener: (event: Event) => void): void;
  };
  export class BrowserWindow {
    static getAllWindows(): BrowserWindow[];
    constructor(options: Record<string, unknown>);
    readonly webContents: {
      id: number;
      mainFrame: unknown;
      send(channel: string, payload?: unknown): void;
      setWindowOpenHandler(handler: () => { action: 'deny' }): void;
      on(event: string, listener: (...args: any[]) => void): void;
      cut(): void;
      copy(): void;
      paste(): void;
      pasteAndMatchStyle(): void;
      /** The PDF export's print of a staged page (Issue #500, S64b). */
      executeJavaScript<T = unknown>(code: string): Promise<T>;
      printToPDF(options: { pageSize: 'A4'; printBackground: boolean; preferCSSPageSize: boolean }): Promise<Uint8Array>;
      /** The layout, the boxes and the picture of the script-free search suggestions surface (Issue #1771); no other window attaches it. */
      readonly debugger: {
        attach(protocolVersion: string): void;
        sendCommand(method: string, parameters?: Record<string, unknown>): Promise<any>;
        on(event: 'message', listener: (event: unknown, method: string, parameters: any) => void): void;
      };
    };
    destroy(): void;
    focus(): void;
    isDestroyed(): boolean;
    isMinimized(): boolean;
    isVisible(): boolean;
    isFocused(): boolean;
    loadFile(path: string): Promise<void>;
    loadURL(url: string): Promise<void>;
    /** E2E-only: a Journey that asks for the whole display (src/main/e2e-window.ts). */
    maximize(): void;
    on(event: string, listener: (...args: any[]) => void): void;
    once(event: 'ready-to-show', listener: () => void): void;
    restore(): void;
    show(): void;
  }
  export const app: {
    readonly isPackaged: boolean;
    // Diagnostics metadata and fatal-hook cleanup (Issue #938).
    getLocale(): string;
    once(event: string, listener: (...args: any[]) => void): void;
    commandLine: { getSwitchValue(name: string): string; appendSwitch(name: string, value?: string): void };
    enableSandbox(): void;
    setAppUserModelId(id: string): void;
    getPath(name: 'userData' | 'documents'): string;
    requestSingleInstanceLock(): boolean;
    relaunch(options: { args: string[] }): void;
    setPath(name: 'userData', path: string): void;
    whenReady(): Promise<void>;
    on(event: string, listener: (...args: any[]) => void): void;
    removeListener(event: string, listener: (...args: any[]) => void): void;
    exit(code?: number): void;
    quit(): void;
  };
  export const contextBridge: { exposeInMainWorld(name: string, api: unknown): void };
  export const webUtils: { getPathForFile(file: File): string };
  export const dialog: {
    showMessageBox(options: Record<string, unknown>): Promise<{ response: number }>;
    showOpenDialog(options: Record<string, unknown>): Promise<{ canceled: boolean; filePaths: string[] }>;
    showOpenDialog(
      window: BrowserWindow,
      options: Record<string, unknown>,
    ): Promise<{ canceled: boolean; filePaths: string[] }>;
    showSaveDialog(
      window: BrowserWindow,
      options: Record<string, unknown>,
    ): Promise<{ canceled: boolean; filePath?: string }>;
  };
  export const ipcMain: {
    handle(channel: string, listener: (event: IpcMainInvokeEvent, input?: any) => unknown): void;
    on(channel: string, listener: (event: IpcMainEvent, input?: any) => void): void;
    removeListener(channel: string, listener: (event: IpcMainEvent, input?: any) => void): void;
    removeHandler(channel: string): void;
  };
  export const ipcRenderer: {
    invoke(channel: string, input?: unknown): Promise<unknown>;
    on(channel: string, listener: (event: unknown, payload: any) => void): void;
    removeListener(channel: string, listener: (event: unknown, payload: any) => void): void;
    send(channel: string, input?: unknown): void;
  };
  export class Notification {
    constructor(options: { title: string; body: string; silent: boolean });
    show(): void;
    close(): void;
    on(event: 'click', listener: () => void): this;
  }
  export const Menu: { setApplicationMenu(menu: null): void };
  export const nativeTheme: {
    readonly shouldUseDarkColors: boolean;
    themeSource: 'system' | 'light' | 'dark';
    on(event: 'updated', listener: () => void): void;
    removeListener(event: 'updated', listener: () => void): void;
  };
  /** E2E-only: the primary display's size, for the maximised Journey window (src/main/e2e-window.ts). */
  export const screen: { getPrimaryDisplay(): { size: { width: number; height: number } } };
  export const session: { defaultSession: Session; fromPartition(partition: string, options?: { cache: boolean }): Session };
  export const shell: { showItemInFolder(path: string): void; openExternal(url: string): Promise<void> };
}
