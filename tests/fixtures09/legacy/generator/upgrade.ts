// 用旧程序自带的“应用内升级”把一份库升级到这一代。参数：<数据目录> <旧代码目录> <版本>
import { beginUpgrade, resumeUpgrade } from '@old/src/service/in-app-upgrade.js';
const [dataRoot, , version] = process.argv.slice(2);
await (beginUpgrade as any)(dataRoot);
console.log(JSON.stringify(await (resumeUpgrade as any)(dataRoot, version)));
