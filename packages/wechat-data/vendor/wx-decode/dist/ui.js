"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.colors = void 0;
exports.paint = paint;
exports.clearScreen = clearScreen;
exports.printDivider = printDivider;
exports.printBanner = printBanner;
/** Colour is opt-out via NO_COLOR and off whenever stdout is not a TTY. */
function colorEnabled() {
    if (process.env.NO_COLOR)
        return false;
    if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0')
        return true;
    if (process.env.TERM === 'dumb')
        return false;
    return Boolean(process.stdout.isTTY);
}
const palette = {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    dim: '\x1b[2m',
    cyan: '\x1b[36m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    red: '\x1b[31m',
    magenta: '\x1b[35m',
    blue: '\x1b[34m'
};
exports.colors = (colorEnabled() ? palette : Object.fromEntries(Object.keys(palette).map((key) => [key, ''])));
function paint(text, color, bold = false) {
    return `${bold ? exports.colors.bold : ''}${color}${text}${exports.colors.reset}`;
}
function clearScreen() {
    if (!colorEnabled())
        return;
    process.stdout.write('\x1b[2J\x1b[H');
}
function printDivider() {
    console.log(`${exports.colors.dim}${'─'.repeat(54)}${exports.colors.reset}`);
}
function printBanner() {
    const line = '═'.repeat(54);
    console.log(`\n${exports.colors.cyan}${line}${exports.colors.reset}`);
    console.log(`${exports.colors.cyan}${exports.colors.bold}   WDECODE   ·   微信本地数据解密工具${exports.colors.reset}`);
    console.log(`${exports.colors.dim}   交互模式 · 扫描密钥 / 解密数据库 / 解密图片${exports.colors.reset}`);
    console.log(`${exports.colors.cyan}${line}${exports.colors.reset}\n`);
}
