import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer';

export const host = '127.0.0.1';
export const port = 3001;
export const frontendPort = 5173;
const windowsDataDir = process.platform === 'win32' && process.env.LOCALAPPDATA
  ? resolve(process.env.LOCALAPPDATA, 'Relay')
  : 'data';
export const dataDir = resolve(process.env.RELAY_DATA_DIR || windowsDataDir);

export function prepareDataDirectory() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
}

export async function browserExecutable() {
  const candidates = [
    process.env.RELAY_BROWSER_PATH,
    ...['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap((key) => {
      const directory = process.env[key];
      return directory ? [
        resolve(directory, 'Google/Chrome/Application/chrome.exe'),
        resolve(directory, 'Microsoft/Edge/Application/msedge.exe'),
      ] : [];
    }),
  ];
  const installed = candidates.find((path): path is string => Boolean(path && existsSync(path)));
  if (installed) return installed;
  try {
    const bundled = await puppeteer.executablePath();
    return existsSync(bundled) ? bundled : undefined;
  } catch {
    return undefined;
  }
}
