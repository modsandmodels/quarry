import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("quarry", { pick: (kind: string) => ipcRenderer.invoke("pick", kind) });
