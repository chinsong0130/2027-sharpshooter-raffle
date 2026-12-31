// 四個情境使用不同連接埠與資料目錄，可同時執行。先執行 dotnet build。
import { spawn } from 'node:child_process';
const codes = await Promise.all(['formal.mjs', 'fallback.mjs', 'queue.mjs', 'kill.mjs'].map(f => new Promise(r => spawn(process.execPath, [f], { stdio: 'inherit', cwd: import.meta.dirname }).on('exit', r))));
process.exit(codes.some(Boolean) ? 1 : 0);
